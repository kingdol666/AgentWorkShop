import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { InterventionFact } from '../server/services/workshop/runtime/memory/reflector'
import { seedJudgedIntervention } from './helpers/rsi-intervention'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-rsi-judgment-'))

const { openWorkshopDb } = await import('../server/services/workshop/db/database')
const { createMemoryRepo } = await import('../server/services/workshop/db/memory.repo')
const { getDcwLineRepo } = await import('../server/services/workshop/dcw/dcw-line.repo')
const { getDcwRecipeRepo } = await import('../server/services/workshop/dcw/dcw-recipe.repo')
const { beginTuningAction, appendTuningRefs } = await import('../server/services/workshop/dcw/tuning-history/store')
const { interventionEnvironment } = await import('../server/services/workshop/experience/parameter-environment')
const { createImprovementRepo, markRecipeProposalsAccepted } = await import('../server/services/workshop/db/improvement.repo')
const { collectInterventionFact } = await import('../server/services/workshop/runtime/memory/reflect-collector')
const { distillInterventionFact, reflectExperience } = await import('../server/services/workshop/runtime/memory/reflector')
const { recordParameterClaim, queryParameterExperience, buildParameterHandbook } = await import('../server/services/workshop/experience/claims')
const { canProposeRecipe, parameterPolarity, judgmentOf } = await import('../server/services/workshop/experience/parameter-effect')
const { setVersionState } = await import('../server/services/workshop/experience/versions')
const { proposeParameterAdjustment, validateProposalForDispatch, attributeProposal } = await import('../server/services/workshop/experience/parameter-proposal')
const { ManagerState } = await import('../server/services/workshop/runtime/manager/state')

const band = { metric: 'daq-speed', direction: 'band', op: 'eq', targetValue: 300, tolerance: 0.3 }
const successful = {
  fromValue: 300, toValue: 300.9,
  detail: { targetMetric: 'daq-speed', criterion: band, preMean: 298.8, postMean: 299.9 },
}
const filter = { scopeLineIds: ['line-1'] }
const line = getDcwLineRepo().create({ name: 'SIL', simulated: true })
line.id = 'line-1'
const input = {
  channelId: 'ch-1', lineId: 'line-1', nodeIds: ['dcw-sp'], targetMetric: 'daq-speed',
  currentValues: { 'dcw-sp': 300 }, recipeId: 'r-1', actor: 'agent',
}

function fixture() {
  const db = openWorkshopDb(':memory:')
  const now = new Date().toISOString()
  db.prepare(`INSERT INTO channels (id, name, description, scenario_prompt, llm_json, workspace, enabled, version, line_id, created_at, updated_at)
    VALUES ('ch-1','RSI','','','','{}',1,1,'line-1',?,?)`).run(now, now)
  const memories = createMemoryRepo(db)
  const improvements = createImprovementRepo(db)
  const manager = Object.create(ManagerState.prototype, { deps: { value: { db, repos: { improvements } } } })
  async function learn(id: string, deploy = false) {
    const fact = collectInterventionFact(db, id)!
    const result = await reflectExperience(memories, null, fact, { industrialScopeEnabled: true })
    assert.ok(result.id)
    const claim = recordParameterClaim(db, { memoryId: result.id, fact })!
    assert.ok(claim.versionId)
    if (deploy) {
      setVersionState(db, claim.versionId, { lifecycle: 'validated', deployment: 'active' }, 'reviewer')
      db.prepare(`UPDATE agent_memories SET status = 'validated' WHERE id = ?`).run(result.id)
    }
    manager.maybeProposeImprovement(fact)
    return fact
  }
  return { db, improvements, learn, manager }
}

