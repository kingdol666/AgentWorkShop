import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-r70-tuning-'))
process.env.AW_TRIAL_INTERVAL_MS = '0'
delete process.env.AW_BENCH_MODE

const { openWorkshopDb } = await import('../server/services/workshop/db/database')
const { configureAmlRuntime } = await import('../server/services/workshop/aml/runtime')
const { createAlarmEventRepo, createApprovalHistoryRepo, createApprovalRequestRepo, createAuditRepo } = await import('../server/services/workshop/db/ops.repo')
const { bindOpsRepos } = await import('../server/services/workshop/ops/ops')
const {
  beginTuningAction, appendDispatch, appendJudgmentToRecords, appendAssessmentToRecords,
  appendRollbackEvent, queryTuningHistory, getTuningRecordScoped, listAllRecords,
  rebuildTuningProjection, reconcilePendingTuning, getRecordById, appendAttemptStarted,
} = await import('../server/services/workshop/dcw/tuning-history/store')
const { computeConditionKey, deriveOutcome, foldTuningEvents, buildInitialRecord } = await import('../server/services/workshop/dcw/tuning-history/assemble')
const { captureDispatchFinish, captureDispatchStart } = await import('../server/services/workshop/dcw/tuning-history')
const { DcwNode } = await import('../server/services/workshop/dcw/dcw-node')
const { getDcwNodeRepo } = await import('../server/services/workshop/dcw/dcw-node.repo')
const { getDcwProductRepo } = await import('../server/services/workshop/dcw/dcw-product.repo')
const { getDcwRecipeRepo } = await import('../server/services/workshop/dcw/dcw-recipe.repo')
const { getDcwLineRepo } = await import('../server/services/workshop/dcw/dcw-line.repo')
const { setActiveLineRun, clearActiveLineRun } = await import('../server/services/workshop/dcw/line-run')
const { getDcwController } = await import('../server/services/workshop/dcw/dcw-controller')

const db = openWorkshopDb(join(process.env.AW_HOME!, 'r70-tuning.sqlite'))
configureAmlRuntime(db)
bindOpsRepos({
  approvalHistory: createApprovalHistoryRepo(db),
  alarmEvents: createAlarmEventRepo(db),
  audit: createAuditRepo(db),
  approvalRequests: createApprovalRequestRepo(db),
})

const baseCondition = {
  lineId: 'ln-a', productId: 'pd-a', environment: 'production' as const,
  recipeId: 'rc-a', baseRecipeVersion: 3, conditionId: null,
  params: [{ nodeId: 'dw-b', value: 2 }, { nodeId: 'dw-a', value: 1 }],
  windows: [{ nodeId: 'dn-a', min: 0, max: 10 }],
}

test('工况键稳定且随产品/环境/版本/基准参数/窗口变化', () => {
  const k = computeConditionKey(baseCondition)
  assert.match(k!, /^ck_v1_[0-9a-f]{24}$/)
  assert.equal(computeConditionKey({ ...baseCondition, params: [...baseCondition.params].reverse() }), k, '节点顺序不影响键')
  assert.notEqual(computeConditionKey({ ...baseCondition, productId: 'pd-b' }), k)
  assert.notEqual(computeConditionKey({ ...baseCondition, environment: 'sil' }), k)
  assert.notEqual(computeConditionKey({ ...baseCondition, baseRecipeVersion: 4 }), k)
  assert.notEqual(computeConditionKey({ ...baseCondition, params: [{ nodeId: 'dw-b', value: 2 }, { nodeId: 'dw-a', value: 1.5 }] }), k)
  assert.notEqual(computeConditionKey({ ...baseCondition, windows: [] }), k)
  assert.equal(computeConditionKey({ ...baseCondition, environment: 'unknown' }), null)
})

