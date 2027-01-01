import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-recipe-approval-snapshot-'))
delete process.env.AW_BENCH_MODE

const { DcwNode } = await import('../server/services/workshop/dcw/dcw-node')
const { getDcwNodeRepo } = await import('../server/services/workshop/dcw/dcw-node.repo')
const { getDcwProductRepo } = await import('../server/services/workshop/dcw/dcw-product.repo')
const { getDcwRecipeRepo } = await import('../server/services/workshop/dcw/dcw-recipe.repo')
const { setActiveLineRun, clearActiveLineRun, getActiveLineRun, getAllActiveLineRuns } = await import('../server/services/workshop/dcw/line-run')
const { mockDcwDriver, mockState } = await import('../server/services/workshop/dcw/drivers/mock')
const { ensureDataDir } = await import('../shared/config/home.mjs')
const { DcwNodeRuntime } = await import('../server/services/workshop/dcw/dcw-runtime')
const { getAgentNodeBindingRepo } = await import('../server/services/workshop/agents/node-bindings.repo')
const { getToolApprovals } = await import('../server/services/workshop/agents/tool-approvals')
const { toolRecipeApply, toolRecipeTrial, toolRecipeRollback } = await import('../server/services/workshop/agents/industrial/ops-tools')
const { runWithExecutionScope } = await import('../server/services/workshop/agents/execution-scope')
const { getDcwController } = await import('../server/services/workshop/dcw/dcw-controller')
const { getDcwLineRepo } = await import('../server/services/workshop/dcw/dcw-line.repo')
const { dcwControlGovernedInternal } = await import('../server/services/workshop/agents/industrial/dcw-tools')
const { toolRecipePropose } = await import('../server/services/workshop/agents/industrial/recipe-propose-tools')
const { getRecipeRollBackManager } = await import('../server/services/workshop/dcw/recipe-rollback-manager')
const { configureAmlRuntime } = await import('../server/services/workshop/aml/runtime')
const { latestIntervention } = await import('../server/services/workshop/aml/intervention-ledger')
const { toolLineStop } = await import('../server/services/workshop/agents/industrial/line-tools')
const { openWorkshopDb } = await import('../server/services/workshop/db/database')
const { createAlarmEventRepo, createApprovalHistoryRepo, createApprovalRequestRepo, createAuditRepo } = await import('../server/services/workshop/db/ops.repo')
const { bindOpsRepos } = await import('../server/services/workshop/ops/ops')

const db = openWorkshopDb(join(process.env.AW_HOME!, 'recipe-approval-snapshot.sqlite'))
configureAmlRuntime(db)
bindOpsRepos({
  approvalHistory: createApprovalHistoryRepo(db),
  alarmEvents: createAlarmEventRepo(db),
  audit: createAuditRepo(db),
  approvalRequests: createApprovalRequestRepo(db),
})

function fixture(id: string, lineId = `ln-${id}`, values = [50, 60]) {
  const agentId = `ag-${id}`
  const nodes = values.map((value, i) => {
    const node = new DcwNode({
      id: `dw-${id}-${i}`, templateRef: 'dcw-temp-sp', driver: 'mock',
      driverConfig: { key: `${id}-${i}` }, min: 0, max: 100, unit: 'C', decimals: 1,
      lineId, readIntervalMs: 0, holdIntervalMs: null,
    })
    getDcwNodeRepo().insert(node)
    return { node, value }
  })
  const product = getDcwProductRepo().create({ name: `Product ${id}`, lineId })
  const recipes = getDcwRecipeRepo()
  const recipe = recipes.create({
    name: `Recipe ${id}`, productId: product.id, opIntervalMs: 0,
    params: nodes.map(({ node, value }) => ({ nodeId: node.id, value })),
  })
  getAgentNodeBindingRepo().bind(agentId, recipe.id, 'recipe', 'manual')
  const run = recipes.createRun(recipe)
  setActiveLineRun({
    lineId, runId: run.id, recipeId: recipe.id, recipeName: recipe.name,
    productId: product.id, productName: product.name, startedAt: run.startedAt, taggedSamples: 0,
  })
  return {
    agentId, nodes, recipe,
    cleanup() {
      clearActiveLineRun(lineId)
      for (const active of getAllActiveLineRuns().filter(run => run.recipeId === recipe.id)) clearActiveLineRun(active.lineId)
      for (const r of recipes.listRuns().filter(r => r.recipeId === recipe.id && !r.endedAt)) recipes.closeRun(r.id)
      getToolApprovals().cancelAllForAgent(agentId, 'Local test completed')
    },
  }
}

