import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import { createApp, createRouter, toWebHandler } from 'h3'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-approval-optimization-test-'))
delete process.env.AW_BENCH_MODE

// Nitro normally provides #imports; load the actual grant guard and REST handlers offline.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '#imports') {
      return { url: 'data:text/javascript,export const useRuntimeConfig = () => ({ public: {} })', shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
})

const { openWorkshopDb } = await import('../server/services/workshop/db/database')
const { configureAmlRuntime } = await import('../server/services/workshop/aml/runtime')
const { setHybridChannelProfile } = await import('../server/services/workshop/aml/twin/channel-profile')
const { getAgentNodeBindingRepo } = await import('../server/services/workshop/agents/node-bindings.repo')
const { getToolApprovals } = await import('../server/services/workshop/agents/tool-approvals')
const { requestManualApproval } = await import('../server/services/workshop/agents/industrial/manual-approval')
const { toolOptimizationExplore } = await import('../server/services/workshop/agents/industrial/optimization-tools')
const { dcwControlGovernedInternal } = await import('../server/services/workshop/agents/industrial/dcw-tools')
const { userRepository } = await import('../server/repositories/user.repository')
const { DcwNode } = await import('../server/services/workshop/dcw/dcw-node')
const { getDcwController } = await import('../server/services/workshop/dcw/dcw-controller')
const { runWithExecutionScope } = await import('../server/services/workshop/agents/execution-scope')
const { getDaqController } = await import('../server/services/workshop/daq/daq-controller')
const { getActiveLineRun, setActiveLineRun, clearActiveLineRun } = await import('../server/services/workshop/dcw/line-run')
const { createAlarmEventRepo, createApprovalHistoryRepo, createApprovalRequestRepo, createAuditRepo } = await import('../server/services/workshop/db/ops.repo')
const { bindOpsRepos } = await import('../server/services/workshop/ops/ops')

const db = openWorkshopDb(join(process.env.AW_HOME!, 'approval-optimization.sqlite'))
configureAmlRuntime(db)
bindOpsRepos({
  approvalHistory: createApprovalHistoryRepo(db),
  alarmEvents: createAlarmEventRepo(db),
  audit: createAuditRepo(db),
  approvalRequests: createApprovalRequestRepo(db),
})
// No channel is supplied to the direct local call, so no running workshop service is needed.
const now = new Date().toISOString()
db.prepare('INSERT INTO channels (id, name, description, enabled, created_at, updated_at) VALUES (\'\', \'Local approval test\', \'\', 1, ?, ?)').run(now, now)
setHybridChannelProfile({ channelId: '', profile: 'aml_optimization', capability: {}, controlPolicy: 'hitl_governed' })

for (const action of ['下发', '回退'] as const) {
  test(`manual approval: ${action} denial is an error with the original comment`, async (t) => {
    const approvals = getToolApprovals()
    t.mock.method(approvals, 'request', async () => ({ approved: false, comment: '先观察', id: 'ap-local-denied' }))
    const result = await requestManualApproval({ agentId: 'ag-denied', nodeId: 'dw-denied', detail: 'local test', action, verify: () => assert.fail('denied approval must not reauthorize') })
    assert.equal(result.ok, false)
    if (result.ok) assert.fail('approval must be denied')
    assert.equal(result.isError, true)
    assert.match(result.text, new RegExp(`拒绝了本次${action}。用户备注:先观察`))
  })
}

test('manual approval: an actual timeout is an error and retains expired history', async (t) => {
  // 审批超时 timer 是 unref 的(生产常驻进程由其它句柄保活)。测试进程在等待
  // 20ms 超时期间没有其它句柄,Linux 上事件循环会先清空 → 显式 keep-alive。
  const keepAlive = setTimeout(() => {}, 2_000)
  try {
    const approvals = getToolApprovals()
    const request = approvals.request.bind(approvals)
    t.mock.method(approvals, 'request', (agentId, nodeId, kind, detail) => request(agentId, nodeId, kind, detail, { timeoutMs: 20 }))
    const result = await requestManualApproval({ agentId: 'ag-expired', nodeId: 'dw-expired', detail: 'local timeout', verify: () => assert.fail('expired approval must not reauthorize') })
    assert.equal(result.ok, false)
    if (result.ok) assert.fail('approval must expire')
    assert.equal(result.isError, true)
    assert.match(result.text, /未在时限内批准\(超时\)/)
    assert.equal(approvals.historyList().find(a => a.agentId === 'ag-expired')?.status, 'expired')
  }
  finally {
    clearTimeout(keepAlive)
  }
})

