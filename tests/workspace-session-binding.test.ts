/**
 * R33 B2 会话 ↔ 工作区绑定:
 *   - POST /sessions 与 POST /sessions/start 携带 workspaceId → 会话行落 workspace_id;
 *   - 绑定前置校验:workspace 存在 + owner 匹配 + 频道已挂载(未挂载 → 400 WORKSPACE_CHANNEL_NOT_MOUNTED;
 *     不存在/非属主 → 404);
 *   - 绑定单向:已绑定会话改绑 → 409;重复携带同一 workspace 幂等;
 *   - 自动化会话(instance_kind=auto)永不绑定(始终跟随频道策略)。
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
const { createUserRepo } = await import('../server/services/workshop/db/user.repo')
const { createChannelSessionRepo } = await import('../server/services/workshop/db/channel-session.repo')
const { createAgentChannelManager } = await import('../server/services/workshop/runtime/manager')
const { createAgentImpl } = await import('../server/services/workshop/agents/factory')

const owner = { id: 'u-owner', role: 'user' }
const stranger = { id: 'u-stranger', role: 'user' }

function fixture() {
  const db = openWorkshopDb(':memory:')
  const users = createUserRepo(db)
  const channels = createChannelRepo(db)
  const agents = createAgentRepo(db)
  const channelAgents = createChannelAgentRepo(db)
  const tasks = createTaskRepo(db)
  const messages = createMessageRepo(db)
  const manager = createAgentChannelManager({
    repos: {
      users,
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
  return { db, manager, users, channels }
}

function errCode(err: unknown): { status: number, code: string } {
  const e = err as { status?: number, code?: string }
  return { status: Number(e?.status ?? 0), code: String(e?.code ?? '') }
}

test('createChannelSession/startSessionConversation:workspaceId 落行 + 未挂载/非属主拒绝', async () => {
  const f = fixture()
  try {
    const ch = await f.manager.createChannel({ name: '绑定频道', ownerUserId: owner.id, leadAgent: { name: 'Lead', harness: 'mock' } })
    const ws = f.users.createWorkspace(owner.id, 'WS-1')
    f.users.mountChannel(ws.id, ch.channelId)
    const wsOther = f.users.createWorkspace(stranger.id, 'WS-other')

    // start(首条消息建会话)携带 workspaceId → 绑定落行
    const started = await f.manager.startSessionConversation({
      channelId: ch.channelId,
      actor: owner,
      kind: 'chat',
      text: '绑定到工作区 WS-1',
      workspaceId: ws.id,
    })
    const startedRow = createChannelSessionRepo(f.db).findById(started.sessionId)
    assert.equal(startedRow?.workspaceId, ws.id, 'start 路径必须把 workspace_id 落到会话行')

    // create(空会话)携带 workspaceId → 绑定落行
    const created = await f.manager.createChannelSession({
      channelId: ch.channelId,
      actor: owner,
      title: '绑定会话',
      workspaceId: ws.id,
    })
    assert.equal(createChannelSessionRepo(f.db).findById(created.sessionId)?.workspaceId, ws.id)

    // 未携带 workspaceId(legacy 调用方)→ 行保持 NULL,行为不变
    const legacy = await f.manager.createChannelSession({ channelId: ch.channelId, actor: owner, title: 'legacy' })
    assert.equal(createChannelSessionRepo(f.db).findById(legacy.sessionId)?.workspaceId ?? null, null, '未提供 workspaceId 的存量调用必须保持未绑定')

    // 频道未挂载到该 workspace → 400 WORKSPACE_CHANNEL_NOT_MOUNTED
    const wsBare = f.users.createWorkspace(owner.id, 'WS-no-mount')
    await assert.rejects(
      () => f.manager.createChannelSession({ channelId: ch.channelId, actor: owner, workspaceId: wsBare.id }),
      (err: unknown) => errCode(err).status === 400 && errCode(err).code === 'WORKSPACE_CHANNEL_NOT_MOUNTED',
    )
    // workspace 不存在 / 非属主 → 404(与其他 workspace 路由同口径)
    await assert.rejects(
      () => f.manager.createChannelSession({ channelId: ch.channelId, actor: owner, workspaceId: 'ws-missing' }),
      (err: unknown) => errCode(err).status === 404,
    )
    await assert.rejects(
      () => f.manager.createChannelSession({ channelId: ch.channelId, actor: owner, workspaceId: wsOther.id }),
      (err: unknown) => errCode(err).status === 404,
    )
    // 自动化会话拒绝绑定(始终跟随频道策略)
    await assert.rejects(
      () => f.manager.createChannelSession({ channelId: ch.channelId, actor: owner, workspaceId: ws.id, instanceKind: 'auto' }),
      (err: unknown) => errCode(err).status === 400 && errCode(err).code === 'WORKSPACE_BINDING_UNSUPPORTED',
    )
  }
  finally {
    await f.manager.shutdown()
    f.db.close()
  }
})

test('sendSessionMessage:未绑定会话首条消息绑定;单向不可改绑;重复携带幂等', async () => {
  const f = fixture()
  try {
    const ch = await f.manager.createChannel({ name: '消息绑定频道', ownerUserId: owner.id, leadAgent: { name: 'Lead', harness: 'mock' } })
    const ws1 = f.users.createWorkspace(owner.id, 'WS-A')
    f.users.mountChannel(ws1.id, ch.channelId)
    const ws2 = f.users.createWorkspace(owner.id, 'WS-B')
    f.users.mountChannel(ws2.id, ch.channelId)

    const session = await f.manager.createChannelSession({ channelId: ch.channelId, actor: owner, title: '待绑定' })
    const repo = createChannelSessionRepo(f.db)
    assert.equal(repo.findById(session.sessionId)?.workspaceId ?? null, null)

    // 首条消息携带 workspaceId → 绑定未绑定会话
    await f.manager.sendSessionMessage({
      channelId: ch.channelId,
      sessionId: session.sessionId,
      actor: owner,
      text: '第一条(顺带绑定)',
      workspaceId: ws1.id,
    })
    assert.equal(repo.findById(session.sessionId)?.workspaceId, ws1.id)

    // 重复携带同一 workspace → 幂等成功
    await f.manager.sendSessionMessage({
      channelId: ch.channelId,
      sessionId: session.sessionId,
      actor: owner,
      text: '第二条(重复携带)',
      workspaceId: ws1.id,
    })
    assert.equal(repo.findById(session.sessionId)?.workspaceId, ws1.id)

    // 改绑另一个 workspace → 409(单向,不可改绑)
    await assert.rejects(
      () => f.manager.sendSessionMessage({
        channelId: ch.channelId,
        sessionId: session.sessionId,
        actor: owner,
        text: '尝试改绑',
        workspaceId: ws2.id,
      }),
      (err: unknown) => errCode(err).status === 409 && errCode(err).code === 'WORKSPACE_SESSION_ALREADY_BOUND',
    )
    assert.equal(repo.findById(session.sessionId)?.workspaceId, ws1.id, '拒绝后绑定不变')

    // 未挂载频道到 ws3 → 绑定被拒
    const ws3 = f.users.createWorkspace(owner.id, 'WS-C')
    const unbound = await f.manager.createChannelSession({ channelId: ch.channelId, actor: owner, title: '待绑定2' })
    await assert.rejects(
      () => f.manager.sendSessionMessage({
        channelId: ch.channelId,
        sessionId: unbound.sessionId,
        actor: owner,
        text: '绑定到未挂载工作区',
        workspaceId: ws3.id,
      }),
      (err: unknown) => errCode(err).status === 400 && errCode(err).code === 'WORKSPACE_CHANNEL_NOT_MOUNTED',
    )
    assert.equal(repo.findById(unbound.sessionId)?.workspaceId ?? null, null, '校验失败不得落绑定')
  }
  finally {
    await f.manager.shutdown()
    f.db.close()
  }
})

test('自动化入口(withAutomationConversation)会话不绑定工作区', async () => {
  const f = fixture()
  try {
    const ch = await f.manager.createChannel({ name: '自动化频道', ownerUserId: owner.id, leadAgent: { name: 'Lead', harness: 'mock' } })
    const ws = f.users.createWorkspace(owner.id, 'WS-auto')
    f.users.mountChannel(ws.id, ch.channelId)
    // 自动化路径(schedule/跨频道/A2A 复用入口)不透传 workspaceId —— 通过 runChannelTurn
    // 无法直接触达,这里验证绑定层守卫:auto 会话即使显式要求绑定也被拒绝(守卫是最后一道)。
    await assert.rejects(
      () => f.manager.createChannelSession({ channelId: ch.channelId, actor: owner, workspaceId: ws.id, instanceKind: 'auto' }),
      (err: unknown) => errCode(err).status === 400 && errCode(err).code === 'WORKSPACE_BINDING_UNSUPPORTED',
    )
    // 正常自动化会话(不带 workspaceId)创建 → 行 NULL(跟随频道策略)
    const auto = await f.manager.createChannelSession({ channelId: ch.channelId, actor: owner, instanceKind: 'auto' })
    const row = createChannelSessionRepo(f.db).findById(auto.sessionId)
    assert.equal(row?.instanceKind, 'auto')
    assert.equal(row?.workspaceId ?? null, null, '自动化会话必须保持未绑定')
  }
  finally {
    await f.manager.shutdown()
    f.db.close()
  }
})
