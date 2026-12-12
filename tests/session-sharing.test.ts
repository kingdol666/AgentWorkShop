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
const { createChannelSessionRepo } = await import('../server/services/workshop/db/channel-session.repo')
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
  return { db, manager, channels, channelAgents, messages, tasks, members: createChannelMemberRepo(db) }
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
    // 会话内身份必须可从 members API 读出：lead clone 的 channel role 统一 worker，
    // 但 sessionRole 应为 lead（否则前端/外部只看到一排 worker）。
    const leadClone = created.members.find(m => m.baseAgentId === ch.leadAgentId)
    const leadMember = f.manager.listSessionMembers(ch.channelId, created.sessionId, owner).agents.find(a => a.agentId === leadClone?.cloneId)
    assert.equal(leadMember?.sessionRole, 'lead')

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

    // 无 @ 的普通消息：默认投给会话 Leader clone（不再是静默人类闲聊）
    const sent = await f.manager.sendSessionMessage({
      channelId: ch.channelId, sessionId: created.sessionId, actor: member, text: '大家好，这是会话消息', fromLabel: '成员甲',
    })
    assert.ok(sent.toAgentId, '无 @ 默认投 Leader clone')
    const rows = f.messages.listRecentByChannel(ch.channelId, 20).filter(row => row.sessionId === created.sessionId)
    const human = rows.find(row => row.id === sent.messageId)
    assert.ok(human)
    assert.equal(human!.role, 'ROLE_USER')
    assert.equal(human!.toAgentId, sent.toAgentId)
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

test('活动手工会话可追加 worker clone，session.memberMap 与 runtime 元数据同步', async () => {
  const f = fixture()
  try {
    const ch = await f.manager.createChannel({ name: '会话扩员频道', ownerUserId: owner.id, leadAgent: { name: 'Lead', harness: 'mock' } })
    const created = await f.manager.createChannelSession({ channelId: ch.channelId, actor: owner, title: '扩员会话' })
    const tpl = await f.manager.createAgent({ name: 'ExtraWorker', harness: 'mock', ownerUserId: owner.id })
    const base = await f.manager.addAgentToChannel({ channelId: ch.channelId, agentId: tpl.id, role: 'worker', actor: owner })

    const added = await f.manager.addSessionAgent(ch.channelId, created.sessionId, { baseAgentId: base.id }, owner)
    assert.equal(added.member.baseAgentId, base.id)
    assert.equal(added.member.role, 'worker')

    const session = createChannelSessionRepo(f.db).findById(created.sessionId)!
    const memberMap = JSON.parse(session.memberMapJson) as Record<string, string>
    assert.equal(memberMap[base.id], added.member.cloneId)

    const runtime = f.manager.listSessionRuntime(ch.channelId, created.sessionId, owner)
      .find(item => item.runtimeObjectId === added.member.cloneId)
    assert.ok(runtime)
    assert.equal(runtime!.sessionId, created.sessionId)
    assert.equal(runtime!.baseAgentId, base.id)
    assert.equal(runtime!.harness, 'mock')

    await assert.rejects(
      () => f.manager.addSessionAgent(ch.channelId, created.sessionId, { baseAgentId: base.id }, owner),
      (err: { code?: string }) => err.code === 'SESSION_AGENT_EXISTS',
    )
    await assert.rejects(
      () => f.manager.addSessionAgent(ch.channelId, created.sessionId, { baseAgentId: added.member.cloneId }, owner),
      (err: { code?: string }) => err.code === 'SESSION_AGENT_INVALID',
    )
  }
  finally {
    await f.manager.shutdown()
    f.db.close()
  }
})

