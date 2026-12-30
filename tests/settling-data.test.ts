import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, test } from 'node:test'
import type { DaqSampleRow } from '../server/services/workshop/daq/storage/tsdb-port'
import type { SettlingSignal } from '../server/services/workshop/dcw/settling-data'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-settling-data-'))
delete process.env.AW_BENCH_MODE
delete process.env.DAQ_TSDB_URL

const { DaqNode } = await import('../server/services/workshop/daq/daq-node')
const { getDaqNodeRepo } = await import('../server/services/workshop/daq/daq-node.repo')
const { getTsdb, waitForTsdb } = await import('../server/services/workshop/daq/storage')
const { setActiveLineRun, clearActiveLineRun } = await import('../server/services/workshop/dcw/line-run')
const { checkSettlingData, liveSignalsOk } = await import('../server/services/workshop/dcw/settling-data')
await waitForTsdb()
const tsdb = getTsdb()
const lineId = 'line-a'
const tags = { lineId, recipeId: 'rc-a', productId: 'pd-a', runId: 'run-a' }
let now = Date.now()
beforeEach((t) => {
  now += 60_000
  t.mock.method(Date, 'now', () => now)
  setActiveLineRun(activeRun())
})

function activeRun() {
  return { ...tags, taggedSamples: 0, recipeName: 'recipe', productName: 'product', startedAt: new Date(now - 60_000).toISOString() }
}
function node(id: string, value = 120) {
  const daq = new DaqNode({ id, lineId, templateRef: 'test', enabled: true, max: 500 })
  for (let i = 0; i < 3; i++) daq.applyReading(value, new Date(now - (2 - i) * 500).toISOString())
  getDaqNodeRepo().insert(daq)
  return daq
}
function series(nodeId: string, value = 120): DaqSampleRow[] {
  return Array.from({ length: 60 }, (_, i) => ({
    ...tags, nodeId, tsMs: now - 30_000 + (i + 1) * 500, value, quality: 'good', state: 'ok',
  }))
}
function check(signals: SettlingSignal[], since = now - 30_000) {
  return checkSettlingData(lineId, tags.recipeId, 30, signals, since)
}

test('稳态证据使用同一生产批次的逐点数据，允许量程预警但不豁免可信度或过程限值', async () => {
  node('yield', 99).state = 'warn'
  node('alarm-word', 0)
  const yieldPoints = series('yield', 99).map(p => ({ ...p, state: 'warn' }))
  await tsdb.writeSamples([...yieldPoints, ...series('alarm-word', 0)])
  const signals = [{ nodeId: 'yield', min: 97 }, { nodeId: 'alarm-word', min: 0, max: 0 }]
  assert.equal((await check(signals)).ok, true)
  assert.equal((await check([{ nodeId: 'yield', max: 98 }])).ok, false)
  assert.equal((await check(signals, now - 29_999)).ok, false)
  assert.equal((await check(signals, Number.NaN)).ok, false)
  setActiveLineRun({ ...activeRun(), startedAt: new Date(now - 29_999).toISOString() })
  assert.equal((await check(signals)).ok, false)
  setActiveLineRun({ ...activeRun(), starting: true })
  assert.equal((await check(signals)).ok, false)
  clearActiveLineRun(lineId)
  assert.equal((await check(signals)).ok, false)
})

test('窗口不借用其他线、产品、配方、批次或未打标样本', async () => {
  for (const key of ['lineId', 'productId', 'recipeId', 'runId'] as const) {
    const n = node('missing-' + key)
    const points = series(n.id)
    await tsdb.writeSamples(points.map((p, i) => ({ ...p, [key]: i % 2 ? 'different' : null })))
    assert.equal((await check([{ nodeId: n.id, maxRange: 1 }])).ok, false)
  }
  const n = node('rebound')
  await tsdb.writeSamples(series(n.id))
  n.lineId = 'line-b'
  assert.equal((await check([{ nodeId: n.id, min: 110 }])).ok, false)
  n.lineId = lineId
  n.enabled = false
  assert.equal((await check([{ nodeId: n.id, min: 110 }])).ok, false)
  assert.equal((await check([{ nodeId: 'missing', maxRange: 1 }])).ok, false)
})

