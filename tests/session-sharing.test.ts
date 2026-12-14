/**
 * 会话共享（2026-12-02）：公开/私有可见性、加入、邀请/接受、成员发言与权限隔离。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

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
const { createUserRepo } = await import('../server/services/workshop/db/user.repo')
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
      users: createUserRepo(db),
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

test('会话邀请在受邀者接受前不授予频道成员资格', async (t) => {
  const f = fixture()
  try {
    // 外部受邀者必须是真实用户行(邀请路径会查用户表);AW_HOME 已由运行环境指向临时目录。
    const { userRepository } = await import('../server/repositories/user.repository')
    t.after(() => userRepository.close?.())
    const guest = userRepository.create({ name: '受邀访客', email: `invite-guest-${Date.now()}@example.test`, password: `Guest#${Date.now()}`, role: 'user', status: 'active' })
    const outsider = { id: guest.id, role: 'user' }
    const membershipOf = (channelId: string) => f.members.findOne(channelId, outsider.id)?.status ?? 'absent'

    // 公开+开放聊天频道:邀请阶段零授权写入;拒绝后也没有频道身份
    const pub = await f.manager.createChannel({ name: '公开频道', ownerUserId: owner.id, leadAgent: { name: 'Lead', harness: 'mock' } })
    f.channels.update(pub.channelId, { visibility: 'public', chatEnabled: 1 })
    const pubSession = await f.manager.createChannelSession({ channelId: pub.channelId, actor: owner, title: '公开频道的私有会话', visibility: 'private' })
    const invited = f.manager.inviteSessionMembers({
      channelId: pub.channelId, sessionId: pubSession.sessionId, actor: owner, userIds: [outsider.id],
    })
    assert.deepEqual(invited.invited, [outsider.id])
    assert.equal(membershipOf(pub.channelId), 'absent', '邀请不得先授予频道成员资格')
    assert.equal(f.manager.declineSessionInvite(pubSession.sessionId, outsider).declined, true)
    assert.equal(membershipOf(pub.channelId), 'absent', '拒绝会话邀请不得留下频道成员资格')
    assert.throws(() => f.manager.requireSessionRead(pub.channelId, pubSession.sessionId, outsider),
      (err: { code?: string }) => err.code === 'SESSION_FORBIDDEN' || err.code === 'NOT_CHANNEL_MEMBER')

    // 私有频道:owner 邀请外部用户,接受那一刻才入频并挂载工作区
    const priv = await f.manager.createChannel({ name: '私有频道', ownerUserId: owner.id, leadAgent: { name: 'Lead', harness: 'mock' } })
    const privSession = await f.manager.createChannelSession({ channelId: priv.channelId, actor: owner, title: '私有频道的会话', visibility: 'private' })
    f.manager.inviteSessionMembers({
      channelId: priv.channelId, sessionId: privSession.sessionId, actor: owner, userIds: [outsider.id],
    })
    assert.equal(membershipOf(priv.channelId), 'absent', '私有频道邀请同样不得先入频')
    assert.throws(() => f.manager.requireSessionRead(priv.channelId, privSession.sessionId, outsider),
      (err: { code?: string }) => err.code === 'SESSION_FORBIDDEN' || err.code === 'NOT_CHANNEL_MEMBER')
    const accepted = f.manager.acceptSessionInvite(privSession.sessionId, outsider)
    assert.equal(accepted.canRead, true)
    assert.equal(membershipOf(priv.channelId), 'active', '接受邀请时才授予频道成员资格')
    assert.ok(accepted.workspaceId, '接受邀请时挂载频道工作区')
    assert.equal(f.manager.sessionAccessOf(priv.channelId, privSession.sessionId, outsider).canPost, true)
  }
  finally {
    await f.manager.shutdown()
    f.db.close()
  }
})

test('session mention matching requires a name boundary', async () => {
  const { pickSessionMentionTarget, pickSessionMentionTargets } = await import('../server/services/workshop/runtime/manager/session-target')
  const candidates = [
    { agentId: 'a-alice', name: 'Alice' },
    { agentId: 'b-alice2', name: 'Alice2' },
  ]
  assert.equal(pickSessionMentionTarget('请 @Alice2 复核', candidates)?.agentId, 'b-alice2', '@Alice2 不得前缀命中 Alice')
  assert.equal(pickSessionMentionTarget('请 @Alice 复核', candidates)?.agentId, 'a-alice')
  assert.equal(pickSessionMentionTarget('请 @Alice2 复核', [candidates[0]!]), null, '会话里只有 Alice 时,@Alice2 不投递')
  assert.deepEqual(pickSessionMentionTargets('@Alice 和 @Alice2 各看一下', candidates).map(row => row.agentId), ['a-alice', 'b-alice2'])
  assert.deepEqual(pickSessionMentionTargets('@Alice2 看一下', [candidates[0]!]), [], '词边界不成立时不产生目标')
})

test('active session members cannot be renamed or disabled from the channel API', async () => {
  const f = fixture()
  try {
    const ch = await f.manager.createChannel({ name: '克隆守卫频道', ownerUserId: owner.id, leadAgent: { name: 'Lead', harness: 'mock' } })
    f.members.upsert({ channelId: ch.channelId, userId: member.id, role: 'member', status: 'active' })
    const created = await f.manager.createChannelSession({ channelId: ch.channelId, actor: owner, title: '守卫会话', visibility: 'private' })
    const roster = await f.manager.listSessionMembers(ch.channelId, created.sessionId, owner)
    const clone = roster.agents.find(row => row.sessionRole === 'lead')!
    await assert.rejects(f.manager.updateChannelAgent(clone.agentId, { enabled: 0 }),
      { code: 'SESSION_RUNTIME_API_REQUIRED' }, '活跃会话成员不能从频道接口停用')
    await assert.rejects(f.manager.updateChannelAgent(clone.agentId, { name: 'RenamedClone' }),
      { code: 'SESSION_RUNTIME_API_REQUIRED' }, '活跃会话成员不能从频道接口改名')
    assert.equal(f.channelAgents.findById(clone.agentId)?.enabled, 1)
    assert.notEqual(f.channelAgents.findById(clone.agentId)?.name, 'RenamedClone')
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

test('session workers can be created directly from a template and from a worker in another channel', async () => {
  const f = fixture()
  try {
    const source = await f.manager.createChannel({ name: 'Worker source', ownerUserId: owner.id, leadAgent: { name: 'Lead', harness: 'mock' } })
    const target = await f.manager.createChannel({ name: 'Worker target', ownerUserId: owner.id, leadAgent: { name: 'Lead', harness: 'mock' } })
    const session = await f.manager.createChannelSession({ channelId: target.channelId, actor: owner })
    const template = await f.manager.createAgent({ name: 'Template Worker', harness: 'mock', ownerUserId: owner.id, config: { systemPrompt: 'template prompt' } })
    const worker = await f.manager.addAgentToChannel({ channelId: source.channelId, agentId: template.id, role: 'worker', actor: owner, configOverride: { systemPrompt: 'source instance prompt' } })
    const direct = await f.manager.addSessionAgent(target.channelId, session.sessionId, { templateId: template.id }, owner)
    const cross = await f.manager.addSessionAgent(target.channelId, session.sessionId, {
      templateId: template.id, source: { channelId: source.channelId, workerId: worker.id },
    }, owner)
    assert.notEqual(direct.member.cloneId, cross.member.cloneId)
    for (const added of [direct, cross]) {
      const clone = f.channelAgents.findById(added.member.cloneId)!
      assert.equal(clone.templateId, null, 'session worker must not be a channel template routing alias')
      assert.equal(clone.sessionId, session.sessionId)
      assert.equal(clone.channelId, target.channelId)
      assert.equal(clone.cloneOfAgentId, null)
      assert.equal(clone.sessionRole, 'worker')
      assert.equal(JSON.parse(clone.configJson).systemPrompt, 'template prompt')
      assert.equal(added.runtime.baseAgentId, null)
    }
    assert.equal(f.channelAgents.listByChannel(target.channelId).filter(row => !row.sessionId).length, 1)
    assert.deepEqual(f.manager.listChannelAgentInstances(template.id).map(instance => instance.id), [worker.id])
  }
  finally {
    await f.manager.shutdown()
    f.db.close()
  }
})

test('session worker sources list only manageable channels and active visible templates', async () => {
  const f = fixture()
  try {
    const own = await f.manager.createChannel({ name: 'Own source', ownerUserId: owner.id, leadAgent: { name: 'Lead', harness: 'mock' } })
    const other = await f.manager.createChannel({ name: 'Other source', ownerUserId: member.id, leadAgent: { name: 'Lead', harness: 'mock' } })
    const target = await f.manager.createChannel({ name: 'Target', ownerUserId: owner.id, leadAgent: { name: 'Lead', harness: 'mock' } })
    const session = await f.manager.createChannelSession({ channelId: target.channelId, actor: owner, visibility: 'channel' })
    f.members.upsert({ channelId: target.channelId, userId: member.id, role: 'member', status: 'active' })
    const template = await f.manager.createAgent({ name: 'Shared worker', harness: 'mock', visibility: 'public', ownerUserId: member.id })
    const privateTemplate = await f.manager.createAgent({ name: 'Private worker', harness: 'mock', ownerUserId: member.id })
    const source = await f.manager.addAgentToChannel({ channelId: own.channelId, agentId: template.id, role: 'worker', actor: owner })
    await f.manager.addAgentToChannel({ channelId: other.channelId, agentId: template.id, role: 'worker', actor: member })

    const catalog = f.manager.listSessionWorkerSources(target.channelId, session.sessionId, owner)
    assert.deepEqual(catalog.channelWorkers, [{
      channelId: own.channelId, channelName: 'Own source', workerId: source.id, workerName: source.name,
      template: { id: template.id, name: 'Shared worker', harness: 'mock' },
    }])
    assert.ok(!catalog.templates.some(item => item.id === privateTemplate.id))
    assert.throws(() => f.manager.listSessionWorkerSources(target.channelId, session.sessionId, member), { code: 'SESSION_FORBIDDEN' })

    await f.manager.updateAgent(template.id, { enabled: 0 })
    const after = f.manager.listSessionWorkerSources(target.channelId, session.sessionId, owner)
    assert.ok(!after.templates.some(item => item.id === template.id))
    assert.deepEqual(after.channelWorkers, [])
    await assert.rejects(f.manager.addSessionAgent(target.channelId, session.sessionId, { templateId: template.id }, owner), { code: 'AGENT_DISABLED' })
    assert.equal(f.channelAgents.listByChannel(target.channelId).length, 2)
  }
  finally {
    await f.manager.shutdown()
    f.db.close()
  }
})

for (const blockedBy of ['harness availability', 'spawn policy'] as const) {
  test(`session worker discovery omits templates blocked by ${blockedBy}`, async (t) => {
    const f = fixture()
    try {
      const source = await f.manager.createChannel({ name: 'Source', ownerUserId: owner.id, leadAgent: { name: 'Lead', harness: 'mock' } })
      const target = await f.manager.createChannel({ name: 'Target', ownerUserId: owner.id, leadAgent: { name: 'Lead', harness: 'mock' } })
      const { sessionId } = await f.manager.createChannelSession({ channelId: target.channelId, actor: owner })
      const admin = { id: owner.id, role: 'admin' }
      const needsCommand = blockedBy === 'harness availability'
      const actor = needsCommand ? admin : owner
      const harness = needsCommand ? 'omp' : 'mock'
      let initialConfig: Record<string, unknown> = {}
      let nextConfig: Record<string, unknown> = { args: ['--test-only'] }
      if (needsCommand) {
        const dir = mkdtempSync(join(tmpdir(), 'aw-worker-probe-'))
        t.after(() => rmSync(dir, { recursive: true, force: true }))
        const command = join(dir, 'omp')
        // Availability probes the file without launching it. Change the path to avoid the probe cache.
        writeFileSync(command, '')
        if (process.platform !== 'win32') chmodSync(command, 0o755)
        initialConfig = { command }
        nextConfig = { command: join(dir, 'missing', 'omp') }
      }
      const candidate = await f.manager.createAgent({ name: 'Candidate', harness, ownerUserId: owner.id, config: initialConfig })
      const worker = await f.manager.addAgentToChannel({ channelId: source.channelId, agentId: candidate.id, role: 'worker', actor })
      const allowed = await f.manager.createAgent({ name: 'Available Worker', harness: 'mock', ownerUserId: owner.id })
      const allowedWorker = await f.manager.addAgentToChannel({ channelId: source.channelId, agentId: allowed.id, role: 'worker', actor })
      const list = () => f.manager.listSessionWorkerSources(target.channelId, sessionId, actor)
      const before = list()
      assert.ok(before.templates.some(template => template.id === candidate.id))
      assert.ok(before.channelWorkers.some(item => item.workerId === worker.id))

      await f.manager.updateAgent(candidate.id, { config: nextConfig })

      const rejection = { code: needsCommand ? 'HARNESS_UNAVAILABLE' : 'HARNESS_SPAWN_FORBIDDEN' }
      const choice = { templateId: candidate.id }
      await assert.rejects(f.manager.addSessionAgent(target.channelId, sessionId, choice, actor), rejection)
      await assert.rejects(f.manager.addSessionAgent(target.channelId, sessionId, {
        ...choice, source: { channelId: source.channelId, workerId: worker.id },
      }, actor), rejection)
      assert.equal(f.channelAgents.listByChannel(target.channelId).length, 2)

      const after = list()
      assert.deepEqual({
        templates: after.templates.map(template => template.id).filter(id => id === candidate.id || id === allowed.id),
        channelWorkers: after.channelWorkers.map(item => item.workerId),
      }, { templates: [allowed.id], channelWorkers: [allowedWorker.id] })
    }
    finally {
      await f.manager.shutdown()
      f.db.close()
    }
  })
}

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
    const ownerRuntime = f.manager.getSessionRuntime(channelId, a.sessionId, clone.id, owner)
    const readerRuntime = f.manager.getSessionRuntime(channelId, a.sessionId, clone.id, member)
    assert.equal(ownerRuntime.manageable, true)
    assert.equal(readerRuntime.manageable, false)
    assert.equal(readerRuntime.teamManageable, false)
    await assert.rejects(f.manager.updateSessionRuntime(channelId, a.sessionId, clone.id, {
      expectedRevision: 0, overrides: { runtimePrompt: 'Unauthorized edit' },
    }, member), { code: 'SESSION_FORBIDDEN' })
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
