import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import type { DaqSampleEnvelope } from '../server/services/workshop/daq/bus/queue-port'
import type { DaqPushInput } from '../server/services/workshop/daq/drivers/shared'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-daq-ownership-'))
const { DaqControllerCrud } = await import('../server/services/workshop/daq/daq-controller/crud')
const { DaqNode } = await import('../server/services/workshop/daq/daq-node')
const { bindDaqHostPorts } = await import('../server/services/workshop/daq/host-ports')

// 真实巡检、运行时、队列消费、CRUD 和入库缓冲。只替换驱动 I/O、队列传输及外部持久化。
class Gateway extends DaqControllerCrud {
  node = new DaqNode({ id: 'sample', name: '温度', templateRef: 'daq-temp-tc', lineId: 'a', min: 0, max: 100 })
  run: string | null = 'batch-1'
  queue: DaqSampleEnvelope[] = []
  events: string[] = []
  sample = Promise.withResolvers<number | { frame: NonNullable<DaqSampleEnvelope['frame']> } | null>()

  constructor() {
    super()
    Object.assign(this, { repo: { all: () => [this.node], byId: () => this.node, flushNow() {} } })
    bindDaqHostPorts({
      lineRun: {
        activeRun: lineId => this.run && lineId ? { lineId, runId: this.run, productId: 'p', recipeId: 'r' } : null,
        hasAnyActiveRun: () => !!this.run, recipeWindow: () => null, lineExists: id => id !== 'missing',
        bumpTaggedSamples: () => this.events.push('tagged'),
      },
      telemetry: { applyTelemetry: () => ({ ok: true, twinId: null }), scenePayload: () => null, deviceExists: () => true, listDaqTwins: () => [] },
    })
    this.pipelineReady = true
    this.syncRuntimes()
    this.setBroadcast(type => this.events.push(type))
  }

  poll() { this.sweep() }
  arm() { this.refreshSweepTimer() }
  protected override sampleNode() { return this.sample.promise }
  protected override publishSample(env: DaqSampleEnvelope) { this.queue.push(JSON.parse(JSON.stringify(env))) }
  protected override scheduleTsdbFlush() {}
  protected override handleAlarm() { this.events.push('alarm') }
  protected override writeBackTelemetry() { this.events.push('telemetry') }
  consume() { this.queue.splice(0).forEach(env => this.onSampleFromQueue(env)) }
  get rows() { return [...this.tsdbBuffer, ...this.frameBuffer] }
  get dropped() { return this.lateDropped }
}

test('快速采集网关按 100ms 巡检，200ms 节点准时且热切换不叠加定时器', async (t) => {
  const start = Date.now()
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: start })
  const g = new Gateway()
  g.minIntervalMs = 200
  g.node.intervalMs = 200
  g.sample.resolve(42)
  g.arm()
  g.arm()
  for (let i = 0; i < 6; i++) {
    t.mock.timers.tick(100)
    await setImmediate()
  }
  assert.deepEqual(g.queue.map(row => Date.parse(row.at) - start), [100, 300, 500])
  g.minIntervalMs = 1000
  g.arm()
  const sweep = t.mock.method(g, 'syncPushBindings')
  t.mock.timers.tick(500)
  assert.equal(sweep.mock.callCount(), 2)
})

for (const kind of ['scalar', 'vector'] as const) {
  for (const stage of ['driver', 'queue'] as const) {
    for (const change of ['batch', 'stop', 'line', 'round-trip', 'config'] as const) {
      test(`DAQ ${kind} 在 ${stage} 等待期间 ${change}，旧读数不改状态、不告警、不回写、不入库`, async () => {
        const g = new Gateway()
        g.poll()
        const finish = async () => {
          g.sample.resolve(kind === 'scalar' ? 111 : { frame: { kind: 'vector', points: [111], metrics: { avg: 111 } } })
          await setImmediate()
        }
        if (stage === 'queue') {
          await finish()
          assert.equal(g.queue.length, 1)
        }
        if (change === 'batch') g.run = 'batch-2'
        if (change === 'stop') g.run = null
        if (change === 'line' || change === 'round-trip') g.patch(g.node.id, { lineId: 'b' })
        if (change === 'round-trip') g.patch(g.node.id, { lineId: 'a' })
        if (change === 'config') g.patch(g.node.id, { driverConfig: { base: 55 } })
        g.events.length = 0
        if (stage === 'driver') {
          await finish()
          assert.equal(g.queue.length, 0)
        }
        g.consume()
        assert.equal(g.dropped, stage === 'queue' ? 1 : 0)
        assert.deepEqual(g.events, [])
        assert.equal(g.node.value, null)
        assert.equal(g.node.quality, 'offline')
        assert.equal(g.rows.length, 0)
      })
    }
  }
  test(`DAQ ${kind} 正常批次经序列化后保留打标`, async () => {
    const g = new Gateway()
    g.poll()
    g.sample.resolve(kind === 'scalar' ? 50 : { frame: { kind: 'vector', points: [50], metrics: { avg: 50 } } })
    await setImmediate()
    g.consume()
    assert.equal(g.rows[0]?.runId, 'batch-1')
    assert.equal(g.rows[0]?.lineId, 'a')
    assert.equal(g.node.value, 50)
  })
}