async function pendingCard(agentId: string) {
  for (let i = 0; i < 50; i++) {
    const card = getToolApprovals().listPending(agentId)[0]
    if (card) return card
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.fail('recipe operation did not create a pending approval')
}

for (const change of ['pause', 'trip', 'batch'] as const) {
  test(`final read cannot race a gateway or PLC state change: ${change}`, async (t) => {
    const { __setLiveStateFetcherForTests, __resetLiveStateForTests, checkLiveGate } = await import('../server/services/workshop/dcw/recipe-write-guard')
    const f = fixture(`during-read-${change}`)
    const controller = getDcwController()
    const node = f.nodes[0]!.node
    const write = t.mock.method(mockDcwDriver, 'write', mockDcwDriver.write)
    t.after(() => {
      controller.running = true
      __resetLiveStateForTests()
      f.cleanup()
    })
    let tripCode = 0
    __setLiveStateFetcherForTests(async () => ({ snapshot: { ts: Date.now(), state: 3, link: { state: 'ok' }, tripCode } }))
    assert.equal((await checkLiveGate(node.lineId)).ok, true)
    mockState.__dcwMockPlc!.set(String(node.driverConfig.key), 50)
    const prior = await controller.readRecipeTargets(node.lineId, [{ nodeId: node.id }])
    const read = controller.readNow.bind(controller)
    t.mock.method(controller, 'readNow', async (id: string) => {
      const result = await read(id)
      if (change === 'pause') controller.running = false
      if (change === 'trip') tripCode = 1
      if (change === 'batch') clearActiveLineRun(node.lineId)
      return result
    })
    await assert.rejects(controller.write(node.id, 50.5, 'batch', { source: 'agent', actor: f.agentId }, undefined, undefined, prior), /暂停|运行态|目标变化/)
    assert.equal(write.mock.callCount(), 0)
  })
}

for (const [route, stage] of [['trial', 'approval'], ['apply', 'approval'], ['trial', 'driver'], ['trial', 'confirmed']] as const) {
  test(`recipe_${route} checks proposal and measured values at ${stage}`, async (t) => {
    const { proposeParameterAdjustment } = await import('../server/services/workshop/experience/parameter-proposal')
    const { createMemoryRepo } = await import('../server/services/workshop/db/memory.repo')
    const { recordParameterClaim } = await import('../server/services/workshop/experience/claims')
    const { setVersionState } = await import('../server/services/workshop/experience/versions')
    const { collectInterventionFact } = await import('../server/services/workshop/runtime/memory/reflect-collector')
    const { seedJudgedIntervention } = await import('./helpers/rsi-intervention')
    const { recordWriteIntent } = await import('../server/services/workshop/dcw/write-attempt-ledger')
    const lineId = getDcwLineRepo().create({ name: `Proposal ${route}`, simulated: true }).id
    const f = fixture(`proposal-${route}-${stage}`, lineId, [50])
    t.after(f.cleanup)
    const node = f.nodes[0]!.node
    const scope = { ...executionFence(f.agentId).scope, channelId: `channel-${route}-${stage}` }
    const channelId = scope.channelId
    const now = new Date().toISOString()
    db.prepare(`INSERT OR IGNORE INTO channels (id, name, description, scenario_prompt, llm_json, workspace, enabled, version, line_id, created_at, updated_at)
      VALUES (?, 'Proposal', '', '', '', '{}', 1, 1, ?, ?, ?)`).run(channelId, lineId, now, now)
    const memories = createMemoryRepo(db)
    for (const index of [1, 2]) {
      const id = `test-${route}-${stage}-${index}`
      seedJudgedIntervention(db, id, f.recipe.id, { fromValue: 50.5, toValue: 50, noSnapshot: true })
      const attempt = recordWriteIntent(db, { nodeId: node.id, lineId, payloadHash: 'test', payload: { simulated: true } })
      db.prepare('UPDATE intervention_events SET channel_id = ?, line_id = ?, node_id = ?, product_id = ?, recipe_revision = ?, attempt_id = ? WHERE id = ?')
        .run(channelId, lineId, node.id, f.recipe.productId, '1', attempt, id)
      const fact = collectInterventionFact(db, id)!
      const memory = memories.upsertExperience({
        channelId, agentId: f.agentId, kind: 'experience', title: id, titleFts: id, content: id, importance: 0.7,
        dedupKey: id, evidence: { interventionEventId: id }, scopeKind: 'line', scopeKey: lineId, status: 'validated',
      })
      const claim = recordParameterClaim(db, { memoryId: memory.id, fact })!
      setVersionState(db, claim.versionId, { lifecycle: 'validated', deployment: 'active' }, 'reviewer')
    }
    const suggestion = proposeParameterAdjustment(db, {
      channelId, lineId, productId: f.recipe.productId, recipeId: f.recipe.id, recipeRevision: '1',
      actor: f.agentId, currentValues: { [node.id]: 50.5 },
    }).suggestions[0]
    assert.ok(suggestion)
    const write = t.mock.method(mockDcwDriver, 'write', mockDcwDriver.write)
    const before = getDcwRecipeRepo().listRuns().length
    const args = { recipe_id: f.recipe.id, proposal_id: suggestion.id, expected: { ...suggestion.expected } }
    const dispatch = () => runWithExecutionScope(scope, () => route === 'trial'
      ? toolRecipeTrial(f.agentId, { ...args, hypothesis: 'Test withdrawal', params: [{ node_id: node.id, value: 50 }] })
      : toolRecipeApply(f.agentId, { ...args, reason: 'Test withdrawal' }))
    mockState.__dcwMockPlc!.set(String(node.driverConfig.key), 51)
    assert.match((await dispatch()).text, /实读前值/)
    assert.equal(getToolApprovals().listPending(f.agentId).length, 0)
    mockState.__dcwMockPlc!.set(String(node.driverConfig.key), 50.5)
    args.expected.targetNodeId = 'other-metric'
    assert.match((await dispatch()).text, /目标节点/)
    assert.equal(getToolApprovals().listPending(f.agentId).length, 0)
    args.expected = { ...suggestion.expected }
    const pending = dispatch()
    const card = await pendingCard(f.agentId)
    const withdraw = () => db.prepare('UPDATE parameter_proposals SET status = ? WHERE id = ?').run('rejected', suggestion.id)
    if (stage === 'approval') withdraw()
    if (stage === 'driver') {
      const controller = getDcwController()
      const read = controller.readNow.bind(controller)
      let checks = 0
      t.mock.method(controller, 'readNow', async (id: string) => {
        const result = await read(id)
        if (id === node.id && ++checks === 2) withdraw()
        return result
      })
    }
    getToolApprovals().decide(card.id, true, '', 'local-owner')
    const out = await pending
    const status = db.prepare('SELECT status FROM parameter_proposals WHERE id = ?').get(suggestion.id)?.status
    if (stage === 'confirmed') {
      assert.equal(out.isError, undefined, out.text)
      assert.equal(write.mock.callCount(), 1)
      assert.equal(status, 'dispatched')
      return
    }
    assert.equal(out.isError, true)
    assert.match(out.text, /rejected/)
    assert.equal(write.mock.callCount(), 0)
    assert.equal(status, 'rejected')
    if (stage === 'approval') assert.equal(getDcwRecipeRepo().listRuns().length, before)
  })
}

test('recipe_trial after rebinding uses the independent current setpoint for approval, step and rollback anchor', async (t) => {
  const f = fixture('rebind-readback')
  t.after(f.cleanup)
  const node = f.nodes[0]!.node
  node.value = 50
  node.readValue = 45
  node.stepLimit = 0.5
  getDcwController().bind(node.id, null)
  mockState.__dcwMockPlc!.set(String(node.driverConfig.key), 50.4)
  const result = toolRecipeTrial(f.agentId, {
    recipe_id: f.recipe.id, params: [{ node_id: node.id, value: 50.9 }], hypothesis: 'Use the observed setpoint after rebinding',
  })
  const card = await pendingCard(f.agentId)
  assert.match(card.detail, /50\.4→50\.9/)
  assert.equal((card.payload as { params: Array<{ from: number }> }).params[0]!.from, 50.4)
  assert.equal(node.value, null, 'reading the target must not resume hold writes')
  getToolApprovals().decide(card.id, true, '', 'local-owner')
  const out = await result
  assert.equal(out.isError, undefined, out.text)
  assert.equal(getRecipeRollBackManager().journal({ nodeId: node.id })[0]?.prevValue, 50.4)
  assert.equal(f.recipe.params[0]!.value, 50, 'the stored recipe remains the frozen baseline')
})

for (const change of ['setpoint', 'device', 'register'] as const) {
  test(`recipe_apply refuses the whole batch before the first write on ${change} drift`, async (t) => {
    const f = fixture(`device-drift-${change}`)
    t.after(f.cleanup)
    const write = t.mock.method(mockDcwDriver, 'write', mockDcwDriver.write)
    const previous = getDcwRecipeRepo().listRuns().length
    const node = f.nodes[1]!.node
    mockState.__dcwMockPlc!.set(String(node.driverConfig.key), 59.6)
    const result = toolRecipeApply(f.agentId, { recipe_id: f.recipe.id, reason: 'Verify the physical target before dispatch' })
    const card = await pendingCard(f.agentId)
    assert.match(card.detail, /59\.6→60/)
    if (change === 'setpoint') mockState.__dcwMockPlc!.set(String(node.driverConfig.key), 59.9)
    if (change === 'device') node.deviceIds = ['new-device']
    if (change === 'register') node.driverConfig.key = 'new-register'
    getToolApprovals().decide(card.id, true, '', 'local-owner')
    const out = await result
    assert.equal(out.isError, true)
    assert.match(out.text, /漂移|变更/)
    assert.equal(write.mock.callCount(), 0)
    assert.equal(getDcwRecipeRepo().listRuns().length, previous)
  })
}

test('recipe_propose ignores caller-supplied setpoint and unit, then rechecks the chosen target', async (t) => {
  const f = fixture('propose-live-target')
  t.after(f.cleanup)
  const node = f.nodes[0]!.node
  const write = t.mock.method(mockDcwDriver, 'write', mockDcwDriver.write)
  mockState.__dcwMockPlc!.set(String(node.driverConfig.key), 50.4)
  const result = toolRecipePropose(f.agentId, {
    recipe_id: f.recipe.id,
    packages: [{ name: 'Trial', params: [{ node_id: node.id, from: 99, unit: 'm', to: 50.9, basis: 'test', exp_ref: 'test' }] }],
  })
  const card = await pendingCard(f.agentId)
  const param = (card.payload as { packages: Array<{ params: Array<{ from: number, unit: string }> }> }).packages[0]!.params[0]!
  assert.equal(param.from, 50.4)
  assert.equal(param.unit, node.unit)
  mockState.__dcwMockPlc!.set(String(node.driverConfig.key), 50.2)
  getToolApprovals().decide(card.id, true, '', 'local-owner', '', 0)
  const out = await result
  assert.equal(out.isError, true)
  assert.match(out.text, /漂移/)
  assert.equal(write.mock.callCount(), 0)
})

test('recipe_trial cannot use a cached read or stored value after independent read failure', async (t) => {
  const f = fixture('no-independent-read')
  t.after(f.cleanup)
  const node = f.nodes[0]!.node
  node.value = 50
  node.readValue = 50
  node.lastReadAt = new Date().toISOString()
  t.mock.method(getDcwController(), 'readNow', async () => ({ ok: false, value: null, raw: null, at: new Date().toISOString(), message: 'offline' }))
  const out = await toolRecipeTrial(f.agentId, {
    recipe_id: f.recipe.id, params: [{ node_id: node.id, value: 50.4 }], hypothesis: 'Fail closed with stale observations',
  })
  assert.equal(out.isError, true)
  assert.match(out.text, /独立回读/)
  assert.equal(getToolApprovals().listPending(f.agentId).length, 0)
})

for (const stale of [false, true]) {
  test(`superseding an open rollback preserves its verdict and actor (stale=${stale})`, (t) => {
    const f = fixture(`preserve-rollback-${stale}`)
    t.after(f.cleanup)
    const node = f.nodes[0]!.node
    const manager = getRecipeRollBackManager()
    const previous = manager.afterWrite(node, 50.9, 50.4, { source: 'agent', actor: f.agentId, channelId: 'trial' }, null)
    assert.ok(previous?.recordId)
    const judged = manager.judge(previous.recordId, 'rollback', 'Long-window deterioration', 'agent', f.agentId)
    assert.equal(judged.status, 'open')
    const verdict = { ...judged.judge }
    if (stale) t.mock.method(manager, 'isStale', () => true)
    const restore = { source: 'agent' as const, actor: 'restore', channelId: stale ? 'replacement' : 'trial' }
    manager.beforeWrite(node, 50.4, restore)
    assert.equal(manager.openRecordOfNode(node.id)?.id, previous.recordId)
    manager.afterWrite(node, 50.4, 50.9, restore, null)
    const closed = manager.records({ nodeId: node.id }).find(r => r.id === previous.recordId)!
    assert.equal(closed.status, 'superseded')
    assert.deepEqual(closed.judge, verdict)
  })
}

for (const change of ['version-and-params', 'version-only', 'params-without-version'] as const) {
  test(`recipe_apply rejects ${change} changed during pending approval without actuation`, async (t) => {
    const f = fixture(`stale-${change}`)
    t.after(f.cleanup)
    const driverWrite = t.mock.method(mockDcwDriver, 'write', mockDcwDriver.write)
    const runCount = getDcwRecipeRepo().listRuns().length
    const result = toolRecipeApply(f.agentId, { recipe_id: f.recipe.id, reason: 'Local snapshot consistency test' })
    const card = await pendingCard(f.agentId)
    assert.match(card.detail, /v1/)
    assert.deepEqual((card.payload as { params: Array<{ to: number }> }).params.map(p => p.to), [50, 60])
    if (change === 'version-and-params') {
      getDcwRecipeRepo().update(f.recipe.id, { params: f.recipe.params.map(p => ({ ...p, value: p.value + 1 })) })
    }
    else if (change === 'version-only') {
      f.recipe.version = 2
    }
    else {
      f.recipe.params[1]!.value = 75
      assert.equal(f.recipe.version, 1, 'parameter equality must also be checked independently of version')
    }
    getToolApprovals().decide(card.id, true, 'Approve only the displayed parameters', 'local-owner', 'Local owner')
    const out = await result
    assert.equal(out.isError, true)
    assert.match(out.text, /配方.*变更|快照.*不一致/)
    assert.match(out.text, /重新提交 recipe_apply/)
    assert.equal(driverWrite.mock.callCount(), 0, 'stale approval must never call the mock PLC driver')
    assert.equal(getDcwRecipeRepo().listRuns().length, runCount, 'stale approval must not create an execution batch')
    for (const { node } of f.nodes) assert.equal(node.value, null)
    assert.equal(getToolApprovals().historyList().find(a => a.id === card.id)?.decidedBy, 'local-owner')
  })
}

for (const change of ['line', 'product', 'recipe', 'run'] as const) {
  test(`recipe_apply rejects a ${change} context change during pending approval without actuation`, async (t) => {
    const f = fixture(`stale-context-${change}`)
    t.after(f.cleanup)
    const driverWrite = t.mock.method(mockDcwDriver, 'write', mockDcwDriver.write)
    const result = toolRecipeApply(f.agentId, { recipe_id: f.recipe.id, reason: 'Bind approval to its active production context' })
    const card = await pendingCard(f.agentId)
    const approvedContext = (card.payload as { context: { lineId: string, runId: string, recipeId: string, productId: string } }).context
    const active = getActiveLineRun(f.recipe.lineId)!
    assert.deepEqual(approvedContext, {
      lineId: f.recipe.lineId,
      runId: active.runId,
      recipeId: f.recipe.id,
      productId: f.recipe.productId,
    })

    if (change === 'line') {
      clearActiveLineRun(active.lineId)
      setActiveLineRun({ ...active, lineId: `${active.lineId}-rebound` })
    }
    else if (change === 'product') {
      setActiveLineRun({ ...active, productId: `${active.productId}-rebound` })
    }
    else if (change === 'recipe') {
      setActiveLineRun({ ...active, recipeId: `${active.recipeId}-rebound` })
    }
    else {
      getDcwRecipeRepo().closeRun(active.runId)
      const replacement = getDcwRecipeRepo().createRun(f.recipe)
      setActiveLineRun({ ...active, runId: replacement.id, startedAt: replacement.startedAt })
    }
    const runCountAfterContextChange = getDcwRecipeRepo().listRuns().length

    getToolApprovals().decide(card.id, true, 'Approve the displayed context only', 'local-owner')
    const out = await result
    assert.equal(out.isError, true)
    assert.match(out.text, /已批准.*(上下文已变化|授权已失效)/)
    assert.equal(driverWrite.mock.callCount(), 0, `${change} context change must be refused before mock PLC actuation`)
    assert.equal(getDcwRecipeRepo().listRuns().length, runCountAfterContextChange, `${change} context change must not create an execution batch`)
    for (const { node } of f.nodes) assert.equal(node.value, null)
  })
}

for (const change of ['line', 'product', 'recipe', 'run'] as const) {
  test(`recipe_trial rejects a ${change} context change during pending approval without actuation`, async (t) => {
    const f = fixture(`trial-stale-context-${change}`)
    t.after(f.cleanup)
    const driverWrite = t.mock.method(mockDcwDriver, 'write', mockDcwDriver.write)
    const result = toolRecipeTrial(f.agentId, {
      recipe_id: f.recipe.id,
      params: f.nodes.map(({ node, value }) => ({ node_id: node.id, value: value + 5 })),
      hypothesis: 'Bind the recipe-trial approval to its active production context',
    })
    const card = await pendingCard(f.agentId)
    const approvedContext = (card.payload as { context: { lineId: string, runId: string, recipeId: string, productId: string } }).context
    const active = getActiveLineRun(f.recipe.lineId)!
    assert.deepEqual(approvedContext, {
      lineId: f.recipe.lineId,
      runId: active.runId,
      recipeId: f.recipe.id,
      productId: f.recipe.productId,
    })

    if (change === 'line') {
      clearActiveLineRun(active.lineId)
      setActiveLineRun({ ...active, lineId: `${active.lineId}-rebound` })
    }
    else if (change === 'product') {
      setActiveLineRun({ ...active, productId: `${active.productId}-rebound` })
    }
    else if (change === 'recipe') {
      setActiveLineRun({ ...active, recipeId: `${active.recipeId}-rebound` })
    }
    else {
      getDcwRecipeRepo().closeRun(active.runId)
      const replacement = getDcwRecipeRepo().createRun(f.recipe)
      setActiveLineRun({ ...active, runId: replacement.id, startedAt: replacement.startedAt })
    }
    const runCountAfterContextChange = getDcwRecipeRepo().listRuns().length

    getToolApprovals().decide(card.id, true, 'Approve the displayed context only', 'local-owner')
    const out = await result
    assert.equal(out.isError, true)
    assert.match(out.text, /已批准.*(上下文已变化|授权已失效)/)
    assert.equal(driverWrite.mock.callCount(), 0, `${change} context change must be refused before mock PLC actuation`)
    assert.equal(getDcwRecipeRepo().listRuns().length, runCountAfterContextChange, `${change} context change must not create a trial execution record`)
    for (const { node } of f.nodes) assert.equal(node.value, null)
  })
}

for (const change of ['line', 'product', 'recipe', 'run'] as const) {
  test(`recipe_rollback(dispatch=true) rejects a ${change} context change during pending approval without actuation`, async (t) => {
    const f = fixture(`rollback-stale-context-${change}`)
    t.after(f.cleanup)
    const driverWrite = t.mock.method(mockDcwDriver, 'write', mockDcwDriver.write)
    const currentParams = f.recipe.params.map(p => ({ ...p, value: p.value + 5 }))
    getDcwRecipeRepo().update(f.recipe.id, { params: currentParams })
    assert.equal(f.recipe.version, 2, 'the fixture must retain v1 as an actual rollback target')
    assert.deepEqual(
      getDcwRecipeRepo().versions(f.recipe.id).find(version => version.version === 1)?.params.map(p => p.value),
      [50, 60],
      'rollback target v1 must contain the original recipe parameters',
    )

    const result = toolRecipeRollback(f.agentId, {
      recipe_id: f.recipe.id,
      version: 1,
      dispatch: true,
      reason: 'Bind a unified rollback to its active production context',
    })
    const card = await pendingCard(f.agentId)
    const approvedContext = (card.payload as { context: { lineId: string, runId: string, recipeId: string, productId: string } }).context
    const active = getActiveLineRun(f.recipe.lineId)!
    assert.deepEqual(approvedContext, {
      lineId: f.recipe.lineId,
      runId: active.runId,
      recipeId: f.recipe.id,
      productId: f.recipe.productId,
    })
    if (change === 'line') {
      clearActiveLineRun(active.lineId)
      setActiveLineRun({ ...active, lineId: `${active.lineId}-rebound` })
    }
    else if (change === 'product') {
      setActiveLineRun({ ...active, productId: `${active.productId}-rebound` })
    }
    else if (change === 'recipe') {
      setActiveLineRun({ ...active, recipeId: `${active.recipeId}-rebound` })
    }
    else {
      getDcwRecipeRepo().closeRun(active.runId)
      const replacement = getDcwRecipeRepo().createRun(f.recipe)
      setActiveLineRun({ ...active, runId: replacement.id, startedAt: replacement.startedAt })
    }
    const runCountAfterContextChange = getDcwRecipeRepo().listRuns().length

    getToolApprovals().decide(card.id, true, 'Approve the displayed context only', 'local-owner')
    const out = await result
    assert.equal(out.isError, true)
    assert.match(out.text, /已批准.*(上下文已变化|授权已失效)/)
    assert.equal(driverWrite.mock.callCount(), 0, `${change} context change must be refused before mock PLC actuation`)
    assert.equal(getDcwRecipeRepo().listRuns().length, runCountAfterContextChange, `${change} context change must not create a rollback execution record`)
    for (const { node } of f.nodes) assert.equal(node.value, null)
  })
}

test('recipe_apply rejects an active-context change before the post-approval dispatch continuation', async (t) => {
  const f = fixture('post-recheck')
  t.after(f.cleanup)
  const driverWrite = t.mock.method(mockDcwDriver, 'write', mockDcwDriver.write)
  const runsBefore = getDcwRecipeRepo().listRuns().length
  const g = globalThis as unknown as { __workshopManager?: unknown }
  const previousManager = g.__workshopManager
  t.after(() => {
    g.__workshopManager = previousManager
  })
  let rechecked = false
  let approved = false
  g.__workshopManager = {
    deps: {
      repos: {
        channelAgents: { findById() {
          if (!approved) return undefined
          rechecked = true
          queueMicrotask(() => {
            const active = getActiveLineRun(f.recipe.lineId)!
            setActiveLineRun({ ...active, productId: `${active.productId}-changed` })
          })
          return undefined
        } },
      },
    },
  }
  const result = toolRecipeApply(f.agentId, { recipe_id: f.recipe.id, reason: 'Check the last await before dispatch' })
  const card = await pendingCard(f.agentId)
  approved = true
  getToolApprovals().decide(card.id, true, '', 'local-owner')
  const out = await result
  assert.equal(rechecked, true)
  assert.equal(out.isError, true)
  assert.match(out.text, /上下文已变化/)
  assert.equal(driverWrite.mock.callCount(), 0)
  assert.equal(getDcwRecipeRepo().listRuns().length, runsBefore)
})

for (const mode of ['empty', 'transport', 'legacy', 'readback', 'conflict'] as const) {
  test(`recipe_apply uses explicit write evidence with missing or stale ACK summary: ${mode}`, async (t) => {
    const f = fixture(`ack-${mode}`)
    t.after(f.cleanup)
    const run = getDcwRecipeRepo().listRuns().find(r => r.recipeId === f.recipe.id)!
    run.results = f.nodes.map(({ node, value }) => ({
      nodeId: node.id, templateRef: node.templateRef, value, ok: true, message: 'accepted',
      ...(mode === 'readback' ? { ack: 'readback-verified' as const, readback: value } : {}),
      ...(mode === 'transport' ? { ack: 'transport-ack' as const } : {}),
    }))
    if (mode === 'empty') run.results = []
    delete run.ackSummary
    if (mode === 'conflict') run.ackSummary = { verified: 2, unverified: 0, failed: 0, total: 2 }
    t.mock.method(getDcwController(), 'applyRecipe', async () => run)
    const request = toolRecipeApply(f.agentId, { recipe_id: f.recipe.id, reason: 'Verify batch receipt' })
    const card = await pendingCard(f.agentId)
    getToolApprovals().decide(card.id, true, 'Checked', 'local-owner')
    const out = await request
    if (mode === 'readback') {
      assert.equal(out.isError, undefined)
      assert.match(out.text, /全部设备证实\(2\/2/)
    }
    else {
      assert.equal(out.isError, true)
      assert.doesNotMatch(out.text, /全部设备证实/)
      assert.match(out.text, mode === 'empty' ? /无参数回执/ : /未证实 2/)
    }
  })
}

for (const outcome of ['success', 'revoked-before', 'revoked-after', 'partial', 'failed', 'missing-ack'] as const) {
  test(`approved rollback with an existing session override checks the new definition before PLC dispatch (${outcome})`, async (t) => {
    const { createChannelRepo } = await import('../server/services/workshop/db/channel.repo')
    const { createChannelSessionRepo } = await import('../server/services/workshop/db/channel-session.repo')
    const { createSessionBindingOverrideRepo } = await import('../server/services/workshop/db/session-binding.repo')
    const { canonicalJson, canonicalHash } = await import('../shared/context/hash')
    const { recipeDefinitionHash } = await import('../server/services/workshop/agents/industrial/recipe-snapshot')
    const { runWithDeferredIndustrialApproval } = await import('../server/services/workshop/agents/industrial/deferred-approval')
    const { setPlatformNoticeSink } = await import('../server/services/workshop/runtime/platform-notice')
    const f = fixture(`rollback-override-${outcome}`)
    t.after(f.cleanup)
    const write = mockDcwDriver.write
    const driverWrite = t.mock.method(mockDcwDriver, 'write', async (input: Parameters<typeof write>[0]) => {
      if (outcome === 'failed' || (outcome === 'partial' && input.eng === 60))
        return { ok: false, message: 'write failed', raw: input.eng, readback: null }
      if (outcome === 'missing-ack')
        return { ok: true, message: 'accepted without readback', raw: input.eng, readback: null, ack: 'transport-ack' as const }
      return write(input)
    })
    getDcwRecipeRepo().update(f.recipe.id, { params: f.recipe.params.map(p => ({ ...p, value: p.value + 5 })) })
    const channelId = createChannelRepo(db).create({ name: f.agentId }).id
    const sessionId = createChannelSessionRepo(db).create({ channelId, memberMap: {} }).id
    const productId = f.recipe.productId!
    const lineId = f.recipe.lineId!
    const binding = { schemaVersion: 1, channelId, productId, lineId, revision: 1, recipeIds: [f.recipe.id] }
    const repo = createSessionBindingOverrideRepo(db)
    assert.ok(repo.save({ sessionId, revision: 1, expectedRevision: 0, bindingJson: canonicalJson(binding), bindingHash: canonicalHash(binding), updatedBy: 'initial' }))
    const sessionScope = {
      sessionId, productId, lineId, bindingSnapshotRevision: 1, bindingSnapshotHash: canonicalHash(binding),
      recipes: [{ id: f.recipe.id, version: 2, contentHash: recipeDefinitionHash(f.recipe) }],
    }
    const receipt = Promise.withResolvers<import('../server/services/workshop/runtime/platform-notice').PlatformNotice>()
    setPlatformNoticeSink({
      claim: () => false,
      deliver(notice) {
        receipt.resolve(notice)
        return true
      },
    })
    t.after(() => setPlatformNoticeSink(undefined as never))
    const signal = new AbortController().signal
    const scope = { channelId, agentId: f.agentId, taskId: 'task', assignmentGeneration: 1, executionLeaseId: 'lease', signal, runtimeSignal: signal, assertActive: () => {} }
    const result = await runWithExecutionScope(scope, () => runWithDeferredIndustrialApproval({
      tool: 'recipe_rollback', sessionId, assertActive: (id) => {
        if (f.recipe.version === 2) return assert.equal(id, undefined)
        if (outcome === 'revoked-before' || (outcome === 'revoked-after' && driverWrite.mock.callCount())) throw new Error('lease revoked')
        assert.equal(id, f.recipe.id)
        assert.equal(repo.get(sessionId)?.revision, 2)
        assert.equal(sessionScope.recipes[0]!.version, 3)
      },
    }, () => toolRecipeRollback(f.agentId, { recipe_id: f.recipe.id, version: 1, dispatch: true, reason: 'Restore v1' }, sessionScope)))
    assert.match(result.text, /awaiting_approval/)
    const card = await pendingCard(f.agentId)
    assert.equal(driverWrite.mock.callCount(), 0)
    getToolApprovals().decide(card.id, true, 'Restore the original parameters', 'local-owner')
    const notice = await receipt.promise
    assert.equal(notice.kind, 'tool-result')
    assert.equal(notice.ok, outcome === 'success', notice.summary)
    assert.equal(notice.dcwContinuation?.active, !outcome.startsWith('revoked'), notice.summary)
    assert.equal(f.recipe.version, 3)
    assert.deepEqual(driverWrite.mock.calls.map(c => c.arguments[0].eng), outcome === 'revoked-before' ? [] : outcome === 'revoked-after' ? [50] : [50, 60])
    if (outcome === 'revoked-before') assert.match(notice.summary, /回退定义已保存.*lease revoked/)
    if (outcome === 'revoked-after') assert.match(notice.summary, /设备可能已变化|未取得完整设备回执/)
    if (outcome === 'failed') assert.match(notice.summary, /0\/2 参数成功/)
    if (outcome === 'partial') assert.match(notice.summary, /设备证实 1\/2/)
    if (outcome === 'missing-ack') assert.match(notice.summary, /未证实 2/)
  })
}

test('recipe_apply dispatches the unchanged approved batch through the mock driver and readback', async (t) => {
  const f = fixture('unchanged')
  t.after(f.cleanup)
  const driverWrite = t.mock.method(mockDcwDriver, 'write', mockDcwDriver.write)
  const result = toolRecipeApply(f.agentId, { recipe_id: f.recipe.id, reason: 'Dispatch the displayed batch' })
  const card = await pendingCard(f.agentId)
  assert.equal((card.payload as { recipeVersion: number }).recipeVersion, 1)
  assert.equal(driverWrite.mock.callCount(), 0, 'manual recipe binding must wait for the owner decision')
  getToolApprovals().decide(card.id, true, 'Checked the displayed batch', 'local-owner', 'Local owner')
  const out = await result
  assert.equal(out.isError, undefined)
  assert.match(out.text, /v1.*全部设备证实\(2\/2/)
  assert.match(out.text, /模拟驱动仅验证模拟状态回读/)
  assert.match(out.text, /Checked the displayed batch/)
  assert.deepEqual(driverWrite.mock.calls.map(c => c.arguments[0].eng), [50, 60])
  assert.deepEqual(f.nodes.map(({ node }) => node.value), [50, 60])
  for (const { node, value } of f.nodes) assert.equal(mockState.__dcwMockPlc!.get(String(node.driverConfig.key)), value)
  const dispatched = getDcwRecipeRepo().listRuns().filter(r => r.recipeId === f.recipe.id).at(-1)!
  assert.deepEqual(dispatched.paramsSnapshot?.map(p => p.value), [50, 60])
  assert.deepEqual(dispatched.ackSummary, { verified: 2, unverified: 0, failed: 0, total: 2 })
  assert.equal(getToolApprovals().historyList().find(a => a.id === card.id)?.status, 'approved')
})

test('recipe_apply keeps the approved values when the shared recipe mutates after the first write starts', async (t) => {
  const f = fixture('in-flight')
  t.after(f.cleanup)
  const write = mockDcwDriver.write
  const driverWrite = t.mock.method(mockDcwDriver, 'write', async (input: Parameters<typeof mockDcwDriver.write>[0]) => {
    if (input.eng === 50) {
      f.recipe.params[1]!.value = 75
      f.recipe.version = 2
      f.recipe.name = 'Changed during dispatch'
    }
    return write(input)
  })
  const result = toolRecipeApply(f.agentId, { recipe_id: f.recipe.id, reason: 'Check the frozen batch during asynchronous writes' })
  const card = await pendingCard(f.agentId)
  getToolApprovals().decide(card.id, true, '', 'local-owner')
  const out = await result
  assert.equal(out.isError, undefined)
  assert.match(out.text, /Recipe in-flight.*v1.*全部设备证实\(2\/2/)
  assert.deepEqual(driverWrite.mock.calls.map(c => c.arguments[0].eng), [50, 60], 'the second write must use its approved copy')
  assert.equal(f.recipe.params[1]!.value, 75, 'the shared definition really changed during the write')
  const dispatched = getDcwRecipeRepo().listRuns().filter(r => r.recipeId === f.recipe.id).at(-1)!
  assert.deepEqual(dispatched.paramsSnapshot?.map(p => p.value), [50, 60])
  assert.deepEqual(dispatched.results.map(r => r.value), [50, 60])
})

test('recipe_apply still checks current node limits after approval and before driver actuation', async (t) => {
  const f = fixture('current-limits')
  t.after(f.cleanup)
  const driverWrite = t.mock.method(mockDcwDriver, 'write', mockDcwDriver.write)
  const result = toolRecipeApply(f.agentId, { recipe_id: f.recipe.id, reason: 'Current constraints remain authoritative' })
  const card = await pendingCard(f.agentId)
  for (const { node } of f.nodes) node.max = 40
  getToolApprovals().decide(card.id, true, '', 'local-owner')
  const out = await result
  assert.equal(out.isError, true)
  assert.match(out.text, /未生效参数\(2\)/)
  assert.equal(driverWrite.mock.callCount(), 0, 'approved values outside the current node limits must still be refused')
})

test('recipe_apply preserves manual denial without creating a batch or writing controls', async (t) => {
  const f = fixture('denied')
  t.after(f.cleanup)
  const driverWrite = t.mock.method(mockDcwDriver, 'write', mockDcwDriver.write)
  const runCount = getDcwRecipeRepo().listRuns().length
  const result = toolRecipeApply(f.agentId, { recipe_id: f.recipe.id, reason: 'Owner may decline the proposed batch' })
  const card = await pendingCard(f.agentId)
  getToolApprovals().decide(card.id, false, 'Observe first', 'local-owner')
  assert.match((await result).text, /人工未批准.*Observe first/)
  assert.equal(driverWrite.mock.callCount(), 0)
  assert.equal(getDcwRecipeRepo().listRuns().length, runCount)
})

function executionFence(agentId: string) {
  const abort = new AbortController()
  let valid = true
  return {
    abort,
    revoke: () => { valid = false },
    scope: {
      taskId: 'task-test', agentId, channelId: 'channel-test', assignmentGeneration: 1,
      executionLeaseId: 'lease-test', signal: abort.signal,
      assertActive() {
        if (!valid || abort.signal.aborted) throw new Error('execution lease revoked')
      },
    },
  }
}

test('revoked execution fence refuses batch creation and rollback definition changes', async (t) => {
  const f = fixture('fence-before-batch')
  t.after(f.cleanup)
  getDcwRecipeRepo().update(f.recipe.id, { params: f.recipe.params.map(p => ({ ...p, value: p.value + 5 })) })
  const version = f.recipe.version
  const runs = getDcwRecipeRepo().listRuns().length
  const write = t.mock.method(mockDcwDriver, 'write', mockDcwDriver.write)
  const fence = executionFence(f.agentId)
  fence.revoke()
  await assert.rejects(getDcwController().applyRecipe(f.recipe.id, { agentDispatch: true, executionScope: fence.scope }), /lease revoked/)
  await assert.rejects(getDcwController().rollbackRecipeAndDispatch(f.recipe.id, { version: 1, agentDispatch: true, executionScope: fence.scope }), /lease revoked/)
  assert.equal(f.recipe.version, version)
  assert.equal(getDcwRecipeRepo().listRuns().length, runs)
  assert.equal(write.mock.callCount(), 0)
})

for (const operation of ['apply', 'trial', 'rollback', 'propose'] as const) {
  test(`recipe ${operation} stops after in-flight cancellation and reports an indeterminate write`, async (t) => {
    const f = fixture(`fence-${operation}`)
    t.after(f.cleanup)
    if (operation === 'rollback') getDcwRecipeRepo().update(f.recipe.id, { params: f.recipe.params.map(p => ({ ...p, value: p.value + 5 })) })
    const fence = executionFence(f.agentId)
    let release!: () => void
    let started!: () => void
    const startedPromise = new Promise<void>((resolve) => {
      started = resolve
    })
    const released = new Promise<void>((resolve) => {
      release = resolve
    })
    const write = t.mock.method(mockDcwDriver, 'write', async (input) => {
      started()
      await released
      return { ok: true, message: 'device acknowledged', raw: input.eng, readback: input.eng, ack: 'readback-verified' as const }
    })
    const result = runWithExecutionScope(fence.scope, () => operation === 'apply'
      ? toolRecipeApply(f.agentId, { recipe_id: f.recipe.id, reason: 'Test cancellation' })
      : operation === 'trial'
        ? toolRecipeTrial(f.agentId, { recipe_id: f.recipe.id, hypothesis: 'Test cancellation', params: f.nodes.map(({ node, value }) => ({ node_id: node.id, value })) })
        : operation === 'rollback'
          ? toolRecipeRollback(f.agentId, { recipe_id: f.recipe.id, version: 1, dispatch: true, reason: 'Test cancellation' })
          : toolRecipePropose(f.agentId, { recipe_id: f.recipe.id, packages: [{ name: 'Test package', params: f.nodes.map(({ node, value }) => ({ node_id: node.id, to: value, basis: 'test', exp_ref: 'test' })) }] }))
    const card = await pendingCard(f.agentId)
    getToolApprovals().decide(card.id, true, '', 'local-owner', '', operation === 'propose' ? 0 : undefined)
    await startedPromise
    fence.abort.abort()
    release()
    const out = await result
    assert.equal(out.isError, true)
    assert.doesNotMatch(out.text, /全部设备证实|产线仍在运行旧参数/)
    assert.equal(write.mock.callCount(), 1)
    const run = getDcwRecipeRepo().listRuns().filter(r => r.recipeId === f.recipe.id).at(-1)!
    assert.deepEqual(run.ackSummary, { verified: 0, unverified: 1, failed: 1, total: 2 })
    assert.match(run.results[0]!.message, /已进入驱动.*不确定/)
    const history = getDcwRecipeRepo().historyList(100).find(entry => entry.recipeRunId === run.id && entry.nodeId === f.nodes[0]!.node.id)
    assert.equal(history?.ok, false)
    assert.equal(history?.ack, 'unverified')
    assert.match(history?.message ?? '', /状态不确定/)
    const journal = getRecipeRollBackManager().journal({ nodeId: f.nodes[0]!.node.id })
    assert.equal(journal.length, 1, 'an accepted driver write must remain in the rollback journal')
    assert.equal(journal[0]!.newValue, run.results[0]!.value)
    const intervention = latestIntervention(f.nodes[0]!.node.id)
    assert.equal(intervention?.ack, 'readback-verified', 'ledger records the actual driver ACK')
    assert.equal(intervention?.actualValue, run.results[0]!.value)
    assert.equal(run.results[0]!.verify?.verdict, 'unverified')
    assert.match(run.results[1]!.message, /未下发/)
  })
}

test('active execution fence allows the complete approved recipe batch', async (t) => {
  const f = fixture('fence-active')
  t.after(f.cleanup)
  const fence = executionFence(f.agentId)
  const write = t.mock.method(mockDcwDriver, 'write', mockDcwDriver.write)
  const result = runWithExecutionScope(fence.scope, () => toolRecipeApply(f.agentId, { recipe_id: f.recipe.id, reason: 'Active fence control' }))
  const card = await pendingCard(f.agentId)
  getToolApprovals().decide(card.id, true, '', 'local-owner')
  const out = await result
  assert.equal(out.isError, undefined)
  assert.match(out.text, /全部设备证实/)
  assert.equal(write.mock.callCount(), 2)
})

test('line start stops its recipe batch after a lease is revoked in flight', async (t) => {
  const line = getDcwLineRepo().create({ name: 'Fence line start' })
  const product = getDcwProductRepo().create({ name: 'Fence start product', lineId: line.id })
  const nodes = [50, 60].map((value, index) => {
    const node = new DcwNode({ id: `start-fence-${index}`, templateRef: 'dcw-temp-sp', driver: 'mock', min: 0, max: 100, lineId: line.id, readIntervalMs: 0, holdIntervalMs: 1 })
    getDcwNodeRepo().insert(node)
    return { nodeId: node.id, value }
  })
  const recipe = getDcwRecipeRepo().create({ name: 'Fence start recipe', productId: product.id, params: nodes })
  t.after(() => {
    clearActiveLineRun(line.id)
  })
  const fence = executionFence('lead')
  let release!: () => void
  let started!: () => void
  const ready = new Promise<void>((resolve) => {
    started = resolve
  })
  const wait = new Promise<void>((resolve) => {
    release = resolve
  })
  const write = t.mock.method(mockDcwDriver, 'write', async (input) => {
    started()
    await wait
    return { ok: true, message: 'ack', raw: input.eng, readback: input.eng, ack: 'readback-verified' as const }
  })
  const pending = getDcwController().lineStart(line.id, recipe.id, undefined, fence.scope)
  await ready
  fence.revoke()
  release()
  const run = await pending
  assert.equal(write.mock.callCount(), 1)
  assert.deepEqual(run.ackSummary, { verified: 0, unverified: 1, failed: 1, total: 2 })
  assert.match(run.results[0]!.message, /不确定/)
  assert.match(run.results[1]!.message, /未下发/)
  assert.equal(getActiveLineRun(line.id), null)
  assert.ok(getDcwRecipeRepo().runById(run.id)?.endedAt)
  assert.equal(getRecipeRollBackManager().journal({ nodeId: nodes[0]!.nodeId }).length, 1)
  assert.equal(latestIntervention(nodes[0]!.nodeId)?.ack, 'readback-verified')
  await new Promise(resolve => setTimeout(resolve, 650))
  assert.equal(write.mock.callCount(), 1, 'closed run must not send hold writes')
})

test('revoked line start does not stop a replacement run', async (t) => {
  const line = getDcwLineRepo().create({ name: 'Fence replacement line' })
  const product = getDcwProductRepo().create({ name: 'Fence replacement product', lineId: line.id })
  const node = new DcwNode({ id: 'start-replacement-node', templateRef: 'dcw-temp-sp', driver: 'mock', min: 0, max: 100, lineId: line.id, readIntervalMs: 0 })
  getDcwNodeRepo().insert(node)
  const recipe = getDcwRecipeRepo().create({ name: 'Fence replacement recipe', productId: product.id, params: [{ nodeId: node.id, value: 50 }] })
  t.after(() => {
    clearActiveLineRun(line.id)
  })
  const fence = executionFence('replacement-lead')
  let release!: () => void
  let started!: () => void
  const ready = new Promise<void>((resolve) => {
    started = resolve
  })
  const wait = new Promise<void>((resolve) => {
    release = resolve
  })
  t.mock.method(mockDcwDriver, 'write', async (input) => {
    started()
    await wait
    return { ok: true, message: 'ack', raw: input.eng, readback: input.eng, ack: 'readback-verified' as const }
  })
  const pending = getDcwController().lineStart(line.id, recipe.id, undefined, fence.scope)
  await ready
  const original = getActiveLineRun(line.id)!
  const replacement = getDcwRecipeRepo().createRun(recipe)
  setActiveLineRun({ ...original, runId: replacement.id, startedAt: replacement.startedAt })
  fence.revoke()
  release()
  const run = await pending
  assert.equal(getActiveLineRun(line.id)?.runId, replacement.id)
  assert.equal(getDcwRecipeRepo().runById(replacement.id)?.endedAt, null)
  assert.ok(getDcwRecipeRepo().runById(run.id)?.endedAt)
  assert.equal(latestIntervention(node.id)?.recipeRunId, run.id)
})

test('optimization governed write returns indeterminate after cancellation in driver', async (t) => {
  const f = fixture('fence-optimization')
  t.after(f.cleanup)
  const fence = executionFence(f.agentId)
  let release!: () => void
  let started!: () => void
  const ready = new Promise<void>((resolve) => {
    started = resolve
  })
  const wait = new Promise<void>((resolve) => {
    release = resolve
  })
  const write = t.mock.method(mockDcwDriver, 'write', async (input) => {
    started()
    await wait
    return { ok: true, message: 'ack', raw: input.eng, readback: input.eng, ack: 'readback-verified' as const }
  })
  const pending = runWithExecutionScope(fence.scope, () => dcwControlGovernedInternal(f.agentId, { node_id: f.nodes[0]!.node.id, value: 50, hypothesis: 'Test fence', task_id: 'untrusted-task' }))
  const card = await pendingCard(f.agentId)
  getToolApprovals().decide(card.id, true, '', 'local-owner')
  await ready
  fence.revoke()
  release()
  const out = await pending
  assert.equal(out.isError, true)
  assert.match(out.text, /已进入驱动.*不确定/)
  assert.equal(write.mock.callCount(), 1)
  const node = f.nodes[0]!.node
  const journal = getRecipeRollBackManager().journal({ nodeId: node.id })
  assert.equal(journal.length, 1)
  assert.equal(journal[0]!.newValue, 50)
  assert.equal(journal[0]!.actor, f.agentId)
  assert.equal(journal[0]!.taskId, fence.scope.taskId)
  const intervention = latestIntervention(node.id)
  assert.equal(intervention?.ack, 'readback-verified')
  assert.equal(intervention?.actualValue, 50)
  assert.equal(intervention?.actor, f.agentId)
  assert.equal(node.value, 50)
  assert.equal(node.holdBlocked, true, 'late verified acknowledgement must not authorize automatic hold after revocation')
  assert.equal(DcwNode.fromRow(node.toRow()).holdBlocked, true)
  await assert.rejects(getDcwController().write(node.id, 51, null, { source: 'agent', actor: f.agentId }), /间隔|保持窗口/)
  assert.equal(write.mock.callCount(), 1, 'accepted in-flight write must retain its cooldown')
})

test('cancelled write preserves a transport-only driver acknowledgement without inventing readback', async (t) => {
  const f = fixture('fence-transport')
  t.after(f.cleanup)
  const node = f.nodes[0]!.node
  const fence = executionFence(f.agentId)
  let release!: () => void
  let started!: () => void
  const ready = new Promise<void>((resolve) => {
    started = resolve
  })
  const wait = new Promise<void>((resolve) => {
    release = resolve
  })
  t.mock.method(mockDcwDriver, 'write', async (input) => {
    started()
    await wait
    return { ok: true, message: 'transport accepted', raw: input.eng, readback: null, ack: 'transport-ack' as const }
  })
  const pending = getDcwController().write(node.id, 50, null, { source: 'agent', actor: f.agentId, taskId: fence.scope.taskId }, fence.scope)
  await ready
  fence.abort.abort()
  release()
  const outcome = await pending
  assert.equal(outcome.ok, false)
  assert.equal(outcome.ack, 'unverified')
  assert.equal(outcome.driverOutcome?.ok, true)
  assert.equal(outcome.driverOutcome?.ack, 'transport-ack')
  assert.equal(getRecipeRollBackManager().journal({ nodeId: node.id }).length, 1)
  const intervention = latestIntervention(node.id)
  assert.equal(intervention?.ack, 'transport-ack')
  assert.equal(intervention?.actualValue, null)
  await assert.rejects(getDcwController().write(node.id, 51, null, { source: 'agent', actor: f.agentId }), /间隔|保持窗口/)
})

test('uncertain in-flight transport failure blocks heartbeat through restart until a verified write', async (t) => {
  const f = fixture('fence-hold-uncertain')
  t.after(f.cleanup)
  const node = f.nodes[0]!.node
  node.holdIntervalMs = 1
  node.applyWriteResult(40, true, 'previous verified value', '2026-10-01T00:00:00.000Z')
  const fence = executionFence(f.agentId)
  let notifyStarted!: () => void
  let release!: () => void
  const ready = new Promise<void>((resolve) => {
    notifyStarted = resolve
  })
  const wait = new Promise<void>((resolve) => {
    release = resolve
  })
  const driver = t.mock.method(mockDcwDriver, 'write', async (input) => {
    const rows = JSON.parse(readFileSync(join(ensureDataDir(), 'dcws.json'), 'utf8')) as Array<{ id: string, holdBlocked: boolean }>
    assert.equal(rows.find(row => row.id === node.id)?.holdBlocked, true, 'interlock must persist before driver invocation')
    notifyStarted()
    await wait
    return { ok: false, message: 'transport timeout after send', raw: input.eng, readback: null, ack: 'unverified' as const }
  })
  const pending = getDcwController().write(node.id, 50, 'run-hold-uncertain', { source: 'recipe', actor: 'test' }, fence.scope)
  await ready
  fence.abort.abort()
  release()
  const outcome = await pending
  assert.equal(outcome.ok, false)
  assert.equal(outcome.ack, 'unverified')
  assert.equal(node.value, 40)
  assert.equal(node.holdBlocked, true)
  assert.equal(node.toView().holdBlocked, true)
  assert.match(node.lastError ?? '', /保写已暂停/)
  await new Promise(resolve => setTimeout(resolve, 650))
  assert.equal(driver.mock.callCount(), 1, 'active line must not resend the previous value')
  const restored = DcwNode.fromRow(JSON.parse(readFileSync(join(ensureDataDir(), 'dcws.json'), 'utf8')).find((row: { id: string }) => row.id === node.id))
  assert.equal(restored.holdBlocked, true)
  const holdWrite = t.mock.fn(async () => ({ ok: true, message: 'unexpected hold', raw: null, readback: null }))
  const runtime = new DcwNodeRuntime(restored, {
    running: () => true,
    defaults: () => ({ holdIntervalMs: 1, readIntervalMs: 0 }),
    lineActive: () => true,
    executeWrite: holdWrite,
    executeRead: async () => ({ ok: true, value: 40, raw: 40, message: 'read', at: new Date().toISOString() }),
  })
  runtime.tick(Date.now())
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(holdWrite.mock.callCount(), 0, 'restart must preserve the hold interlock')
  restored.applyReadResult(40, 40, true, 'ordinary read', new Date().toISOString())
  assert.equal(restored.holdBlocked, true, 'an unrelated read cannot clear the interlock')
  driver.mock.mockImplementation(async input => ({ ok: true, message: 'transport accepted', raw: input.eng, readback: null, ack: 'transport-ack' as const }))
  await getDcwController().write(node.id, 45, 'run-hold-uncertain', { source: 'recipe', actor: 'test' })
  assert.equal(node.holdBlocked, true, 'transport acknowledgement alone cannot clear the interlock')
  driver.mock.mockImplementation(async input => ({ ok: true, message: 'verified', raw: input.eng, readback: input.eng, ack: 'readback-verified' as const }))
  await getDcwController().write(node.id, 45, 'run-hold-uncertain', { source: 'recipe', actor: 'test' })
  assert.equal(node.holdBlocked, false)
  assert.equal(node.value, 45)
  const recovered = DcwNode.fromRow(node.toRow())
  const recoveredRuntime = new DcwNodeRuntime(recovered, {
    running: () => true,
    defaults: () => ({ holdIntervalMs: 1, readIntervalMs: 0 }),
    lineActive: () => true,
    executeWrite: holdWrite,
    executeRead: async () => ({ ok: true, value: 45, raw: 45, message: 'read', at: new Date().toISOString() }),
  })
  recoveredRuntime.tick(Date.now())
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(holdWrite.mock.callCount(), 0, 'a restart must not replay a previously verified setpoint')
})

test('transport-ack write releases the hold only after the observed DAQ follows the target', async (t) => {
  const f = fixture('fence-hold-observe')
  t.after(f.cleanup)
  const { getTsdb } = await import('../server/services/workshop/daq/storage')
  const node = f.nodes[0]!.node
  node.holdObserve = { daqId: 'dn-observe-1', tolerance: 1, timeoutMs: 2500 }
  t.mock.method(mockDcwDriver, 'write', async input => ({ ok: true, message: 'transport accepted', raw: input.eng, readback: null, ack: 'transport-ack' as const }))
  await getDcwController().write(node.id, 45, 'run-observe', { source: 'recipe', actor: 'test' })
  assert.equal(node.holdBlocked, true, 'broker ACK alone must not release the hold')
  // 独立 DAQ 观测跟随(点时间晚于写发起)→ 设备生效证据成立,保写解除
  await getTsdb().writeSamples([{ nodeId: 'dn-observe-1', tsMs: Date.now(), value: 45, state: 'ok' }])
  const deadline = Date.now() + 5000
  while (node.holdBlocked && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(node.holdBlocked, false, 'observed DAQ following the target must release the hold')
  assert.equal(node.lastError, null)
  assert.equal(DcwNode.fromRow(node.toRow()).holdBlocked, false, 'the release must persist in the snapshot')
  // 观测证据可恢复当前进程的保写，重启不得继承该资格。
  const holdWrite = t.mock.fn(async () => ({ ok: true, message: 'hold write', raw: null, readback: null }))
  const runtime = new DcwNodeRuntime(DcwNode.fromRow(node.toRow()), {
    running: () => true,
    defaults: () => ({ holdIntervalMs: 1, readIntervalMs: 0 }),
    lineActive: () => true,
    executeWrite: holdWrite,
    executeRead: async () => ({ ok: true, value: 45, raw: 45, message: 'read', at: new Date().toISOString() }),
  })
  runtime.tick(Date.now())
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(holdWrite.mock.callCount(), 0, 'observation evidence cannot restore hold authority across restart')
})

test('transport-ack hold stays blocked with a surfaced reason when the observation never follows', async (t) => {
  const f = fixture('fence-hold-observe-timeout')
  t.after(f.cleanup)
  const node = f.nodes[0]!.node
  node.holdObserve = { daqId: 'dn-observe-2', timeoutMs: 400 }
  t.mock.method(mockDcwDriver, 'write', async input => ({ ok: true, message: 'transport accepted', raw: input.eng, readback: null, ack: 'transport-ack' as const }))
  await getDcwController().write(node.id, 45, 'run-observe-timeout', { source: 'recipe', actor: 'test' })
  assert.equal(node.holdBlocked, true)
  await new Promise(resolve => setTimeout(resolve, 1500))
  assert.equal(node.holdBlocked, true, 'no observation evidence must keep the hold interlock')
  assert.match(node.lastError ?? '', /观测证实超时/, 'the timeout reason must be surfaced, not silent')
  const restored = DcwNode.fromRow(node.toRow())
  assert.equal(restored.holdBlocked, true)
  const holdWrite = t.mock.fn(async () => ({ ok: true, message: 'unexpected hold', raw: null, readback: null }))
  const runtime = new DcwNodeRuntime(restored, {
    running: () => true,
    defaults: () => ({ holdIntervalMs: 1, readIntervalMs: 0 }),
    lineActive: () => true,
    executeWrite: holdWrite,
    executeRead: async () => ({ ok: true, value: 45, raw: 45, message: 'read', at: new Date().toISOString() }),
  })
  runtime.tick(Date.now())
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(holdWrite.mock.callCount(), 0, 'unverified transport-ack must keep the heartbeat suspended')
})

test('transport-ack without an observe declaration keeps the hold and surfaces the gap', async (t) => {
  const f = fixture('fence-hold-observe-missing')
  t.after(f.cleanup)
  const node = f.nodes[0]!.node
  assert.equal(node.holdObserve, null)
  t.mock.method(mockDcwDriver, 'write', async input => ({ ok: true, message: 'transport accepted', raw: input.eng, readback: null, ack: 'transport-ack' as const }))
  await getDcwController().write(node.id, 45, 'run-observe-missing', { source: 'recipe', actor: 'test' })
  assert.equal(node.holdBlocked, true, 'broker ACK alone cannot clear the interlock')
  assert.match(node.lastError ?? '', /未配置观测证实/, 'the missing evidence standard must be explicit')
})

test('stale observation evidence from before the write cannot release the hold', async (t) => {
  const f = fixture('fence-hold-observe-stale')
  t.after(f.cleanup)
  const { getTsdb } = await import('../server/services/workshop/daq/storage')
  const node = f.nodes[0]!.node
  node.holdObserve = { daqId: 'dn-observe-4', tolerance: 1, timeoutMs: 600 }
  t.mock.method(mockDcwDriver, 'write', async input => ({ ok: true, message: 'transport accepted', raw: input.eng, readback: null, ack: 'transport-ack' as const }))
  await getDcwController().write(node.id, 45, 'run-observe-stale', { source: 'recipe', actor: 'test' })
  // 写之前就等于目标的旧点:不构成「跟随」证据
  await getTsdb().writeSamples([{ nodeId: 'dn-observe-4', tsMs: Date.now() - 5000, value: 45, state: 'ok' }])
  await new Promise(resolve => setTimeout(resolve, 1500))
  assert.equal(node.holdBlocked, true, 'a pre-write sample must not count as evidence')
  assert.match(node.lastError ?? '', /观测证实超时/)
})

test('a newer transport-ack write supersedes the in-flight observation and verifies against its own target', async (t) => {
  const f = fixture('fence-hold-observe-supersede')
  t.after(f.cleanup)
  const { getTsdb } = await import('../server/services/workshop/daq/storage')
  const node = f.nodes[0]!.node
  node.holdObserve = { daqId: 'dn-observe-5', tolerance: 1, timeoutMs: 2500 }
  t.mock.method(mockDcwDriver, 'write', async input => ({ ok: true, message: 'transport accepted', raw: input.eng, readback: null, ack: 'transport-ack' as const }))
  await getDcwController().write(node.id, 45, 'run-observe-a', { source: 'recipe', actor: 'test' })
  await getDcwController().write(node.id, 50, 'run-observe-b', { source: 'recipe', actor: 'test' })
  assert.equal(node.holdBlocked, true)
  // 设备跟随新目标 B=50:只有 B 的观测代际能证实解除
  await getTsdb().writeSamples([{ nodeId: 'dn-observe-5', tsMs: Date.now(), value: 50, state: 'ok' }])
  const deadline = Date.now() + 5000
  while (node.holdBlocked && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(node.holdBlocked, false, 'the latest write observation must release the hold')
  assert.equal(node.value, 50)
})

test('holdObserve survives a dense sample window: sliding poll reads the newest point, not the 50th-oldest', async (t) => {
  const f = fixture('fence-hold-observe-slide')
  t.after(f.cleanup)
  const { getTsdb } = await import('../server/services/workshop/daq/storage')
  const node = f.nodes[0]!.node
  node.holdObserve = { daqId: 'dn-observe-slide', tolerance: 1, timeoutMs: 2500 }
  t.mock.method(mockDcwDriver, 'write', async input => ({ ok: true, message: 'transport accepted', raw: input.eng, readback: null, ack: 'transport-ack' as const }))
  await getDcwController().write(node.id, 45, 'run-observe-slide', { source: 'recipe', actor: 'test' })
  // 密集采样:写后 1.5s 内落 60 点(25ms 节拍),前 54 点未跟随、末 6 点跟随 ——
  // 旧实现固定 fromMs + ASC LIMIT 50 会把 latest 钉在第 50 个最旧点(未跟随)→ 误判超时。
  const atMs = Date.parse(node.lastAttemptAt ?? new Date().toISOString())
  const rows = Array.from({ length: 60 }, (_, i) => ({
    nodeId: 'dn-observe-slide',
    tsMs: atMs + 20 + i * 25,
    value: i < 54 ? 0 : 45,
    state: 'ok',
  }))
  await getTsdb().writeSamples(rows)
  const deadline = Date.now() + 5000
  while (node.holdBlocked && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(node.holdBlocked, false, 'sliding poll must reach the newest following sample despite a >50-sample window')
  assert.equal(node.lastError, null)
})

test('write refuses driver invocation when the hold interlock cannot be persisted', async (t) => {
  const f = fixture('fence-hold-persist-fail')
  t.after(f.cleanup)
  const node = f.nodes[0]!.node
  node.value = 40
  const repo = getDcwNodeRepo()
  t.mock.method(repo, 'flushNow', () => false)
  const driver = t.mock.method(mockDcwDriver, 'write', mockDcwDriver.write)
  await assert.rejects(getDcwController().write(node.id, 45, 'run-persist-fail', { source: 'recipe', actor: 'test' }), /无法持久化/)
  assert.equal(driver.mock.callCount(), 0)
  assert.equal(node.holdBlocked, true)
  assert.equal(node.value, 40)
})

test('line_stop rechecks the task lease after approval and asynchronous lead lookup', async (t) => {
  const line = getDcwLineRepo().create({ name: 'Fence stop line' })
  const product = getDcwProductRepo().create({ name: 'Fence stop product', lineId: line.id })
  const node = new DcwNode({ id: 'stop-fence-node', templateRef: 'dcw-temp-sp', driver: 'mock', min: 0, max: 100, lineId: line.id })
  getDcwNodeRepo().insert(node)
  const recipe = getDcwRecipeRepo().create({ name: 'Fence stop recipe', productId: product.id, params: [{ nodeId: node.id, value: 50 }] })
  const run = getDcwRecipeRepo().createRun(recipe)
  setActiveLineRun({ lineId: line.id, runId: run.id, recipeId: recipe.id, recipeName: recipe.name, productId: product.id, productName: product.name, startedAt: run.startedAt, taggedSamples: 0 })
  const fence = executionFence('stop-lead')
  const g = globalThis as unknown as { __workshopManager?: unknown }
  const previous = g.__workshopManager
  let lookups = 0
  g.__workshopManager = {
    deps: { repos: { channels: { findById() {
      lookups++
      if (lookups === 2) queueMicrotask(() => fence.revoke())
      return { leadAgentId: 'stop-lead', lineId: line.id }
    } } } },
  }
  t.after(() => {
    g.__workshopManager = previous
    clearActiveLineRun(line.id)
    getToolApprovals().cancelAllForAgent('stop-lead', 'test cleanup')
  })
  const stop = t.mock.method(getDcwController(), 'lineStop', getDcwController().lineStop)
  const pending = runWithExecutionScope(fence.scope, () => toolLineStop('stop-lead', { reason: 'Check lease after approval' }, 'stop-channel'))
  const card = await pendingCard('stop-lead')
  getToolApprovals().decide(card.id, true, '', 'local-owner')
  const result = await pending
  assert.equal(lookups, 2)
  assert.equal(result.isError, true)
  assert.match(result.text, /lease revoked/)
  assert.equal(stop.mock.callCount(), 0)
  assert.equal(getActiveLineRun(line.id)?.runId, run.id)
})