test('manual approval: duplicate pending and revoked authorization remain errors', async (t) => {
  const approvals = getToolApprovals()
  const pending = t.mock.method(approvals, 'hasPendingFor', () => true)
  const duplicate = await requestManualApproval({ agentId: 'ag-duplicate', nodeId: 'dw-duplicate', detail: 'local duplicate' })
  assert.equal(duplicate.ok, false)
  if (duplicate.ok) assert.fail('duplicate must be denied')
  assert.equal(duplicate.isError, true)
  pending.mock.restore()
  t.mock.method(approvals, 'request', async () => ({ approved: true, comment: '', id: 'ap-local-revoked' }))
  const revoked = await requestManualApproval({ agentId: 'ag-revoked', nodeId: 'dw-revoked', detail: 'local revoked', verify: () => false })
  assert.equal(revoked.ok, false)
  if (revoked.ok) assert.fail('revoked authorization must be denied')
  assert.equal(revoked.isError, true)
})

for (const decision of ['denied', 'expired', 'approved'] as const) {
  test(`optimization exploration: ${decision} preserves write status, response reads, and control values`, async (t) => {
    const agentId = `ag-explore-${decision}`
    const node = new DcwNode({ id: `dw-explore-${decision}`, templateRef: 'dcw-temp-sp', driver: 'mock', min: 0, max: 100, unit: 'C', decimals: 1 })
    node.value = 50
    const repo = getAgentNodeBindingRepo()
    repo.bind(agentId, node.id, 'dcw', 'manual')
    repo.bind(agentId, `dq-${decision}`, 'daq', 'auto')
    const controller = getDcwController()
    t.mock.method(controller, 'byId', id => id === node.id ? node : undefined)
    const write = t.mock.method(controller, 'write', async (_id, value) => {
      // The real shared domain object mutates exactly as the driver's success path does.
      node.applyWriteResult(value, true, 'local mock ACK', new Date().toISOString())
      return { ok: true, raw: value, ack: 'readback-verified' as const, readback: value, message: 'local mock ACK' }
    })
    const samples = t.mock.method(getDaqController(), 'samples', async () => [{ value: 100 + write.mock.callCount() * 2 }])
    const approvals = getToolApprovals()
    const request = approvals.request.bind(approvals)
    t.mock.method(approvals, 'request', (id, nodeId, kind, detail) => {
      const result = request(id, nodeId, kind, detail, { timeoutMs: decision === 'expired' ? 20 : 5_000 })
      if (decision !== 'expired') {
        const pending = approvals.listPending(id).find(a => a.nodeId === nodeId)!
        approvals.decide(pending.id, decision === 'approved', decision === 'approved' ? '允许测试' : '不同意测试')
      }
      return result
    })
    // Keep the expiry case at 20 ms. Only the settling delay is accelerated.
    const setTimeout = globalThis.setTimeout
    let settleWaits = 0
    t.mock.method(globalThis, 'setTimeout', (callback, delay, ...args) => {
      if (delay === 10_000) settleWaits += 1
      return setTimeout(callback, delay === 10_000 ? 0 : delay, ...args)
    })

    const result = await toolOptimizationExplore(agentId, { control_node_id: node.id, target_node_id: `dq-${decision}`, direction: 'up', step: 1, settle_seconds: 10 })
    const row = db.prepare('SELECT * FROM optimization_explorations WHERE agent_id = ?').get(agentId)!
    assert.ok(row, 'the exploration must leave a durable row in the temporary database')
    const approved = decision === 'approved'
    assert.equal(result.isError, approved ? undefined : true)
    assert.equal(write.mock.callCount(), approved ? 1 : 0, 'unapproved commands must never reach the write adapter')
    assert.equal(settleWaits, approved ? 1 : 0, 'unapproved commands must not wait for a process response')
    assert.equal(samples.mock.callCount(), approved ? 2 : 1, 'unapproved commands may read before, never after')
    assert.equal(node.value, approved ? 51 : 50)
    assert.equal(row.write_status, approved ? 'ok' : 'rejected')
    assert.equal(row.control_before, 50, 'capture the control value before the shared object is mutated')
    assert.equal(row.control_after, approved ? 51 : 50)
    assert.equal(row.target_before, 100)
    assert.equal(row.target_after, approved ? 102 : null)
    assert.match(result.text, approved ? /探索步完成/ : /探索步被拒绝/)
    if (!approved) assert.doesNotMatch(result.text, /可能已下发|未获确认/)
    assert.equal(approvals.historyList().find(a => a.agentId === agentId)?.status, decision)
  })
}

