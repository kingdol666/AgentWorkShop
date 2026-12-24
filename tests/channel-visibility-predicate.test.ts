/**
 * R34-07 跨频道可见性统一:列表谓词与详情/会话读谓词同源。
 *  - 公开可发现频道:列表可见的同时详情可打开;
 *  - 私有频道:owner/active 成员可见;其他用户列表与详情同时被拒;
 *  - 不造成跨频道越权数据泄漏。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'

const { openWorkshopDb } = await import('../server/services/workshop/db/database')
const { createChannelRepo } = await import('../server/services/workshop/db/channel.repo')
const { createChannelAgentRepo } = await import('../server/services/workshop/db/channel-agent.repo')
const { createTaskRepo } = await import('../server/services/workshop/db/task.repo')
const { createMemoryRepo } = await import('../server/services/workshop/db/memory.repo')
const { createChannelEventRepo } = await import('../server/services/workshop/db/channel-event.repo')
const { createTeamRepo } = await import('../server/services/workshop/db/team.repo')
const { createTeamMemberRepo } = await import('../server/services/workshop/db/team-member.repo')
const { createMessageRepo } = await import('../server/services/workshop/db/message.repo')
const { createSubscriptionRepo } = await import('../server/services/workshop/db/subscription.repo')
const { createUserRepo } = await import('../server/services/workshop/db/user.repo')
const { createChannelMemberRepo } = await import('../server/services/workshop/db/channel-member.repo')
const { createAgentChannelManager } = await import('../server/services/workshop/runtime/manager')
const { createAgentImpl } = await import('../server/services/workshop/agents/factory')

const alice = { id: 'u-alice', role: 'user' }
const bob = { id: 'u-bob', role: 'user' }
const dave = { id: 'u-dave', role: 'user' }

function fixture() {
  const db = openWorkshopDb(':memory:')
  const users = createUserRepo(db)
  const channels = createChannelRepo(db)
  const agents = createChannelAgentRepo(db)
  const channelMembers = createChannelMemberRepo(db)
  const tasks = createTaskRepo(db)
  const messages = createMessageRepo(db)
  const manager = createAgentChannelManager({
    repos: {
      users,
      channels,
      agents,
      channelAgents: agents,
      messages,
      subscriptions: createSubscriptionRepo(db),
      tasks,
      memories: createMemoryRepo(db),
      channelEvents: createChannelEventRepo(db),
      teams: createTeamRepo(db),
      teamMembers: createTeamMemberRepo(db),
      channelMembers,
    },
    implFactory: createAgentImpl,
    db,
  })
  return { db, manager, channels, channelMembers }
}

test('公开频道在列表与详情同口径可见;私有频道对非成员两端同时拒', () => {
  const f = fixture()
  try {
    const owned = f.channels.create({ name: 'Alice 私有', ownerUserId: alice.id, visibility: 'private', chatEnabled: 0 })
    const publicCh = f.channels.create({ name: 'Bob 公开', ownerUserId: bob.id, visibility: 'public', chatEnabled: 1 })
    const memberCh = f.channels.create({ name: 'Bob 成员频道', ownerUserId: bob.id, visibility: 'private', chatEnabled: 0 })
    f.channelMembers.upsert({ channelId: memberCh.id, userId: alice.id, role: 'member', status: 'active' })

    // dave 视角:公开频道列表可见且详情可入;私有频道两端均不可见
    const daveList = f.manager.listChannelsVisibleTo(dave).map(c => c.id)
    assert.deepEqual(daveList, [publicCh.id], '列表只应含公开可发现频道')
    assert.doesNotThrow(() => f.manager.getChannelForUser(publicCh.id, dave.id), '公开频道详情必须可打开')
    assert.throws(() => f.manager.getChannelForUser(owned.id, dave.id), (err: { code?: string }) => err.code === 'SCOPE_VIOLATION')
    assert.throws(() => f.manager.getChannelForUser(memberCh.id, dave.id), (err: { code?: string }) => err.code === 'SCOPE_VIOLATION')

    // alice 视角:owner + 成员 + 公开三类均在列表,详情均可入
    const aliceList = f.manager.listChannelsVisibleTo(alice).map(c => c.id)
    assert.ok(aliceList.includes(owned.id))
    assert.ok(aliceList.includes(memberCh.id))
    assert.ok(aliceList.includes(publicCh.id))
    for (const id of [owned.id, memberCh.id, publicCh.id]) {
      assert.doesNotThrow(() => f.manager.getChannelForUser(id, alice.id), `alice 详情应可入 ${id}`)
    }
  }
  finally {
    f.db.close()
  }
})

test('admin 列表包含绑定产线的频道(visibleLines=null 不得误当无授权过滤)', () => {
  const f = fixture()
  try {
    const admin = { id: 'u-admin', role: 'admin' }
    const lineCh = f.channels.create({ name: 'Admin 产线频道', ownerUserId: admin.id })
    f.db.prepare('UPDATE channels SET line_id = ? WHERE id = ?').run('ln-test', lineCh.id)

    const adminIds = f.manager.listChannelsVisibleTo(admin).map(c => c.id)
    assert.ok(adminIds.includes(lineCh.id), 'admin 列表必须包含绑线频道')

    const daveIds = f.manager.listChannelsVisibleTo(dave).map(c => c.id)
    assert.ok(!daveIds.includes(lineCh.id), '无产线授权的普通用户仍不可见绑线频道')
  }
  finally {
    f.db.close()
  }
})
