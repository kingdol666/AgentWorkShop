import assert from 'node:assert/strict'
import test from 'node:test'
import { capabilityRows, editCapability, initialSelection, type CatalogEntry } from '../app/utils/prefab-capabilities'

const skill: CatalogEntry = { kind: 'skill', id: 'native-1', label: 'frontend-design', enabled: true, version: 'a'.repeat(64), origin: 'global-agents' }
const core: CatalogEntry = { kind: 'tool', id: 'submit_task', baseline: true, enabled: true }

test('a new prefab inherits a growing catalog, but old drafts and templates stay allowlists', () => {
  const draft = initialSelection()
  const catalog: CatalogEntry[] = Array.from({ length: 420 }, (_, i) => ({ ...skill, id: String(i) }))
  assert.equal(draft.capabilityMode, 'all')
  assert.ok(capabilityRows(catalog, draft).every(row => row.included))
  const changed = editCapability(draft, capabilityRows(catalog, draft)[401]!, 'exclude')
  assert.deepEqual(changed.excludedCapabilities, [{ kind: 'skill', id: '401' }])
  assert.deepEqual(changed.capabilities, [])
  const reopened = initialSelection(JSON.parse(JSON.stringify(changed)))
  const rows = capabilityRows([...catalog, skill], reopened)
  assert.equal(rows[401]!.included, false)
  assert.equal(rows[420]!.included, true)
  assert.deepEqual(editCapability(reopened, rows[401]!, 'include'), draft)
  assert.deepEqual(capabilityRows([core, skill], initialSelection({ capabilities: [] })).map(r => r.included), [true, false])
})

test('core defaults can be turned off in selected mode and required selections pin only reference metadata', () => {
  const draft = initialSelection({ capabilities: [] })
  const off = editCapability(draft, capabilityRows([core], draft)[0]!, 'exclude')
  assert.deepEqual(off.excludedCapabilities, [{ kind: 'tool', id: 'submit_task' }])
  const selected = editCapability(off, capabilityRows([skill], off)[0]!, 'include')
  const pinned = editCapability(selected, capabilityRows([skill], selected)[0]!, 'require')
  assert.deepEqual(pinned.capabilities, [{ kind: 'skill', id: skill.id, version: skill.version, required: true }])
  assert.deepEqual(editCapability(pinned, capabilityRows([skill], pinned)[0]!, 'exclude'), off)
  const inherited = initialSelection()
  const required = editCapability(inherited, capabilityRows([skill], inherited)[0]!, 'require')
  const excluded = editCapability(required, capabilityRows([skill], required)[0]!, 'exclude')
  assert.deepEqual(excluded.capabilities, [])
  assert.deepEqual(excluded.excludedCapabilities, [{ kind: 'skill', id: skill.id }])
})

test('legacy aliases, missing entries and version drift never silently rebind a saved prefab', () => {
  const original = initialSelection({
    capabilities: [
      { kind: 'mcp-tool', id: 'old-id', version: 'old-version', required: true },
      { kind: 'tool', id: 'plugin-entry' },
      { kind: 'skill', id: 'unknown', version: 'old-version' },
    ],
  })
  const unchanged = JSON.stringify(original)
  const catalog: CatalogEntry[] = [
    { kind: 'mcp-tool', id: 'new-id', aliases: ['old-id'], version: 'new-version', enabled: true },
    { kind: 'plugin-tool', id: 'plugin-entry', enabled: false },
  ]
  const rows = capabilityRows(catalog, original)
  assert.equal(rows.length, 3)
  assert.ok(rows.every(row => row.included && !row.available))
  assert.ok(rows[0]!.drifted)
  assert.ok(rows[2]!.missing)
  const updated = editCapability(original, rows[0]!, 'pin')
  assert.deepEqual(updated.capabilities.at(-1), { kind: 'mcp-tool', id: 'new-id', version: 'new-version', required: true })
  assert.equal(editCapability(original, rows[2]!, 'reset').capabilities.length, 2)
  assert.equal(JSON.stringify(original), unchanged)
})

test('a plugin uncheck removes both legacy forms without leaving a hidden grant', () => {
  const draft = initialSelection({
    capabilityMode: 'all',
    capabilities: [{ kind: 'tool', id: 'example', required: true }, { kind: 'plugin-tool', id: 'example' }],
  })
  const catalog: CatalogEntry[] = [{ kind: 'plugin-tool', id: 'example', enabled: true }]
  const rows = capabilityRows(catalog, draft)
  assert.equal(rows.length, 1)
  assert.equal(rows[0]!.pin?.required, true)
  const next = editCapability(draft, rows[0]!, 'exclude')
  assert.deepEqual(next.capabilities, [])
  assert.deepEqual(next.excludedCapabilities, [{ kind: 'plugin-tool', id: 'example' }])
})