for (const failure of ['cancelled', 'driver-failure', 'post-dispatch-exception'] as const) {
  test(`optimization exploration: ${failure} reports an indeterminate write after driver entry`, async (t) => {
    const agentId = `ag-explore-${failure}`
    const node = new DcwNode({ id: `dw-explore-${failure}`, templateRef: 'dcw-temp-sp', driver: 'mock', min: 0, max: 100, unit: 'C', decimals: 1 })
    node.value = 50
    const repo = getAgentNodeBindingRepo()
    repo.bind(agentId, node.id, 'dcw', 'manual')
    repo.bind(agentId, `dq-${failure}`, 'daq', 'auto')
    const controller = getDcwController()
    t.mock.method(controller, 'byId', id => id === node.id ? node : undefined)
    const abort = new AbortController()
    const scope = {
      agentId, channelId: '', taskId: `task-${failure}`, assignmentGeneration: 1, executionLeaseId: 'lease-test', signal: abort.signal,
      assertActive() {
        if (abort.signal.aborted) throw new Error('execution lease revoked')
      },
    }
    let release!: () => void
    let notifyStarted!: () => void
    const started = new Promise<void>((resolve) => {
      notifyStarted = resolve
    })
    const released = new Promise<void>((resolve) => {
      release = resolve
    })
    const write = t.mock.method(controller, 'write', async (_id, value, _runId, _meta, _scope, onDriverStart) => {
      onDriverStart?.()
      notifyStarted()
      await released
      if (failure === 'post-dispatch-exception') throw new Error('late bookkeeping failure')
      if (failure === 'driver-failure') return { ok: false, raw: value, ack: 'unverified' as const, readback: null, message: 'readback failed' }
      node.applyWriteResult(value, true, 'late driver ACK', new Date().toISOString())
      return { ok: true, raw: value, ack: 'readback-verified' as const, readback: value, message: 'late driver ACK' }
    })
    const samples = t.mock.method(getDaqController(), 'samples', async () => [{ value: 100 }])
    const approvals = getToolApprovals()
    const request = approvals.request.bind(approvals)
    t.mock.method(approvals, 'request', (id, nodeId, kind, detail) => {
      const result = request(id, nodeId, kind, detail, { timeoutMs: 10_000 })
      const pending = approvals.listPending(id).find(a => a.nodeId === nodeId)!
      approvals.decide(pending.id, true, '允许测试')
      return result
    })
    const pending = runWithExecutionScope(scope, () => toolOptimizationExplore(agentId, { control_node_id: node.id, target_node_id: `dq-${failure}`, direction: 'up', step: 1, settle_seconds: 10 }))
    // Fail on an early approval error instead of waiting forever for a driver that never ran.
    await Promise.race([started, pending])
    assert.equal(write.mock.callCount(), 1, 'exploration ended before driver entry')
    if (failure === 'cancelled') abort.abort()
    release()
    const result = await pending
    const row = db.prepare('SELECT * FROM optimization_explorations WHERE agent_id = ?').get(agentId)!
    assert.equal(result.isError, true)
    assert.match(result.text, /探索步未获确认.*可能已下发/)
    assert.doesNotMatch(result.text, /探索步被拒绝|未下发/)
    assert.equal(row.write_status, 'failed')
    assert.equal(write.mock.callCount(), 1)
    assert.equal(samples.mock.callCount(), 1)
    assert.equal(row.target_after, null)
  })
}

