/**
 * Regression: trial recipe runs (rr-*) are not the active line run and therefore
 * never own the DAQ sample tags. resolveRunSampleScope must resolve nested trial
 * runs to their time window + line/product/recipe tags, while keeping runId
 * filtering for standalone closed line runs.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-run-window-'))

const { getDcwRecipeRepo, resolveRunSampleScope } = await import('../server/services/workshop/dcw/dcw-recipe.repo')
const { getDcwProductRepo } = await import('../server/services/workshop/dcw/dcw-product.repo')
const { setActiveLineRun, clearActiveLineRun } = await import('../server/services/workshop/dcw/line-run')

test('nested trial run resolves by time window + tags; standalone closed run keeps runId', () => {
  const lineId = 'ln-run-window'
  const product = getDcwProductRepo().create({ name: 'Run window product', lineId })
  const recipes = getDcwRecipeRepo()
  const recipe = recipes.create({ name: 'Run window recipe', productId: product.id })

  const active = recipes.createRun(recipe)
  active.startedAt = new Date(Date.now() - 60_000).toISOString()
  setActiveLineRun({
    lineId, runId: active.id, recipeId: recipe.id, recipeName: recipe.name,
    productId: product.id, productName: product.name, startedAt: active.startedAt, taggedSamples: 0,
  })
  const trial = recipes.createRun(recipe, recipe.params, recipe.params)
  trial.startedAt = new Date(Date.now() - 20_000).toISOString()
  trial.endedAt = null

  const activeScope = resolveRunSampleScope(active.id)
  assert.ok(activeScope)
  assert.equal(activeScope!.resolvedByWindow, false)
  assert.equal(activeScope!.queryRunId, active.id)

  const trialScope = resolveRunSampleScope(trial.id)
  assert.ok(trialScope)
  assert.equal(trialScope!.resolvedByWindow, true, 'nested trial must use time-window query')
  assert.equal(trialScope!.queryRunId, undefined, 'nested trial must not filter by its own runId')
  assert.equal(trialScope!.run.recipeId, recipe.id)
  assert.ok(trialScope!.toMs > trialScope!.fromMs)

  clearActiveLineRun(lineId)
  recipes.closeRun(active.id)
  recipes.closeRun(trial.id)
  const standalone = recipes.createRun(recipe)
  standalone.startedAt = new Date(Date.now() + 1000).toISOString()
  standalone.endedAt = new Date(Date.now() + 2000).toISOString()
  const standaloneScope = resolveRunSampleScope(standalone.id)
  assert.ok(standaloneScope)
  assert.equal(standaloneScope!.resolvedByWindow, false)
  assert.equal(standaloneScope!.queryRunId, standalone.id)
})
