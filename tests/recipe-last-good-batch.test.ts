import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { RecipeRunView } from '../shared/dcw-protocol'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-last-good-'))
delete process.env.AW_BENCH_MODE

const { openWorkshopDb } = await import('../server/services/workshop/db/database')
const { configureAmlRuntime } = await import('../server/services/workshop/aml/runtime')
const { recordIntervention } = await import('../server/services/workshop/aml/intervention-ledger')
const { DcwNode } = await import('../server/services/workshop/dcw/dcw-node')
const { getDcwNodeRepo } = await import('../server/services/workshop/dcw/dcw-node.repo')
const { getDcwLineRepo } = await import('../server/services/workshop/dcw/dcw-line.repo')
const { recordWriteIntent } = await import('../server/services/workshop/dcw/write-attempt-ledger')
const { getDcwProductRepo } = await import('../server/services/workshop/dcw/dcw-product.repo')
const { getDcwRecipeRepo } = await import('../server/services/workshop/dcw/dcw-recipe.repo')
const { getRecipeRollBackRepo } = await import('../server/services/workshop/dcw/recipe-rollback.repo')
const { getRecipeRollBackManager } = await import('../server/services/workshop/dcw/recipe-rollback-manager')

const db = openWorkshopDb(':memory:')
configureAmlRuntime(db)
const recipes = getDcwRecipeRepo()
const manager = getRecipeRollBackManager()
const actor = 'agent'

function fixture(id: string, unchanged = false, manual = false) {
  const lineId = getDcwLineRepo().create({ name: id, simulated: true }).id
  const product = getDcwProductRepo().create({ name: id, lineId })
  const params = [50, 60].map((value, i) => {
    const node = new DcwNode({
      id: `dw-${id}-${i}`, templateRef: 'dcw-temp-sp', driver: 'mock', driverConfig: { key: `${id}-${i}` },
      min: 0, max: 100, unit: 'C', decimals: 1, lineId, readIntervalMs: 0, holdIntervalMs: null,
    })
    getDcwNodeRepo().insert(node)
    return { nodeId: node.id, value }
  })
  const recipe = recipes.create({ name: id, productId: product.id, params })
  const run = recipes.createRun(recipe)
  run.results = params.map(p => ({
    ...p, templateRef: 'dcw-temp-sp', ok: true, message: '', readback: p.value,
    ack: 'readback-verified', verify: { verdict: 'verified', attempts: 0 },
  }))
  run.ackSummary = { total: 2, verified: 2, unverified: 0, failed: 0 }
  const ids = params.map(({ nodeId, value }, i) => {
    const attemptId = recordWriteIntent(db, { lineId, nodeId, payloadHash: id, payload: { simulated: true } })
    const interventionId = recordIntervention({
      nodeId, lineId, recipeId: recipe.id, recipeRunId: run.id, fromValue: i === 1 && unchanged ? value : value - 1,
      toValue: value, actualValue: value, ack: 'readback-verified', path: manual ? 'manual' : 'agent', actor,
      productId: recipe.productId, attemptId,
    })!
    if (manual || (i === 1 && unchanged)) return ''
    return getRecipeRollBackRepo().insertRecord({
      interventionId,
      lineId, nodeId, nodeName: nodeId, recipeId: recipe.id, recipeRunId: run.id, agentId: actor,
      params: [{ nodeId, templateRef: 'dcw-temp-sp', from: value - 1, to: value }],
      hypothesis: '', setAt: run.startedAt, status: 'open', judge: null, anchorId: `anchor-${nodeId}`, policy: 'observe_only',
    }).id
  })
  return { recipe, run, a: ids[0]!, b: ids[1]! }
}

const keep = (id: string) => manager.judge(id, 'keep', '已复测', 'agent', actor)

test('正式人工下发仅能经显式复核标良，切换产线环境后恢复失效', async () => {
  const { recipe, run } = fixture('manual', false, true)
  recipes.markGood(recipe.id, run.id, { automatic: true })
  assert.equal(recipe.lastGoodRunId, null)
  assert.throws(() => recipes.markGood(recipe.id, run.id), /人工复核/)
  recipes.markGood(recipe.id, run.id, { automatic: false, reviewer: 'owner' })
  assert.equal(recipe.lastGoodReview?.reviewer, 'owner')
  assert.equal(recipe.lastGoodRunId, run.id)
  getDcwLineRepo().update(recipe.lineId, { simulated: false })
  await assert.rejects(manager.rollbackRecipeGood(recipe.id, 'owner'), /人工复核/)
  assert.throws(() => recipes.markGood(recipe.id, run.id, { automatic: false, reviewer: 'owner' }), /人工复核/)
})

