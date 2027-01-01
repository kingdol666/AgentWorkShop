import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-settling-dispatch-'))
delete process.env.AW_BENCH_MODE
delete process.env.DAQ_TSDB_URL
delete process.env.AW_LINE_SETTLING_FILE
delete process.env.AW_TRIAL_INTERVAL_MS

const { DcwNode } = await import('../server/services/workshop/dcw/dcw-node')
const { getDcwNodeRepo } = await import('../server/services/workshop/dcw/dcw-node.repo')
const { getDcwProductRepo } = await import('../server/services/workshop/dcw/dcw-product.repo')
const { getDcwLineRepo } = await import('../server/services/workshop/dcw/dcw-line.repo')
const { getDcwRecipeRepo } = await import('../server/services/workshop/dcw/dcw-recipe.repo')
const { getRecipeRollBackManager } = await import('../server/services/workshop/dcw/recipe-rollback-manager')
const { getDcwController } = await import('../server/services/workshop/dcw/dcw-controller')
const { resolveTrialIntervalMs } = await import('../server/services/workshop/dcw/dcw-controller/recipes')
const { checkSettlingInterval, settlingBusy, checkSettlingGate, recordSettlingAction } = await import('../server/services/workshop/dcw/settling-gate')
const { setActiveLineRun, clearActiveLineRun } = await import('../server/services/workshop/dcw/line-run')
const { mockDcwDriver, mockState } = await import('../server/services/workshop/dcw/drivers/mock')
const { getAgentNodeBindingRepo } = await import('../server/services/workshop/agents/node-bindings.repo')
const { getToolApprovals } = await import('../server/services/workshop/agents/tool-approvals')
const { toolRecipeApply, toolRecipeTrial, toolLineContext } = await import('../server/services/workshop/agents/industrial/ops-tools')
const { toolRecipePropose } = await import('../server/services/workshop/agents/industrial/recipe-propose-tools')
const { dcwControlGovernedInternal } = await import('../server/services/workshop/agents/industrial/dcw-tools')
const { configureAmlRuntime } = await import('../server/services/workshop/aml/runtime')
const { openWorkshopDb } = await import('../server/services/workshop/db/database')
const { DaqNode } = await import('../server/services/workshop/daq/daq-node')
const { getDaqNodeRepo } = await import('../server/services/workshop/daq/daq-node.repo')
const { getTsdb, waitForTsdb } = await import('../server/services/workshop/daq/storage')

configureAmlRuntime(openWorkshopDb(join(process.env.AW_HOME!, 'dispatch.sqlite')))
await waitForTsdb()
const ctrl = getDcwController()

async function fixture(t: TestContext, id: string, options: { stopped?: boolean, spike?: boolean } = {}) {
  const agent = 'ag-' + id
  const lineId = getDcwLineRepo().create({ name: 'Test ' + id, simulated: true }).id
  const product = getDcwProductRepo().create({ name: 'Test ' + id, lineId })
  const nodes = [50, 60].map((value, i) => {
    const key = id + '-' + i
    const node = new DcwNode({
      id: 'dw-' + key, lineId, templateRef: 'dcw-temp-sp', driver: 'mock',
      driverConfig: { key }, min: 0, max: 100, unit: 'C', decimals: 1,
      readIntervalMs: 0, holdIntervalMs: 0,
    })
    getDcwNodeRepo().insert(node)
    mockState.__dcwMockPlc!.set(key, value)
    return { nodeId: node.id, value }
  })
  const recipe = getDcwRecipeRepo().create({ name: 'Test ' + id, productId: product.id, params: nodes, opIntervalMs: 0 })
  getAgentNodeBindingRepo().bind(agent, recipe.id, 'recipe', 'manual')
  const daq = new DaqNode({ id: 'dn-' + id, lineId, templateRef: 'test', enabled: true })
  getDaqNodeRepo().insert(daq)
  process.env.AW_LINE_SETTLING_POLICIES = JSON.stringify({
    [lineId]: { minIntervalSec: 300, windowSec: 30, signals: [{ nodeId: daq.id, maxRange: 1 }] },
  })
  t.after(() => {
    clearActiveLineRun(lineId)
    getToolApprovals().cancelAllForAgent(agent, 'test complete')
    delete process.env.AW_LINE_SETTLING_POLICIES
  })
  const now = Date.now()
  if (!options.stopped) {
    const run = getDcwRecipeRepo().createRun(recipe)
    const tags = { lineId, productId: product.id, recipeId: recipe.id, runId: run.id }
    setActiveLineRun({ ...tags, startedAt: new Date(now - 360000).toISOString(), taggedSamples: 0, recipeName: recipe.name, productName: product.name })
    await getTsdb().writeSamples(Array.from({ length: 60 }, (_, i) => ({
      ...tags, nodeId: daq.id, tsMs: now - 30000 + (i + 1) * 500,
      value: options.spike && i === 41 ? 30 : 20, quality: 'good', state: 'ok',
    })))
    for (let i = 0; i < 3; i++) daq.applyReading(20, new Date(now).toISOString())
  }
  return {
    lineId, agent, recipe, nodeId: nodes[0]!.nodeId, daq,
    opts: { agentDispatch: true, agentApprovalId: 'approved-' + id, agentTrialMeta: { actor: agent, hypothesis: 'local test' } },
  }
}

