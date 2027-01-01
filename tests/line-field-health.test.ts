import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, test } from 'node:test'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-line-field-'))
delete process.env.AW_BENCH_MODE
delete process.env.AW_LINE_FIELD_PVS
delete process.env.AW_LINE_FIELD_PVS_FILE

const guard = await import('../server/services/workshop/dcw/recipe-write-guard')
const { getDcwLineRepo } = await import('../server/services/workshop/dcw/dcw-line.repo')
const { setActiveLineRun, clearActiveLineRun } = await import('../server/services/workshop/dcw/line-run')
const { DaqControllerCrud } = await import('../server/services/workshop/daq/daq-controller/crud')
const { DaqNode } = await import('../server/services/workshop/daq/daq-node')
const { getDaqNodeRepo } = await import('../server/services/workshop/daq/daq-node.repo')
const { bindDaqHost } = await import('../server/services/workshop/daq/host-bindings')
const { getAgentNodeBindingRepo } = await import('../server/services/workshop/agents/node-bindings.repo')
const { toolLineContext } = await import('../server/services/workshop/agents/industrial/ops-tools')

const lineId = getDcwLineRepo().create({ name: '受监测产线' }).id
const other = getDcwLineRepo().create({ name: '独立产线' }).id
const pv = new DaqNode({ id: 'dn-pv', name: '状态字', templateRef: 'daq-temp-tc', lineId })
const diagnostic = new DaqNode({ id: 'dn-status', name: '温度', templateRef: 'daq-temp-tc', lineId })
getDaqNodeRepo().insert(pv)
getDaqNodeRepo().insert(diagnostic)
const mapping = JSON.stringify({ [lineId]: [pv.id] })
const valid = () => ({ ts: Date.now(), state: 3, tripCode: 0, link: { state: 'ok' }, fieldBits: { flags: [{ name: 'comm_ok', on: true }] } })
const batch = { lineId, runId: 'rr-line-field', recipeId: 'r', recipeName: '配方', productId: 'p', productName: '产品', startedAt: new Date().toISOString(), taggedSamples: 0 }

afterEach(() => {
  guard.__resetLiveStateForTests()
  delete process.env.AW_LINE_FIELD_PVS
  delete process.env.AW_LINE_FIELD_PVS_FILE
  clearActiveLineRun(lineId)
})

test('写入拒绝缺失、空值和字符串跳车码，不把场侧断链当成正常 PLC 连接', async () => {
  for (const snapshot of [
    { ...valid(), tripCode: undefined }, { ...valid(), tripCode: null }, { ...valid(), tripCode: '0' },
    { ...valid(), fieldBits: { flags: [{ name: 'comm_ok', on: false }] } },
  ]) {
    guard.__setLiveStateFetcherForTests(async () => ({ snapshot: snapshot as ReturnType<typeof valid> }))
    assert.equal((await guard.checkLiveGate(lineId)).ok, false, JSON.stringify(snapshot))
  }
})

test('PLC 链路正常但场侧通信失效或缺少跳车码时，数控写入口不调用驱动', async (t) => {
  const { DcwNode } = await import('../server/services/workshop/dcw/dcw-node')
  const { getDcwNodeRepo } = await import('../server/services/workshop/dcw/dcw-node.repo')
  const { getDcwController } = await import('../server/services/workshop/dcw/dcw-controller')
  const { mockDcwDriver } = await import('../server/services/workshop/dcw/drivers/mock')
  const node = new DcwNode({
    id: 'dw-field', templateRef: 'dcw-temp-sp', driver: 'mock', driverConfig: { key: 'field-sp' },
    lineId, min: 0, max: 100, readIntervalMs: 0, holdIntervalMs: null,
  })
  getDcwNodeRepo().insert(node)
  setActiveLineRun({ ...batch })
  process.env.AW_LINE_FIELD_PVS = mapping
  const write = t.mock.method(mockDcwDriver, 'write', mockDcwDriver.write)
  for (const snapshot of [
    { ...valid(), tripCode: undefined },
    { ...valid(), fieldBits: { flags: [{ name: 'comm_ok', on: false }] } },
  ]) {
    guard.__setLiveStateFetcherForTests(async () => ({ snapshot }))
    await assert.rejects(getDcwController().write(node.id, 50, batch.runId, { source: 'recipe', actor: 'system' }), /comm_ok|tripCode/)
    assert.equal(write.mock.callCount(), 0)
  }
})

