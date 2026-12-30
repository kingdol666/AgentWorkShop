/**
 * R27-RES-1 离线/读失败质量降级契约(硬要求:离线时 AWS/工具层绝不把缓存旧值标成 good 新鲜值)。
 *
 * 场景:PLC 停/断连/超时/驱动跳帧返回 null 或非数值时 ——
 *  1. 节点 quality 不得继续保持 good;必须降级到 offline/stale/bad/uncertain;
 *  2. state 置 offline,staleSince 入账,lastError 记录失败原因;
 *  3. 旧缓存值可保留展示,但 lastAt 不得被续写成"新鲜"时点,也不得产生新样本/入库帧;
 *  4. 链路恢复后,一次新鲜读数把质量拉回 good/ok。
 *
 * 另覆盖:产线标记离线(markLineOffline)时,节点质量必须同步降级,不得只置 state=offline
 * 而留下 quality=good 的陈旧快照(场景 B 实测:state=offline 但 quality=good、返缓存旧值)。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { DaqNode } from '../server/services/workshop/daq/daq-node'
import { DaqNodeRuntime, type DaqRuntimeHost } from '../server/services/workshop/daq/daq-runtime'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-daq-offline-'))
delete process.env.AW_BENCH_MODE

type SampleResult = number | null | undefined | { frame: unknown }

function makeNode(baselineAt: string) {
  const node = new DaqNode({ id: 'daq-offline-1', templateRef: 'daq-temp-tc', driver: 'mock', min: 0, max: 300 })
  node.applyReading(160, baselineAt) // 健康基线:quality=good
  return node
}

function harness(sample: () => SampleResult | Promise<SampleResult>) {
  const published: unknown[] = []
  const host: DaqRuntimeHost = {
    defaults: () => ({ intervalMs: 1000, publishIntervalMs: 1000 }),
    sample: async () => sample(),
    publishSample: env => published.push(env),
    ingest: () => {},
    broadcastError: () => {},
  }
  return { host, published }
}

const BASELINE = new Date(Date.now() - 10_000).toISOString()
const T1 = Date.now() - 5_000
const T2 = Date.now()

test('显式快速节点按扫描起点计时,普通节点与故障仍从完成时计时', async (t) => {
  t.mock.method(Date, 'now', () => T1 + 5)
  for (const [intervalMs, value, dueAfter] of [[250, 123, 250], [1000, 123, 1005], [250, null, 255]] as const) {
    const node = makeNode(BASELINE)
    node.intervalMs = intervalMs
    const { host, published } = harness(() => value)
    const defs = { intervalMs: 3000, minIntervalMs: 200, publishIntervalMs: 1000 }
    host.defaults = () => defs
    const rt = new DaqNodeRuntime(node, host)
    await rt.tick(T1)
    assert.equal(rt.lastSampleCompletedAt, T1 + 5)
    assert.equal(rt.isDue(T1 + dueAfter - 1, defs), false)
    assert.equal(rt.isDue(T1 + dueAfter, defs), true)
    if (value != null) {
      await rt.tick(T1 + dueAfter)
      assert.equal(published.length, 2)
    }
  }
})

test('驱动返回 null(跳帧/不可用)→ 质量降级,不续新鲜时间戳,不产新样本', async () => {
  const node = makeNode(BASELINE)
  assert.equal(node.quality, 'good')
  const { host, published } = harness(() => null)
  const rt = new DaqNodeRuntime(node, host)

  await rt.tick(T1)

  assert.notEqual(node.quality, 'good', '离线/不可用读数不得继续标 good')
  assert.equal(node.state, 'offline')
  assert.ok(node.staleSince, 'staleSince 必须入账(降级时点)')
  assert.ok(node.lastError, 'lastError 必须记录失败原因')
  assert.equal(node.lastAt, BASELINE, 'lastAt 不得被续写成新鲜时点')
  assert.equal(node.value, 160, '缓存旧值可保留展示,但必须带降级质量')
  assert.equal(published.length, 0, '离线期间不得产生新样本(视图/快照/TSDB 口径一致)')
})

test('驱动返回 NaN(非数值)→ 质量降级,不得冒充有效读数', async () => {
  const node = makeNode(BASELINE)
  const { host, published } = harness(() => Number.NaN)
  const rt = new DaqNodeRuntime(node, host)

  await rt.tick(T1)

  assert.notEqual(node.quality, 'good')
  assert.equal(node.state, 'offline')
  assert.ok(node.lastError)
  assert.equal(node.lastAt, BASELINE)
  assert.equal(published.length, 0)
})

test('驱动抛错(连接拒绝/超时)→ offline/bad 并记录分类错误(既有路径锁定)', async () => {
  const node = makeNode(BASELINE)
  const { host, published } = harness(() => {
    throw new Error('connect ECONNREFUSED 127.0.0.1:502')
  })
  const rt = new DaqNodeRuntime(node, host)

  await rt.tick(T1)

  assert.equal(node.state, 'offline')
  assert.notEqual(node.quality, 'good')
  assert.ok(/ECONNREFUSED|502|连接/.test(node.lastError ?? ''))
  assert.equal(published.length, 0)
})

test('降级后链路恢复:一次新鲜读数把质量拉回 good/ok,值与时点更新', async () => {
  const node = makeNode(BASELINE)
  let cycle = 0
  const { host, published } = harness(() => (++cycle === 1 ? null : 161.4))
  const rt = new DaqNodeRuntime(node, host)

  await rt.tick(T1)
  assert.notEqual(node.quality, 'good')
  rt.rearm() // 复位采样节拍,使第二拍到期(测试隔离,与周期调度无关)

  await rt.tick(T2)
  const env = published[0] as { nodeId: string, value: number, at: string }
  rt.onSample(env) // 消费面:样本入管线后由 applyReading 派生质量/状态(与控制器同口径)
  assert.equal(node.quality, 'good')
  assert.equal(node.value, 161.4)
  // offline→ok 状态翻转走既有三帧去抖(标量路径),此处不强行要求单帧翻转;质量与读数已恢复
  assert.notEqual(node.lastAt, BASELINE)
  assert.equal(node.lastError, null)
  assert.ok(node.staleSince === null)
  assert.ok(published.length >= 1, '恢复后新样本正常入队')
})

test('markLineOffline:产线停线节点质量同步降级,不得残留 quality=good', async () => {
  const { bindDaqHostPorts } = await import('../server/services/workshop/daq/host-ports')
  const { getDaqController } = await import('../server/services/workshop/daq/daq-controller')
  bindDaqHostPorts({
    telemetry: { applyTelemetry: () => ({ ok: true, twinId: null }), scenePayload: () => null, deviceExists: () => true, listDaqTwins: () => [] },
    lineRun: { activeRun: () => null, hasAnyActiveRun: () => false, recipeWindow: () => null, lineExists: () => true, bumpTaggedSamples: () => {} },
  })
  const ctrl = getDaqController()
  const node = ctrl.create({ templateRef: 'daq-temp-tc', name: 'offline-line', driver: 'mock', lineId: 'ln-offline-test' })
  node.applyReading(160, BASELINE)
  assert.equal(node.quality, 'good')

  ctrl.markLineOffline('ln-offline-test')

  assert.equal(node.state, 'offline')
  assert.notEqual(node.quality, 'good', '停线节点不得残留 good 陈旧快照')
  assert.ok(node.staleSince, '停线降级必须入账 staleSince')
})
