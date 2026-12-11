import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import type { HitlRuntimePort } from '../server/services/workshop/agents/hitl-registry'
import type { HitlDecisionInput } from '../server/services/workshop/agents/hitl-decision/shared'
import type { ExecutionScope } from '../server/services/workshop/agents/execution-scope'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-hitl-safe-'))

const { openWorkshopDb } = await import('../server/services/workshop/db/database')
const { createChannelMemberRepo } = await import('../server/services/workshop/db/channel-member.repo')
const { createHitlRequestRepo } = await import('../server/services/workshop/db/hitl-request.repo')
const { configureHitlResolver, configureHitlRuntime, getHitlRegistry } = await import('../server/services/workshop/agents/hitl-registry')
const { decideHitlRequest, reconcileHitlOnStartup } = await import('../server/services/workshop/agents/hitl-decision')
const { getToolApprovals } = await import('../server/services/workshop/agents/tool-approvals')
const { setPlatformNoticeSink } = await import('../server/services/workshop/runtime/platform-notice')
const { configureAmlRuntime } = await import('../server/services/workshop/aml/runtime')
const { getProfileRepo } = await import('../server/services/workshop/optimization/profile.repo')
const { getBindingRepo } = await import('../server/services/workshop/optimization/binding.repo')

const db = openWorkshopDb(join(process.env.AW_HOME!, 'hitl.sqlite'))
configureAmlRuntime(db, process.env.AW_HOME!)
const repo = createHitlRequestRepo(db)
const approvals = getToolApprovals()
const user = { id: 'operator', name: 'Operator', role: 'admin' }
const channelId = 'simulation'
const granted: string[] = []
const forwarded: Array<Parameters<HitlRuntimePort['respondHarnessHitl']>[3]> = []
const channel = { id: channelId, ownerUserId: user.id, approvalPolicy: 'owner_only' } as ReturnType<HitlRuntimePort['requireChannelMember']>
const manager = {
  groupChat: { hitl: repo, members: createChannelMemberRepo(db) },
  listChannelsVisibleTo: () => [channel],
  requireChannelMember: () => channel,
  findChannelAgentById: (id: string) => ({ id, channelId, templateId: null }),
  sessionIdOfAgent: () => 'cs-simulation',
  notifyUser: () => ({ id: 'notification', inserted: true }),
  grantRootBudgetGrace: (taskId: string) => granted.push(taskId),
  respondHarnessHitl: async (_agent, _kind, _id, outcome) => { forwarded.push(outcome) },
} satisfies Partial<HitlRuntimePort>
configureHitlRuntime(() => manager as HitlRuntimePort)
configureHitlResolver(agentId => ({ channelId, agentName: agentId }))
after(() => {
  configureHitlRuntime(null)
  db.close()
})

function request(agentId: string, opts: { timeoutMs?: number, executionScope?: ExecutionScope } = {}) {
  const result = approvals.request(agentId, 'simulated-node', 'dcw', 'Simulated approval', { timeoutMs: 60_000, ...opts })
  return { result, approval: approvals.listPending(agentId).at(-1)! }
}

function decide(id: string, decision: HitlDecisionInput['decision'], source?: HitlDecisionInput['source']) {
  return decideHitlRequest({ kind: 'dcw-approval', id, decision, source, user })
}

function executionScope(agentId: string, signal: AbortSignal): ExecutionScope {
  return { taskId: 'simulated-task', channelId, agentId, assignmentGeneration: 1, executionLeaseId: 'simulated-lease', signal, assertActive: () => {} }
}

for (const source of [undefined, 'agent-tools/decide'] as const) {
  test(`cancellation wins over confirmation via ${source ?? 'hitl/respond'}`, async () => {
    const { approval, result } = request('cancelled-by-user')
    const decision = await decide(approval.id, { confirmed: true, cancelled: true, choice: 0 }, source)
    assert.equal(decision.status, 'cancelled')
    assert.equal((await result).approved, false)
    assert.equal(approval.status, 'denied')
    assert.equal(approval.choice, null)
    const row = repo.findById(approval.id)!
    assert.equal(row.status, 'cancelled')
    assert.equal(JSON.parse(row.decisionJson).approved, false)
    assert.equal(JSON.parse(row.decisionJson).via, source ?? 'hitl/respond')
  })
}