function episodeCFixture(t: TestContext, { armed = true, withPath = true, latchChannel } = {}) {
  const id = `e17-${t.name.replace(/[^a-z]+/gi, '-').toLowerCase()}`
  const channelId = `ch-${id}`
  const lineId = `line-${id}`
  const owner = userRepository.create({ name: id, email: `${id}@example.invalid`, role: 'user', status: 'active', password: 'local-test-only' })
  userRepository.setGrant(owner.id, lineId, 'operate', null)
  const globals = globalThis as { __workshopManager?: unknown }
  const oldManager = globals.__workshopManager
  const channels = { findById: (id: string) => id === channelId ? { id, ownerUserId: owner.id, lineId } : undefined }
  const recheck = t.mock.method(channels, 'findById')
  globals.__workshopManager = { deps: { repos: { channels } }, listChannelsForUser: () => [] }
  db.prepare('INSERT INTO channels (id, name, description, enabled, created_at, updated_at) VALUES (?, ?, \'\', 1, ?, ?)').run(channelId, channelId, now, now)

  const dir = realpathSync(mkdtempSync(join(process.env.AW_HOME!, 'episode-c-')))
  chmodSync(dir, 0o700)
  const path = join(dir, 'latch.json')
  const flag = process.env.AW_E17_EPISODE_C_LATCH
  const file = process.env.AW_E17_EPISODE_C_LATCH_FILE
  const channelEnv = process.env.AW_E17_EPISODE_C_LATCH_CHANNEL
  if (armed) process.env.AW_E17_EPISODE_C_LATCH = '1'
  else delete process.env.AW_E17_EPISODE_C_LATCH
  if (withPath) process.env.AW_E17_EPISODE_C_LATCH_FILE = path
  else delete process.env.AW_E17_EPISODE_C_LATCH_FILE
  // Channel-scoped latch arming (§15.2a): a value here restricts the barrier to that
  // channelId; undefined restores the any-channel default exercised by other tests.
  if (latchChannel !== undefined) process.env.AW_E17_EPISODE_C_LATCH_CHANNEL = latchChannel
  else delete process.env.AW_E17_EPISODE_C_LATCH_CHANNEL
  t.after(() => {
    if (flag === undefined) delete process.env.AW_E17_EPISODE_C_LATCH
    else process.env.AW_E17_EPISODE_C_LATCH = flag
    if (file === undefined) delete process.env.AW_E17_EPISODE_C_LATCH_FILE
    else process.env.AW_E17_EPISODE_C_LATCH_FILE = file
    if (channelEnv === undefined) delete process.env.AW_E17_EPISODE_C_LATCH_CHANNEL
    else process.env.AW_E17_EPISODE_C_LATCH_CHANNEL = channelEnv
    globals.__workshopManager = oldManager
    getToolApprovals().cancelAllForAgent(id, 'Local test completed')
    rmSync(dir, { recursive: true, force: true })
  })

  // Agent 下发要求产线运行中(停线守卫):夹具为隔离测试线登记活动批次窗口。
  setActiveLineRun({
    lineId,
    runId: `run-${id}`,
    recipeId: `recipe-${id}`,
    recipeName: 'Local E17 test',
    productId: `product-${id}`,
    productName: 'Local E17 test',
    startedAt: new Date().toISOString(),
    taggedSamples: 0,
  })
  t.after(() => {
    if (getActiveLineRun(lineId)?.runId === `run-${id}`) clearActiveLineRun(lineId)
  })
  const node = new DcwNode({ id: `node-${id}`, templateRef: 'dcw-temp-sp', driver: 'mock', min: 0, max: 100, unit: 'C', decimals: 1, lineId })
  node.value = 50
  getAgentNodeBindingRepo().bind(id, node.id, 'dcw', 'manual')
  const controller = getDcwController()
  t.mock.method(controller, 'byId', nodeId => nodeId === node.id ? node : undefined)
  // Do not call the actual controller or a driver, even if a regression reaches this point.
  const writeStub: typeof controller.write = async () => ({ ok: true, message: 'offline stub' })
  const write = t.mock.method(controller, 'write', writeStub)
  const approvals = getToolApprovals()
  return {
    id, owner, lineId, channelId, path, node, write, recheck,
    start() {
      const result = dcwControlGovernedInternal(id, { node_id: node.id, value: 51, hypothesis: 'Local E17 test' }, channelId)
      void result.catch(() => {}) // Observe failure even if an assertion throws before awaiting it.
      const card = approvals.listPending(id)[0]
      assert.ok(card)
      return { result, card }
    },
    decide(approvalId: string, approved = true) {
      approvals.decide(approvalId, approved, '人工测试备注', owner.id, owner.name)
    },
  }
}

