/**
 * 会话驱动（2026-12-02）：群聊发给 Agent / 提交任务时自动建会话，
 * 任务行/消息/子任务都带 session_id，会话时间线与任务线按 session 过滤。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'

const { openWorkshopDb } = await import('../server/services/workshop/db/database')
const { createChannelRepo } = await import('../server/services/workshop/db/channel.repo')
const { createAgentRepo } = await import('../server/services/workshop/db/agent.repo')
const { createChannelAgentRepo } = await import('../server/services/workshop/db/channel-agent.repo')
const { createTaskRepo } = await import('../server/services/workshop/db/task.repo')
const { createMemoryRepo } = await import('../server/services/workshop/db/memory.repo')
const { createChannelEventRepo } = await import('../server/services/workshop/db/channel-event.repo')
const { createTeamRepo } = await import('../server/services/workshop/db/team.repo')
const { createTeamMemberRepo } = await import('../server/services/workshop/db/team-member.repo')
const { createMessageRepo } = await import('../server/services/workshop/db/message.repo')
const { createSubscriptionRepo } = await import('../server/services/workshop/db/subscription.repo')
const { createAgentChannelManager } = await import('../server/services/workshop/runtime/manager')
const { createAgentImpl } = await import('../server/services/workshop/agents/factory')

function fixture() {
  const db = openWorkshopDb(':memory:')
  const channels = createChannelRepo(db)
  const agents = createAgentRepo(db)
  const channelAgents = createChannelAgentRepo(db)
  const tasks = createTaskRepo(db)
  const messages = createMessageRepo(db)
  const manager = createAgentChannelManager({
    repos: {
      channels,
      agents,
      channelAgents,
      messages,
      subscriptions: createSubscriptionRepo(db),
      tasks,
      memories: createMemoryRepo(db),
      channelEvents: createChannelEventRepo(db),
      teams: createTeamRepo(db),
      teamMembers: createTeamMemberRepo(db),
    },
    implFactory: createAgentImpl,
    db,
  })
  return { db, manager, channelAgents, messages, tasks }
}

const owner = { id: 'u-owner', role: 'user' }

test('startSessionConversation(task): 建会话 + 根任务带 session_id + assign 进时间线', async () => {
  const f = fixture()
  try {
    const ch = await f.manager.createChannel({
      name: '会话任务频道',
      ownerUserId: owner.id,
      leadAgent: { name: 'Lead', harness: 'mock' },
    })
    const res = await f.manager.startSessionConversation({
      channelId: ch.channelId,
      actor: owner,
      kind: 'task',
      title: '会话任务标题',
      fromLabel: 'Owner',
      task: { title: '会话任务标题', description: '任务描述', parts: [{ text: '任务正文' }], mode: 'goal' },
    })
    assert.ok(res.sessionId.startsWith('cs-'))
    assert.ok(res.task, '返回首条任务')
    assert.equal(res.task!.sessionId, res.sessionId, '任务根行必须落 session_id')
    const session = f.manager.getChannelSession(res.sessionId)!
    const cloneIds = Object.values(JSON.parse(session.memberMapJson) as Record<string, string>)
    assert.equal(cloneIds.length, 1, 'lead 被克隆为会话实例')
    assert.equal(res.task!.assigneeId, cloneIds[0], '任务目标映射到会话 clone')

    const tasks = f.manager.listSessionTasks(ch.channelId, res.sessionId)
    assert.deepEqual(tasks.map(t => t.id), [res.task!.id], '会话任务线只含本会话任务')

    const messages = f.manager.listSessionMessages(ch.channelId, res.sessionId, { limit: 50 })
    const assign = messages.find(m => m.metadata['x-aw-task-kind'] === 'assign')
    assert.ok(assign, 'assign 消息进入会话时间线')
    assert.equal(assign!.sessionId, res.sessionId)
    assert.equal(assign!.toAgentId, cloneIds[0])

    const row = f.tasks.findById(res.task!.id)!
    assert.equal(row.sessionId, res.sessionId, '任务行持久化 session_id')
  }
  finally {
    await f.manager.shutdown()
    f.db.close()
  }
})

test('startSessionConversation(chat): 无 @ 默认投给会话 Leader clone', async () => {
  const f = fixture()
  try {
    const ch = await f.manager.createChannel({
      name: '会话消息频道',
      ownerUserId: owner.id,
      leadAgent: { name: 'Lead', harness: 'mock' },
    })
    const res = await f.manager.startSessionConversation({
      channelId: ch.channelId,
      actor: owner,
      kind: 'chat',
      text: '你好，先做个最小确认',
      title: '首次对话',
      clientMessageId: 'start-chat-1',
    })
    assert.ok(res.sessionId)
    assert.ok(res.messageId)
    assert.ok(res.toAgentId, '无 @ 默认投给会话 Leader clone')

    const messages = f.manager.listSessionMessages(ch.channelId, res.sessionId, { limit: 50 })
    const userRow = messages.find(row => row.id === res.messageId)
    assert.ok(userRow)
    assert.equal(userRow!.sessionId, res.sessionId)
    assert.equal(userRow!.role, 'ROLE_USER')
    assert.equal(userRow!.toAgentId, res.toAgentId, '消息收件人 = Leader clone')
  }
  finally {
    await f.manager.shutdown()
    f.db.close()
  }
})

test('startSessionConversation(chat, 显式 toAgentId): 投给会话 clone 并带回执', async () => {
  const f = fixture()
  try {
    const ch = await f.manager.createChannel({
      name: '会话 Agent 消息频道',
      ownerUserId: owner.id,
      leadAgent: { name: 'Lead', harness: 'mock' },
    })
    const res = await f.manager.startSessionConversation({
      channelId: ch.channelId,
      actor: owner,
      kind: 'message',
      text: '请做一个最小回复确认',
      title: '显式目标对话',
      toAgentId: ch.leadAgentId!,
      clientMessageId: 'start-message-1',
    })
    const session = f.manager.getChannelSession(res.sessionId)!
    const cloneIds = Object.values(JSON.parse(session.memberMapJson) as Record<string, string>)
    assert.equal(res.toAgentId, cloneIds[0], '基础 lead 映射到会话 clone')
    const messages = f.manager.listSessionMessages(ch.channelId, res.sessionId, { limit: 50 })
    assert.equal(messages[0]!.toAgentId, cloneIds[0])
  }
  finally {
    await f.manager.shutdown()
    f.db.close()
  }
})

test('new conversations reject a clone from another session without leaving a session behind', async () => {
  const f = fixture()
  try {
    const channel = await f.manager.createChannel({
      name: 'draft target isolation',
      ownerUserId: owner.id,
      leadAgent: { name: 'Lead', harness: 'mock' },
    })
    const started = await f.manager.startSessionConversation({
      channelId: channel.channelId, actor: owner, kind: 'message', text: 'first turn',
    })
    assert.ok(started.toAgentId)
    const before = f.manager.listChannelSessions(channel.channelId).length
    await assert.rejects(f.manager.startSessionConversation({
      channelId: channel.channelId, actor: owner, kind: 'message', text: 'second turn',
      toAgentId: started.toAgentId,
    }), { code: 'SESSION_MEMBER_UNAVAILABLE' })
    assert.equal(f.manager.listChannelSessions(channel.channelId).length, before)
  }
  finally {
    await f.manager.shutdown()
    f.db.close()
  }
})

test('submitChannelTask 显式 session：基础 lead 映射到 clone，任务行/assign 都带会话', async () => {
  const f = fixture()
  try {
    const ch = await f.manager.createChannel({
      name: '显式会话任务频道',
      ownerUserId: owner.id,
      leadAgent: { name: 'Lead', harness: 'mock' },
    })
    const created = await f.manager.createChannelSession({
      channelId: ch.channelId,
      actor: owner,
      title: '显式会话',
    })
    const task = await f.manager.submitChannelTask({
      channelId: ch.channelId,
      sessionId: created.sessionId,
      assigneeId: ch.leadAgentId!,
      title: '显式会话任务',
      fromLabel: 'Owner',
    })
    const clone = Object.values(JSON.parse(f.manager.getChannelSession(created.sessionId)!.memberMapJson) as Record<string, string>)[0]
    assert.equal(task.assigneeId, clone)
    assert.equal(task.sessionId, created.sessionId)
    const assign = f.manager.listSessionMessages(ch.channelId, created.sessionId, { limit: 50 })
      .find(m => m.metadata['x-aw-task-kind'] === 'assign')
    assert.ok(assign)
    assert.equal(assign!.metadata['x-aw-session-id'], created.sessionId)
  }
  finally {
    await f.manager.shutdown()
    f.db.close()
  }
})

test('会话任务线隔离：另一个会话看不到本会话任务', async () => {
  const f = fixture()
  try {
    const ch = await f.manager.createChannel({
      name: '会话隔离频道',
      ownerUserId: owner.id,
      leadAgent: { name: 'Lead', harness: 'mock' },
    })
    const s1 = await f.manager.createChannelSession({ channelId: ch.channelId, actor: owner, title: 'S1' })
    const s2 = await f.manager.createChannelSession({ channelId: ch.channelId, actor: owner, title: 'S2' })
    const task = await f.manager.submitSessionTask({
      channelId: ch.channelId,
      sessionId: s1.sessionId,
      actor: owner,
      title: '只属于 S1 的任务',
    })
    assert.deepEqual(f.manager.listSessionTasks(ch.channelId, s1.sessionId).map(t => t.id), [task.id])
    assert.deepEqual(f.manager.listSessionTasks(ch.channelId, s2.sessionId), [])
  }
  finally {
    await f.manager.shutdown()
    f.db.close()
  }
})

test('channel task submissions create distinct sessions and explicitly selected sessions are reused', async (t) => {
  const f = fixture()
  t.after(async () => {
    await f.manager.shutdown()
    f.db.close()
  })
  const { channelId, leadAgentId } = await f.manager.createChannel({
    name: 'Script task channel', ownerUserId: owner.id, leadAgent: { name: 'Lead', harness: 'mock' },
  })
  const input = { channelId, actor: owner, title: 'Same title from independent scripts' }
  const first = await f.manager.submitChannelConversationTask(input)
  const second = await f.manager.submitChannelConversationTask(input)
  assert.ok(first.sessionId && second.sessionId)
  assert.notEqual(first.sessionId, second.sessionId)
  assert.notEqual(first.assigneeId, second.assigneeId)
  assert.notEqual(first.assigneeId, leadAgentId)
  assert.equal(f.tasks.findById(first.id)?.sessionId, first.sessionId)
  const followup = await f.manager.submitChannelConversationTask({ ...input, title: 'Follow-up', sessionId: first.sessionId })
  assert.equal(followup.sessionId, first.sessionId)
  assert.equal(followup.assigneeId, first.assigneeId)
  assert.deepEqual(new Set(f.manager.listVisibleChannelSessions(channelId, owner).map(row => row.session.id)),
    new Set([first.sessionId, second.sessionId]))
  assert.deepEqual(f.manager.listSessionTasks(channelId, second.sessionId).map(task => task.id), [second.id])
})

test('channel messages are visible in their own timeline and reject targets from a different session', async (t) => {
  const f = fixture()
  t.after(async () => {
    await f.manager.shutdown()
    f.db.close()
  })
  const { channelId, leadAgentId } = await f.manager.createChannel({
    name: 'Script message channel', ownerUserId: owner.id, leadAgent: { name: 'Lead', harness: 'mock' },
  })
  const input = { channelId, actor: owner, toAgentId: leadAgentId!, fromLabel: 'Owner', priority: 'task' as const }
  const first = await f.manager.sendChannelMessage({ ...input, text: 'First script message' })
  const second = await f.manager.sendChannelMessage({ ...input, text: 'Second script message' })
  const reply = await f.manager.sendChannelMessage({ ...input, text: 'Same-session follow-up', sessionId: first.sessionId })
  assert.notEqual(first.sessionId, second.sessionId)
  assert.equal(reply.sessionId, first.sessionId)
  const firstRows = f.manager.listSessionMessages(channelId, first.sessionId, { limit: 30 })
  const secondRows = f.manager.listSessionMessages(channelId, second.sessionId, { limit: 30 })
  const firstMessage = firstRows.find(row => row.id === first.messageId)
  const secondMessage = secondRows.find(row => row.id === second.messageId)
  assert.equal(firstMessage?.sessionId, first.sessionId)
  assert.equal(secondMessage?.sessionId, second.sessionId)
  assert.notEqual(firstMessage?.toAgentId, leadAgentId)
  assert.notEqual(firstMessage?.toAgentId, secondMessage?.toAgentId)
  assert.equal(firstRows.find(row => row.id === reply.messageId)?.toAgentId, firstMessage?.toAgentId)
  assert.equal(secondRows.some(row => row.id === first.messageId || row.id === reply.messageId), false)
  const otherSessionTarget = firstMessage!.toAgentId!
  await assert.rejects(() => f.manager.sendChannelMessage({ ...input, text: 'Wrong target', toAgentId: otherSessionTarget, sessionId: second.sessionId }),
    { code: 'SESSION_MEMBER_UNAVAILABLE' })
})

test('reopen keeps the session lineage and never produces sessionless roots', async (t) => {
  const f = fixture()
  t.after(async () => {
    await f.manager.shutdown()
    f.db.close()
  })
  const { channelId } = await f.manager.createChannel({
    name: 'Reopen session channel', ownerUserId: owner.id, leadAgent: { name: 'Lead', harness: 'mock' },
  })
  const workerTemplate = await f.manager.createAgent({ name: 'Worker', harness: 'mock', ownerUserId: owner.id })
  const worker = await f.manager.addAgentToChannel({
    channelId, agentId: workerTemplate.id, name: 'Worker', harness: 'mock', role: 'worker',
  })
  // 场景一：原任务有会话且会话仍 active → reopen 续用原会话
  const origin = await f.manager.submitChannelConversationTask({
    channelId, actor: owner, title: 'Origin with session', assigneeId: worker.id,
  })
  assert.ok(origin.sessionId)
  f.tasks.update(origin.id, { state: 'FAILED' })
  const reopened = await f.manager.reopenTask({ channelId, taskId: origin.id, actor: owner })
  assert.equal(reopened.sessionId, origin.sessionId, 'active origin session is reused')
  assert.equal(f.tasks.findById(reopened.id)?.sessionId, origin.sessionId)

  // 场景二：遗留无会话根(历史形状) → reopen 为新根创建会话,不产生新的无会话行
  const legacy = await f.manager.submitChannelTask({ channelId, title: 'Legacy sessionless origin', assigneeId: worker.id })
  assert.equal(legacy.sessionId ?? null, null, 'legacy direct submission keeps its historical null-session shape')
  f.tasks.update(legacy.id, { state: 'FAILED' })
  const revived = await f.manager.reopenTask({ channelId, taskId: legacy.id, actor: owner })
  assert.ok(revived.sessionId, 'reopen of a legacy root must land in a session')
  assert.equal(f.tasks.findById(revived.id)?.sessionId, revived.sessionId)
  assert.ok(f.manager.listVisibleChannelSessions(channelId, owner).some(row => row.session.id === revived.sessionId),
    'the reopened session is visible in the channel session list')
  const revivedClones = new Set(Object.values(JSON.parse(f.manager.getChannelSession(revived.sessionId!)!.memberMapJson) as Record<string, string>))
  assert.ok(revived.assigneeId && revivedClones.has(revived.assigneeId), 'reopened root is assigned to the new session clone')

  // 场景三：原会话已关闭 → reopen 必须新建会话，且 assignee 从旧 clone 映射回 base
  // （R21 实机回归：旧 clone 已 enabled=0，直接投递会 404 MEMBER_NOT_FOUND）。
  const closedOrigin = await f.manager.submitChannelConversationTask({
    channelId, actor: owner, title: 'Origin with closed session', assigneeId: worker.id,
  })
  assert.ok(closedOrigin.sessionId)
  f.tasks.update(closedOrigin.id, { state: 'CANCELED' })
  await f.manager.closeChannelSession({
    channelId, sessionId: closedOrigin.sessionId!, actor: owner, reason: 'test close',
  })
  const retried = await f.manager.reopenTask({ channelId, taskId: closedOrigin.id, actor: owner })
  assert.ok(retried.sessionId, 'reopen after session close must create a new session')
  assert.notEqual(retried.sessionId, closedOrigin.sessionId, 'closed origin session is not reused')
  assert.ok(retried.assigneeId, 'reopened root keeps an assignee')
  const retriedClones = new Set(Object.values(JSON.parse(f.manager.getChannelSession(retried.sessionId!)!.memberMapJson) as Record<string, string>))
  assert.ok(retriedClones.has(retried.assigneeId!), 'old clone assignee is mapped to the new session clone')
})

for (const scoped of [true, false]) {
  test(`dispatchTask with a base worker ID wakes only the ${scoped ? 'session clone' : 'unscoped worker'}`, async (t) => {
    const f = fixture()
    t.after(async () => {
      await f.manager.shutdown()
      f.db.close()
    })
    const { channelId, leadAgentId } = await f.manager.createChannel({
      name: 'Dispatch wake', ownerUserId: owner.id, leadAgent: { name: 'Lead', harness: 'mock' },
    })
    const template = await f.manager.createAgent({ name: 'Worker', harness: 'mock', ownerUserId: owner.id })
    const worker = await f.manager.addAgentToChannel({
      channelId, agentId: template.id, name: 'Worker', harness: 'mock', role: 'worker',
    })
    const { sessionId } = await f.manager.createChannelSession({ channelId, actor: owner, title: 'Dispatch' })
    const map = JSON.parse(f.manager.getChannelSession(sessionId)!.memberMapJson) as Record<string, string>
    const cloneId = map[worker.id]
    assert.ok(cloneId && cloneId !== worker.id)
    const parent = await f.manager.submitChannelTask({
      channelId, sessionId: scoped ? sessionId : undefined, assigneeId: leadAgentId!, title: 'Root work',
    })
    const manager = f.manager as unknown as {
      ensureAgentRuntime(channelId: string, agentId: string): { wakeMailbox(): void } | undefined
    }
    const woken: string[] = []
    for (const id of [worker.id, cloneId]) {
      const runtime = manager.ensureAgentRuntime(channelId, id)
      assert.ok(runtime)
      t.mock.method(runtime, 'wakeMailbox', () => {
        woken.push(id)
      })
    }
    const child = await f.manager.dispatchTask(channelId, parent.assigneeId, {
      parentTaskId: parent.id, assigneeId: worker.id, title: 'Child work',
    })
    const expected = scoped ? cloneId : worker.id
    assert.equal(child.assigneeId, expected)
    assert.deepEqual(woken, [expected])
  })
}

test('session lead clone can dispatch and reassign within its own session', async (t) => {
  const f = fixture()
  t.after(async () => {
    await f.manager.shutdown()
    f.db.close()
  })
  const { channelId, leadAgentId } = await f.manager.createChannel({
    name: 'Session lead role channel', ownerUserId: owner.id, leadAgent: { name: 'Lead', harness: 'mock' },
  })
  const workerTemplate = await f.manager.createAgent({ name: 'Worker', harness: 'mock', ownerUserId: owner.id })
  const worker = await f.manager.addAgentToChannel({
    channelId, agentId: workerTemplate.id, name: 'Worker', harness: 'mock', role: 'worker',
  })
  const res = await f.manager.startSessionConversation({
    channelId, actor: owner, kind: 'task', title: 'Root work',
    task: { title: 'Root work', description: 'root', mode: 'goal', modeConfig: { completionPolicy: 'no-deliverable' } },
  })
  assert.ok(res.task && res.sessionId)
  const session = f.manager.getChannelSession(res.sessionId)!
  const map = JSON.parse(session.memberMapJson) as Record<string, string>
  const leadCloneId = map[leadAgentId!]
  const workerCloneId = map[worker.id]
  assert.ok(leadCloneId && workerCloneId, 'session contains lead and worker clones')
  // 会话 lead clone 的工具面必须是 lead 面（dispatch_task 注入），worker clone 不是。
  const leadTools = f.manager.hostToolDefsFor(leadCloneId).map(tool => tool.name)
  const workerTools = f.manager.hostToolDefsFor(workerCloneId).map(tool => tool.name)
  assert.ok(leadTools.includes('dispatch_task'), 'lead clone gets dispatch_task in its tool surface')
  assert.ok(!workerTools.includes('dispatch_task'), 'worker clone does not get dispatch_task')
  // 根任务进入执行态后才能派子任务
  f.tasks.update(res.task!.id, { state: 'WORKING' })
  // 会话 lead clone 的频道 role=worker、sessionRole=lead：必须能 dispatch（R21 P1）
  const child = await f.manager.dispatchTask(channelId, leadCloneId, {
    parentTaskId: res.task!.id,
    assigneeId: workerCloneId,
    title: 'Child work',
    description: 'child',
  })
  assert.equal(child.sessionId, res.sessionId, 'child task inherits the session')
  assert.equal(child.assigneeId, workerCloneId)
  assert.equal(f.tasks.findById(child.id)?.sessionId, res.sessionId)
  // 同一有效身份可重派（requireMember 的有效角色覆盖）
  const reassigned = await f.manager.reassignTask(channelId, leadCloneId, child.id, workerCloneId)
  assert.equal(reassigned.assigneeId, workerCloneId)
})

test('activeSessionOfMember is clone-only; base members use the separate A2A lookup', async () => {
  const { activeSessionOfMember, activeSessionOfBaseMember } = await import('../server/services/workshop/agents/session-clone')
  const row = {
    id: 'cs-test',
    status: 'active',
    instanceKind: 'manual',
    memberMapJson: JSON.stringify({ 'base-lead': 'clone-lead', 'base-worker': 'clone-worker' }),
  } as unknown as Parameters<typeof activeSessionOfMember>[0][number]
  assert.equal(activeSessionOfMember([row], 'base-lead'), null, 'base keys must not be treated as clone membership')
  assert.equal(activeSessionOfMember([row], 'clone-lead')?.id, 'cs-test')
  assert.equal(activeSessionOfMember([row], 'not-member'), null)
  assert.equal(activeSessionOfBaseMember([row], 'base-lead')?.id, 'cs-test', 'A2A base lookup resolves memberMap keys')
  assert.equal(activeSessionOfBaseMember([row], 'clone-lead'), null)
})

test('group chat via sendChannelConversationChat creates and reuses sessions with clone delivery', async (t) => {
  const f = fixture()
  t.after(async () => {
    await f.manager.shutdown()
    f.db.close()
  })
  const { channelId, leadAgentId } = await f.manager.createChannel({
    name: '群聊会话频道', ownerUserId: owner.id, leadAgent: { name: 'Lead', harness: 'mock' },
  })
  // 群聊入口要求频道开启 chat（与 UI 开关一致）
  f.db.prepare('UPDATE channels SET chat_enabled = 1 WHERE id = ?').run(channelId)
  // 群聊契约:无 @ 不触发 Agent;@Lead 时投给会话 Leader clone(不是基础成员)
  const first = await f.manager.sendChannelConversationChat(channelId, owner, { text: '群聊第一条 @Lead' })
  const second = await f.manager.sendChannelConversationChat(channelId, owner, { text: '群聊第二条（无人 @）' })
  const followup = await f.manager.sendChannelConversationChat(channelId, owner, { text: '续聊 @Lead', sessionId: first.sessionId })
  assert.ok(first.sessionId && second.sessionId && followup.sessionId)
  assert.notEqual(first.sessionId, second.sessionId, 'each sessionless group-chat send opens its own session')
  assert.equal(followup.sessionId, first.sessionId)
  const rows = f.manager.listSessionMessages(channelId, first.sessionId, { limit: 30 })
  const firstRow = rows.find(row => row.id === first.message.id)
  assert.ok(firstRow, 'user chat row lands in the session timeline')
  const clones = new Set(Object.values(JSON.parse(f.manager.getChannelSession(first.sessionId)!.memberMapJson) as Record<string, string>))
  const delivered = rows.find(row => row.toAgentId && clones.has(row.toAgentId))
  assert.ok(delivered, '@Lead produces a clone delivery row inside the session timeline')
  assert.notEqual(delivered.toAgentId, leadAgentId)
  const silentRow = f.manager.listSessionMessages(channelId, second.sessionId, { limit: 30 }).find(row => row.id === second.message.id)
  assert.ok(silentRow, 'sessionless @-less chat still lands in its own session timeline')
  assert.equal(silentRow!.toAgentId ?? null, null, 'group-chat contract: no @ means no agent delivery')
  // 幂等键重放：同一 clientMessageId 返回原会话，不新建
  const created = await f.manager.sendChannelConversationChat(channelId, owner, { text: '群聊第一条', clientMessageId: 'chat-idem-1' })
  const replayed = await f.manager.sendChannelConversationChat(channelId, owner, { text: '群聊第一条', clientMessageId: 'chat-idem-1' })
  assert.equal(replayed.sessionId, created.sessionId)
})