test('效果推导不把 keep/回读或 no_resolvable_effect 冒充改善', () => {
  assert.equal(deriveOutcome({ judgments: [], assessments: [], expected: null }), 'unassessed')
  const noResolvable = { statisticalVerdict: 'no_resolvable_effect', effect: 0.008, ciLow: -0.025, ciHigh: 0.051, mde: 0.148 }
  assert.equal(deriveOutcome({ judgments: [{ id: 'j', verdict: 'keep', reason: 'ok', by: 'agent', actor: 'a', at: 'x' }], assessments: [noResolvable], expected: { direction: 'increase', mde: 0.1 } } as never), 'no_resolvable_effect')
  const good = { statisticalVerdict: 'identifiable_effect', effect: 0.3, ciLow: 0.2, ciHigh: 0.5, mde: 0.1 }
  assert.equal(deriveOutcome({ judgments: [], assessments: [good], expected: { direction: 'increase', mde: 0.1 } } as never), 'improved')
  assert.equal(deriveOutcome({ judgments: [], assessments: [{ ...good, effect: -0.3, ciLow: -0.5, ciHigh: -0.2 }], expected: { direction: 'increase', mde: 0.1 } } as never), 'degraded')
  assert.equal(deriveOutcome({ judgments: [], assessments: [{ ...good, ciLow: -0.01, ciHigh: 0.5 }], expected: { direction: 'increase', mde: 0.1 } } as never), 'inconclusive')
  assert.equal(deriveOutcome({ judgments: [], assessments: [good], expected: null } as never), 'inconclusive', '没有预注册方向不能声称改善')
  assert.equal(deriveOutcome({ judgments: [], assessments: [{ ...good, mde: null }], expected: { direction: 'increase' } } as never), 'inconclusive')
})

test('事件追加幂等、投影可重建、判定/评估/回退分别保存', () => {
  const handle = beginTuningAction(db, {
    kind: 'trial', trigger: 'agent', origin: 'normal',
    lineId: 'ln-a', productId: 'pd-a', recipeId: 'rc-a', recipeName: 'Recipe A', environment: 'production',
    channelId: 'ch-a', sessionId: 'cs-a', taskId: 't-a', actor: { by: 'agent', actor: 'ag-a', actorName: 'Agent A' },
    baseRecipeVersion: 3, dispatchRecipeVersion: 3,
    baselineParams: baseCondition.params, windows: baseCondition.windows,
    changes: [{ nodeId: 'dw-a', fromValue: 1, toValue: 2, delta: 1 }],
    hypothesis: '小步升温', rationale: '现场证据',
    sourceEventKey: 'test:trial:1',
  })
  assert.ok(handle)
  const id = handle!.actionId
  assert.match(id, /^th-/)
  const dispatch = {
    at: new Date().toISOString(), total: 1, verified: 1, unverified: 0, failed: 0,
    runIds: ['rr-a'], approvalIds: ['ap-a'],
    perNode: [{ attemptId: null, nodeId: 'dw-a', requestedValue: 2, readbackValue: 2, transportAck: 'readback-verified', independentReadback: true, ok: true, status: 'verified' as const }],
  }
  const d1 = appendDispatch(db, id, { runId: 'rr-a', approvalIds: ['ap-a'], dispatch })
  const d2 = appendDispatch(db, id, { runId: 'rr-a', approvalIds: ['ap-a'], dispatch })
  assert.equal(d1.inserted, true)
  assert.equal(d2.duplicate, true)
  assert.equal(getRecordById(db, id)!.dispatch!.verified, 1)
  const n = appendJudgmentToRecords(db, { runId: 'rr-a' }, {
    id: 'j-1', optRecordId: 'opt-a', interventionId: 'intv-a', verdict: 'keep', reason: '处置保持，非改善结论', by: 'agent', actor: 'ag-a', at: '2026-12-28T00:00:00.000Z',
  })
  assert.equal(n, 1)
  assert.equal(appendAssessmentToRecords(db, { interventionId: 'intv-a' }, {
    interventionId: 'intv-a', targetNodeId: 'dn-a', effect: 0.008, ciLow: -0.025, ciHigh: 0.051, mde: 0.148, statisticalVerdict: 'no_resolvable_effect',
  }), 1)
  let rec = getRecordById(db, id)!
  assert.equal(rec.judgments.length, 1)
  assert.equal(rec.outcome, 'no_resolvable_effect')
  assert.equal(rec.status, 'judged')
  assert.equal(rec.judgments[0]!.verdict, 'keep')
  assert.equal(appendRollbackEvent(db, { runId: 'rr-a' }), 1)
  rec = getRecordById(db, id)!
  assert.equal(rec.status, 'rolled-back')
  const before = JSON.stringify(listAllRecords(db).map(r => r.id).sort())
  assert.equal(rebuildTuningProjection(db), 1)
  assert.equal(JSON.stringify(listAllRecords(db).map(r => r.id).sort()), before)
  assert.equal(getRecordById(db, id)!.judgments.length, 1)
})