test('同批变更必须全部通过。负向、未判和回退均阻止固化，已证实未变的参数不阻塞', async (t) => {
  const { db, improvements, learn, manager } = fixture()
  t.after(() => db.close())
  const nodes = ['anchor', 'other', 'unchanged']
  for (const id of nodes) seedJudgedIntervention(db, id, 'r-1', { nodeId: id })
  const results = nodes.map(nodeId => ({
    nodeId, ok: true, templateRef: 'dcw-temp-sp', value: 218.5, message: '', readback: 218.5,
    ack: 'readback-verified' as const, verify: { verdict: 'verified' as const, attempts: 0 },
  }))
  const run = {
    id: 'run-1', recipeId: 'r-1', recipeName: 'trial', lineId: line.id, productId: 'product-1', results,
    startedAt: new Date().toISOString(), endedAt: null, paramsSnapshot: nodes.map(nodeId => ({ nodeId, value: 218.5 })),
    ackSummary: { total: 3, verified: 3, unverified: 0, failed: 0 },
  }
  t.mock.method(getDcwRecipeRepo(), 'runById', () => run)
  db.exec(`UPDATE intervention_events SET recipe_run_id = 'run-1', product_id = 'product-1';
    UPDATE intervention_events SET from_value = to_value, verdict = 'unassessed', verdict_json = NULL WHERE id = 'unchanged';
    UPDATE intervention_events SET verdict = 'pending' WHERE id = 'other'`)
  const anchor = await learn('anchor')
  assert.equal(improvements.listPending().length, 0)
  db.exec(`UPDATE intervention_events SET verdict = 'identifiable_effect',
    verdict_json = json_set(verdict_json, '$.judgeVerdict', 'rollback') WHERE id = 'other'`)
  manager.maybeProposeImprovement(anchor)
  assert.equal(improvements.listPending().length, 0)
  db.exec(`UPDATE intervention_events SET verdict_json = json_set(verdict_json,
    '$.judgeVerdict', 'keep', '$.criterion.direction', 'max') WHERE id = 'other'`)
  manager.maybeProposeImprovement(anchor)
  assert.equal(improvements.listPending().length, 0)
  db.exec(`UPDATE intervention_events SET verdict_json = json_set(verdict_json,
    '$.criterion.direction', 'min') WHERE id = 'other'`)
  db.exec('SAVEPOINT missing_peer')
  db.exec(`DELETE FROM intervention_events WHERE id = 'other'`)
  results[1]!.ok = false
  manager.maybeProposeImprovement(anchor)
  assert.equal(improvements.listPending().length, 0)
  results[1]!.ok = true
  manager.maybeProposeImprovement(anchor)
  assert.equal(improvements.listPending().length, 0)
  db.exec('ROLLBACK TO missing_peer; RELEASE missing_peer')
  line.simulated = false
  manager.maybeProposeImprovement(anchor)
  assert.equal(improvements.listPending().length, 0)
  line.simulated = true
  manager.maybeProposeImprovement(anchor)
  assert.equal(improvements.listPending().length, 1)
  db.exec(`UPDATE intervention_events SET verdict_json = json_set(verdict_json, '$.judgeVerdict', 'rollback') WHERE id = 'other'`)
  manager.maybeProposeImprovement(collectInterventionFact(db, 'other'))
  assert.equal(improvements.listPending().length, 0)
  assert.equal(markRecipeProposalsAccepted(db, 'r-1', 'owner'), 0)
  assert.equal(improvements.listByChannel('ch-1', { status: 'expired' }).length, 1)
})

test('重放 12/30：回退的 300s 负效应与方向相反的 45s DAQ 快照独立展示，缺前值不等于保持', async (t) => {
  const { db, improvements, learn } = fixture()
  t.after(() => db.close())
  const id = 'intv-rollback'
  seedJudgedIntervention(db, id, 'r-1', {
    fromValue: null, toValue: 300.9,
    detail: { targetMetric: 'daq-speed', criterion: null, preMean: 298.8, postMean: 298.67317073170784, judgeVerdict: 'rollback' },
  })
  db.prepare(`INSERT INTO operation_daq_evidence
    (id, intervention_id, written_node_id, target_node_id, line_id, event_ts, pre_from_ms, pre_to_ms, post_from_ms, post_to_ms,
     pre_stats_json, post_stats_json, sample_count, captured_at, updated_at)
    VALUES ('short', ?, 'dcw-sp', 'daq-speed', 'line-1', '', 0, 45000, 45000, 90000,
      '{"mean":298.8}', '{"mean":299.275}', 25, '', '')`).run(id)
  const fact = await learn(id)
  assert.equal(distillInterventionFact(fact)?.outcome, 'negative')
  assert.equal(improvements.listPending().length, 0)
  assert.equal(db.prepare('SELECT polarity FROM experience_claims').get()?.polarity, 'refute')
  db.exec(`UPDATE experience_claims SET polarity = 'support', direction = 'stable'`)
  const [item] = queryParameterExperience(db, filter)
  assert.equal(item?.direction, 'unknown')
  assert.equal(item?.judgeVerdict, 'rollback')
  assert.equal(item?.polarity, 'refute')
  assert.deepEqual(item?.assessment, { windowSeconds: 300, preMean: 298.8, postMean: 298.67317073170784, preSampleCount: 83, postSampleCount: 82 })
  assert.equal(item?.daq?.windowSeconds, 45)
  assert.equal(item?.daq?.postMean, 299.275)
  assert.equal(item?.daq?.sampleCount, 25)
  assert.match(buildParameterHandbook(db, filter).markdown, /暂无正效应证据/)
  db.exec(`UPDATE operation_daq_evidence SET target_node_id = 'other'`)
  assert.equal(queryParameterExperience(db, filter)[0]?.daq, null)
  assert.equal(queryParameterExperience(db, filter)[0]?.daqEvidenceId, '')
  const old = improvements.create({
    kind: 'recipe_update', ...input, sourceKind: 'intervention', sourceId: id, title: '历史候选', evidence: { interventionEventId: id },
  })
  const missing = improvements.create({
    kind: 'recipe_update', ...input, sourceKind: 'intervention', sourceId: 'lost', title: '无来源', evidence: { interventionEventId: 'lost' },
  })
  assert.equal(markRecipeProposalsAccepted(db, 'r-1', 'owner'), 0)
  for (const p of [old, missing]) {
    assert.equal(improvements.get(p.id)?.status, 'expired')
    assert.equal(improvements.markStatus(p.id, 'accepted'), false)
  }
})