test('秒均值会掩盖换卷峰谷，逐点绝对限值与极差均应拒绝', async () => {
  const { id } = node('tension')
  const points = series(id)
  points[20]!.value = 14.2
  points[21]!.value = 225.8
  await tsdb.writeSamples(points)
  const result = await check([{ nodeId: id, min: 115, max: 125 }])
  assert.equal(result.ok, false)
  assert.doesNotMatch(result.reason, /14\.2|225\.8/)
  assert.equal((await check([{ nodeId: id, maxRange: 200 }])).ok, false)
})

test('前后半窗按时间切分，均值变化等于上限时通过', async () => {
  const { id } = node('drift')
  const points = series(id).map((p, i) => ({ ...p, value: i < 30 ? 120 : 122 }))
  await tsdb.writeSamples(points.filter((_, i) => i < 30 || i % 2 === 1))
  assert.equal((await check([{ nodeId: id, maxDrift: 2, maxRange: 2 }])).ok, true)
  assert.equal((await check([{ nodeId: id, maxDrift: 1.9 }])).ok, false)
})

test('恒定小数值不因两半窗采样密度不同出现虚假漂移', async () => {
  const { id } = node('constant', 299.9)
  await tsdb.writeSamples(series(id, 299.9).filter((_, i) => i < 30 || i % 2 === 1))
  assert.equal((await check([{ nodeId: id, maxDrift: 0 }])).ok, true)
})

test('小数极差与半窗漂移允许边界舍入误差，实际超限仍拒绝', async () => {
  const { id } = node('film', 25.1)
  const points = series(id).map((p, i) => ({ ...p, value: i < 30 ? 24.9 : 25.1 }))
  await tsdb.writeSamples(points)
  assert.equal((await check([{ nodeId: id, maxRange: 0.2, maxDrift: 0.2 }])).ok, true)
  assert.equal((await check([{ nodeId: id, maxRange: 0.1999999 }])).ok, false)
  assert.equal((await check([{ nodeId: id, maxDrift: 0.1999999 }])).ok, false)
})

test('PLC 状态字只允许枚举实值，窗口中单次换卷位或实时异常均拒绝', async () => {
  const good = node('word', 80)
  const signals = [{ nodeId: good.id, allowedValues: [64, 80] }]
  await tsdb.writeSamples(series(good.id, 64).map((p, i) => i % 2 ? { ...p, value: 80 } : p))
  assert.equal((await check(signals)).ok, true)
  for (const invalid of [72, 88, 80.0000000001]) {
    good.applyReading(invalid, new Date(now).toISOString())
    assert.equal(liveSignalsOk(lineId, signals), false)
    assert.equal((await check(signals)).ok, false)
    const { id } = node('word-' + invalid, 64)
    const points = series(id, 64)
    points[15]!.value = invalid
    await tsdb.writeSamples(points)
    assert.equal((await check([{ nodeId: id, allowedValues: [64, 80] }])).ok, false)
  }
})

test('多信号有效期按最老末点计算，查询期间实时质量变差不放行', async (t) => {
  const first = node('first')
  const second = node('second')
  const signals = [first, second].map(n => ({ nodeId: n.id, min: 115, max: 125 }))
  await tsdb.writeSamples([...series(first.id).slice(0, -3), ...series(second.id)])
  assert.equal((await check(signals)).freshUntilMs, now + 1500)
  const query = tsdb.queryTagged.bind(tsdb)
  t.mock.method(tsdb, 'queryTagged', async (q) => {
    second.quality = 'uncertain'
    return query(q)
  })
  assert.equal((await check(signals)).ok, false)
  assert.equal(liveSignalsOk(lineId, signals), false)
  second.quality = 'good'
  for (const state of ['offline', 'alarm'] as const) {
    second.state = state
    assert.equal(liveSignalsOk(lineId, signals), false)
  }
  second.state = 'warn'
  assert.equal(liveSignalsOk(lineId, signals), true)
  for (const value of [126, 114, null, Number.NaN]) {
    second.value = value
    assert.equal(liveSignalsOk(lineId, signals), false)
  }
  second.value = 120
  for (const at of [null, 'invalid', new Date(now - 3001).toISOString(), new Date(now + 1).toISOString()]) {
    second.lastAt = at
    assert.equal(liveSignalsOk(lineId, signals), false)
  }
})