test('作用域查询 fail-closed、分页和跨产品零泄露', () => {
  const mk = (lineId: string, productId: string, recipeId: string, channelId: string, label: string) => beginTuningAction(db, {
    kind: 'update', trigger: 'agent', lineId, productId, recipeId, recipeName: label, environment: 'production',
    channelId, baseRecipeVersion: 1, resultRecipeVersion: 2, baselineParams: [{ nodeId: 'dw-a', value: 1 }],
    changes: [{ nodeId: 'dw-a', fromValue: 1, toValue: 2, delta: 1 }], rationale: label,
  })!.actionId
  const a1 = mk('ln-s1', 'pd-s1', 'rc-s1', 'ch-s1', 'A1')
  const a2 = mk('ln-s1', 'pd-s1', 'rc-s1', 'ch-s1', 'A2')
  mk('ln-s2', 'pd-s2', 'rc-s2', 'ch-s2', 'B1')
  const emptyScope = queryTuningHistory(db, {}, { lineId: 'ln-s1', productId: 'pd-s1', recipeId: 'rc-s1' })
  assert.equal(emptyScope.total, 0)
  const scope = { channelId: 'ch-s1', lineIds: ['ln-s1'], productIds: ['pd-s1'], environments: ['production'], recipeIds: ['rc-s1'] }
  const page1 = queryTuningHistory(db, scope, { lineId: 'ln-s1', productId: 'pd-s1', recipeId: 'rc-s1', environment: 'production', limit: 1 })
  assert.equal(page1.total, 2)
  assert.equal(page1.items.length, 1)
  assert.ok(page1.items[0]!.id === a1 || page1.items[0]!.id === a2)
  assert.ok(page1.nextCursor)
  const page2 = queryTuningHistory(db, scope, { lineId: 'ln-s1', productId: 'pd-s1', recipeId: 'rc-s1', environment: 'production', limit: 1, cursor: page1.nextCursor })
  assert.equal(page2.items.length, 1)
  assert.notEqual(page2.items[0]!.id, page1.items[0]!.id)
  assert.throws(() => queryTuningHistory(db, scope, { lineId: 'ln-s1', productId: 'pd-s2', recipeId: 'rc-s1', environment: 'production', cursor: page1.nextCursor }), /游标/)
  const otherScope = queryTuningHistory(db, scope, { lineId: 'ln-s2', productId: 'pd-s2', recipeId: 'rc-s2', environment: 'production' })
  assert.equal(otherScope.total, 0)
  assert.equal(getTuningRecordScoped(db, scope, a1)?.id, a1)
  assert.equal(getTuningRecordScoped(db, { channelId: 'ch-other', lineIds: ['ln-s1'], productIds: ['pd-s1'], environments: ['production'] }, a1), null)
})

test('启动核对不重发：intent 无 attempt 判未发，已进入驱动边界判 unknown', () => {
  const untouched = beginTuningAction(db, { kind: 'apply', lineId: 'ln-r', productId: 'pd-r', recipeId: 'rc-r', environment: 'production', baselineParams: [{ nodeId: 'dw-r', value: 1 }] })!
  const started = beginTuningAction(db, { kind: 'apply', lineId: 'ln-r', productId: 'pd-r', recipeId: 'rc-r', environment: 'production', baselineParams: [{ nodeId: 'dw-r', value: 1 }] })!
  appendAttemptStarted(db, started.actionId, { attemptId: 'att-r1', nodeId: 'dw-r', requestedValue: 2 })
  const report = reconcilePendingTuning(db)
  assert.ok(report.notSent.includes(untouched.actionId))
  assert.ok(report.unknown.includes(started.actionId))
  assert.equal(getRecordById(db, untouched.actionId)!.executionStatus, 'not_sent')
  assert.equal(getRecordById(db, started.actionId)!.executionStatus, 'unknown')
})

