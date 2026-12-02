/**
 * 会话共享（2026-12-02）：公开/私有可见性、加入、邀请/接受、成员发言与权限隔离。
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
const { createChannelMemberRepo } = await import('../server/services/workshop/db/channel-member.repo')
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
  return { db, manager, channels, channelAgents, messages, members: createChannelMemberRepo(db) }
}

const owner = { id: 'u-owner', role: 'user' }
const member = { id: 'u-member', role: 'user' }

test('公开会话：频道成员可发现/加入；加入前发言被 409 拒绝', async () => {
  const f = fixture()
  try {
    const ch = await f.manager.createChannel({ name: '共享频道', ownerUserId: owner.id, leadAgent: { name: 'Lead', harness: 'mock' } })
    f.members.upsert({ channelId: ch.channelId, userId: member.id, role: 'member', status: 'active' })
    const created = await f.manager.createChannelSession({ channelId: ch.channelId, actor: owner, title: '公开会话', visibility: 'channel' })

    // 创建者 owner 成员行
    const ownerAccess = f.manager.sessionAccessOf(ch.channelId, created.sessionId, owner)
    assert.equal(ownerAccess.role, 'owner')
    assert.equal(ownerAccess.canPost, true)
    const ownerMember = f.manager.listSessionMembers(ch.channelId, created.sessionId, owner).humans.find(h => h.userId === owner.id)
    assert.equal(ownerMember?.status, 'active')

    // 普通频道成员：可读可加入，但加入前不能发言
    const access = f.manager.sessionAccessOf(ch.channelId, created.sessionId, member)
    assert.equal(access.canRead, true)
    assert.equal(access.canJoin, true)
    assert.equal(access.canPost, false)
    await assert.rejects(() => f.manager.sendSessionMessage({
      channelId: ch.channelId, sessionId: created.sessionId, actor: member, text: '还没加入',
    }), (err: { code?: string }) => err.code === 'SESSION_JOIN_REQUIRED')
    assert.throws(() => f.manager.inviteSessionMembers({
      channelId: ch.channelId, sessionId: created.sessionId, actor: member, userIds: [owner.id],
    }), (err: { code?: string }) => err.code === 'SESSION_FORBIDDEN')

    // 加入
    f.manager.joinPublicSession(ch.channelId, created.sessionId, member)
    const joined = f.manager.sessionAccessOf(ch.channelId, created.sessionId, member)
    assert.equal(joined.canPost, true)
    assert.equal(joined.role, 'member')

    // 无 @ 的人类消息：落会话、无收件 Agent
    const sent = await f.manager.sendSessionMessage({
      channelId: ch.channelId, sessionId: created.sessionId, actor: member, text: '大家好，这是人类闲聊', fromLabel: '成员甲',
    })
    assert.equal(sent.toAgentId, undefined)
    const rows = f.messages.listRecentByChannel(ch.channelId, 20).filter(row => row.sessionId === created.sessionId)
    const human = rows.find(row => row.id === sent.messageId)
    assert.ok(human)
    assert.equal(human!.role, 'ROLE_USER')
    assert.equal(human!.toAgentId, null)
    assert.equal(JSON.parse(human!.metadataJson)['x-aw-from-label'], '成员甲')

    // 可见清单：owner 和 member 都能看到
    assert.ok(f.manager.listVisibleChannelSessions(ch.channelId, member).some(a => a.session.id === created.sessionId))
  }
  finally {
    await f.manager.shutdown()
    f.db.close()
  }
})

test('私有会话：非成员不可读；邀请→接受后才可读/发言', async () => {
  const f = fixture()
  try {
    const ch = await f.manager.createChannel({ name: '私有共享频道', ownerUserId: owner.id, leadAgent: { name: 'Lead', harness: 'mock' } })
    f.members.upsert({ channelId: ch.channelId, userId: member.id, role: 'member', status: 'active' })
    const created = await f.manager.createChannelSession({ channelId: ch.channelId, actor: owner, title: '私有会话', visibility: 'private' })

    const before = f.manager.sessionAccessOf(ch.channelId, created.sessionId, member)
    assert.equal(before.canRead, false)
    assert.equal(before.canJoin, false)
    assert.throws(() => f.manager.requireSessionRead(ch.channelId, created.sessionId, member),
      (err: { code?: string }) => err.code === 'SESSION_FORBIDDEN')
    assert.ok(!f.manager.listVisibleChannelSessions(ch.channelId, member).some(a => a.session.id === created.sessionId))

    // 邀请
    const invited = f.manager.inviteSessionMembers({
      channelId: ch.channelId, sessionId: created.sessionId, actor: owner, userIds: [member.id],
    })
    assert.deepEqual(invited.invited, [member.id])
    const invites = f.manager.listSessionInvites(member.id)
    assert.ok(invites.some(invite => invite.sessionId === created.sessionId))
    const pending = f.manager.sessionAccessOf(ch.channelId, created.sessionId, member)
    assert.equal(pending.canRead, false)
    assert.equal(pending.invited, true)

    // 接受
    const accepted = f.manager.acceptSessionInvite(created.sessionId, member)
    assert.equal(accepted.canRead, true)
    assert.equal(accepted.canPost, true)
    const after = f.manager.sessionAccessOf(ch.channelId, created.sessionId, member)
    assert.equal(after.role, 'member')
    assert.equal(f.manager.listSessionInvites(member.id).some(invite => invite.sessionId === created.sessionId), false)

    const sent = await f.manager.sendSessionMessage({
      channelId: ch.channelId, sessionId: created.sessionId, actor: member, text: '接受后发言',
    })
    assert.ok(sent.messageId)
    assert.equal(f.manager.listSessionMembers(ch.channelId, created.sessionId, owner).humans.filter(h => h.status === 'active').length, 2)
  }
  finally {
    await f.manager.shutdown()
    f.db.close()
  }
})

test('可见性切换：creator 可公开/收回；成员数随加入/离开变化', async () => {
  const f = fixture()
  try {
    const ch = await f.manager.createChannel({ name: '可见性频道', ownerUserId: owner.id, leadAgent: { name: 'Lead', harness: 'mock' } })
    f.members.upsert({ channelId: ch.channelId, userId: member.id, role: 'member', status: 'active' })
    const created = await f.manager.createChannelSession({ channelId: ch.channelId, actor: owner, title: '可见性会话', visibility: 'private' })
    const summary = f.manager.setSessionVisibility(ch.channelId, created.sessionId, owner, 'channel')
    assert.equal(summary.session.visibility, 'channel')
    assert.equal(f.manager.sessionAccessOf(ch.channelId, created.sessionId, member).canJoin, true)
    f.manager.joinPublicSession(ch.channelId, created.sessionId, member)
    assert.equal(f.manager.listSessionMembers(ch.channelId, created.sessionId, owner).humans.filter(h => h.status === 'active').length, 2)
    f.manager.leaveSession(ch.channelId, created.sessionId, member)
    assert.equal(f.manager.listSessionMembers(ch.channelId, created.sessionId, owner).humans.filter(h => h.status === 'active').length, 1)
    // 创建者不能离开
    assert.throws(() => f.manager.leaveSession(ch.channelId, created.sessionId, owner),
      (err: { code?: string }) => err.code === 'SESSION_OWNER_CANNOT_LEAVE')
  }
  finally {
    await f.manager.shutdown()
    f.db.close()
  }
})