test('invalid trial intervals fail back to five minutes and only explicit zero disables', () => {
  for (const bad of [undefined, '', ' ', '-2', '-0', 'abc', '0.5', 'Infinity', '9e100', '9007199254740992'])
    assert.equal(resolveTrialIntervalMs(bad), 300000)
  assert.equal(resolveTrialIntervalMs('0'), 0)
  assert.equal(resolveTrialIntervalMs(' 12345 '), 12345)
})

test('first start writes the whole batch, then interval blocks Agent restart but not stop', async (t) => {
  const { lineId, agent, recipe } = await fixture(t, 'start', { stopped: true })
  const start = () => ctrl.lineStart(lineId, recipe.id, { source: 'recipe', actor: agent })
  const run = await start()
  assert.equal(run.results.filter(r => r.ok).length, 2)
  assert.equal(checkSettlingInterval(lineId).ok, false)
  ctrl.lineStop(lineId)
  await assert.rejects(start(), /调节间隔/)
  assert.equal(settlingBusy(lineId), false)
})

for (const interrupted of [false, true]) {
  test('read-only transfer preserves the existing interruption status: ' + interrupted, async (t) => {
    const key = 'transfer-' + interrupted
    const { lineId, recipe } = await fixture(t, key, { stopped: true })
    getDcwNodeRepo().insert(new DcwNode({
      id: 'dw-' + key, lineId, name: 'run_cmd', templateRef: 'dcw-temp-sp', driver: 'mock',
      driverConfig: { key }, min: 0, max: 1, readIntervalMs: 0,
    }))
    mockState.__dcwMockPlc!.set(key, 1)
    process.env.AW_LINE_RUN_COMMANDS = JSON.stringify({ [lineId]: 'dw-' + key })
    t.after(() => {
      delete process.env.AW_LINE_RUN_COMMANDS
    })
    if (interrupted) recordSettlingAction(lineId, undefined, false)
    const write = t.mock.method(mockDcwDriver, 'write', mockDcwDriver.write)
    const run = await ctrl.lineStart(lineId, recipe.id, { source: 'manual', actor: 'operator' })
    assert.equal(run.results.length, 0)
    assert.equal(write.mock.callCount(), 0)
    assert.equal(checkSettlingInterval(lineId).ok, !interrupted)
    assert.match((await checkSettlingGate(lineId, recipe.id)).reason, interrupted ? /复核上轮写入/ : /调节间隔/)
    assert.equal(settlingBusy(lineId), false)
  })
}

