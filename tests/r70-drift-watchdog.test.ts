import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-r70-drift-'))
delete process.env.DAQ_TSDB_URL

const { openWorkshopDb } = await import('../server/services/workshop/db/database')
const { configureAmlRuntime } = await import('../server/services/workshop/aml/runtime')
const { getDcwLineRepo } = await import('../server/services/workshop/dcw/dcw-line.repo')
const { getDcwProductRepo } = await import('../server/services/workshop/dcw/dcw-product.repo')
const { getDcwNodeRepo } = await import('../server/services/workshop/dcw/dcw-node.repo')
const { getDcwRecipeRepo } = await import('../server/services/workshop/dcw/dcw-recipe.repo')
const { DcwNode } = await import('../server/services/workshop/dcw/dcw-node')
const { setActiveLineRun, clearActiveLineRun } = await import('../server/services/workshop/dcw/line-run')
const { detectLineDrift, pollDriftWatchdog, getLineDriftState, clearDriftState } = await import('../server/services/workshop/dcw/drift-watchdog')
const { getDcwController } = await import('../server/services/workshop/dcw/dcw-controller')

const db = openWorkshopDb(join(process.env.AW_HOME!, 'data', 'workshop.sqlite'))
configureAmlRuntime(db)
const g = globalThis as typeof globalThis & { __dcwController?: unknown }
delete g.__dcwController

const line = getDcwLineRepo().create({ name: 'R70 drift hidden test', simulated: true })
const product = getDcwProductRepo().create({ name: 'R70 drift product', lineId: line.id })
const node = new DcwNode({ id: 'dw-r70-drift', name: 'R70 drift temp', templateRef: 'dcw-temp-sp', lineId: line.id, min: 0, max: 100, unit: '℃', decimals: 1 })
node.value = 50
getDcwNodeRepo().insert(node)
const recipe = getDcwRecipeRepo().create({ name: 'R70 drift recipe', productId: product.id, params: [{ nodeId: node.id, value: 50, min: 0, max: 100, stepLimit: 5 }] })
const run = getDcwRecipeRepo().createRun(recipe)
const active = {
  lineId: line.id, runId: run.id, recipeId: recipe.id, recipeVersion: recipe.version ?? 1,
  recipeName: recipe.name, productId: product.id, productName: product.name,
  startedAt: run.startedAt, taggedSamples: 0,
}
setActiveLineRun(active)

function portWith(readNow: () => Promise<{ ok: boolean, value: number | null, message: string }>, cachedValue: number | null = null) {
  return {
    byId: (id: string) => id === node.id
      ? {
          ...node, name: node.name, lineId: node.lineId, enabled: true, decimals: node.decimals,
          readValue: cachedValue, lastReadAt: new Date().toISOString(),
        }
      : undefined,
    readNow,
  }
}

test('R70 drift: offline read must not reuse a fresh cached value to claim in_sync or drift', async () => {
  const syncPort = portWith(async () => ({ ok: false, value: null, message: 'offline' }), 50)
  const syncState = await detectLineDrift(line.id, syncPort as never)
  assert.equal(syncState.status, 'unknown', 'failed independent readback must stay unknown even if cached value equals expected')
  assert.equal(syncState.drifted.length, 0)

  const driftPort = portWith(async () => ({ ok: false, value: null, message: 'offline' }), 75)
  const driftState = await detectLineDrift(line.id, driftPort as never)
  assert.equal(driftState.status, 'unknown', 'failed independent readback must not report cached mismatch as drift')
  assert.equal(driftState.drifted.length, 0, 'stale cache is not drift evidence')
})

test('R70 drift: a stopped/superseded run fences a slow read and lineState drops inactive drift', async () => {
  let release!: (v: { ok: boolean, value: number | null, message: string }) => void
  const slowPort = portWith(() => new Promise((resolve) => {
    release = resolve
  }), 50)
  const pending = detectLineDrift(line.id, slowPort as never)
  clearActiveLineRun(line.id)
  release({ ok: true, value: 75, message: 'late' })
  const late = await pending
  assert.equal(late.status, 'unknown')
  assert.equal(late.drifted.length, 0)
  assert.equal(getLineDriftState(line.id)?.status === 'drifted', false, 'late read must not publish a drift state')
  const st = getDcwController().lineState(line.id)
  assert.equal(st.active, false)
  assert.equal(st.drift, null, 'inactive line must not expose prior drift evidence')
  setActiveLineRun(active)
})

test('R70 drift: unknown/controlled evidence is explicit and does not clear drift via poll', async () => {
  const p = portWith(async () => ({ ok: true, value: 50, message: 'ok' }))
  const sync = await detectLineDrift(line.id, p as never)
  assert.equal(sync.status, 'in_sync')
  await pollDriftWatchdog(p as never)
  assert.equal(getLineDriftState(line.id)?.status, 'in_sync')
})

test.after(() => {
  clearActiveLineRun(line.id)
  clearDriftState(line.id)
  delete g.__dcwController
  db.close()
})
