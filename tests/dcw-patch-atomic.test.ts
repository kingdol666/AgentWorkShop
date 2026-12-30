import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { DcwPatchInput } from '../server/services/workshop/dcw/dcw-controller/types'
import type { DcwWriteInput } from '../server/services/workshop/dcw/drivers/shared'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-dcw-patch-'))
const { DcwControllerBindings } = await import('../server/services/workshop/dcw/dcw-controller/bindings')
const { DcwNode } = await import('../server/services/workshop/dcw/dcw-node')
const { mockState, mockDcwDriver } = await import('../server/services/workshop/dcw/drivers/mock')
const { DcwNodeRuntime } = await import('../server/services/workshop/dcw/dcw-runtime')
const { getDcwRecipeRepo } = await import('../server/services/workshop/dcw/dcw-recipe.repo')

function fixture() {
  const node = new DcwNode({
    id: 'dw-atomic', templateRef: 'cw-test', driver: 'modbus-tcp',
    driverConfig: { register: 40001, dataType: 'int16' }, min: 0, max: 100,
  })
  node.readValue = 41
  node.lastReadAt = new Date().toISOString()
  node.lastReadError = '上次读取失败'
  const events: string[] = []
  const controller = Object.assign(Object.create(DcwControllerBindings.prototype), {
    repo: { byId: () => node, flushNow: () => events.push('flush'), flushDebounced: () => events.push('debounced') },
    runtimes: new Map([[node.id, { rearm: () => events.push('rearm') }]]),
    emitNodeChanged: (type: string) => events.push(type),
    broadcast: (type: string) => events.push(type),
  })
  return { node, controller, events }
}

test('控制节点组合更新失败时，运行时不得看到新地址与旧保写值的组合', () => {
  const { node, controller, events } = fixture()
  node.value = 42
  const before = structuredClone(node)
  const change = { name: '新目标', driverConfig: { register: 40002 }, enabled: false }
  const invalid: DcwPatchInput[] = [
    { decimals: 101 }, { min: 101 }, { holdObserve: { daqId: '' } }, { stepLimit: -1 },
  ]
  for (const patch of invalid) {
    assert.throws(() => controller.patch(node.id, { ...change, ...patch }), { status: 400 })
    assert.deepEqual(structuredClone(node), before)
    assert.deepEqual(events, [])
  }
  assert.equal(controller.patch(node.id, change), node)
  assert.equal(node.driverConfig.register, 40002)
  assert.equal(node.value, null)
  assert.equal(node.readValue, null)
  assert.equal(node.lastReadAt, null)
  assert.equal(node.lastReadError, null)
  assert.equal(node.enabled, false)
  assert.deepEqual(events, ['rearm', 'flush', 'updated'])
})

test('无历史写入的节点，改名保留回读，换标定、解绑及量程变化清除旧回读', () => {
  for (const change of ['transform', 'unbind', 'range']) {
    const { node, controller } = fixture()
    assert.equal(node.value, null)
    controller.patch(node.id, { name: '显示名' })
    assert.equal(node.readValue, 41)
    if (change === 'transform') controller.patch(node.id, { transform: { kind: 'linear', scale: 2 } })
    if (change === 'range') controller.patch(node.id, { max: 120 })
    if (change === 'unbind') {
      node.deviceIds = ['old']
      node.deviceBindingId = 'old'
      controller.unbindDeviceNode(node.id, 'old')
    }
    assert.equal(node.readValue, null, change)
    assert.equal(node.lastReadAt, null, change)
    assert.equal(node.lastReadError, null, change)
  }
})