test('local worker belongs only to its session and supports existing runtime edits', async () => {
  const f = fixture()
  try {
    const { channelId, leadAgentId } = await f.manager.createChannel({ name: 'Local team', ownerUserId: owner.id, leadAgent: { name: 'Lead', harness: 'mock' } })
    const a = await f.manager.createChannelSession({ channelId, actor: owner, visibility: 'channel' })
    const sessions = createChannelSessionRepo(f.db)
    f.members.upsert({ channelId, userId: member.id, role: 'member', status: 'active' })
    f.manager.joinPublicSession(channelId, a.sessionId, member)
    const create = { create: { name: 'Local worker' } }
    await assert.rejects(f.manager.addSessionAgent(channelId, a.sessionId, create, member), { code: 'SESSION_FORBIDDEN' })
    await assert.rejects(f.manager.addSessionAgent('other-channel', a.sessionId, create, owner), { code: 'NOT_FOUND' })
    await assert.rejects(f.manager.addSessionAgent(channelId, a.sessionId, { create: { ...create.create, harness: 'constructor' } }, owner), { code: 'UNKNOWN_HARNESS' })
    const { member: added, runtime } = await f.manager.addSessionAgent(channelId, a.sessionId, create, owner)
    const clone = f.channelAgents.findById(added.cloneId)!
    assert.equal(added.baseAgentId, null)
    assert.equal(runtime.baseAgentId, null)
    assert.equal(runtime.agentId, clone.id)
    assert.equal(runtime.harness, 'mock')
    assert.equal(clone.sessionRole, 'worker')
    assert.equal(clone.cloneOfAgentId, null)
    assert.equal(clone.sessionId, a.sessionId)
    assert.equal(JSON.parse(sessions.findById(a.sessionId)!.memberMapJson)[clone.id], clone.id)
    assert.equal(f.channels.findById(channelId)!.leadAgentId, leadAgentId)
    assert.deepEqual(f.channelAgents.listByChannel(channelId).filter(row => !row.sessionId).map(row => row.id), [leadAgentId])
    assert.ok(f.manager.listSessionMembers(channelId, a.sessionId, owner).agents.some(agent => agent.agentId === clone.id))

    const b = await f.manager.createChannelSession({ channelId, actor: owner })
    assert.deepEqual(b.members.map(row => row.baseAgentId), [leadAgentId])
    assert.ok(!f.manager.listSessionRuntime(channelId, b.sessionId, owner).some(row => row.agentId === clone.id))
    await assert.rejects(f.manager.removeSessionAgent(channelId, b.sessionId, clone.id, owner), { code: 'NOT_FOUND' })
    await assert.rejects(f.manager.removeSessionAgent(channelId, a.sessionId, clone.id, member), { code: 'SESSION_FORBIDDEN' })
    await assert.rejects(f.manager.removeSessionAgent(channelId, a.sessionId, a.members[0]!.cloneId, owner), { code: 'SESSION_LEAD_UNDELETABLE' })
    const managed = sessions.create({ channelId, instanceKind: 'task', memberMap: {} })
    await assert.rejects(f.manager.addSessionAgent(channelId, managed.id, create, owner), { code: 'SESSION_MANAGED' })
    await assert.rejects(f.manager.removeSessionAgent(channelId, managed.id, clone.id, owner), { code: 'SESSION_MANAGED' })
    sessions.close(b.sessionId)
    await assert.rejects(f.manager.addSessionAgent(channelId, b.sessionId, create, owner), { code: 'SESSION_NOT_ACTIVE' })
    await assert.rejects(f.manager.removeSessionAgent(channelId, b.sessionId, b.members[0]!.cloneId, owner), { code: 'SESSION_NOT_ACTIVE' })
    const edited = await f.manager.updateSessionRuntime(channelId, a.sessionId, clone.id, {
      expectedRevision: 0, overrides: { runtimePrompt: 'Session-specific instructions' },
    }, owner)
    assert.equal(edited.revision, 1)
    assert.equal(edited.overrides.runtimePrompt, 'Session-specific instructions')
  }
  finally {
    await f.manager.shutdown()
    f.db.close()
  }
})