test('an unstable window blocks pre-approval across trial, apply, proposal and direct writes', { timeout: 10000 }, async (t) => {
  const { lineId, agent, recipe, nodeId } = await fixture(t, 'unstable', { spike: true })
  const write = t.mock.method(mockDcwDriver, 'write', mockDcwDriver.write)
  const args = { recipe_id: recipe.id, emergency: true, hypothesis: 'test', reason: 'test' }
  const trial = await toolRecipeTrial(agent, { ...args, params: [{ node_id: nodeId, value: 50.1 }] })
  const apply = await toolRecipeApply(agent, args)
  const propose = await toolRecipePropose(agent, {
    ...args, packages: [{ name: 'test', params: [{ node_id: nodeId, to: 50.1, basis: 'test', exp_ref: 'test' }] }],
  })
  const direct = await dcwControlGovernedInternal(agent, { node_id: nodeId, value: 50.1, hypothesis: 'test' })
  for (const result of [trial, apply, propose, direct]) {
    assert.equal(result.isError, true, result.text)
    assert.match(result.text, /极差超限/)
  }
  assert.equal(getToolApprovals().listPending(agent).length, 0)
  assert.equal(write.mock.callCount(), 0)
  assert.equal(checkSettlingInterval(lineId).ok, true)
  assert.match((await toolLineContext(agent, { line_id: lineId })).text, /极差超限/)
  recipe.access = { requireAuth: true, authorizedAgentIds: [] }
  assert.doesNotMatch((await toolLineContext(agent, { line_id: lineId })).text, /极差超限/)
})

test('agent cannot switch among live recipe, emergency apply or direct write within the settling interval', async (t) => {
  const { lineId, recipe, opts, nodeId, agent } = await fixture(t, 'settling')
  assert.equal((await checkSettlingGate(lineId, recipe.id)).ok, true)
  const write = t.mock.method(mockDcwDriver, 'write', mockDcwDriver.write)
  const batch = ctrl.applyRecipe(recipe.id, opts)
  await assert.rejects(ctrl.write(nodeId, 50, null, { source: 'agent', actor: agent }), /同产线已有下发/)
  const run = await batch
  assert.equal(run.results.filter(r => r.ok).length, 2)
  await assert.rejects(ctrl.applyRecipe(recipe.id, { ...opts, emergency: true }), /调节间隔/)
  await assert.rejects(ctrl.applyRecipe(recipe.id, { ...opts, trial: true }), /调节间隔/)
  await assert.rejects(ctrl.write(nodeId, 50, null, { source: 'agent', actor: agent }), /调节间隔|在线写入间隔/)
  assert.equal(write.mock.callCount(), 2)
  const restored = await ctrl.applyRecipe(recipe.id, { humanMeta: { actor: 'operator' } })
  assert.equal(restored.results.filter(r => r.ok).length, 2)
  assert.equal(settlingBusy(lineId), false)
})

test('approval is not a pass when another action occurs before authorization', async (t) => {
  const { lineId, agent, recipe } = await fixture(t, 'delay')
  const write = t.mock.method(mockDcwDriver, 'write', mockDcwDriver.write)
  const attempt = toolRecipeApply(agent, { recipe_id: recipe.id, reason: 'test' })
  const approvals = getToolApprovals()
  for (let i = 0; !approvals.listPending(agent).length && i < 100; i++) await new Promise(r => setTimeout(r, 10))
  const card = approvals.listPending(agent)[0]
  assert.ok(card)
  recordSettlingAction(lineId, undefined, true)
  approvals.decide(card.id, true, '', 'operator')
  const result = await attempt
  assert.equal(result.isError, true)
  assert.match(result.text, /调节间隔/)
  assert.equal(write.mock.callCount(), 0)
  assert.equal(settlingBusy(lineId), false)
})

test('last independent read rechecks evidence before first hardware call', async (t) => {
  const { lineId, recipe, opts, daq } = await fixture(t, 'last')
  const read = ctrl.readRecipeTargets.bind(ctrl)
  const approvedReadbacks = await read(lineId, recipe.params)
  t.mock.method(ctrl, 'readRecipeTargets', async (...args: Parameters<typeof read>) => {
    const result = await read(...args)
    if (args[1].length === 1) daq.enabled = false
    return result
  })
  const write = t.mock.method(mockDcwDriver, 'write', mockDcwDriver.write)
  const run = await ctrl.applyRecipe(recipe.id, { ...opts, approvedReadbacks })
  assert.equal(run.results.length, 2)
  for (const row of run.results) {
    assert.equal(row.ok, false)
    assert.match(row.message, /稳态/)
  }
  assert.equal(write.mock.callCount(), 0)
  assert.equal(checkSettlingInterval(lineId).ok, true)
})