test('旧地址的成功、失败响应在换绑后均丢弃，只有新回读可入账和广播', async (t) => {
  const plc = mockState.__dcwMockPlc!
  plc.set('old-atomic', 41)
  plc.set('new-atomic', 13)
  t.after(() => {
    plc.delete('old-atomic')
    plc.delete('new-atomic')
  })
  for (const key of ['old-atomic', 'missing-atomic']) {
    const { node, controller, events } = fixture()
    node.driver = 'mock'
    node.driverConfig = { key }
    const pending = controller.executeRead(node)
    controller.patch(node.id, { driverConfig: { key: 'new-atomic' }, transform: { kind: 'linear', scale: 2 } })
    events.length = 0
    const stale = await pending
    assert.equal(stale.ok, false)
    assert.equal(stale.raw, null)
    assert.equal(stale.value, null)
    assert.equal(node.readValue, null)
    assert.equal(node.lastReadAt, null)
    assert.equal(node.lastReadError, null)
    assert.deepEqual(events, [])
    const fresh = await controller.executeRead(node)
    assert.equal(fresh.ok, true)
    assert.equal(fresh.value, 26)
    assert.equal(node.readValue, 26)
    assert.deepEqual(events, ['debounced', 'dcw.read'])
  }
})

test('旧标定切换后又恢复仍丢弃在飞响应，失败的配置变更不干扰正常读', async (t) => {
  const { node, controller, events } = fixture()
  node.driver = 'mock'
  node.driverConfig = { key: 'scale-atomic' }
  mockState.__dcwMockPlc!.set('scale-atomic', 19)
  t.after(() => {
    mockState.__dcwMockPlc!.delete('scale-atomic')
  })
  const pending = controller.executeRead(node)
  controller.patch(node.id, { transform: { kind: 'linear', scale: 4 } })
  controller.patch(node.id, { transform: { kind: 'none' } })
  events.length = 0
  assert.equal((await pending).ok, false)
  assert.equal(node.readValue, null)
  assert.deepEqual(events, [])
  const current = controller.executeRead(node)
  assert.throws(() => controller.patch(node.id, { driverConfig: { key: 'bad' }, stepLimit: -1 }), { status: 400 })
  assert.equal((await current).value, 19)
  assert.equal(node.readValue, 19)
  assert.deepEqual(events, ['debounced', 'dcw.read'])
})

function writeFixture() {
  const { node, controller, events } = fixture()
  node.lineId = 'line-test'
  node.driver = 'mock'
  node.driverConfig = { key: 'first' }
  node.holdIntervalMs = 1
  node.readIntervalMs = 0
  const rt = new DcwNodeRuntime(node, {
    running: () => true,
    defaults: () => ({ holdIntervalMs: 0, readIntervalMs: 0 }),
    lineActive: () => true,
    executeWrite: controller.executeWrite.bind(controller),
    executeRead: controller.executeRead.bind(controller),
  })
  controller.runtimes.set(node.id, rt)
  return { node, controller, events, rt }
}

for (const change of ['address', 'aba', 'unbind', 'replace', 'delete']) {
  test(`在途写入期间变更目标 ${change}，旧回执不恢复保写、不广播为新设备的结果`, async (t) => {
    const { node, controller, events, rt } = writeFixture()
    node.value = 25
    node.deviceIds = ['dev']
    node.deviceBindingId = 'dev'
    const writes: string[] = []
    const history = t.mock.method(getDcwRecipeRepo(), 'appendHistory', () => {})
    t.mock.method(mockDcwDriver, 'write', async (input: DcwWriteInput) => {
      writes.push(String(input.driverConfig.key))
      return { ok: true, raw: input.eng, readback: input.eng, message: 'ok', ack: 'readback-verified' as const }
    })
    const pending = rt.write(42)
    assert.deepEqual(writes, ['first'])
    if (change === 'address' || change === 'aba') {
      controller.patch(node.id, { driverConfig: { key: 'second' } })
      if (change === 'aba') controller.patch(node.id, { driverConfig: { key: 'first' } })
    }
    if (change === 'unbind') controller.unbindDeviceNode(node.id, 'dev')
    if (change === 'replace') controller.repo.byId = () => new DcwNode({ ...node })
    if (change === 'delete') controller.repo.byId = () => undefined
    events.length = 0
    const stale = await pending
    assert.equal(stale.ok, false)
    assert.equal(stale.ack, 'unverified')
    assert.equal(stale.readback, null)
    assert.equal(history.mock.calls[0]!.arguments[0]!.ok, false)
    assert.equal(node.holdBlocked, true)
    assert.deepEqual(events, [])
    if (change === 'delete' || change === 'replace') return
    assert.equal(node.value, null)
    assert.notEqual(node.state, 'writing')
    rt.tick(Date.now())
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(writes, ['first'])
    assert.equal((await rt.write(17)).ok, true)
    assert.equal(node.holdBlocked, false)
    assert.equal(node.value, 17)
    assert.equal(writes[1], node.driverConfig.key)
  })
}

