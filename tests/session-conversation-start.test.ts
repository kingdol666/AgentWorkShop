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

test('startSessionConversation(chat): 无 @ 的人类消息落会话且不触发 Agent', async () => {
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
    assert.equal(res.toAgentId, undefined, '无 @ 不投 Agent（人类闲聊）')

    const messages = f.manager.listSessionMessages(ch.channelId, res.sessionId, { limit: 50 })
    assert.equal(messages.length, 1)
    assert.equal(messages[0]!.id, res.messageId)
    assert.equal(messages[0]!.sessionId, res.sessionId)
    assert.equal(messages[0]!.role, 'ROLE_USER')
    assert.equal(messages[0]!.toAgentId, null, '人类闲聊行没有收件 Agent')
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
