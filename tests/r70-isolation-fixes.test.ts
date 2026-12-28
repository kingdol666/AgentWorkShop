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
      channels, agents, channelAgents, messages,
      subscriptions: createSubscriptionRepo(db), tasks,
      memories: createMemoryRepo(db), channelEvents: createChannelEventRepo(db),
      teams: createTeamRepo(db), teamMembers: createTeamMemberRepo(db),
    },
    implFactory: createAgentImpl,
    db,
  })
  return { db, manager, channelAgents, messages, tasks }
}

const owner = { id: 'u-r70-iso', role: 'user' }

test('R70 L3/L6: session lead mail and task views are scoped to own session', async (t) => {
  const f = fixture()
  t.after(async () => {
    await f.manager.shutdown()
    f.db.close()
  })
  const ch = await f.manager.createChannel({ name: 'R70 isolation', ownerUserId: owner.id, leadAgent: { name: 'Lead', harness: 'mock' } })
  const workerTpl = await f.manager.createAgent({ name: 'Worker', harness: 'mock', ownerUserId: owner.id })
  const worker = await f.manager.addAgentToChannel({ channelId: ch.channelId, agentId: workerTpl.id, name: 'Worker', harness: 'mock', role: 'worker' })

  const s1 = await f.manager.createChannelSession({ channelId: ch.channelId, actor: owner, title: 'S1' })
  const s2 = await f.manager.createChannelSession({ channelId: ch.channelId, actor: owner, title: 'S2' })
  const m1 = JSON.parse(f.manager.getChannelSession(s1.sessionId)!.memberMapJson) as Record<string, string>
  const m2 = JSON.parse(f.manager.getChannelSession(s2.sessionId)!.memberMapJson) as Record<string, string>
  const lead1 = m1[ch.leadAgentId!]!, lead2 = m2[ch.leadAgentId!]!
  const worker1 = m1[worker.id]!, worker2 = m2[worker.id]!

  const t1 = await f.manager.submitChannelTask({ channelId: ch.channelId, sessionId: s1.sessionId, assigneeId: ch.leadAgentId!, title: 'S1 task' })
  const t2 = await f.manager.submitChannelTask({ channelId: ch.channelId, sessionId: s2.sessionId, assigneeId: ch.leadAgentId!, title: 'S2 task' })
  assert.equal((await f.manager.listTasks(ch.channelId, lead1)).map(x => x.id).includes(t1.id), true)
  assert.equal((await f.manager.listTasks(ch.channelId, lead1)).map(x => x.id).includes(t2.id), false)
  await assert.rejects(() => f.manager.getTask(ch.channelId, lead1, t2.id), /会话作用域/)
  await assert.rejects(() => f.manager.cancelTask(ch.channelId, lead1, { taskId: t2.id }), /会话作用域/)

  await f.manager.sendA2A(ch.channelId, lead1, { toAgentId: worker1, parts: [{ text: 'secret-s1' }], metadata: { 'x-aw-task-kind': 'assign', 'x-aw-task-id': t1.id, 'x-aw-trace': 'keep' } })
  await f.manager.sendA2A(ch.channelId, lead2, { toAgentId: worker2, parts: [{ text: 'secret-s2' }] })
  const mails = await f.manager.listChannelMail(ch.channelId, lead1, { limit: 100 })
  const text = mails.map(m => m.parts.map(p => ('text' in p ? p.text : '')).join(' ')).join('|')
  assert.ok(text.includes('secret-s1'))
  assert.ok(!text.includes('secret-s2'), '会话 lead 不得读取其它会话私信')
  const all = f.messages.listRecentByChannel(ch.channelId, 100)
  const sent = all.find(r => String(r.partsJson).includes('secret-s1'))
  assert.ok(sent)
  const meta = JSON.parse(sent!.metadataJson)
  assert.equal(meta['x-aw-task-kind'], undefined, '调用方不得伪造任务控制元数据')
  assert.equal(meta['x-aw-task-id'], undefined)
  assert.equal(meta['x-aw-trace'], 'keep')
})