test('已排队的保写心跳换址后不发出，新的设定必须重新下发', async (t) => {
  const { node, controller, rt } = writeFixture()
  node.value = 42
  const driver = t.mock.method(mockDcwDriver, 'write')
  rt.tick(Date.now())
  controller.patch(node.id, { driverConfig: { key: 'second' } })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(driver.mock.callCount(), 0)
  assert.equal(node.value, null)
  assert.equal(node.holdBlocked, true)
})

for (const change of ['rebind', 'failed-write']) {
  test(`旧 DAQ 跟随在 ${change} 后才返回，不得为后来操作解除保写锁`, async (t) => {
    const { node, controller, rt } = writeFixture()
    const { getTsdb } = await import('../server/services/workshop/daq/storage')
    node.holdObserve = { daqId: 'daq-atomic', timeoutMs: 2500 }
    t.mock.method(getDcwRecipeRepo(), 'appendHistory', () => {})
    t.mock.method(mockDcwDriver, 'write', async (input: DcwWriteInput) => ({
      ok: input.eng === 42, raw: input.eng, readback: null, message: 'sent', ack: input.eng === 42 ? 'transport-ack' as const : 'unverified' as const,
    }))
    const observed = Promise.withResolvers<boolean>()
    const query = t.mock.method(getTsdb(), 'query', async () => {
      await observed.promise
      return [{ at: Date.now(), value: 42 }]
    })
    t.mock.timers.enable({ apis: ['setTimeout'] })
    assert.equal((await rt.write(42)).ok, true)
    t.mock.timers.tick(250)
    assert.equal(query.mock.callCount(), 1)
    if (change === 'rebind') controller.patch(node.id, { driverConfig: { key: 'second' } })
    else assert.equal((await rt.write(33)).ok, false)
    observed.resolve(true)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(node.holdBlocked, true)
    assert.equal(DcwNode.fromRow(node.toRow()).holdBlocked, true)
  })
}

test('配方首次挂线只在校验完成后清空旧设定和读数', async (t) => {
  const { getDcwNodeRepo } = await import('../server/services/workshop/dcw/dcw-node.repo')
  const { getDcwProductRepo } = await import('../server/services/workshop/dcw/dcw-product.repo')
  const { node } = fixture()
  node.value = 24
  getDcwNodeRepo().insert(node)
  const product = getDcwProductRepo().create({ name: 'Atomic', lineId: 'line-atomic' })
  const repo = getDcwRecipeRepo()
  t.after(() => {
    getDcwNodeRepo().remove(node.id)
    getDcwProductRepo().remove(product.id)
  })
  const input = { name: 'Recipe', productId: product.id, params: [{ nodeId: node.id, value: 15 }] }
  assert.throws(() => repo.create({ ...input, params: [...input.params, { nodeId: 'missing', value: 15 }] }))
  assert.equal(node.lineId, '')
  assert.equal(node.value, 24)
  const recipe = repo.create(input)
  t.after(() => {
    repo.remove(recipe.id)
  })
  assert.equal(node.lineId, product.lineId)
  assert.equal(node.value, null)
  assert.equal(node.readValue, null)
  assert.equal(node.holdBlocked, true)
})
