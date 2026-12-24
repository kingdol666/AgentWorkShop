// R39 I-01 TDD: fresh independent readback must take precedence over stale AWS command cache (value).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { currentProcessValue, READBACK_FRESH_MS } from '../server/services/workshop/agents/industrial/readout'

const now = Date.parse('2026-12-24T04:00:00.000Z')

test('fresh readback wins over stale setpoint cache (R38 from=197 vs readValue=199)', () => {
  const r = currentProcessValue({ value: 197, readValue: 199, lastReadAt: new Date(now - 1000).toISOString() }, now)
  assert.equal(r.value, 199)
  assert.equal(r.source, 'readback')
})

test('expired readback falls back to setpoint value', () => {
  const r = currentProcessValue({ value: 197, readValue: 199, lastReadAt: new Date(now - READBACK_FRESH_MS - 1000).toISOString() }, now)
  assert.equal(r.value, 197)
  assert.equal(r.source, 'setpoint')
})

test('missing readback falls back to value; both missing returns null', () => {
  assert.deepEqual(currentProcessValue({ value: 197, readValue: null, lastReadAt: null }, now), { value: 197, source: 'setpoint' })
  assert.deepEqual(currentProcessValue({ value: null, readValue: null, lastReadAt: null }, now), { value: null, source: null })
})
