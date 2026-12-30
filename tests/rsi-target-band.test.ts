import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { registeredBand, windowCovered } from '../server/services/workshop/agents/industrial/trial-objective'

test('trial objectives cannot be silently changed after dispatch', () => {
  const initial = { targetNodeId: 'speed', direction: 'band' as const, lower: 299.7, upper: 300.3 }
  const band = { targetValue: 300, tolerance: 0.3, direction: 'band' as const, metric: 'speed', op: 'eq' as const }
  assert.equal(registeredBand(initial, band, 'speed')?.targetValue, 300)
  assert.equal(registeredBand(initial, undefined, 'speed')?.targetValue, 300)
  assert.throws(() => registeredBand(initial, band, 'tension'))
  assert.throws(() => registeredBand(initial, { ...band, tolerance: 2 }, 'speed'))
  assert.throws(() => registeredBand(initial, { ...band, targetValue: 298.8 }, 'speed'))
  assert.throws(() => registeredBand({ ...initial, direction: 'decrease' }, band, 'speed'))
  assert.throws(() => registeredBand({ ...initial, lower: 301 }, band, 'speed'))
})

test('reject stale, clustered, duplicate or gapped stats in a 300-second window', () => {
  const full = Array.from({ length: 300 }, (_, i) => i * 1000)
  assert.equal(windowCovered(full, 0, 300_000), true)
  assert.equal(windowCovered(full.slice(0, 8), 0, 300_000), false)
  assert.equal(windowCovered(full.slice(0, -6), 0, 300_000), false)
  assert.equal(windowCovered(full.slice(5), 0, 300_000), false)
  assert.equal(windowCovered(full.filter(x => x < 60_000 || x > 64_000), 0, 300_000), false)
  assert.equal(windowCovered(full.map(() => 500), 0, 300_000), false)
  assert.equal(windowCovered(full.filter((_, i) => i % 5), 0, 300_000), true)
})

test('agent declaration exposes the same trial and verdict inputs as the MCP bridge', () => {
  const read = (suffix: string) => JSON.parse(readFileSync(new URL(`../.AgentWorkShop/prompts/host-tools${suffix}.json`, import.meta.url), 'utf8'))
  const base = read('')
  const en = read('.en')
  for (const name of ['recipe_trial', 'recipe_apply', 'dcw_judge']) {
    const props = base.find((t: { name: string }) => t.name === name).parameters.properties
    for (const key of name === 'dcw_judge' ? ['target_value', 'target_tolerance'] : ['expected', 'proposal_id']) {
      assert.ok(props[key].type)
      assert.ok(en[name].parameters.properties[key].description)
    }
    if (name !== 'dcw_judge') assert.deepEqual(props.expected.properties.direction.enum, ['increase', 'decrease', 'band'])
  }
})
