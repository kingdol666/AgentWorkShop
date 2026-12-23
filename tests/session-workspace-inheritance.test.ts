/**
 * R34-05 会话继承频道唯一挂载工作区:
 *   - 会话未显式传 workspaceId 时,回退频道唯一挂载工作区并落行;
 *   - 多挂载 / 无挂载 fail-closed 不猜测,scope 回包带显式 unbound 原因;
 *   - 显式传入优先;自动化(auto)会话永不绑定。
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
const { resolveSpaceScope } = await import('../server/services/workshop/spaces/scope')
const { createSpacesRepo } = await import('../server/services/workshop/spaces/repo')

const owner = { id: 'u-owner', role: 'user' }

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

test('唯一挂载工作区:未显式传 workspaceId 的新会话继承并落行', async () => {
  const f = fixture()
  try {
    const ch = await f.manager.createChannel({ name: '唯一挂载频道', ownerUserId: owner.id, leadAgent: { name: 'Lead', harness: 'mock' } })
    const ws = f.users.createWorkspace(owner.id, 'WS-only')
    f.users.mountChannel(ws.id, ch.channelId)

    const session = await f.manager.createChannelSession({ channelId: ch.channelId, actor: owner, title: '继承会话' })
    const row = createChannelSessionRepo(f.db).findById(session.sessionId)
    assert.equal(row?.workspaceId, ws.id, '唯一挂载工作区必须被新会话继承并落行')

    const scope = resolveSpaceScope(f.db, createSpacesRepo(f.db), ch.channelId, session.sessionId)
    assert.equal(scope.kind, 'ok')
  }
  finally {
    await f.manager.shutdown()
    f.db.close()
  }
})

test('多挂载:fail-closed 不猜测,scope 标记 multiple_mounts', async () => {
  const f = fixture()
  try {
    const ch = await f.manager.createChannel({ name: '多挂载频道', ownerUserId: owner.id, leadAgent: { name: 'Lead', harness: 'mock' } })
    const ws1 = f.users.createWorkspace(owner.id, 'WS-A')
    f.users.mountChannel(ws1.id, ch.channelId)
    const ws2 = f.users.createWorkspace(owner.id, 'WS-B')
    f.users.mountChannel(ws2.id, ch.channelId)

    const session = await f.manager.createChannelSession({ channelId: ch.channelId, actor: owner, title: '多选' })
    const row = createChannelSessionRepo(f.db).findById(session.sessionId)
    assert.equal(row?.workspaceId ?? null, null, '多挂载不得猜测继承')

    const scope = resolveSpaceScope(f.db, createSpacesRepo(f.db), ch.channelId, session.sessionId)
    assert.equal(scope.kind, 'unbound')
    if (scope.kind === 'unbound') assert.equal(scope.reason, 'multiple_mounts')
  }
  finally {
    await f.manager.shutdown()
    f.db.close()
  }
})

test('无挂载:unbound 原因 channel_not_mounted', async () => {
  const f = fixture()
  try {
    const ch = await f.manager.createChannel({ name: '无挂载频道', ownerUserId: owner.id, leadAgent: { name: 'Lead', harness: 'mock' } })
    const session = await f.manager.createChannelSession({ channelId: ch.channelId, actor: owner, title: '裸频道' })
    const row = createChannelSessionRepo(f.db).findById(session.sessionId)
    assert.equal(row?.workspaceId ?? null, null)

    const scope = resolveSpaceScope(f.db, createSpacesRepo(f.db), ch.channelId, session.sessionId)
    assert.equal(scope.kind, 'unbound')
    if (scope.kind === 'unbound') assert.equal(scope.reason, 'channel_not_mounted')
  }
  finally {
    await f.manager.shutdown()
    f.db.close()
  }
})

test('显式 workspaceId 优先于继承;auto 会话不继承', async () => {
  const f = fixture()
  try {
    const ch = await f.manager.createChannel({ name: '优先频道', ownerUserId: owner.id, leadAgent: { name: 'Lead', harness: 'mock' } })
    const ws = f.users.createWorkspace(owner.id, 'WS-x')
    f.users.mountChannel(ws.id, ch.channelId)

    const explicit = await f.manager.createChannelSession({ channelId: ch.channelId, actor: owner, workspaceId: ws.id })
    assert.equal(createChannelSessionRepo(f.db).findById(explicit.sessionId)?.workspaceId, ws.id)

    const auto = await f.manager.createChannelSession({ channelId: ch.channelId, actor: owner, instanceKind: 'auto' })
    assert.equal(createChannelSessionRepo(f.db).findById(auto.sessionId)?.workspaceId ?? null, null, '自动化会话必须保持未绑定')
  }
  finally {
    await f.manager.shutdown()
    f.db.close()
  }
})