test('a DCW decision at its deadline expires before a delayed timer, even under global hold', async (t) => {
  const globalConfig = globalThis as typeof globalThis & { __systemConfig?: unknown }
  const previous = globalConfig.__systemConfig
  globalConfig.__systemConfig = { ready: true, snapshot: () => ({ effective: { 'security.hitl_timeout_mode': 'hold' } }) }
  t.after(() => {
    globalConfig.__systemConfig = previous
  })
  const { approval, result } = request('late-operator')
  assert.equal(Date.parse(approval.expiresAt) - Date.parse(approval.createdAt), 60_000)
  const events: string[] = []
  t.after(getHitlRegistry().subscribe(channelId, (event) => {
    if (event.type === 'hitl.resolved' && event.payload.id === approval.id) events.push(event.payload.status!)
  }))
  t.mock.method(Date, 'now', () => Date.parse(approval.expiresAt))
  await assert.rejects(decide(approval.id, { confirmed: true }), { code: 'ALREADY_RESOLVED' })
  assert.equal((await result).approved, false)
  assert.equal(repo.findById(approval.id)?.status, 'expired')
  assert.equal(repo.findById(approval.id)?.responderUserId, null)
  assert.deepEqual(events, ['expired'])
})

test('expired database-only request cannot be claimed and is resolved as expired', async () => {
  const id = 'elapsed-database-approval'
  repo.create({
    kind: 'dcw-approval', requestType: 'approval', id, channelId, agentId: 'db-only',
    policy: 'owner_only', expiresAt: new Date(Date.now() - 10_000).toISOString(),
    policySnapshot: { policy: 'owner_only', policyVersion: 1, eligibleUserIds: [user.id], memberGenerations: {}, createdAt: new Date().toISOString() },
  })
  assert.equal(repo.claimPending(id, 'late', user.id), false)
  await assert.rejects(decide(id, { confirmed: true }), { code: 'ALREADY_RESOLVED' })
  assert.equal(repo.findById(id)?.status, 'expired')
})

test('scope abort persists cancellation and a later decision cannot overwrite it', async () => {
  const controller = new AbortController()
  const agentId = 'aborted-task'
  const { approval, result } = request(agentId, { executionScope: executionScope(agentId, controller.signal) })
  controller.abort()
  assert.equal((await result).approved, false)
  await assert.rejects(decide(approval.id, { confirmed: true }), { code: 'ALREADY_RESOLVED' })
  const row = repo.findById(approval.id)!
  assert.equal(row.status, 'cancelled')
  assert.equal(row.nativeConfirmed, 0)
  assert.match(JSON.parse(row.decisionJson).comment, /中止/)
})

test('approval grants grace to the captured task before the waiting tool resumes', async () => {
  const agentId = 'waiting-task'
  const { approval, result } = request(agentId, { executionScope: executionScope(agentId, new AbortController().signal) })
  assert.equal(approvals.hasPendingSynchronousApproval(agentId), true)
  const resumed = result.then((decision) => {
    assert.equal(decision.approved, true)
    assert.deepEqual(granted, ['simulated-task'])
    assert.equal(repo.findById(approval.id)?.status, 'approved')
  })
  assert.equal((await decide(approval.id, { confirmed: true })).status, 'approved')
  await resumed
})