test('按线监测，要求唯一布尔 comm_ok；未监测且无位图的传统接入保留写门及工况未知', async () => {
  process.env.AW_LINE_FIELD_PVS = mapping
  for (const fieldBits of [undefined, null, {}, { flags: [] }, { flags: [{ name: 'other', on: true }] },
    { flags: [{ name: 'comm_ok', on: 1 }] }, { flags: [{ name: 'comm_ok', on: 'true' }] },
    { flags: [...valid().fieldBits.flags, ...valid().fieldBits.flags] }]) {
    guard.__setLiveStateFetcherForTests(async () => ({ snapshot: { ...valid(), fieldBits: fieldBits as ReturnType<typeof valid>['fieldBits'] } }))
    assert.equal((await guard.checkLiveGate(lineId)).ok, false, JSON.stringify(fieldBits))
  }
  guard.__setLiveStateFetcherForTests(async () => ({ snapshot: { ...valid(), fieldBits: undefined } }))
  assert.equal((await guard.checkLiveGate(other)).ok, true)
  assert.equal((await guard.readLineFieldHealth(other)).status, 'unknown')
  let on = true
  guard.__setLiveStateFetcherForTests(async () => ({ snapshot: { ...valid(), fieldBits: { flags: [{ name: 'comm_ok', on }] } } }))
  assert.equal((await guard.checkLiveGate(lineId)).ok, true)
  on = false
  assert.equal((await guard.checkLiveGate(lineId)).ok, false, '下发不能复用上轮健康缓存')
})

test('绝对路径配置支持运行时更新，缺失、非法、双源或跨线绑定均拒绝写入', async () => {
  guard.__setLiveStateFetcherForTests(async () => ({ snapshot: valid() }))
  process.env.AW_LINE_FIELD_PVS_FILE = 'relative.json'
  assert.equal((await guard.checkLiveGate(lineId)).ok, false)
  const file = process.env.AW_LINE_FIELD_PVS_FILE = join(process.env.AW_HOME!, 'field.json')
  assert.equal((await guard.checkLiveGate(lineId)).ok, false)
  for (const text of ['{', '[]', JSON.stringify({ [lineId]: [] }), JSON.stringify({ [lineId]: [pv.id, pv.id] }), JSON.stringify({ [lineId]: ['dn-unknown'] })]) {
    writeFileSync(file, text)
    assert.equal((await guard.checkLiveGate(lineId)).ok, false, text)
  }
  writeFileSync(file, JSON.stringify({ [other]: [pv.id] }))
  assert.equal((await guard.checkLiveGate(other)).ok, false)
  writeFileSync(file, '\uFEFF' + mapping)
  assert.equal((await guard.checkLiveGate(lineId)).ok, true)
  guard.__setLiveStateFetcherForTests(async () => {
    writeFileSync(file, '{}')
    return { snapshot: valid() }
  })
  assert.equal((await guard.checkLiveGate(lineId)).ok, false, '快照返回前撤销配置')
  process.env.AW_LINE_FIELD_PVS = mapping
  assert.equal((await guard.checkLiveGate(lineId)).ok, false)
})

class Gateway extends DaqControllerCrud {
  constructor() {
    super()
    this.syncRuntimes()
  }

  protected override scheduleTsdbFlush() {}
  get rows() { return this.tsdbBuffer }
  get dropped() { return this.lateDropped }
  consume(nodeId: string, value: number, at: string) {
    return this.onSampleFromQueue({ nodeId, templateRef: pv.templateRef, state: 'ok', value, at })
  }
}