test('最小化指标可接受负效应，未知方向、回读缺失、CI 跨零、缺少目标或判读窗均不能固化', async (t) => {
  const { db, learn, improvements } = fixture()
  t.after(() => db.close())
  seedJudgedIntervention(db, 'min', 'r-1')
  const good = await learn('min')
  assert.equal(improvements.listPending().length, 1)
  assert.equal(distillInterventionFact(good)?.outcome, 'positive')
  assert.equal(parameterPolarity({ ...good, criterion: { op: 'gt' } }), 'refute')
  for (const patch of [
    { criterion: null }, { criterion: { direction: 'invalid', op: 'lt' } },
    { fromValue: null }, { toValue: null }, { fromValue: good.toValue },
    { judgeVerdict: 'uncertain' }, { judgeVerdict: 'rollback' },
    { ciHigh: 0.1 }, { ciLow: null }, { ack: 'transport-ack' },
  ] satisfies Partial<InterventionFact>[]) {
    const fact = { ...good, ...patch }
    assert.equal(canProposeRecipe(fact), false)
    assert.notEqual(distillInterventionFact(fact)?.outcome, 'positive')
  }
  assert.equal(canProposeRecipe({ ...good, actualValue: null }), false)
  assert.equal(canProposeRecipe({ ...good, judgeVerdict: null }), false)
  assert.equal(canProposeRecipe({ ...good, ...judgmentOf('{', null, 'daq-iae') }), false)
  for (const detail of [
    { postMean: 299.7, preMean: 298.8, criterion: { ...band, tolerance: 0.2 } },
    { preMean: 299.95, postMean: 300.2 }, { postSampleCount: 0 },
    { criterion: { ...band, metric: 'other' } }, { criterion: { ...band, tolerance: null } },
  ]) {
    const id = 'band-' + JSON.stringify(detail)
    seedJudgedIntervention(db, id, 'r-1', { ...successful, detail: { ...successful.detail, ...detail } })
    assert.equal(canProposeRecipe(collectInterventionFact(db, id)!), false)
  }
})