test('缺少写入环境证据时即使全部 keep 也不能标良', () => {
  const { a, b, recipe, run } = fixture('no-environment')
  db.prepare('UPDATE intervention_events SET attempt_id = ? WHERE recipe_run_id = ?').run('', run.id)
  keep(a)
  keep(b)
  assert.equal(recipe.lastGoodRunId, null)
})

test('整批已回读且每个改动节点判定 keep 后才能成为 lastGood', () => {
  const { a, b, recipe, run } = fixture('both')
  keep(a)
  assert.equal(recipe.lastGoodRunId, null)
  assert.throws(() => recipes.markGood(recipe.id, run.id), /人工复核/)
  keep(b)
  assert.equal(recipe.lastGoodRunId, run.id)
  assert.equal(recipes.markGood(recipe.id, run.id).lastGoodRunId, run.id)
})

test('判读回执按整批实际 lastGood 标记报告，区分配方定义固化', async () => {
  const { toolDcwJudge } = await import('../server/services/workshop/agents/industrial/dcw-judge-tools')
  const { a, b, recipe, run } = fixture('judge-receipt')
  const judge = (id: string) => toolDcwJudge(actor, { record_id: id, verdict: 'keep', reason: '已复测' })
  const first = await judge(a)
  assert.match(first.text, /本批次未标记 lastGood/)
  assert.equal(recipe.lastGoodRunId, null)
  const second = await judge(b)
  assert.match(second.text, /本批次已标记 lastGood/)
  assert.equal(recipe.lastGoodRunId, run.id)
  assert.match(second.text, /未固化配方/)
})

test('已写、同值并独立回读的节点无需新增优化记录', () => {
  const { a, recipe, run } = fixture('same', true)
  keep(a)
  assert.equal(recipe.lastGoodRunId, run.id)
})

for (const verdict of ['uncertain', 'rollback'] as const) {
  test(`B 判定 ${verdict} 后 A keep 不得覆盖原基准，旧的错误基准也不得整批写回`, async () => {
    const { a, b, recipe, run } = fixture(verdict)
    recipe.lastGoodRunId = 'previous'
    manager.judge(b, verdict, '未达标', 'agent', actor)
    keep(a)
    assert.equal(recipe.lastGoodRunId, 'previous')
    recipe.lastGoodRunId = run.id
    await assert.rejects(manager.rollbackRecipeGood(recipe.id, 'owner'), /人工复核/)
    assert.throws(() => recipes.revertToVersion(recipe.id, { toLastGood: true },
      { by: 'user', actor: 'owner', actorName: 'owner', description: '' }, { allowNoop: true }), /人工复核/)
  })
}

const incomplete: Record<string, (run: RecipeRunView) => void> = {
  writeFailed: (r) => { r.results[1]!.ok = false },
  noReadback: (r) => { r.results[1]!.readback = null },
  mismatch: (r) => { r.results[1]!.readback = 12 },
  transportOnly: (r) => { r.results[1]!.ack = 'transport-ack' },
  partial: (r) => { r.results.pop() },
  duplicate: (r) => { r.results[1] = r.results[0]! },
  summaryFailed: (r) => { r.ackSummary!.failed = 1 },
}
for (const [name, change] of Object.entries(incomplete)) {
  test(`即使所有节点均 keep，批次证据异常 ${name} 也不能成为恢复基准`, () => {
    const { a, b, recipe, run } = fixture(name)
    change(run)
    keep(a)
    keep(b)
    assert.equal(recipe.lastGoodRunId, null)
    assert.throws(() => recipes.markGood(recipe.id, run.id), /人工复核/)
  })
}

test('a statistical keep cannot displace lastGood while evidence is pending', () => {
  const { a, b, recipe } = fixture('pending-stat')
  recipe.lastGoodRunId = 'previous'
  keep(a)
  manager.judge(b, 'keep', '待核对统计证据', 'agent', actor, { awaitAssessment: true })
  manager.confirmAssessedKeep(b)
  assert.equal(recipe.lastGoodRunId, 'previous')
})