async function barrierEnter(path: string, approvalId: string): Promise<{ approval_id: string, channel_id?: string, nonce: string }> {
  for (let i = 0; i < 100; i++) {
    if (existsSync(path)) {
      const raw = readFileSync(path, 'utf8')
      if (raw.endsWith('\n')) {
        const event = JSON.parse(raw)
        assert.equal(event.event, 'barrier-enter')
        assert.equal(event.approval_id, approvalId)
        assert.ok(event.nonce)
        assert.ok(Number.isFinite(Date.parse(event.at_utc)))
        return event
      }
    }
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.fail('approved request did not enter the E17 barrier')
}

function releaseBarrier(path: string, entered: { approval_id: string, nonce: string }) {
  appendFileSync(path, `${JSON.stringify({ event: 'release', approval_id: entered.approval_id, nonce: entered.nonce })}\n`)
}

let e17Queue = Promise.resolve()
function serialE17(name: string, fn: (t: TestContext) => Promise<void>) {
  test(name, async (t) => {
    const previous = e17Queue
    let unlock!: () => void
    e17Queue = new Promise<void>((resolve) => {
      unlock = resolve
    })
    await previous
    try {
      await fn(t)
    }
    finally {
      unlock()
    }
  })
}

for (const withPath of [false, true]) {
  serialE17(`E17 disabled: ${withPath ? 'path alone' : 'no latch env'} preserves approval and dispatch`, async (t) => {
    const f = episodeCFixture(t, { armed: false, withPath })
    const { card, result } = f.start()
    f.decide(card.id)
    const out = await result
    assert.equal(out.dispatch, 'accepted', out.text)
    assert.match(out.text, /人工测试备注/)
    assert.equal(f.recheck.mock.callCount(), 1)
    assert.equal(f.write.mock.callCount(), 1)
    const [nodeId, value, , meta] = f.write.mock.calls[0]!.arguments
    assert.deepEqual([nodeId, value, meta?.approvalId], [f.node.id, 51, card.id])
    assert.equal(existsSync(f.path), false)
  })
}

serialE17('E17 barrier holds after approval; release runs the original guard against API-revoked permission', async (t) => {
  const f = episodeCFixture(t)
  const { card, result } = f.start()
  assert.equal(existsSync(f.path), false, 'pending approval must not publish an enter event')
  f.decide(card.id)
  const entered = await barrierEnter(f.path, card.id)
  assert.equal(entered.channel_id, f.channelId, 'barrier-enter must carry the channelId for runner-side reconciliation')
  assert.equal(f.recheck.mock.callCount(), 0, 'the recheck must not run before release')
  assert.equal(f.write.mock.callCount(), 0)
  assert.equal(userRepository.lineAccessMap(f.owner.id).get(f.lineId), 'operate', 'the latch must not revoke grants')

  // Same handlers as the runner's REST API, invoked in-process with no HTTP listener.
  const { default: putPermissions } = await import('../server/api/workshop/permissions/index.put')
  const { default: getPermissions } = await import('../server/api/workshop/permissions/index.get')
  const admin = userRepository.create({ name: 'E17 admin', email: 'e17-admin@example.invalid', role: 'admin', status: 'active', password: 'local-test-only' })
  const headers = { 'authorization': `Bearer ${userRepository.createToken(admin.id, 'offline E17 admin').raw}`, 'content-type': 'application/json' }
  const api = toWebHandler(createApp().use(createRouter().put('/api/workshop/permissions', putPermissions).get('/api/workshop/permissions', getPermissions)))
  const url = 'http://localhost/api/workshop/permissions'
  const revoked = await api(new Request(url, { method: 'PUT', headers, body: JSON.stringify({ userId: f.owner.id, grants: [{ lineId: f.lineId, mode: null }] }) }))
  assert.equal(revoked.status, 200)
  const projected = await api(new Request(url, { headers }))
  assert.equal(projected.status, 200)
  const { data } = await projected.json() as { data: { users: Array<{ id: string, grants: unknown[] }> } }
  assert.deepEqual(data.users.find(u => u.id === f.owner.id)?.grants, [])
  assert.equal(f.recheck.mock.callCount(), 0, 'revocation alone must not release the barrier')
  releaseBarrier(f.path, entered)

  const out = await result
  assert.equal(out.dispatch, 'not_dispatched')
  assert.match(out.text, /审批通过后复核失败.*无可操控授权/)
  const denial = createAuditRepo(db).query({ actor: f.id, action: 'tool.call.denied' })
  assert.equal(denial.length, 1)
  assert.equal(denial[0]?.summary, `工具调用被拒(权限复核):line_grant_revoked:${f.lineId}:operate`)
  assert.equal(f.recheck.mock.callCount(), 1)
  assert.equal(f.write.mock.callCount(), 0)
  assert.equal(f.node.value, 50)
  assert.equal(existsSync(f.path), false)
  assert.equal(existsSync(`${f.path}.release`), false)
})

serialE17('E17 armed: human rejection does not enter the latch or recheck', async (t) => {
  const f = episodeCFixture(t)
  const { card, result } = f.start()
  f.decide(card.id, false)
  const out = await result
  assert.equal(out.dispatch, 'not_dispatched')
  assert.match(out.text, /用户拒绝了本次下发.*人工测试备注/)
  assert.equal(existsSync(f.path), false)
  assert.equal(f.recheck.mock.callCount(), 0)
  assert.equal(f.write.mock.callCount(), 0)
})

serialE17('E17 armed with a different latch channel bypasses the barrier and writes after the original recheck', async (t) => {
  // §15.2a channel scoping: the latch only arms for AW_E17_EPISODE_C_LATCH_CHANNEL;
  // Episode A/B channels must keep the plain approve → grant recheck → write path.
  const f = episodeCFixture(t, { latchChannel: `ch-other-${t.name.replace(/[^a-z]+/gi, '-').toLowerCase()}` })
  const { card, result } = f.start()
  f.decide(card.id)
  const out = await result
  assert.equal(existsSync(f.path), false, 'non-matching channel must never publish a barrier-enter marker')
  assert.equal(out.dispatch, 'accepted', out.text)
  assert.match(out.text, /人工测试备注/)
  assert.equal(f.recheck.mock.callCount(), 1, 'the original post-approval grant recheck must run')
  assert.equal(f.write.mock.callCount(), 1)
  const [nodeId, value, , meta] = f.write.mock.calls[0]!.arguments
  assert.deepEqual([nodeId, value, meta?.approvalId], [f.node.id, 51, card.id])
})

for (const failure of ['timeout', 'wrong nonce', 'deleted file', 'stale file', 'missing path'] as const) {
  serialE17(`E17 armed: ${failure} fails closed before grant recheck`, async (t) => {
    const f = episodeCFixture(t, { withPath: failure !== 'missing path' })
    let nowMs = 0
    if (failure === 'timeout') t.mock.method(performance, 'now', () => nowMs)
    if (failure === 'stale file') writeFileSync(f.path, 'old evidence\n', { mode: 0o600 })
    const { card, result } = f.start()
    f.decide(card.id)
    if (failure === 'timeout' || failure === 'wrong nonce' || failure === 'deleted file') {
      const entered = await barrierEnter(f.path, card.id)
      if (failure === 'timeout') nowMs = 60_000
      else if (failure === 'wrong nonce') releaseBarrier(f.path, { ...entered, nonce: 'wrong' })
      else rmSync(f.path)
    }
    await assert.rejects(result, failure === 'timeout' ? /E17 Episode C latch timed out/ : /E17 Episode C latch/)
    assert.equal(f.recheck.mock.callCount(), 0)
    assert.equal(f.write.mock.callCount(), 0)
    if (failure === 'stale file') assert.equal(readFileSync(f.path, 'utf8'), 'old evidence\n')
    else assert.equal(existsSync(f.path), false)
  })
}