test('拒绝时序内部缺口、首尾不新鲜、密集局部样本伪造覆盖', async () => {
  const keep = [
    (i: number) => i < 20 || i >= 26,
    (i: number) => i >= 5,
    (i: number) => i < 53,
    (i: number) => i % 6 < 4,
  ]
  for (const [index, predicate] of keep.entries()) {
    const { id } = node('gap-' + index)
    await tsdb.writeSamples(series(id).filter((_, i) => predicate(i)))
    assert.equal((await check([{ nodeId: id, maxRange: 1 }])).ok, false)
  }
})

test('快速点缺采即使秒覆盖达标也拒绝，窗口首尾、实时值和批次回执采用同一时效', async () => {
  const base = node('base-gap')
  await tsdb.writeSamples(series(base.id).slice(0, -2))
  const fast = node('fast-gap')
  await tsdb.writeSamples(series(fast.id))
  const signals = [{ nodeId: base.id, maxRange: 1 }, { nodeId: fast.id, maxRange: 1, maxGapMs: 1500 }]
  assert.equal((await check(signals)).freshUntilMs, now + 1500)
  fast.lastAt = new Date(now - 1500).toISOString()
  assert.equal(liveSignalsOk(lineId, signals), true)
  fast.lastAt = new Date(now - 1501).toISOString()
  assert.equal(liveSignalsOk(lineId, signals), false)
  const keep = [
    (i: number) => i < 20 || i >= 23,
    (i: number) => i >= 3,
    (i: number) => i < 56,
  ]
  for (const [index, predicate] of keep.entries()) {
    const { id } = node('fast-gap-' + index)
    await tsdb.writeSamples(series(id).filter((_, i) => predicate(i)))
    assert.equal((await check([{ nodeId: id, maxRange: 1 }])).ok, true)
    const result = await check([{ nodeId: id, maxRange: 1, maxGapMs: 1500 }])
    assert.equal(result.ok, false)
    assert.match(result.reason, index === 0 ? /2000ms 超过 1500ms/ : /首尾/)
  }
})

test('离散状态白名单和上下限取交集，实时点与历史窗口都不能放行换卷位', async () => {
  const n = node('word-mask', 80)
  const signals = [{ nodeId: n.id, allowedValues: [64, 80], min: 64, max: 80, maxGapMs: 1500 }]
  await tsdb.writeSamples(series(n.id, 80))
  assert.equal((await check(signals)).ok, true)
  assert.equal(liveSignalsOk(lineId, [{ ...signals[0]!, max: 64 }]), false)
  n.applyReading(72, new Date(now).toISOString())
  assert.equal(liveSignalsOk(lineId, signals), false)
  n.applyReading(64, new Date(now).toISOString())
  assert.equal((await check([{ ...signals[0]!, max: 64 }])).ok, false)
})

test('窗口任一点质量异常、离线或告警均不能用于解锁', async () => {
  const bad = [{ quality: 'uncertain' }, { quality: 'stale' }, { quality: 'bad' }, { state: 'offline' }, { state: 'alarm' }]
  for (const [index, change] of bad.entries()) {
    const { id } = node('bad-' + index)
    const points = series(id)
    Object.assign(points[10]!, change)
    await tsdb.writeSamples(points)
    assert.equal((await check([{ nodeId: id, maxRange: 1 }])).ok, false)
  }
})

test('查询报错、超出读取上限、读取中换批或节点解绑时拒绝', async (t) => {
  const n = node('race')
  const signals = [{ nodeId: n.id, maxRange: 1 }]
  await tsdb.writeSamples(series(n.id))
  const query = tsdb.queryTagged.bind(tsdb)
  const stub = t.mock.method(tsdb, 'queryTagged', async () => {
    throw new Error('secret')
  })
  const result = await check(signals)
  assert.equal(result.ok, false)
  assert.doesNotMatch(result.reason, /secret/)
  stub.mock.mockImplementation(async q => new Map([[n.id, Array(q.limit!).fill({})]]))
  assert.match((await check(signals)).reason, /采样量过大/)
  stub.mock.mockImplementation(async (q) => {
    now += 3001
    return query(q)
  })
  assert.match((await check(signals)).reason, /取证超时/)
  now -= 3001
  stub.mock.mockImplementation(async (q) => {
    setActiveLineRun({ ...activeRun(), runId: 'other' })
    return query(q)
  })
  assert.equal((await check(signals)).ok, false)
  setActiveLineRun(activeRun())
  stub.mock.mockImplementation(async (q) => {
    n.lineId = ''
    return query(q)
  })
  assert.equal((await check(signals)).ok, false)
})