test('removal blocks live work and retains legacy timeline, task and runtime history', async (t) => {
  const f = fixture()
  try {
    const { channelId } = await f.manager.createChannel({ name: 'History', ownerUserId: owner.id, leadAgent: { name: 'Lead', harness: 'mock' } })
    const { sessionId } = await f.manager.createChannelSession({ channelId, actor: owner })
    const { member: { cloneId } } = await f.manager.addSessionAgent(channelId, sessionId, { create: { name: 'Worker', harness: 'mock' } }, owner)
    const edit = await f.manager.updateSessionRuntime(channelId, sessionId, cloneId, {
      expectedRevision: 0, overrides: { runtimePrompt: 'Keep this revision' },
    }, owner)
    const remove = () => f.manager.removeSessionAgent(channelId, sessionId, cloneId, owner)
    const scoped = f.manager as unknown as { runtimeOf: (channelId: string, agentId: string) => unknown }
    const actual = scoped.runtimeOf.bind(f.manager)
    const busy = t.mock.method(scoped, 'runtimeOf', (cid: string, id: string) => id === cloneId ? { hasActiveExecution: () => true } : actual(cid, id))
    await assert.rejects(remove(), { code: 'SESSION_AGENT_BUSY' })
    busy.mock.restore()

    const pending = f.messages.create({ channelId, toAgentId: cloneId, role: 'ROLE_USER', parts: [{ text: 'Old delivery' }] })
    await assert.rejects(remove(), { code: 'SESSION_AGENT_BUSY' })
    f.db.prepare(`UPDATE messages SET state = 'consumed' WHERE id = ?`).run(pending.id)
    const task = f.tasks.create({ channelId, assigneeId: cloneId, title: 'Old task', state: 'WORKING' })
    await assert.rejects(remove(), { code: 'SESSION_AGENT_BUSY' })
    f.tasks.update(task.id, { state: 'COMPLETED' })
    assert.equal(f.channelAgents.findById(cloneId)?.enabled, 1)
    const token = f.channelAgents.findById(cloneId)!.token
    assert.deepEqual(await remove(), { removed: true, cloneId })
    assert.equal(f.channelAgents.findById(cloneId)?.enabled, 0)
    assert.equal(f.manager.findByToken(token), undefined)
    await assert.rejects(f.manager.updateChannelAgent(cloneId, { enabled: 1 }), { code: 'SESSION_RUNTIME_API_REQUIRED' })
    await assert.rejects(f.manager.removeAgentFromChannel(channelId, cloneId), { code: 'CHANNEL_AGENT_PROTECTED' })
    assert.ok(!f.manager.listSessionRuntime(channelId, sessionId, owner).some(row => row.agentId === cloneId))
    await assert.rejects(remove(), { code: 'NOT_FOUND' })
    assert.ok(f.manager.listSessionMessages(channelId, sessionId, { limit: 20 }).some(row => row.id === pending.id && row.sessionId === sessionId))
    assert.ok(f.manager.listSessionTasks(channelId, sessionId).some(row => row.id === task.id && row.sessionId === sessionId))
    assert.equal(f.db.prepare('SELECT revision FROM session_runtime_overrides WHERE session_id = ? AND agent_id = ?').get(sessionId, cloneId)?.revision, edit.revision)
  }
  finally {
    await f.manager.shutdown()
    f.db.close()
  }
})

test('频道会话分页/计数与 clone 平台 session 元数据', async () => {
  const f = fixture()
  try {
    const ch = await f.manager.createChannel({ name: '分页频道', ownerUserId: owner.id, leadAgent: { name: 'Lead', harness: 'mock' } })
    const a = await f.manager.createChannelSession({ channelId: ch.channelId, actor: owner, title: 'A' })
    await f.manager.createChannelSession({ channelId: ch.channelId, actor: owner, title: 'B' })
    await f.manager.createChannelSession({ channelId: ch.channelId, actor: owner, title: 'C' })

    const page1 = f.manager.listVisibleChannelSessionsPaged(ch.channelId, owner, { limit: 2, status: 'all' })
    assert.equal(page1.items.length, 2)
    assert.equal(page1.total, 3)
    assert.equal(page1.active, 3)
    assert.equal(page1.hasMore, true)
    const page2 = f.manager.listVisibleChannelSessionsPaged(ch.channelId, owner, {
      limit: 2,
      status: 'all',
      before: { createdAt: page1.items[1]!.session.createdAt, id: page1.items[1]!.session.id },
    })
    assert.equal(page2.items.length, 1)
    assert.equal(page2.hasMore, false)

    const counts = f.manager.channelSessionCounts(ch.channelId, owner)
    assert.deepEqual(counts, { total: 3, active: 3, closed: 0 })

    const cloneId = Object.values(JSON.parse(createChannelSessionRepo(f.db).findById(a.sessionId)!.memberMapJson))[0] as string
    assert.equal(f.manager.sessionIdOfAgent(ch.channelId, cloneId), a.sessionId)
    assert.equal(f.manager.sessionIdOfAgent(ch.channelId, 'missing'), null)
  }
  finally {
    await f.manager.shutdown()
    f.db.close()
  }
})
