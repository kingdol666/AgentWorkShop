/**
 * R34-09 clientTaskId 提交幂等:
 *  - 同 (channel, session, clientTaskId) 重复提交返回同一任务,不新增根行;
 *  - 归属冲突(同 clientTaskId 落到不同会话)→ 409 PROJECT_SOURCE_CONFLICT;
 *  - 不传 clientTaskId 行为不变;不同键正常新建。
 * 覆盖 REST 直发(submitChannelTask)与对话链路(submitChannelConversationTask)。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-task-client-idem-'))

const { openWorkshopDb } = await import('../server/services/workshop/db/database')
const { createUserRepo } = await import('../server/services/workshop/db/user.repo')
const { createChannelRepo } = await import('../server/services/workshop/db/channel.repo')
const { createAgentRepo } = await import('../server/services/workshop/db/agent.repo')
const { createChannelAgentRepo } = await import('../server/services/workshop/db/channel-agent.repo')
const { createTaskRepo } = await import('../server/services/workshop/db/task.repo')
const { createMemoryRepo } = await import('../server/services/workshop/db/memory.repo')
const { createChannelEventRepo } = await import('../server/services/workshop/db/channel-event.repo')
const { createChannelTemplateRepo } = await import('../server/services/workshop/db/channel-template.repo')
const { createTeamRepo } = await import('../server/services/workshop/db/team.repo')
const { createTeamMemberRepo } = await import('../server/services/workshop/db/team-member.repo')
const { createMessageRepo } = await import('../server/services/workshop/db/message.repo')
const { createSubscriptionRepo } = await import('../server/services/workshop/db/subscription.repo')
const { createScheduledTaskRepo } = await import('../server/services/workshop/db/scheduled-task.repo')
const { createChatMessageRepo } = await import('../server/services/workshop/db/chat-message.repo')
const { createOutboxRepo } = await import('../server/services/workshop/db/outbox.repo')
const { createAgentChannelManager } = await import('../server/services/workshop/runtime/manager')
const { createAgentImpl } = await import('../server/services/workshop/agents/factory')

function fixture(ownerUserId = 'user-1') {
  const db = openWorkshopDb(':memory:')
  const repos = {
    users: createUserRepo(db),
    channels: createChannelRepo(db),
    agents: createAgentRepo(db),
    channelAgents: createChannelAgentRepo(db),
    tasks: createTaskRepo(db),
    memories: createMemoryRepo(db),
    channelEvents: createChannelEventRepo(db),
    channelTemplates: createChannelTemplateRepo(db),
    teams: createTeamRepo(db),
    teamMembers: createTeamMemberRepo(db),
    messages: createMessageRepo(db),
    subscriptions: createSubscriptionRepo(db),
    schedules: createScheduledTaskRepo(db),
    chatMessages: createChatMessageRepo(db),
    outbox: createOutboxRepo(db),
  }
  const channel = repos.channels.create({ name: 'client idem', ownerUserId })
  const lead = repos.channelAgents.create({ channelId: channel.id, templateId: null, name: 'lead', harness: 'mock', role: 'lead' })
  repos.channels.update(channel.id, { leadAgentId: lead.id })
  const manager = createAgentChannelManager({ db, repos, implFactory: createAgentImpl })
  return { db, repos, manager, channel, lead }
}

function rootCount(f: ReturnType<typeof fixture>): number {
  return (f.db.prepare('SELECT COUNT(*) AS n FROM tasks WHERE parent_id IS NULL').get() as { n: number }).n
}

test('REST 直发:同 clientTaskId 重复提交返回同一任务,仅一行根', async (t) => {
  const f = fixture()
  t.after(async () => {
    await f.manager.shutdown()
    f.db.close()
  })
  const first = await f.manager.submitChannelTask({
    channelId: f.channel.id, title: '同一键', description: 'probe', clientTaskId: 'cli-rest-1',
  })
  const second = await f.manager.submitChannelTask({
    channelId: f.channel.id, title: '同一键 换标题', description: 'probe', clientTaskId: 'cli-rest-1',
  })
  assert.equal(second.id, first.id, '重复提交必须返回既有任务')
  assert.equal(rootCount(f), 1, '不得新增根行')
})

test('直接调用 completeTask 不能越过同一派发中的数控审批', async (t) => {
  const { getToolApprovals } = await import('../server/services/workshop/agents/tool-approvals')
  const f = fixture()
  const runtime = new AbortController()
  t.after(async () => {
    runtime.abort()
    await f.manager.shutdown()
    f.db.close()
  })
  const task = await f.manager.submitChannelTask({ channelId: f.channel.id, title: '审批中' })
  const pending = getToolApprovals().request(task.assigneeId, 'recipe:pending', 'dcw', 'test', {
    executionScope: {
      taskId: task.id, channelId: f.channel.id, agentId: task.assigneeId,
      assignmentGeneration: task.assignmentGeneration, executionLeaseId: task.executionLeaseId,
      signal: runtime.signal, assertActive: () => {},
    },
  })
  await assert.rejects(f.manager.completeTask(f.channel.id, task.assigneeId, { taskId: task.id }), {
    status: 409, code: 'DCW_RECEIPT_PENDING',
  })
  assert.equal(getToolApprovals().hasUnsettledDcwForTask(task), true)
  runtime.abort()
  assert.equal((await pending).approved, false)
  assert.equal(getToolApprovals().hasUnsettledDcwForTask(task), false)
})

for (const action of ['complete', 'terminate'] as const) {
  test(`人工收口不能抢占本任务及后代的数控审批与回执，允许 ${action}`, { timeout: 10_000 }, async (t) => {
    const { runWithExecutionScope } = await import('../server/services/workshop/agents/execution-scope')
    const { runWithDeferredIndustrialApproval } = await import('../server/services/workshop/agents/industrial/deferred-approval')
    const { getToolApprovals } = await import('../server/services/workshop/agents/tool-approvals')
    const { SessionLoops } = await import('../server/services/workshop/runtime/session-loop')
    const f = fixture()
    const runtime = new AbortController()
    const finish = Promise.withResolvers<undefined>()
    t.after(async () => {
      finish.resolve(undefined)
      runtime.abort()
      await f.manager.shutdown()
      f.db.close()
    })
    const actor = { id: 'user-1', role: 'user' }
    const channelId = f.channel.id
    const { sessionId, members } = await f.manager.createChannelSession({ channelId, actor })
    const assigneeId = members.find(m => m.baseAgentId === f.lead.id)!.cloneId
    const base = { channelId, sessionId, assigneeId, state: 'WORKING' }
    const root = f.repos.tasks.create({ ...base, title: '根任务' })
    const child = f.repos.tasks.create({ ...base, title: '子任务', parentId: root.id })
    const leaf = f.repos.tasks.create({ ...base, title: '下发', parentId: child.id, executionLeaseId: 'lease' })
    const approvals = getToolApprovals()
    const stop = t.mock.method(SessionLoops.prototype, 'stopTask')
    const request = await runWithExecutionScope({
      channelId, taskId: leaf.id, agentId: assigneeId, assignmentGeneration: leaf.assignmentGeneration,
      executionLeaseId: 'lease', signal: runtime.signal, runtimeSignal: runtime.signal, assertActive: () => {},
    }, () => runWithDeferredIndustrialApproval({ tool: 'recipe_trial', sessionId, assertActive: () => {} }, async () => {
      const decision = await approvals.request(assigneeId, 'recipe:trial', 'dcw', 'test')
      if (decision.approved) await finish.promise
      return { text: decision.comment, isError: !decision.approved }
    }))
    const id = JSON.parse(request.text).approval_id
    const resolve = (taskId: string, kind: 'complete' | 'terminate') =>
      f.manager.resolveSessionTask(channelId, sessionId, taskId, { action: kind, note: '人工验收' }, actor)
    const checkBlocked = async () => {
      for (const target of [leaf, root]) {
        await assert.rejects(resolve(target.id, 'complete'), { status: 409, code: 'DCW_RECEIPT_PENDING' })
      }
      assert.equal(stop.mock.callCount(), 0)
      for (const item of [root, child, leaf]) assert.equal(f.repos.tasks.findById(item.id)?.state, 'WORKING')
    }
    await checkBlocked()
    assert.equal(approvals.findPending(id)?.status, 'pending')
    if (action === 'complete') {
      approvals.decide(id, true, 'ok')
      await checkBlocked()
      finish.resolve(undefined)
      await new Promise(resolve => setImmediate(resolve))
    }
    assert.equal((await resolve(root.id, action)).state, action === 'complete' ? 'COMPLETED' : 'CANCELED')
    assert.equal(approvals.findPending(id), undefined)
    for (const item of [child, leaf]) assert.equal(f.repos.tasks.findById(item.id)?.state, 'CANCELED')
  })
}

test('对话链路:同会话同 clientTaskId 重复提交返回同一任务', async (t) => {
  const f = fixture()
  t.after(async () => {
    await f.manager.shutdown()
    f.db.close()
  })
  const session = await f.manager.createChannelSession({
    channelId: f.channel.id, actor: { id: 'user-1', role: 'user' }, title: '对话',
  })
  const first = await f.manager.submitChannelConversationTask({
    channelId: f.channel.id, sessionId: session.sessionId, actor: { id: 'user-1', role: 'user' },
    title: '对话任务', description: 'probe', clientTaskId: 'cli-conv-1',
  })
  const second = await f.manager.submitChannelConversationTask({
    channelId: f.channel.id, sessionId: session.sessionId, actor: { id: 'user-1', role: 'user' },
    title: '对话任务 换标题', description: 'probe', clientTaskId: 'cli-conv-1',
  })
  assert.equal(second.id, first.id)
  assert.equal(rootCount(f), 1)
})

test('自动建会话的任务并发提交和丢包重试共用首个会话与根任务', async (t) => {
  const f = fixture()
  t.after(async () => {
    await f.manager.shutdown()
    f.db.close()
  })
  const request = {
    channelId: f.channel.id, actor: { id: 'user-1', role: 'user' },
    title: '自动建会话', clientTaskId: 'cli-auto',
  }
  const send = () => f.manager.submitChannelConversationTask(request)
  const [first, concurrent] = await Promise.all([send(), send()])
  assert.ok(first.sessionId)
  assert.equal(concurrent.id, first.id)
  const retry = await send()
  assert.equal(retry.id, first.id)
  assert.equal(retry.sessionId, first.sessionId)
  await assert.rejects(f.manager.submitChannelConversationTask({
    ...request, actor: { id: 'another-user', role: 'user' },
  }))
  assert.equal(rootCount(f), 1)
  assert.equal(f.manager.listChannelSessions(f.channel.id).length, 1)
})

test('归属冲突:同 clientTaskId 落到不同会话 → 409', async (t) => {
  const f = fixture()
  t.after(async () => {
    await f.manager.shutdown()
    f.db.close()
  })
  const s1 = await f.manager.createChannelSession({ channelId: f.channel.id, actor: { id: 'user-1', role: 'user' }, title: 's1' })
  const s2 = await f.manager.createChannelSession({ channelId: f.channel.id, actor: { id: 'user-1', role: 'user' }, title: 's2' })
  await f.manager.submitChannelConversationTask({
    channelId: f.channel.id, sessionId: s1.sessionId, actor: { id: 'user-1', role: 'user' },
    title: '冲突 A', clientTaskId: 'cli-conflict',
  })
  await assert.rejects(
    () => f.manager.submitChannelConversationTask({
      channelId: f.channel.id, sessionId: s2.sessionId, actor: { id: 'user-1', role: 'user' },
      title: '冲突 B', clientTaskId: 'cli-conflict',
    }),
    (err: { code?: string }) => err.code === 'PROJECT_SOURCE_CONFLICT',
  )
})

test('不同 clientTaskId 正常新建;不传键行为不变', async (t) => {
  const f = fixture()
  t.after(async () => {
    await f.manager.shutdown()
    f.db.close()
  })
  await f.manager.submitChannelTask({ channelId: f.channel.id, title: '任务 A', clientTaskId: 'cli-a' })
  await f.manager.submitChannelTask({ channelId: f.channel.id, title: '任务 B', clientTaskId: 'cli-b' })
  await f.manager.submitChannelTask({ channelId: f.channel.id, title: '任务 C' })
  assert.equal(rootCount(f), 3)
})

test('会话领队自动派发仅用本会话成员，loop 重试幂等，提交人降权后停止', async (t) => {
  const { userRepository } = await import('../server/repositories/user.repository')
  const actor = userRepository.create({
    name: 'loop owner', email: 'loop-owner@example.invalid', password: 'test-loop-123', role: 'admin', status: 'active',
  })
  const f = fixture(actor.id)
  t.after(async () => {
    await f.manager.shutdown()
    f.db.close()
  })
  const channelId = f.channel.id
  const worker = f.repos.channelAgents.create({
    channelId, templateId: null, name: 'worker', harness: 'mock', role: 'worker', config: { delayMs: 5 },
  })
  const other = await f.manager.createChannelSession({ channelId, actor, title: '另一会话' })
  const session = await f.manager.createChannelSession({ channelId, actor, title: '当前会话' })
  const sessionId = session.sessionId
  const tasks = () => f.manager.listSessionTasks(channelId, sessionId)
  const roots = () => tasks().filter(task => !task.parentId)
  const request = {
    channelId, sessionId, actor, title: '会话循环', mode: 'loop' as const,
    modeConfig: { maxIterations: 3, intervalMs: 300 }, clientTaskId: 'first',
  }
  const first = await f.manager.submitSessionTask(request)
  assert.equal((await f.manager.submitSessionTask(request)).id, first.id)
  const deadline = Date.now() + 8_000
  while (roots().filter(task => task.state === 'COMPLETED').length < 2 && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  assert.equal(roots().length, 2)
  assert.ok(roots().every(task => task.state === 'COMPLETED' && task.assigneeId === first.assigneeId))
  const children = tasks().filter(task => task.parentId)
  assert.equal(children.length, 2)
  const clone = session.members.find(m => m.baseAgentId === worker.id)!.cloneId
  assert.ok(children.every(task => task.assigneeId === clone && task.state === 'COMPLETED'))
  assert.equal(f.manager.listSessionTasks(channelId, other.sessionId).length, 0)
  userRepository.update(actor.id, { role: 'user' })
  await new Promise(resolve => setTimeout(resolve, 450))
  assert.equal(roots().length, 2, '角色已变化，旧管理员的后续轮必须停止')
})

test('内部重放遇到既有键或同名活动根均拒绝，正常用户重提保持幂等', async (t) => {
  const f = fixture()
  t.after(async () => {
    await f.manager.shutdown()
    f.db.close()
  })
  const actor = { id: 'user-1', role: 'user' }
  const channelId = f.channel.id
  const { sessionId } = await f.manager.createChannelSession({ channelId, actor })
  const request = { actor, channelId, sessionId, title: '现有活动任务', clientTaskId: 'claimed' }
  const root = await f.manager.submitSessionTask(request)
  const replay = { ...request, mode: 'loop' as const, modeConfig: { maxIterations: 3 } }
  await assert.rejects(f.manager.submitSessionTask({ ...replay, title: '另一任务' }, true), { code: 'LOOP_ROOT_CONFLICT' })
  await assert.rejects(f.manager.submitSessionTask({ ...replay, clientTaskId: 'new-key' }, true), { code: 'LOOP_ROOT_CONFLICT' })
  assert.equal((await f.manager.submitSessionTask(request)).id, root.id)
  assert.equal(rootCount(f), 1)
})

test('换线、解绑在异步清理前同步停止频道循环，无变化不停止', async (t) => {
  const { getDcwLineRepo } = await import('../server/services/workshop/dcw/dcw-line.repo')
  const { SessionLoops } = await import('../server/services/workshop/runtime/session-loop')
  const f = fixture()
  t.after(async () => {
    await f.manager.shutdown()
    f.db.close()
  })
  const line = getDcwLineRepo().create({ name: '隔离验收线', simulated: true })
  const stop = t.mock.method(SessionLoops.prototype, 'stop')
  const channelId = f.channel.id
  f.repos.channels.setLine(channelId, 'old')
  await f.manager.bindChannelLine(channelId, 'old')
  assert.equal(stop.mock.callCount(), 0)
  const change = f.manager.bindChannelLine(channelId, line.id)
  assert.deepEqual(stop.mock.calls[0]?.arguments, [channelId])
  await change
  const unbind = f.manager.bindChannelLine(channelId, null)
  assert.deepEqual(stop.mock.calls[1]?.arguments, [channelId])
  await unbind
})

for (const action of ['fail', 'cancel', 'pause-cancel-resume', 'human-complete', 'human-child'] as const) {
  test(`会话模拟 loop 子任务 ${action} 收口后队列继续，不重试孤立子任务`, async (t) => {
    const f = fixture()
    t.after(async () => {
      await f.manager.shutdown()
      f.db.close()
    })
    const actor = { id: 'user-1', role: 'user' }
    const channelId = f.channel.id
    f.repos.channelAgents.create({
      channelId, templateId: null, name: 'worker', harness: 'mock', role: 'worker', config: { delayMs: action === 'fail' ? 5 : 2_000 },
    })
    const { sessionId } = await f.manager.createChannelSession({ channelId, actor })
    const request = { actor, channelId, sessionId }
    const first = await f.manager.submitSessionTask({
      ...request, title: action === 'fail' ? '[mock:fail]' : '待处置',
      mode: 'loop', modeConfig: { maxIterations: action === 'human-child' ? 1 : 2, intervalMs: 100 },
    })
    const second = await f.manager.submitSessionTask({ ...request, title: '[mock:simple] 下一根' })
    const tasks = () => f.manager.listSessionTasks(channelId, sessionId)
    const waitUntil = async (predicate: () => boolean) => {
      // 子任务创建与后继任务完成是两次独立等待。中间控制操作不占用后者的期限。
      const deadline = Date.now() + 8_000
      while (!predicate() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20))
      assert.ok(predicate(), JSON.stringify(tasks().map(t => [t.title, t.state])))
    }
    await waitUntil(() => tasks().some(task => task.parentId === first.id))
    const child = tasks().find(task => task.parentId === first.id)!
    if (action === 'cancel') await f.manager.cancelTask(channelId, first.assigneeId, { taskId: child.id })
    if (action === 'pause-cancel-resume') {
      await f.manager.pauseSessionTask(channelId, sessionId, first.id, {}, actor)
      await f.manager.cancelTask(channelId, first.assigneeId, { taskId: child.id })
      assert.equal(f.repos.tasks.findById(first.id)?.state, 'WAITING')
      await f.manager.resumeSessionTask(channelId, sessionId, first.id, actor)
    }
    if (action === 'human-complete' || action === 'human-child') {
      const target = action === 'human-child' ? child.id : first.id
      await f.manager.resolveSessionTask(channelId, sessionId, target, { action: 'complete', note: '人工验收已完成' }, actor)
    }
    await waitUntil(() => tasks().some(task => task.id === second.id && task.state === 'COMPLETED'))
    const expected = { 'fail': 'FAILED', 'cancel': 'CANCELED', 'pause-cancel-resume': 'CANCELED', 'human-complete': 'COMPLETED', 'human-child': 'COMPLETED' }[action]
    assert.equal(f.repos.tasks.findById(first.id)?.state, expected)
    assert.equal(f.repos.tasks.findById(child.id)?.state, action === 'human-complete' ? 'CANCELED' : expected)
    assert.equal(f.repos.tasks.findById(child.id)?.retryCount, 0)
    assert.equal(rootCount(f), 2)
  })
}

test('重放等待期间仅会话管理者可终止后续轮，保留已完成的一轮', async (t) => {
  const { userRepository } = await import('../server/repositories/user.repository')
  const actor = userRepository.create({
    name: 'loop manager', email: 'loop-manager@example.invalid', password: 'test-loop-321', role: 'user', status: 'active',
  })
  const f = fixture(actor.id)
  t.after(async () => {
    await f.manager.shutdown()
    f.db.close()
  })
  const channelId = f.channel.id
  const { sessionId } = await f.manager.createChannelSession({ channelId, actor })
  const root = await f.manager.submitSessionTask({
    actor, channelId, sessionId, title: '检查循环取消', mode: 'loop', modeConfig: { maxIterations: 2, intervalMs: 350 },
  })
  const deadline = Date.now() + 8_000
  while (f.repos.tasks.findById(root.id)?.state !== 'COMPLETED' && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  assert.equal(f.repos.tasks.findById(root.id)?.state, 'COMPLETED')
  const request = { action: 'terminate' as const, note: '停止后续轮' }
  await assert.rejects(f.manager.resolveSessionTask(channelId, sessionId, root.id, request, { id: 'stranger', role: 'user' }))
  const result = await f.manager.resolveSessionTask(channelId, sessionId, root.id, request, actor)
  assert.equal(result.state, 'COMPLETED')
  await new Promise(resolve => setTimeout(resolve, 500))
  assert.equal(rootCount(f), 1)
})
