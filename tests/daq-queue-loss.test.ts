import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import type { DaqQueuePort, DaqSampleEnvelope } from '../server/services/workshop/daq/bus/queue-port'
import type { DaqHostPorts } from '../server/services/workshop/daq/host-ports'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-daq-queue-'))
const { DaqControllerCrud } = await import('../server/services/workshop/daq/daq-controller/crud')
const { InProcQueueAdapter } = await import('../server/services/workshop/daq/bus/inproc.adapter')
const { DaqNode } = await import('../server/services/workshop/daq/daq-node')

const globals = globalThis as typeof globalThis & { __daqQueue?: DaqQueuePort, __daqHostPorts?: DaqHostPorts }
const sample: DaqSampleEnvelope = { nodeId: 'sensor', templateRef: 'daq-temp-tc', value: 20, state: 'ok', at: new Date().toISOString() }

class Gateway extends DaqControllerCrud {
  node = new DaqNode({ id: sample.nodeId, name: '温度', templateRef: sample.templateRef, lineId: 'active' })

  constructor() {
    super()
    Object.assign(this, { repo: { all: () => [this.node], byId: () => this.node } })
    this.syncRuntimes()
  }

  send() { this.publishSample(sample) }
  staleBatch() { this.onSampleFromQueue({ ...sample, scope: { lineId: 'old', runId: 'old', generation: 'old' } }) }
  failStorage() { this.tsdbDropped++ }
}

function queueFixture(t: TestContext) {
  const previous = globals.__daqQueue
  // 不启动泵，稳定覆盖已入队但尚未消费的状态。
  const queue = globals.__daqQueue = new InProcQueueAdapter()
  t.after(() => {
    queue.close()
    if (previous) globals.__daqQueue = previous
    else delete globals.__daqQueue
  })
  return queue
}

test('等待消费的帧不计丢弃，进程内队列溢出仅计一次', async (t) => {
  const queue = queueFixture(t)
  const gateway = new Gateway()
  gateway.send()
  await setImmediate()
  assert.equal(gateway.controllerState().produced, 1)
  assert.equal(gateway.controllerState().consumed, 0)
  assert.equal(gateway.controllerState().dropped, 0)
  for (let i = 0; i < 10_000; i++) gateway.send()
  await setImmediate()
  assert.equal(queue.lost, 1)
  assert.equal(gateway.controllerState().dropped, 1)
})

test('发布失败和晚到帧分别计数，写库丢弃单独统计', async (t) => {
  const queue = queueFixture(t)
  const gateway = new Gateway()
  t.mock.method(queue, 'publish', () => {
    throw new Error('发布失败')
  }, { times: 1 })
  gateway.send()
  gateway.send()
  await setImmediate()
  assert.equal(gateway.controllerState().dropped, 1)
  gateway.staleBatch()
  gateway.failStorage()
  assert.equal(gateway.controllerState().dropped, 2)
  assert.equal(gateway.controllerState().tsdbDropped, 1)
})

test('在线数只计活动产线下、质量正常且在时效窗内的节点', (t) => {
  const previous = globals.__daqHostPorts
  globals.__daqHostPorts = {
    lineRun: { activeRun: lineId => lineId === 'active' ? { lineId, runId: 'run', productId: 'p', recipeId: 'r' } : null },
  } as DaqHostPorts
  t.after(() => {
    if (previous) globals.__daqHostPorts = previous
    else delete globals.__daqHostPorts
  })
  const gateway = new Gateway()
  const node = gateway.node
  const online = () => gateway.controllerState().nodesOnline
  assert.equal(online(), 0)
  Object.assign(node, { value: 25, state: 'alarm', quality: 'good', lastAt: new Date().toISOString(), intervalMs: 1000 })
  assert.equal(online(), 1)
  for (const change of [
    { enabled: false }, { lineId: '' }, { lineId: 'idle' }, { state: 'offline' }, { quality: 'uncertain' },
    { quality: 'bad' }, { quality: 'stale' }, { lastError: '断开' }, { value: null }, { lastAt: 'invalid' },
  ]) {
    const snapshot = { ...node }
    Object.assign(node, change)
    assert.equal(online(), 0, JSON.stringify(change))
    Object.assign(node, snapshot)
  }
  node.lastAt = new Date(Date.now() - 20_000).toISOString()
  assert.equal(online(), 0)
  node.intervalMs = 10_000
  assert.equal(online(), 1)
  gateway.running = false
  assert.equal(online(), 0)
})