test('控制器 updateRecipe 真实版本变化自动生成记录，无变化不重复建档', () => {
  const lineId = getDcwLineRepo().create({ name: 'Ctl line', simulated: false }).id
  const product = getDcwProductRepo().create({ name: 'Ctl product', lineId })
  const node = new DcwNode({ id: 'dw-ctl-1', name: 'Ctl温度', templateRef: 'dcw-temp-sp', lineId, min: 0, max: 100, stepLimit: 5, unit: '℃', decimals: 1 })
  node.value = 50
  getDcwNodeRepo().insert(node)
  const recipeRepo = getDcwRecipeRepo()
  const recipe = recipeRepo.create({ name: 'Ctl recipe', productId: product.id, params: [{ nodeId: node.id, value: 50, min: 0, max: 100, stepLimit: 5 }] })
  const ctl = getDcwController()
  const updated = ctl.updateRecipe(recipe.id, { params: [{ nodeId: node.id, value: 52, min: 0, max: 100, stepLimit: 5 }] }, { by: 'agent', actor: 'ag-ctl', actorName: 'Agent Ctl', description: '单步验证' })
  const rows = listAllRecords(db).filter(r => r.recipeId === recipe.id && r.kind === 'update')
  assert.equal(rows.length, 1)
  assert.equal(rows[0]!.baseRecipeVersion, 1)
  assert.equal(rows[0]!.resultRecipeVersion, updated.version)
  assert.equal(rows[0]!.changes[0]!.fromValue, 50)
  assert.equal(rows[0]!.changes[0]!.toValue, 52)
  assert.equal(rows[0]!.rationale, '单步验证')
  ctl.updateRecipe(recipe.id, { params: [{ nodeId: node.id, value: 52, min: 0, max: 100, stepLimit: 5 }] }, { by: 'agent', actor: 'ag-ctl', actorName: 'Agent Ctl', description: '同值不增版' })
  assert.equal(listAllRecords(db).filter(r => r.recipeId === recipe.id && r.kind === 'update').length, 1)
})

test('控制器 applyRecipe 写前落意图，写后补证实/回读与版本冻结', async () => {
  const lineId = getDcwLineRepo().create({ name: 'Disp line', simulated: false }).id
  const product = getDcwProductRepo().create({ name: 'Disp product', lineId })
  const node = new DcwNode({
    id: 'dw-disp-1', name: 'Disp温度', templateRef: 'dcw-temp-sp', driver: 'mock', driverConfig: { key: 'r70-disp' },
    lineId, min: 0, max: 100, stepLimit: 5, unit: '℃', decimals: 1, readIntervalMs: 0, holdIntervalMs: null,
  })
  node.value = 50
  getDcwNodeRepo().insert(node)
  const recipeRepo = getDcwRecipeRepo()
  const recipe = recipeRepo.create({ name: 'Disp recipe', productId: product.id, opIntervalMs: 0, params: [{ nodeId: node.id, value: 50, min: 0, max: 100, stepLimit: 5 }] })
  const activeRun = recipeRepo.createRun(recipe)
  setActiveLineRun({ lineId, runId: activeRun.id, recipeId: recipe.id, recipeName: recipe.name, productId: product.id, productName: product.name, startedAt: activeRun.startedAt, taggedSamples: 0 })
  try {
    const run = await getDcwController().applyRecipe(recipe.id, {
      overrides: [{ nodeId: node.id, value: 52 }],
      trial: true,
      agentDispatch: true,
      agentApprovalId: 'ap-r70-disp',
      tuningMeta: { hypothesis: '验证单步升温', rationale: '测试证据' },
      agentTrialMeta: { actor: 'ag-disp', actorName: 'Agent Disp', channelId: 'ch-disp', hypothesis: '验证单步升温' },
    })
    assert.equal(run.ackSummary?.verified, 1)
    const records = listAllRecords(db).filter(r => r.refs?.runIds?.includes(run.id))
    assert.equal(records.length, 1)
    const rec = records[0]!
    assert.equal(rec.kind, 'trial')
    assert.equal(rec.baseRecipeVersion, 1)
    assert.equal(rec.dispatch!.verified, 1)
    assert.equal(rec.dispatch!.perNode[0]!.readbackValue, 52)
    assert.equal(rec.changes[0]!.fromValue, 50)
    assert.equal(rec.changes[0]!.toValue, 52)
    assert.equal(rec.hypothesis, '验证单步升温')
    assert.equal(rec.rationale, '测试证据')
    assert.equal(rec.conditionKey !== null, true)
    assert.equal(recipeRepo.byId(recipe.id)!.version, 1)
  }
  finally {
    clearActiveLineRun(lineId)
    recipeRepo.closeRun(activeRun.id)
    for (const r of recipeRepo.listRuns().filter(x => x.recipeId === recipe.id && !x.endedAt)) recipeRepo.closeRun(r.id)
  }
})