test('旧批次异常和空读数均不能覆盖新鲜快照，新批次可立即重试', async () => {
  for (const error of [false, true]) {
    const g = new Gateway()
    g.poll()
    g.run = 'batch-2'
    g.node.applyReading(80, new Date().toISOString())
    if (error) g.sample.reject(new Error('超时'))
    else g.sample.resolve(null)
    await setImmediate()
    assert.equal(g.node.quality, 'good')
    assert.equal(g.node.lastError, null)
    assert.deepEqual(g.events, [])
    g.sample = Promise.withResolvers()
    g.poll()
    g.sample.resolve(60)
    await setImmediate()
    g.consume()
    assert.equal(g.rows[0]?.runId, 'batch-2')
    assert.equal(g.node.value, 60)
  }
})

test('换线清除快照及去抖候选，外部无归属样本仍可入库', () => {
  const g = new Gateway()
  const at = new Date().toISOString()
  g.node.applyReading(80, at)
  g.node.applyReading(80, at)
  g.node.lastError = 'old'
  g.node.staleSince = at
  g.run = null
  g.patch(g.node.id, { lineId: '' })
  assert.equal(g.node.value, null)
  assert.equal(g.node.lastAt, null)
  assert.equal(g.node.lastError, null)
  assert.equal(g.node.staleSince, null)
  assert.equal(g.node.quality, 'offline')
  g.queue.push({ nodeId: g.node.id, templateRef: g.node.templateRef, value: 50, at, state: 'ok' })
  g.consume()
  assert.equal(g.node.value, 50)
  assert.equal(g.node.state, 'offline')
  assert.equal(g.rows[0]?.lineId, null)
  assert.equal(g.rows[0]?.runId, null)
})

test('产线校验失败的 PATCH 不得留下半套新配置', () => {
  const g = new Gateway()
  assert.throws(() => g.patch(g.node.id, { lineId: 'missing', name: 'new', driverConfig: { base: 42 }, enabled: false }), { status: 404 })
  assert.equal(g.node.name, '温度')
  assert.deepEqual(g.node.driverConfig, {})
  assert.equal(g.node.enabled, true)
})

test('MQTT 重订阅后旧回调与迟到的建连失败不影响新绑定', async (t) => {
  const { mqttDaqDriver } = await import('../server/services/workshop/daq/drivers/mqtt')
  const calls: DaqPushInput[] = []
  const old = Promise.withResolvers<() => void>()
  assert.equal(typeof mqttDaqDriver.subscribe, 'function')
  const driver = mqttDaqDriver as Required<Pick<typeof mqttDaqDriver, 'subscribe'>>
  t.mock.method(driver, 'subscribe', (input: DaqPushInput) => {
    calls.push(input)
    return calls.length === 1 ? old.promise : Promise.resolve(() => {})
  })
  const g = new Gateway()
  g.node.driver = 'mqtt'
  g.syncPushBindings()
  g.patch(g.node.id, { driverConfig: { topic: 'next' } })
  await setImmediate()
  assert.equal(calls.length, 2)
  calls[0]!.onSample({ value: 111, atMs: Date.now() })
  calls[0]!.onError?.(new Error('old callback'))
  old.reject(new Error('old subscribe'))
  await setImmediate()
  assert.equal(g.queue.length, 0)
  assert.equal(g.node.lastError, null)
  calls[1]!.onSample({ value: 42, atMs: Date.now() })
  g.consume()
  assert.equal(g.node.value, 42)
})
