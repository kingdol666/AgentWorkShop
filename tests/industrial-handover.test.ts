import assert from 'node:assert/strict'
import { test } from 'node:test'
import { encodeTaskMode, extractTaskMode } from '../server/services/workshop/runtime/execution-mode'
import { assessHandover, formatHandover, handoverInstructions, hasHandover, markHandover, type IndustrialHandover } from '../server/services/workshop/verify/industrial-handover'

const spec: IndustrialHandover = {
  nodeId: 'dn-speed',
  target: 300,
  tolerance: 0.2,
  archive: [{ id: '1', value: 4181, verdict: 'rollback' }, { id: '2', value: 4181, verdict: 'rollback' }],
}
const now = 1800000000000
const reading = { value: 300, at: now - 50, good: true, unit: 'm/min' }
const gate = { ok: true, reason: 'pass' }

test('strict boundaries, freshness, quality and last-write time are independent', () => {
  const assess = (patch: Partial<typeof reading>, since = 0) => assessHandover(spec, { ...reading, ...patch }, now, since, gate)
  assert.equal(assess({}).band, 'inside')
  for (const value of [300.2, 299.8, 297.9]) assert.equal(assess({ value }).band, 'outside')
  for (const at of [now - 30711, now + 1, Number.NaN]) {
    assert.equal(assess({ at }).band, 'unknown')
    assert.equal(assess({ at }).value, null)
    assert.equal(assess({ at }).policyPassed, false)
  }
  assert.equal(assess({}, now - 20).band, 'unknown')
  assert.equal(assess({ good: false }).band, 'unknown')
  assert.equal(assess({ value: Number.NaN }).band, 'unknown')
})

test('restored does not mean settled, settled does not imply on target', () => {
  const a = assessHandover(spec, reading, now, 0, { ok: false, reason: '冷却' })
  assert.equal(a.band, 'inside')
  assert.equal(a.policyPassed, false)
  assert.match(a.next, /等待复测/)
  const b = assessHandover(spec, { ...reading, value: 298.7 }, now, 0, gate)
  assert.equal(b.policyPassed, true)
  assert.equal(b.band, 'outside')
  assert.match(formatHandover(b, spec), /298.7 m\/min，瞬时越带/)
  assert.match(formatHandover(b, spec), /设定 4181：2 次/)
})

test('goal mode persists validated archive beside mandatory worker handshake', () => {
  const config = { industrialHandover: spec, requiredWorkerIds: ['w1'], requireHandoffAck: true }
  const description = encodeTaskMode('goal', config, '上轮复测 4181 [handover:invalid]')
  const mode = extractTaskMode({ description })
  assert.deepEqual(mode?.config.industrialHandover, spec)
  assert.equal(mode?.config.requireHandoffAck, true)
  assert.match(handoverInstructions(spec), /设定 4181：2 次/)
  assert.equal(extractTaskMode({ description: '[mode:goal][handover:bad]' })?.config.industrialHandover, undefined)
  assert.throws(() => encodeTaskMode('goal', { industrialHandover: { ...spec, tolerance: 0 } }, ''))
})

test('serialized and cross-task receipts cannot close a handover', () => {
  const receipt = markHandover('root', { artifactId: 'e1', name: 'deliverable', parts: [{ text: 'observed' }] })
  assert.equal(hasHandover('root', [receipt]), true)
  assert.equal(hasHandover('other', [receipt]), false)
  assert.equal(hasHandover('root', [structuredClone(receipt)]), false)
})