for (const mode of ['zero rows', 'SQLite error']) {
  test(`local approval stays pending when finalization fails with ${mode}`, async (t) => {
    const agentId = `persistence-failure-${mode}`
    const { approval, result } = request(agentId, { executionScope: executionScope(agentId, new AbortController().signal) })
    t.after(() => {
      approvals.cancelPendingFor(agentId, approval.nodeId)
    })
    const events: string[] = []
    t.after(getHitlRegistry().subscribe(channelId, (event) => {
      if (event.type === 'hitl.resolved' && event.payload.id === approval.id) events.push(event.payload.status!)
    }))
    let resumed = false
    void result.then(() => {
      resumed = true
    })
    const priorGrace = [...granted]
    const finalize = t.mock.method(repo, 'finalize', () => {
      if (mode === 'SQLite error') throw new Error('simulated SQLite write failure')
      return false
    })

    await assert.rejects(decide(approval.id, { confirmed: true }), { code: 'HITL_DECISION_NOT_PERSISTED' })
    assert.equal(resumed, false)
    assert.equal(approval.status, 'pending')
    assert.equal(repo.findById(approval.id)?.status, 'pending')
    assert.equal(repo.findById(approval.id)?.decisionId, null)
    assert.deepEqual(granted, priorGrace)
    assert.deepEqual(events, [])

    finalize.mock.restore()
    const rejected = await decide(approval.id, { confirmed: false }, 'agent-tools/decide')
    assert.equal(rejected.status, 'rejected')
    assert.equal(repo.findById(approval.id)?.status, 'rejected')
    assert.equal((await result).approved, false)
    assert.equal(approval.status, 'denied')
    assert.deepEqual(events, ['rejected'])
  })
}

test('missing durable DCW registration cannot release the waiter through the legacy endpoint', async (t) => {
  const create = t.mock.method(repo, 'create', () => {
    throw new Error('simulated registration failure')
  })
  const agentId = 'missing-registration'
  const { approval, result } = request(agentId)
  t.after(() => {
    approvals.cancelPendingFor(agentId, approval.nodeId)
  })
  create.mock.restore()
  let resumed = false
  void result.then(() => {
    resumed = true
  })
  assert.equal(repo.findById(approval.id), undefined)
  await assert.rejects(decide(approval.id, { confirmed: true }, 'agent-tools/decide'), { code: 'HITL_DECISION_NOT_PERSISTED' })
  assert.equal(resumed, false)
  assert.equal(approval.status, 'pending')
})

test('optimizer commit rejects late approval but an on-time commit can finish after expiry', async (t) => {
  const late = request('late-optimizer')
  const timely = request('timely-optimizer')
  assert.throws(() => approvals.commitForExecution(timely.approval.id, () => {
    throw new Error('authorization failed')
  }), /authorization failed/)
  assert.equal(approvals.findPending(timely.approval.id)?.status, 'pending')
  const finish = approvals.commitForExecution(timely.approval.id, () => {
    const decisionId = 'timely-authorization'
    assert.equal(repo.claimPending(timely.approval.id, decisionId, user.id), true)
    assert.equal(repo.finalize(timely.approval.id, 'approved', { decisionId, nativeConfirmed: true }), true)
  })
  t.mock.method(Date, 'now', () => Math.max(Date.parse(late.approval.expiresAt), Date.parse(timely.approval.expiresAt)))
  assert.throws(() => approvals.commitForExecution(late.approval.id), { code: 'ALREADY_RESOLVED' })
  assert.equal((await late.result).approved, false)
  assert.equal(approvals.expireIfDue(timely.approval.id), false)
  assert.throws(() => approvals.decide(timely.approval.id, false, 'second operator'), { code: 'ALREADY_RESOLVED' })
  finish(true, 'simulated write verified', user.id, user.name)
  assert.equal((await timely.result).approved, true)
})

