import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { test } from 'node:test'

const home = mkdtempSync(join(tmpdir(), 'aw-settling-'))
process.env.AW_MODE = 'home'
process.env.AW_HOME = home
process.env.AGENTWORKSHOP_TEST = '1'
delete process.env.AW_LINE_SETTLING_FILE
delete process.env.AW_LINE_SETTLING_POLICIES
const gate = await import('../server/services/workshop/dcw/settling-gate')
const { getSamplingLineRun, setActiveLineRun } = await import('../server/services/workshop/dcw/line-run')
const cfg = { minIntervalSec: 300, windowSec: 120, signals: [{ nodeId: 'speed', maxRange: 0.5 }] }
const set = (v: unknown) => {
  process.env.AW_LINE_SETTLING_POLICIES = JSON.stringify(v)
}

test('unconfigured lines use existing cadence and allocate no markers', async () => {
  const release = gate.beginSettlingDispatch('old')
  gate.recordSettlingAction('old', undefined, true)
  assert.equal(gate.settlingBusy('old'), false)
  assert.equal((await gate.checkSettlingGate('old', 'unknown')).ok, true)
  release()
  assert.ok(!existsSync(join(home, 'data/settling')))
})

test('bad policy or missing file blocks Agent instead of becoming unconfigured', async () => {
  for (const p of [null, {}, { ...cfg, unexpected: true }, { ...cfg, minIntervalSec: 0 },
    { ...cfg, windowSec: 901 }, { ...cfg, signals: [{ nodeId: 'speed', maxRange: 1, allowedValues: [] }] }, { ...cfg, signals: [{ nodeId: 'speed', min: 0 }] },
    { ...cfg, signals: [{ nodeId: 'speed', maxRange: -1 }] },
    { ...cfg, signals: [...cfg.signals, ...cfg.signals] }]) {
    set({ strict: p })
    assert.equal(gate.settlingEnabled('strict'), true)
    assert.equal(gate.checkSettlingInterval('strict').ok, false)
    assert.equal(gate.checkSettlingInterval('other').ok, true)
    assert.equal((await gate.checkSettlingGate('strict', 'recipe')).ok, false)
  }
  delete process.env.AW_LINE_SETTLING_POLICIES
  const path = join(home, 'policy.json')
  process.env.AW_LINE_SETTLING_FILE = path
  assert.equal(gate.checkSettlingInterval('strict').ok, false)
  writeFileSync(path, '{')
  assert.equal(gate.checkSettlingInterval('strict').ok, false)
  writeFileSync(path, JSON.stringify({ strict: cfg }))
  assert.equal(gate.checkSettlingInterval('strict').ok, true)
  set({ strict: cfg })
  assert.equal(gate.checkSettlingInterval('strict').ok, false)
  delete process.env.AW_LINE_SETTLING_FILE
})

test('逐信号缺采上限只可收紧，且须与工艺约束共用', () => {
  const speed = { nodeId: 'speed', maxRange: 0.5 }
  for (const maxGapMs of [500, 1500, 3000]) {
    set({ fast: { ...cfg, signals: [{ ...speed, maxGapMs }] } })
    assert.equal(gate.checkSettlingInterval('fast').ok, true)
  }
  for (const maxGapMs of [null, -1, 499, 500.1, '1000', 3001]) {
    set({ fast: { ...cfg, signals: [{ ...speed, maxGapMs }] } })
    assert.equal(gate.checkSettlingInterval('fast').ok, false)
  }
  set({ fast: { ...cfg, signals: [speed, { nodeId: 'other', maxGapMs: 1500 }] } })
  assert.equal(gate.checkSettlingInterval('fast').ok, false)
})

test('concurrent and cross-recipe dispatch, restart marker, timeout and clock rollback', async (t) => {
  const now = Date.now()
  t.mock.timers.enable({ apis: ['Date'], now })
  set({ a: cfg, b: cfg })
  const release = gate.beginSettlingDispatch('a')
  assert.throws(() => gate.beginSettlingDispatch('a'), /同产线/)
  const other = gate.beginSettlingDispatch('b')
  other()
  assert.equal(gate.checkSettlingInterval('b').ok, true)
  gate.recordSettlingAction('a', undefined, true)
  release()
  const folder = join(home, 'data', 'settling')
  const path = readdirSync(folder).map(n => join(folder, n)).find(p => JSON.parse(readFileSync(p, 'utf8')).lineId === 'a')!
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { lineId: 'a', last: now, inFlight: false })
  t.mock.timers.setTime(now + 299999)
  assert.match(gate.checkSettlingInterval('a').reason, /1s/)
  assert.equal(gate.checkSettlingInterval('b').ok, true)
  t.mock.timers.setTime(now + 300000)
  assert.equal(gate.checkSettlingInterval('a').ok, true)
  assert.equal((await gate.checkSettlingGate('a', 'missing')).ok, false)
  t.mock.timers.setTime(now - 100)
  assert.equal(gate.checkSettlingInterval('a').ok, false)
  t.mock.timers.setTime(now + 600000)
  writeFileSync(path, JSON.stringify({ lineId: 'a', last: now, inFlight: true }))
  assert.equal(gate.checkSettlingInterval('a').ok, false)
  writeFileSync(path, 'bad')
  assert.equal(gate.checkSettlingInterval('a').ok, false)
  gate.recordSettlingAction('a', undefined, false)
  t.mock.timers.setTime(now + 1000000)
  assert.equal(gate.checkSettlingInterval('a').ok, false)
  const done = gate.beginSettlingDispatch('a')
  gate.recordSettlingAction('a', undefined, true, 'single')
  done()
  t.mock.timers.setTime(now + 1400000)
  assert.equal(gate.checkSettlingInterval('a').ok, false)
  gate.recordSettlingAction('a', 'th-prior', true)
  const single = gate.beginSettlingDispatch('a')
  gate.recordSettlingAction('a', undefined, true, 'single')
  single()
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).trialId, 'th-prior')
  gate.recordSettlingAction('a', undefined, true)
  assert.match(gate.checkSettlingInterval('a').reason, /300s/)
})

test('start a fresh observation even when earlier action was long ago', async () => {
  set({ fresh: cfg })
  setActiveLineRun({ lineId: 'fresh', recipeId: 'R', recipeName: 'R', runId: 'new', startedAt: new Date().toISOString(), productId: 'P', productName: 'P', taggedSamples: 0 })
  assert.ok(getSamplingLineRun('fresh'))
  assert.match(await gate.describeSettlingGate('fresh', 'R'), /等待/)
  assert.equal((await gate.checkSettlingGate('fresh', 'different')).ok, false)
})
