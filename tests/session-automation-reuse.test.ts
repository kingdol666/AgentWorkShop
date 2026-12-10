/**
 * 自动化入口会话复用（R21 会话上限 429 回归）。
 *
 * 同一 schedule / 同一跨频道 peer pair / 同一 A2A caller→target 对，重复触发必须
 * 复用同一个 active 会话，而不是每次新建；任务行仍全部带 session_id。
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
  return { db, manager, tasks }
}

const owner = { id: 'u-owner', role: 'user' }
const activeSessions = (manager: ReturnType<typeof fixture>['manager'], channelId: string) =>
  manager.listVisibleChannelSessions(channelId, owner).filter(row => row.session.status === 'active')

test('schedule fires reuse one session across repeated runs', async (t) => {
  const f = fixture()
  t.after(async () => {
    await f.manager.shutdown()
    f.db.close()
  })
  const { channelId } = await f.manager.createChannel({
    name: 'Schedule reuse', ownerUserId: owner.id, leadAgent: { name: 'Lead', harness: 'mock' },
  })
  const sessionIds = new Set<string | undefined>()
  for (let i = 0; i < 9; i++) {
    const task = await f.manager.submitScheduledConversationTask({
      scheduleId: 'sched-1', channelId, ownerUserId: owner.id, title: `tick ${i}`, description: 'scheduled run',
    })
    sessionIds.add(task.sessionId)
    assert.ok(task.sessionId, 'scheduled task carries a session id')
    assert.equal(f.tasks.findById(task.id)?.sessionId, task.sessionId)
  }
  assert.equal(sessionIds.size, 1, 'all schedule runs reuse one session')
  assert.equal(activeSessions(f.manager, channelId).length, 1)
})

test('cross-channel messages reuse one source and one target session per peer pair', async (t) => {
  const f = fixture()
  t.after(async () => {
    await f.manager.shutdown()
    f.db.close()
  })
  const source = await f.manager.createChannel({
    name: 'XChannel source', ownerUserId: owner.id, leadAgent: { name: 'Source Lead', harness: 'mock' },
  })
  const target = await f.manager.createChannel({
    name: 'XChannel target', ownerUserId: owner.id, leadAgent: { name: 'Target Lead', harness: 'mock' },
  })
  for (let i = 0; i < 9; i++) {
    const sent = await f.manager.sendCrossChannelMessage(source.channelId, source.leadAgentId, {
      toChannelId: target.channelId,
      parts: [{ text: `ping ${i}` }],
    })
    assert.ok(sent.sessionId, 'cross-channel delivery is session-scoped')
  }
  assert.equal(activeSessions(f.manager, source.channelId).length, 1, 'source session reused')
  assert.equal(activeSessions(f.manager, target.channelId).length, 1, 'target session reused')
})

test('external A2A messages reuse the caller-target session', async (t) => {
  const f = fixture()
  t.after(async () => {
    await f.manager.shutdown()
    f.db.close()
  })
  const { channelId, leadAgentId } = await f.manager.createChannel({
    name: 'A2A reuse', ownerUserId: owner.id, leadAgent: { name: 'Lead', harness: 'mock' },
  })
  const workerTemplate = await f.manager.createAgent({ name: 'Worker', harness: 'mock', ownerUserId: owner.id })
  const worker = await f.manager.addAgentToChannel({
    channelId, agentId: workerTemplate.id, name: 'Worker', harness: 'mock', role: 'worker',
  })
  for (let i = 0; i < 9; i++) {
    const msg = await f.manager.sendAgentConversationMessage(channelId, leadAgentId, {
      toAgentId: worker.id,
      parts: [{ text: `a2a ${i}` }],
    })
    assert.ok(msg.messageId)
  }
  assert.equal(activeSessions(f.manager, channelId).length, 1, 'A2A pair reuses one session')
})