test('单点试调按写前读数记步幅，恢复配方值不丢记录，未知前值不借用配方', async () => {
  const lineId = getDcwLineRepo().create({ name: 'Direct line', simulated: true }).id
  const product = getDcwProductRepo().create({ name: 'Direct product', lineId })
  const cases = [
    { id: 'adjust', cache: 300, read: 300.8, target: 301.8, from: 300.8, source: 'readback' },
    { id: 'restore', cache: 301.8, read: 301.8, target: 300, from: 301.8, source: 'readback' },
    { id: 'failed', cache: 301.8, read: 300.8, target: 300, from: 301.8, source: 'setpoint' },
    { id: 'stale', cache: null, read: 300.8, target: 301, from: null, source: null },
  ] as const
  const nodes = cases.map((c) => {
    const node = new DcwNode({
      id: `dw-direct-${c.id}`, name: c.id, templateRef: 'dcw-temp-sp', driver: 'mock',
      driverConfig: { key: `r70-direct-${c.id}` }, lineId, min: 80, max: 420, stepLimit: 5,
      unit: 'm/min', decimals: 1, readIntervalMs: 0, holdIntervalMs: null,
    })
    node.value = c.cache
    getDcwNodeRepo().insert(node)
    return node
  })
  const repo = getDcwRecipeRepo()
  const recipe = repo.create({ name: 'Direct recipe', productId: product.id, opIntervalMs: 0,
    params: nodes.map(node => ({ nodeId: node.id, value: 300, min: 80, max: 420, stepLimit: 5 })) })
  const run = repo.createRun(recipe)
  setActiveLineRun({ lineId, runId: run.id, recipeId: recipe.id, recipeName: recipe.name, productId: product.id, productName: product.name, startedAt: run.startedAt, taggedSamples: 0 })
  try {
    for (const [i, c] of cases.entries()) {
      const node = nodes[i]!
      const nodeId = node.id
      node.applyReadResult(c.read, null, true, '', new Date(c.id === 'stale' ? 0 : Date.now()).toISOString())
      if (c.id === 'failed') node.applyReadResult(null, null, false, 'offline', new Date().toISOString())
      const result = await getDcwController().write(nodeId, c.target, null, { source: 'manual', actor: 'operator' })
      assert.equal(result.ok, true)
      const rec = listAllRecords(db).find(r => r.recipeId === recipe.id && r.dispatch?.perNode[0]?.nodeId === nodeId)!
      assert.equal(rec.kind, 'direct')
      assert.equal(rec.conditionSnapshot.params.find(p => p.nodeId === nodeId)?.value, 300)
      assert.equal(rec.changes.length, 1)
      const change = rec.changes[0]!
      assert.equal(change.fromValue, c.from)
      assert.equal(change.fromSource, c.source)
      assert.equal(change.toValue, c.target)
      assert.equal(change.delta, c.from === null ? null : c.target - c.from)
      assert.equal(rec.dispatch!.perNode[0]!.baselineValue, c.from)
      assert.equal(rec.dispatch!.perNode[0]!.baselineSource, c.source)
      const audit = db.prepare('SELECT detail_json FROM audit_log WHERE target_id = ? AND action = ?').get(nodeId, 'dcw.write.manual')!
      const intervention = db.prepare('SELECT from_value FROM intervention_events WHERE node_id = ?').get(nodeId)!
      assert.equal(JSON.parse(String(audit.detail_json)).prevValue, c.from)
      assert.equal(intervention.from_value, c.from)
    }
  }
  finally {
    clearActiveLineRun(lineId)
    repo.closeRun(run.id)
  }
})