test('受监测 PV 冻结失效不续时、不入库，诊断字仍可读，恢复须有新样本；升温可观测但不可调参', async () => {
  bindDaqHost(null)
  process.env.AW_LINE_FIELD_PVS = mapping
  const g = new Gateway()
  let time = Date.now() - 500
  const next = () => new Date(++time).toISOString()
  guard.__setLiveStateFetcherForTests(async () => ({ snapshot: { ...valid(), state: 2 } }))
  assert.equal((await guard.checkLiveGate(lineId)).ok, false)
  const lastAt = next()
  await g.consume(pv.id, 51, lastAt)
  assert.equal(pv.quality, 'good')
  assert.equal(g.rows.length, 1)
  for (const snapshot of [
    { ...valid(), fieldBits: { flags: [{ name: 'comm_ok', on: false }] } },
    { ...valid(), tripCode: 6 }, { ...valid(), state: 4 }, { ...valid(), tripCode: undefined },
    { ...valid(), link: { state: 'offline' } }, { ...valid(), ts: Date.now() - 9000 },
  ]) {
    guard.__setLiveStateFetcherForTests(async () => ({ snapshot }))
    await g.consume(pv.id, 52, next())
    assert.equal(pv.quality, 'bad')
    assert.equal(pv.state, 'offline')
    assert.equal(pv.value, 51)
    assert.equal(pv.lastAt, lastAt)
    assert.ok(pv.lastError && pv.staleSince)
    assert.equal(g.rows.length, 1)
  }
  await g.consume(diagnostic.id, 6, next())
  assert.equal(diagnostic.quality, 'good')
  assert.equal(diagnostic.value, 6)
  guard.__setLiveStateFetcherForTests(async () => ({ snapshot: valid() }))
  assert.equal((await guard.readLineFieldHealth(lineId)).status, 'healthy')
  assert.equal(pv.quality, 'bad')
  await g.consume(pv.id, 54, next())
  assert.equal(pv.quality, 'good')
  assert.equal(pv.value, 54)
  assert.equal(pv.lastError, null)
  assert.equal(g.rows.length, 3)
})

test('同线采样仅合并在途检查，换批后的旧样本不得落入新批次', async () => {
  bindDaqHost(null)
  process.env.AW_LINE_FIELD_PVS = mapping
  setActiveLineRun({ ...batch })
  const g = new Gateway()
  const reply = Promise.withResolvers<undefined>()
  let calls = 0
  let on = true
  guard.__setLiveStateFetcherForTests(async () => {
    calls++
    await reply.promise
    return { snapshot: { ...valid(), fieldBits: { flags: [{ name: 'comm_ok', on }] } } }
  })
  let time = Date.now() - 500
  const sample = () => g.consume(pv.id, 42, new Date(++time).toISOString())
  const pending = [sample(), sample()]
  assert.equal(calls, 1)
  setActiveLineRun({ ...batch, runId: 'rr-line-next' })
  reply.resolve(undefined)
  await Promise.all(pending)
  assert.equal(g.dropped, 2)
  assert.equal(g.rows.length, 0)
  await sample()
  assert.equal(g.rows[0]?.runId, 'rr-line-next')
  on = false
  await sample()
  assert.equal(calls, 3)
  assert.equal(g.rows.length, 1)
  assert.equal(pv.quality, 'bad')
})

test('line_context 不由批次推断设备，通信失效与跳车码同时可见', async () => {
  const agent = 'ag-field'
  getAgentNodeBindingRepo().bind(agent, lineId, 'line-recipe', 'manual')
  const idle = (await toolLineContext(agent)).text
  assert.match(idle, /无活动批次/)
  assert.match(idle, /工况.*未知/)
  assert.doesNotMatch(idle, /待机\/停线/)
  process.env.AW_LINE_FIELD_PVS = mapping
  guard.__setLiveStateFetcherForTests(async () => ({ snapshot: valid() }))
  const running = (await toolLineContext(agent)).text
  assert.match(running, /无活动批次/)
  assert.match(running, /工况.*运行中/)
  setActiveLineRun(batch)
  guard.__setLiveStateFetcherForTests(async () => ({ snapshot: { ...valid(), state: 4, tripCode: 6, fieldBits: { flags: [{ name: 'comm_ok', on: false }] } } }))
  const fault = (await toolLineContext(agent)).text
  assert.match(fault, /活动批次 rr-line-/)
  assert.match(fault, /场侧通信.*comm_ok/)
  assert.match(fault, /跳车/)
  assert.match(fault, /tripCode=6/)
  assert.doesNotMatch(fault, /状态:运行中|当前无活动批次/)
})