for (const mode of ['success', 'persistence failure', 'rebind failure']) {
  test(`profile adoption through shared HITL decision service handles ${mode}`, async (t) => {
    const id = `profile-${mode}`
    const profile = getProfileRepo()
    profile.insert({
      schemaVersion: 1, id, version: 2, status: 'draft',
      modelRef: { modelId: 'simulated-model', artifactKind: 'linear_state_space@1', artifactHash: 'a'.repeat(64), modelInterface: 'linear_state_space', stage: 'candidate' },
      problemTemplateRef: 'linear_mpc_quadratic@1', problemConfig: {}, solverRef: 'osqp_mpc@1', solverVersion: '1',
      processSpecRef: 'simulated-spec@1', conditionIds: [],
    })
    const nodeId = `optimizer-profile:${id}@2`
    const result = approvals.request(id, nodeId, 'dcw', 'Simulated profile adoption', { timeoutMs: 60_000 })
    const approval = approvals.listPending(id)[0]!
    t.after(() => {
      approvals.cancelPendingFor(id, nodeId)
    })
    if (mode === 'persistence failure') {
      const finalize = t.mock.method(repo, 'finalize', () => false)
      await assert.rejects(decide(approval.id, { confirmed: true }), { code: 'HITL_DECISION_NOT_PERSISTED' })
      finalize.mock.restore()
      assert.equal(repo.findById(approval.id)?.status, 'pending')
      assert.equal(approval.status, 'pending')
      assert.equal(profile.get(id, 2)?.status, 'draft')
      return
    }
    if (mode === 'rebind failure') {
      t.mock.method(getBindingRepo(), 'listAll', () => {
        throw new Error('simulated rebind failure')
      })
    }
    const approved = mode === 'success'
    const resumed = result.then((decision) => {
      assert.equal(decision.approved, approved)
      assert.equal(repo.findById(approval.id)?.status, approved ? 'approved' : 'rejected')
      assert.equal(profile.get(id, 2)?.status, approved ? 'published' : 'draft')
    })
    const decision = await decide(approval.id, { confirmed: true })
    assert.equal(decision.toolApproval?.via, 'profile-adopt')
    assert.equal(decision.status, approved ? 'approved' : 'rejected')
    await resumed
  })
}

test('a Codex cancellation clears contradictory approval intent before native dispatch', async () => {
  const id = 'codex-contradictory'
  getHitlRegistry().register({ kind: 'codex-approval', id, agentId: 'codex-sim', channelId, title: 'Simulated permission' })
  const result = await decideHitlRequest({ kind: 'codex-approval', id, user, decision: { confirmed: true, cancelled: true, response: 'accept' } })
  assert.equal(result.status, 'cancelled')
  assert.equal(forwarded.at(-1)?.confirmed, false)
  assert.equal(forwarded.at(-1)?.cancelled, true)
  assert.equal(forwarded.at(-1)?.response, undefined)
})

test('startup reconciliation reports interrupted execution in the originating DCW session', (t) => {
  const interrupted = request('restart-operator')
  const pending = request('restart-operator')
  t.mock.method(manager, 'sessionIdOfAgent', () => 'cs-other-simulation')
  const other = request('restart-operator')
  try {
    assert.equal(repo.claimPending(interrupted.approval.id, 'restart-claim', user.id), true)
    const notices: Array<{ sessionId?: string, summary: string }> = []
    setPlatformNoticeSink({
      claim: () => false,
      deliver: (notice) => {
        if (notice.kind === 'hitl-note') notices.push(notice)
        return true
      },
    })
    assert.equal(reconcileHitlOnStartup({ force: true }).failed, 3)
    const row = repo.findById(interrupted.approval.id)!
    assert.equal(row.status, 'failed')
    assert.equal(row.nativeConfirmed, 0)
    assert.match(row.error, /执行结果未知.*不会自动重放/)
    assert.doesNotMatch(repo.findById(pending.approval.id)!.error, /执行结果未知/)
    assert.equal(notices.length, 2)
    const original = notices.find(notice => notice.sessionId === 'cs-simulation')!
    assert.match(original.summary, /执行结果未知.*先人工核对实际状态.*不会自动重放/)
    assert.ok(original.summary.includes(interrupted.approval.id))
    assert.ok(original.summary.includes(pending.approval.id))
    assert.doesNotMatch(original.summary, /未执行|重新发起/)
    assert.ok(notices.find(notice => notice.sessionId === 'cs-other-simulation')?.summary.includes(other.approval.id))
  }
  finally {
    approvals.cancelPendingFor('restart-operator', interrupted.approval.nodeId)
  }
})