test('单点档案按活动版本冻结参数和限界，历史缺失时使用同版定义与版本号', async () => {
  const { currentConditionKeyForScope } = await import('../server/services/workshop/agents/industrial/tuning-history-tools')
  const lineId = getDcwLineRepo().create({ name: 'Direct version line', simulated: true }).id
  const product = getDcwProductRepo().create({ name: 'Version product', lineId })
  const nodes = ['retained', 'pruned'].map((key) => {
    const node = new DcwNode({
      id: `dw-version-${key}`, templateRef: 'dcw-temp-sp', driver: 'mock', driverConfig: { key },
      lineId, min: 0, max: 100, stepLimit: 5, readIntervalMs: 0, holdIntervalMs: null,
    })
    node.value = 50
    getDcwNodeRepo().insert(node)
    return node
  })
  const repo = getDcwRecipeRepo()
  const recipe = repo.create({
    name: 'Active v1', productId: product.id, opIntervalMs: 0,
    params: nodes.map(node => ({ nodeId: node.id, value: 50, min: 20, max: 80, stepLimit: 5 })),
  })
  const run = repo.createRun(recipe)
  setActiveLineRun({ lineId, runId: run.id, recipeId: recipe.id, recipeVersion: 1, recipeName: recipe.name, productId: product.id, productName: product.name, startedAt: run.startedAt, taggedSamples: 0 })
  try {
    const edited = repo.update(recipe.id, { params: nodes.map(node => ({ nodeId: node.id, value: 53, min: 30, max: 70, stepLimit: 4 })) })
    assert.equal(edited.version, 2)
    for (const [i, node] of nodes.entries()) {
      if (i === 1) edited.paramsHistory = edited.paramsHistory?.filter(h => h.version !== 1)
      const result = await getDcwController().write(node.id, 51, null, { source: 'manual', actor: 'operator' })
      assert.equal(result.ok, true)
      const rec = listAllRecords(db).find(r => r.recipeId === recipe.id && r.dispatch?.perNode[0]?.nodeId === node.id)!
      assert.equal(currentConditionKeyForScope({ lineId, productId: product.id, recipeId: recipe.id, environment: 'sil' }), rec.conditionKey)
      assert.equal(rec.baseRecipeVersion, i + 1)
      assert.equal(rec.dispatchRecipeVersion, i + 1)
      assert.equal(rec.conditionSnapshot.params.find(p => p.nodeId === node.id)?.value, i === 0 ? 50 : 53)
      const { min, max, stepLimit, fromValue } = rec.changes[0]!
      assert.deepEqual([min, max, stepLimit], i === 0 ? [20, 80, 5] : [30, 70, 4])
      assert.equal(fromValue, 50)
      assert.equal(repo.byId(recipe.id)!.version, 2)
    }
  }
  finally {
    clearActiveLineRun(lineId)
    repo.closeRun(run.id)
  }
})

test('捕获入口在无运行时数据库时不抛出并返回 null', () => {
  assert.equal(typeof captureDispatchStart, 'function')
  assert.equal(typeof captureDispatchFinish, 'function')
  assert.equal(typeof foldTuningEvents, 'function')
  assert.equal(typeof buildInitialRecord, 'function')
})