test('recipe change during settling query prevents dispatch and leaves no time anchor', async (t) => {
  const { lineId, recipe, opts } = await fixture(t, 'revised')
  const write = t.mock.method(mockDcwDriver, 'write', mockDcwDriver.write)
  const attempt = ctrl.applyRecipe(recipe.id, opts)
  recipe.params[0]!.value = 50.1
  await assert.rejects(attempt, /配方已变更/)
  assert.equal(write.mock.callCount(), 0)
  assert.equal(checkSettlingInterval(lineId).ok, true)
  assert.equal(settlingBusy(lineId), false)
})

test('partial batch resets the interval and a trusted rollback remains available', async (t) => {
  const { lineId, recipe, opts } = await fixture(t, 'partial')
  const original = mockDcwDriver.write.bind(mockDcwDriver)
  const write = t.mock.method(mockDcwDriver, 'write', async (args: Parameters<typeof original>[0]) => {
    if (args.eng === 60) throw new Error('test driver timeout')
    return original(args)
  })
  const run = await ctrl.applyRecipe(recipe.id, opts)
  assert.deepEqual(run.results.map(r => r.ok), [true, false])
  assert.equal(checkSettlingInterval(lineId).ok, false)
  write.mock.restore()
  const target = { ...opts, agentApprovalId: '', by: 'agent' as const, emergency: true, version: recipe.version ?? 1 }
  const originalRecipe = JSON.stringify(recipe)
  await assert.rejects(ctrl.rollbackRecipeAndDispatch(recipe.id, target), /复核上轮写入/)
  assert.equal(JSON.stringify(recipe), originalRecipe)
  await assert.rejects(ctrl.applyRecipe(recipe.id, { ...opts, tuningMeta: { rollback: true } }), /复核上轮写入/)
  const restore = await ctrl.rollbackRecipeAndDispatch(recipe.id, { ...target, agentApprovalId: 'approved-recovery' })
  assert.deepEqual(restore.run.results.map(r => r.ok), [true, true])
  assert.match(checkSettlingInterval(lineId).reason, /调节间隔/)
  assert.equal(settlingBusy(lineId), false)
  assert.equal(checkSettlingInterval(lineId).ok, false)
})

test('review cannot be skipped after the timer or after judging only one parameter', async (t) => {
  const { lineId, recipe, agent, opts, daq } = await fixture(t, 'review')
  const run = await ctrl.applyRecipe(recipe.id, {
    ...opts, trial: true, overrides: recipe.params.map(p => ({ nodeId: p.nodeId, value: p.value + 0.1 })),
  })
  assert.deepEqual(run.results.map(r => r.ok), [true, true])
  const { ensureDataDir } = await import('../shared/config/home.mjs')
  const { tuningDb } = await import('../server/services/workshop/dcw/tuning-history')
  const hash = createHash('sha256').update(lineId).digest('hex')
  const anchor = JSON.parse(readFileSync(join(ensureDataDir(), 'settling', hash + '.json'), 'utf8'))
  assert.match(anchor.trialId, /^th-/)
  assert.equal(anchor.trialId, tuningDb().prepare('SELECT id FROM tuning_records WHERE line_id = ? AND kind = ?').get(lineId, 'trial')?.id)
  const manager = getRecipeRollBackManager()
  const ids = recipe.params.map(p => manager.openRecordOfNode(p.nodeId)?.id)
  assert.ok(ids.every(Boolean))
  const now = Date.now() + 360000
  t.mock.method(Date, 'now', () => now)
  const { getSamplingLineRun } = await import('../server/services/workshop/dcw/line-run')
  const active = getSamplingLineRun(lineId)!
  await getTsdb().writeSamples(Array.from({ length: 60 }, (_, i) => ({
    lineId, productId: active.productId, runId: active.runId, recipeId: recipe.id,
    nodeId: 'dn-review', tsMs: now - 30000 + (i + 1) * 500,
    value: 20, quality: 'good', state: 'ok',
  })))
  daq.applyReading(20, new Date(now).toISOString())
  const check = () => checkSettlingGate(lineId, recipe.id)
  assert.equal(checkSettlingInterval(lineId).ok, true)
  assert.match((await check()).reason, /判定/)
  manager.judge(ids[0]!, 'keep', 'test', 'agent', agent)
  assert.match((await check()).reason, /判定/)
  manager.judge(ids[1]!, 'keep', 'test', 'agent', agent)
  const result = await check()
  assert.equal(result.ok, true, result.reason)
})

