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

function fixture() {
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
  const channel = repos.channels.create({ name: 'client idem', ownerUserId: 'user-1' })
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