test('历史仅信写入时的环境，排除回填、同名异线、冲突事件和旧版错标', async (t) => {
  const { db, learn } = fixture()
  t.after(() => db.close())
  const id = 'intv-historical'
  seedJudgedIntervention(db, id, 'r-1', { ...successful, noSnapshot: true })
  const attach = (lineId: string, environment: 'sil' | 'production', origin: 'legacy' | 'normal') => {
    const action = beginTuningAction(db, { lineId, productId: '', recipeId: 'r-1', kind: 'trial', environment, origin })!
    appendTuningRefs(db, action.actionId, { interventionIds: [id] })
    return action.actionId
  }
  attach(line.id, 'production', 'legacy')
  attach('line-other', 'production', 'normal')
  assert.equal(interventionEnvironment(db, id, line.id), 'unknown')
  const source = attach(line.id, 'sil', 'normal')
  assert.equal(interventionEnvironment(db, id, line.id), 'simulation')
  await learn(id, true)
  assert.equal(queryParameterExperience(db, { ...filter, environment: 'simulation' }).length, 1)
  assert.equal(queryParameterExperience(db, { ...filter, environment: 'unknown' }).length, 0)
  db.prepare('UPDATE tuning_records SET environment = ? WHERE id = ?').run('production', source)
  assert.equal(interventionEnvironment(db, id, line.id), 'simulation', '读侧投影不可重新标记原动作')
  db.exec(`UPDATE experience_claims SET environment = 'production'`)
  assert.equal(queryParameterExperience(db, { ...filter, environment: 'production' }).length, 0)
  assert.equal(queryParameterExperience(db, filter)[0]?.environment, 'unknown')
  attach(line.id, 'production', 'normal')
  assert.equal(interventionEnvironment(db, id, line.id), 'unknown')
})

test('目标带内 keep 才能提议。候选与部署分开，跨目标、外推和撤销后复用均拒绝', async (t) => {
  const { db, improvements, learn } = fixture()
  t.after(() => db.close())
  for (const id of ['keep-1', 'keep-2']) {
    seedJudgedIntervention(db, id, 'r-1', successful)
    db.prepare('UPDATE intervention_events SET recipe_revision = ? WHERE id = ?').run('1', id)
    const fact = await learn(id, true)
    assert.equal(canProposeRecipe(fact), true)
  }
  assert.equal(improvements.listPending().length, 2)
  assert.equal(proposeParameterAdjustment(db, { ...input, targetMetric: 'other' }).mode, 'cold_start')
  assert.equal(proposeParameterAdjustment(db, { ...input, currentValues: { 'dcw-sp': 300.9 } }).mode, 'cold_start')
  const suggestion = proposeParameterAdjustment(db, input).suggestions[0]!
  assert.equal(suggestion.toValue, 300.9)
  const expected = { targetNodeId: 'daq-speed', direction: 'band' as const, lower: 299.7, upper: 300.3 }
  const dispatch = { ...input, recipeRevision: '1', productId: '', nodeId: 'dcw-sp', fromValue: 300, toValue: 300.9, expected }
  assert.equal(validateProposalForDispatch(db, suggestion.id, dispatch).ok, true)
  for (const change of [{ lower: 299.5 }, { upper: 300.5 }, { targetMetric: 'other' }, { targetNodeId: 'other' }])
    assert.equal(validateProposalForDispatch(db, suggestion.id, { ...dispatch, expected: { ...expected, ...change } }).ok, false)
  seedJudgedIntervention(db, 'wide-band', 'r-1', {
    ...successful, detail: { ...successful.detail, criterion: { ...band, tolerance: 0.5 } },
  })
  db.prepare('UPDATE intervention_events SET recipe_revision = ? WHERE id = ?').run('1', 'wide-band')
  const wider = collectInterventionFact(db, 'wide-band')!
  assert.equal(parameterPolarity(wider), 'support')
  assert.equal(attributeProposal(db, suggestion.id, { ...wider, interventionId: wider.eventId }).ok, false)
  line.simulated = false
  assert.equal(validateProposalForDispatch(db, suggestion.id, dispatch).ok, false)
  assert.equal(proposeParameterAdjustment(db, input).mode, 'cold_start')
  assert.match(buildParameterHandbook(db, filter).markdown, /暂无正效应证据/)
  line.simulated = true
  db.exec(`UPDATE intervention_events SET verdict_json = json_set(verdict_json, '$.judgeVerdict', 'rollback') WHERE id = 'keep-1'`)
  assert.equal(validateProposalForDispatch(db, suggestion.id, dispatch).ok, false)
  assert.equal(proposeParameterAdjustment(db, input).mode, 'cold_start')
  const revoked = collectInterventionFact(db, 'keep-1')!
  assert.equal(attributeProposal(db, suggestion.id, { ...revoked, interventionId: revoked.eventId }).ok, true)
  const feedback = db.prepare('SELECT feedback_json FROM parameter_proposals WHERE id = ?').get(suggestion.id)
  assert.equal(JSON.parse(String(feedback?.feedback_json)).outcome, 'refute')
  assert.equal(markRecipeProposalsAccepted(db, 'r-1', 'owner'), 1)
  assert.equal(improvements.listByChannel('ch-1', { status: 'expired' }).length, 1)
})