test('unchanged targets stop before approvals and any device write', { timeout: 10000 }, async (t) => {
  const { lineId, recipe, opts, agent } = await fixture(t, 'noop')
  const write = t.mock.method(mockDcwDriver, 'write', mockDcwDriver.write)
  const active = () => ctrl.listRuns().filter(run => run.recipeId === recipe.id && !run.endedAt)
  const before = active().length
  const mixed = recipe.params.map((p, i) => ({ nodeId: p.nodeId, value: p.value + i * 0.1 }))
  const result = await toolRecipeTrial(agent, {
    recipe_id: recipe.id, hypothesis: 'test', params: mixed.map(p => ({ node_id: p.nodeId, value: p.value })),
  })
  assert.match(result.text, /移除持平项/)
  assert.equal(getToolApprovals().listPending(agent).length, 0)
  await assert.rejects(ctrl.applyRecipe(recipe.id, { ...opts, trial: true, overrides: mixed }), /移除持平项/)
  assert.equal(write.mock.callCount(), 0)
  assert.equal(active().length, before)
  assert.equal(checkSettlingInterval(lineId).ok, true)
})

test('lost tuning storage closes the newly created trial batch before any device write', async (t) => {
  const { lineId, recipe, opts, nodeId } = await fixture(t, 'ledger')
  const read = ctrl.readRecipeTargets.bind(ctrl)
  t.after(() => {
    delete process.env.AW_TUNING_HISTORY_DISABLED
  })
  t.mock.method(ctrl, 'readRecipeTargets', async (...args: Parameters<typeof read>) => {
    const result = await read(...args)
    process.env.AW_TUNING_HISTORY_DISABLED = '1'
    return result
  })
  const write = t.mock.method(mockDcwDriver, 'write', mockDcwDriver.write)
  await assert.rejects(ctrl.applyRecipe(recipe.id, { ...opts, trial: true, overrides: [{ nodeId, value: 50.1 }] }), /无法登记/)
  assert.equal(write.mock.callCount(), 0)
  assert.equal(ctrl.listRuns().filter(run => run.recipeId === recipe.id && !run.endedAt).length, 1)
  assert.equal(checkSettlingInterval(lineId).ok, true)
})

for (const change of ['trip', 'setpoint', 'permission'] as const) {
  test('recheck after asynchronous sampling evidence: ' + change, async (t) => {
    const { __setLiveStateFetcherForTests, __resetLiveStateForTests } = await import('../server/services/workshop/dcw/recipe-write-guard')
    const { lineId, recipe, opts, agent } = await fixture(t, 'race-' + change)
    let tripCode = 0
    __setLiveStateFetcherForTests(async () => ({ snapshot: { ts: Date.now(), state: 3, link: { state: 'ok' }, tripCode } }))
    t.after(__resetLiveStateForTests)
    const approvedReadbacks = await ctrl.readRecipeTargets(lineId, recipe.params)
    const tsdb = getTsdb()
    const query = tsdb.queryTagged.bind(tsdb)
    let calls = 0
    t.mock.method(tsdb, 'queryTagged', async (...args: Parameters<typeof query>) => {
      const result = await query(...args)
      if (++calls === 2) {
        if (change === 'trip') tripCode = 7
        if (change === 'setpoint') {
          mockState.__dcwMockPlc!.set('race-setpoint-0', 49)
          mockState.__dcwMockPlc!.set('race-setpoint-1', 59)
        }
        if (change === 'permission') getAgentNodeBindingRepo().removeAgentNode(agent, recipe.id, 'recipe')
      }
      return result
    })
    const write = t.mock.method(mockDcwDriver, 'write', mockDcwDriver.write)
    // 采样期间快照过期时，整批预检就能看到跳车。缓存仍有效时逐点实读拦截。
    const run = await ctrl.applyRecipe(recipe.id, { ...opts, approvedReadbacks }).catch((err) => {
      assert.equal(change, 'trip')
      assert.equal(err.code, 'LINE_NOT_RUNNING')
      assert.match(err.message, /tripCode=7/)
      return null
    })
    assert.ok(calls >= 2)
    if (run) assert.ok(run.results.length && run.results.every(r => !r.ok), JSON.stringify(run.results))
    assert.equal(write.mock.callCount(), 0)
    assert.equal(checkSettlingInterval(lineId).ok, true)
  })
}
