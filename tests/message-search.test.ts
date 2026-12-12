/**
 * R33 Stream D4 —— 消息检索授权契约测试。
 *
 * 硬要求(防泄漏):
 * - 第二用户搜不到:他人私有会话(非成员)、他人工作项目会话(连 admin 也不行)、已退出的频道;
 * - Workspace 过滤:必须归调用者所有,且只在其挂载频道内;
 * - 查询中的元字符按字面匹配,不放大通配;
 * - system 行永不进检索面;归档会话默认排除(includeArchived=1 除外);
 * - admin 全量(除工作项目所有权)。
 *
 * 检索面覆盖两路来源(与真实实例一致):会话信箱 `messages`(会话驱动对话的事实源:
 * 人类消息 + Agent 行)与旧版频道级群聊 `chat_messages`。
 */
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'

const { openWorkshopDb } = await import('../server/services/workshop/db/database')
const { createChannelRepo } = await import('../server/services/workshop/db/channel.repo')
const { createChannelSessionRepo } = await import('../server/services/workshop/db/channel-session.repo')
const { createSessionMemberRepo } = await import('../server/services/workshop/db/session-member.repo')
const { createChatMessageRepo } = await import('../server/services/workshop/db/chat-message.repo')
const { createMessageRepo } = await import('../server/services/workshop/db/message.repo')
const { createSessionWorkProjectRepo } = await import('../server/services/workshop/db/session-work-project.repo')
const { searchChatMessages } = await import('../server/services/workshop/sessions/message-search')

const alice = { id: 'alice-1', role: 'user' }
const bob = { id: 'bob-2', role: 'user' }
const carol = { id: 'carol-3', role: 'user' }
const admin = { id: 'admin-9', role: 'admin' }

type MailboxKind = 'human' | 'agent' | 'assign'

interface Fixture {
  db: ReturnType<typeof openWorkshopDb>
  channels: ReturnType<typeof createChannelRepo>
  chat: ReturnType<typeof createChatMessageRepo>
  projects: ReturnType<typeof createSessionWorkProjectRepo>
  channelOf: (name: string, ownerId: string) => string
  sessionOf: (channelId: string, title: string, creator: string, opts?: { visibility?: 'private' | 'channel', workProjectId?: string, archived?: boolean }) => string
  say: (channelId: string, sessionId: string | null, senderType: 'user' | 'agent' | 'system', senderId: string, text: string) => string
  /** 经真实仓储写入会话信箱(messages):human = 有 actor 的人类消息;agent = Agent 行;assign = 无 actor 的任务派发投递;sessionId=null = 无会话归属的行 */
  post: (channelId: string, sessionId: string | null, kind: MailboxKind, actorId: string, content: string | unknown[]) => string
  search: (actor: { id: string, role: string }, q: string, opts?: { workspaceId?: string, limit?: number, cursor?: string, includeArchived?: boolean }) => ReturnType<typeof searchChatMessages>
}

function fixture(t: TestContext): Fixture {
  const db = openWorkshopDb(':memory:')
  t.after(() => db.close())
  const channels = createChannelRepo(db)
  const sessions = createChannelSessionRepo(db)
  const sessionMembers = createSessionMemberRepo(db)
  const chat = createChatMessageRepo(db)
  const mailbox = createMessageRepo(db)
  const projects = createSessionWorkProjectRepo(db)
  const channelOf = (name: string, ownerId: string) => {
    const id = channels.create({ name, ownerUserId: ownerId }).id
    // owner 的 active 成员记录由 join/迁移自愈产生;检索面把 owner 视为天然成员
    return id
  }
  const sessionOf = (channelId: string, title: string, creator: string, opts: { visibility?: 'private' | 'channel', workProjectId?: string, archived?: boolean } = {}) => {
    const row = sessions.create({
      channelId,
      title,
      memberMap: {},
      createdBy: creator,
      ...(opts.workProjectId ? { workProjectId: opts.workProjectId } : {}),
      ...(opts.visibility ? { visibility: opts.visibility } : {}),
    })
    if (opts.archived) db.prepare('UPDATE channel_sessions SET archived_at = ? WHERE id = ?').run(new Date().toISOString(), row.id)
    return row.id
  }
  const say = (channelId: string, sessionId: string | null, senderType: 'user' | 'agent' | 'system', senderId: string, text: string) => {
    const { row } = chat.create({
      channelId,
      senderType,
      senderId,
      senderName: `${senderId}-name`,
      text,
    })
    if (sessionId !== null) {
      db.prepare('UPDATE chat_messages SET session_id = ? WHERE id = ?').run(sessionId, row.id)
    }
    return row.id
  }
  let posted = 0
  const post: Fixture['post'] = (channelId, sessionId, kind, actorId, content) => mailbox.create({
    channelId,
    sessionId,
    parts: typeof content === 'string' ? [{ text: content }] : content,
    state: 'consumed',
    ...(kind === 'human'
      ? { role: 'ROLE_USER', actorUserId: actorId, toAgentId: 'agent-lead', clientMessageId: `post-${++posted}` }
      : kind === 'agent'
        ? { role: 'ROLE_AGENT', fromAgentId: actorId }
        : { role: 'ROLE_USER', toAgentId: actorId, taskId: `task-${++posted}`, metadata: { 'x-aw-task-kind': 'assign' } }),
  }).id
  const search: Fixture['search'] = (actor, q, opts = {}) => searchChatMessages(db, {
    actor,
    q,
    ...(opts.workspaceId !== undefined ? { workspaceId: opts.workspaceId } : {}),
    ...(opts.limit !== undefined ? { limit: opts.limit } : {}),
    ...(opts.cursor !== undefined ? { cursor: opts.cursor } : {}),
    ...(opts.includeArchived !== undefined ? { includeArchived: opts.includeArchived } : {}),
  })
  void sessionMembers
  return { db, channels, chat, projects, channelOf, sessionOf, say, post, search }
}

/** 把用户加入频道成员表(active / left / removed) */
function joinChannel(fx: Fixture, channelId: string, userId: string, status: 'active' | 'left' | 'removed' = 'active'): void {
  fx.db.prepare(
    `INSERT INTO channel_members (channel_id, user_id, role, status, generation, joined_at)
     VALUES (?, ?, 'member', ?, 1, ?)
     ON CONFLICT(channel_id, user_id) DO UPDATE SET status = excluded.status`,
  ).run(channelId, userId, status, new Date().toISOString())
}

test('私有会话:创建者可搜,非成员(第二用户)搜不到;admin 可搜(非工作项目)', (t) => {
  const fx = fixture(t)
  const channel = fx.channelOf('priv', alice.id)
  joinChannel(fx, channel, bob.id)
  const sessionId = fx.sessionOf(channel, 'alice 私有会话', alice.id)
  fx.say(channel, sessionId, 'user', alice.id, '私有会话里的机密关键词 zebra')
  fx.say(channel, sessionId, 'agent', 'agent-x', 'agent 回复也含 zebra 关键词')

  const hits = fx.search(alice, 'zebra')
  assert.equal(hits.items.length, 2)
  assert.equal(hits.items[0]!.sessionId, sessionId)
  assert.equal(hits.items[0]!.channel.id, channel)
  assert.equal(hits.items[0]!.channel.name, 'priv')
  assert.equal(hits.items[0]!.sessionTitle, 'alice 私有会话')
  assert.equal(hits.items[0]!.author.kind, 'agent')
  assert.equal(hits.items[0]!.author.name, 'agent-x-name')
  assert.match(hits.items[0]!.snippet, /zebra/)
  assert.ok(hits.items[0]!.snippet.length <= 200)

  assert.equal(fx.search(bob, 'zebra').items.length, 0, '第二用户非会话成员搜不到私有会话')
  assert.equal(fx.search(admin, 'zebra').items.length, 2, 'admin 可读(非工作项目)')
  assert.equal(fx.search(carol, 'zebra').items.length, 0, '非频道成员搜不到')
})

test('公开(channel)会话:active 成员可搜;退出频道后搜不到;system 行永不进检索', (t) => {
  const fx = fixture(t)
  const channel = fx.channelOf('open', alice.id)
  joinChannel(fx, channel, bob.id)
  joinChannel(fx, channel, carol.id)
  const sessionId = fx.sessionOf(channel, '公开会话', alice.id, { visibility: 'channel' })
  fx.say(channel, sessionId, 'user', bob.id, '公开会话讨论 pineapple')
  fx.say(channel, sessionId, 'system', 'system', '系统行 pineapple 不应被检索')
  fx.say(channel, null, 'agent', 'agent-y', '频道级群聊行含 pineapple')

  const hits = fx.search(bob, 'pineapple')
  assert.equal(hits.items.length, 2, '公开会话行 + 频道级行(system 行被排除)')
  assert.ok(hits.items.every(i => i.author.name !== 'system-name'), 'system 发送方永不出现')

  // carol 退出频道 → 什么都搜不到(含频道级行)
  joinChannel(fx, channel, carol.id, 'left')
  assert.equal(fx.search(carol, 'pineapple').items.length, 0, '退出频道后不可检索')
})

test('工作项目会话:仅项目 owner 可搜;其他成员与 admin 都搜不到', (t) => {
  const fx = fixture(t)
  const channel = fx.channelOf('proj', alice.id)
  joinChannel(fx, channel, bob.id)
  const project = fx.projects.create({ ownerId: alice.id, name: 'p', rootPath: 'D:/tmp/aw-wp-probe' })
  const sessionId = fx.sessionOf(channel, '项目会话', alice.id, { workProjectId: project.id })
  fx.say(channel, sessionId, 'user', alice.id, '工作项目内部讨论 koala')

  assert.equal(fx.search(alice, 'koala').items.length, 1)
  assert.equal(fx.search(bob, 'koala').items.length, 0, '其他成员搜不到工作项目会话')
  assert.equal(fx.search(admin, 'koala').items.length, 0, 'admin 也不越过工作项目所有权')
})

test('私有会话的 active 会话成员可搜(会话内共享)', (t) => {
  const fx = fixture(t)
  const channel = fx.channelOf('shared', alice.id)
  joinChannel(fx, channel, bob.id)
  const sessionId = fx.sessionOf(channel, '会话内共享', alice.id)
  // bob 被创建者拉进会话(active)
  fx.db.prepare(
    `INSERT INTO session_members (session_id, user_id, role, status, invited_by, created_at, joined_at)
     VALUES (?, ?, 'member', 'active', ?, ?, ?)`,
  ).run(sessionId, bob.id, alice.id, new Date().toISOString(), new Date().toISOString())
  fx.say(channel, sessionId, 'user', alice.id, '会话成员可见的 otter')
  assert.equal(fx.search(bob, 'otter').items.length, 1, 'active 会话成员可读')
  assert.equal(fx.search(carol, 'otter').items.length, 0)
})

test('归档会话默认排除;includeArchived=1 才进入检索', (t) => {
  const fx = fixture(t)
  const channel = fx.channelOf('arch', alice.id)
  const live = fx.sessionOf(channel, '活跃会话', alice.id)
  const dead = fx.sessionOf(channel, '归档会话', alice.id, { archived: true })
  fx.say(channel, live, 'user', alice.id, '活跃行 giraffe')
  fx.say(channel, dead, 'user', alice.id, '归档行 giraffe')

  assert.equal(fx.search(alice, 'giraffe').items.length, 1)
  assert.equal(fx.search(alice, 'giraffe', { includeArchived: true }).items.length, 2)
})

test('Workspace 过滤:仅 owner 可用;只在其挂载频道内检索', (t) => {
  const fx = fixture(t)
  const channelA = fx.channelOf('ws-a', alice.id)
  const channelB = fx.channelOf('ws-b', alice.id)
  const channelC = fx.channelOf('ws-c', alice.id)
  joinChannel(fx, channelA, bob.id)
  joinChannel(fx, channelB, bob.id)
  const wsA = fx.sessionOf(channelA, 'wsA 会话', alice.id, { visibility: 'channel' })
  const wsB = fx.sessionOf(channelB, 'wsB 会话', alice.id, { visibility: 'channel' })
  const wsC = fx.sessionOf(channelC, 'wsC 会话', alice.id, { visibility: 'channel' })
  fx.say(channelA, wsA, 'user', alice.id, 'A 频道的 walrus')
  fx.say(channelB, wsB, 'user', alice.id, 'B 频道的 walrus')
  fx.say(channelC, wsC, 'user', alice.id, 'C 频道的 walrus')

  const workspaceId = 'ws-fixture-1'
  fx.db.prepare('INSERT INTO workspaces (id, owner_user_id, name, created_at) VALUES (?, ?, ?, ?)')
    .run(workspaceId, alice.id, '我的工作区', new Date().toISOString())
  fx.db.prepare('INSERT INTO workspace_channels (workspace_id, channel_id, created_at) VALUES (?, ?, ?)')
    .run(workspaceId, channelA, new Date().toISOString())

  const scoped = fx.search(alice, 'walrus', { workspaceId })
  assert.equal(scoped.items.length, 1, 'Workspace 过滤只检索挂载频道')
  assert.equal(scoped.items[0]!.channel.id, channelA)

  assert.equal(fx.search(alice, 'walrus').items.length, 3, '无过滤 = 全部可读频道')
  assert.throws(() => fx.search(bob, 'walrus', { workspaceId }), (err: unknown) => {
    return (err as { code?: string }).code === 'SCOPE_VIOLATION'
  }, 'Workspace 过滤必须归调用者所有')
  assert.throws(() => fx.search(alice, 'walrus', { workspaceId: 'ws-missing' }), (err: unknown) => {
    return (err as { code?: string }).code === 'NOT_FOUND'
  })
})

test('%/_ 按字面匹配', (t) => {
  const fx = fixture(t)
  const channel = fx.channelOf('like', alice.id)
  const s1 = fx.sessionOf(channel, 's1', alice.id, { visibility: 'channel' })
  const s2 = fx.sessionOf(channel, 's2', alice.id, { visibility: 'channel' })
  fx.say(channel, s1, 'user', alice.id, '进度 100% _完成_')
  fx.say(channel, s2, 'user', alice.id, '进度 50% XYZ完成X')

  assert.equal(fx.search(alice, '100%').items.length, 1, '% 不放大通配,只匹配字面')
  assert.equal(fx.search(alice, '_完成_').items.length, 1, '_ 不匹配任意单字符')
  assert.equal(fx.search(alice, '完成').items.length, 2, '无通配字符正常匹配')
})

test('大小写不敏感对非 ASCII 字母同样成立;GLOB 元字符按字面匹配', (t) => {
  const fx = fixture(t)
  const channel = fx.channelOf('case', alice.id)
  const sessionId = fx.sessionOf(channel, '大小写会话', alice.id)
  fx.post(channel, sessionId, 'human', alice.id, 'Étape 2 : vérifier la pression')
  fx.post(channel, sessionId, 'agent', 'agent-case', 'Привет: температура в норме; Σύνοψη OK')
  const mailboxLiteral = fx.post(channel, sessionId, 'human', alice.id, '元字符 a*b?c[d]')
  const legacyLiteral = fx.say(channel, null, 'user', alice.id, '元字符 a*b?c[d]')
  fx.post(channel, sessionId, 'human', alice.id, '元字符 axxbxcd')
  fx.say(channel, null, 'user', alice.id, '元字符 axxbxcd')
  fx.say(channel, sessionId, 'user', alice.id, 'LEGACY naïve ligne')

  assert.equal(fx.search(alice, 'étape').items.length, 1, '重音拉丁:小写查大写 É')
  assert.equal(fx.search(alice, 'ÉTAPE').items.length, 1, '大写查混合大小写')
  assert.equal(fx.search(alice, 'привет').items.length, 1, '西里尔:小写查大写')
  assert.equal(fx.search(alice, 'σύνοψη').items.length, 1, '希腊:小写查大写 Σ')
  assert.equal(fx.search(alice, 'naïve').items.length, 1, '频道级群聊行同样成立')
  assert.equal(fx.search(alice, 'состояние').items.length, 0, '不存在的词仍为零命中')
  // 元字符不是通配:按字面命中
  for (const q of ['a*b', 'b?c', 'c[d', 'a*b?c[d]']) {
    assert.deepEqual(new Set(fx.search(alice, q).items.map(i => i.messageId)), new Set([mailboxLiteral, legacyLiteral]), q)
  }
})

test('希腊 sigma 在查询和正文中都按整串上下文转小写', (t) => {
  const fx = fixture(t)
  const channel = fx.channelOf('sigma', alice.id)
  const sessionId = fx.sessionOf(channel, 'sigma', alice.id)
  const finalSigma = [fx.post(channel, sessionId, 'human', alice.id, 'ος OK'), fx.say(channel, null, 'user', alice.id, 'ΟΣ OK')]
  const medialSigma = [fx.post(channel, sessionId, 'human', alice.id, 'ΟΣΑ OK'), fx.say(channel, null, 'user', alice.id, 'ΟΣΑ OK')]

  assert.deepEqual(new Set(fx.search(alice, 'ΟΣ').items.map(i => i.messageId)), new Set(finalSigma))
  assert.deepEqual(new Set(fx.search(alice, 'οσ').items.map(i => i.messageId)), new Set(medialSigma))
})

test('小写 k 可在两路来源匹配 Kelvin 符号 K', (t) => {
  const fx = fixture(t)
  const channel = fx.channelOf('kelvin', alice.id)
  const sessionId = fx.sessionOf(channel, 'kelvin', alice.id)
  const mailbox = fx.post(channel, sessionId, 'human', alice.id, 'KELVIN')
  const legacy = fx.say(channel, null, 'user', alice.id, 'Kelvin')

  assert.deepEqual(new Set(fx.search(alice, 'kelvin').items.map(i => i.messageId)), new Set([mailbox, legacy]))
})

test('校验与游标:q 过短 400;游标非法 400;翻页不重不漏', (t) => {
  const fx = fixture(t)
  const channel = fx.channelOf('page', alice.id)
  const sessionId = fx.sessionOf(channel, '翻页会话', alice.id, { visibility: 'channel' })
  for (let i = 0; i < 3; i++) {
    fx.say(channel, sessionId, 'user', alice.id, `翻页行 quokka-${i}`)
  }

  assert.throws(() => fx.search(alice, 'q'), (err: unknown) => (err as { code?: string }).code === 'BAD_REQUEST')
  assert.throws(() => fx.search(alice, 'x'.repeat(201)), (err: unknown) => (err as { code?: string }).code === 'BAD_REQUEST')
  assert.throws(() => fx.search(alice, 'quokka', { cursor: 'bogus' }), (err: unknown) => (err as { code?: string }).code === 'BAD_REQUEST')

  const page1 = fx.search(alice, 'quokka', { limit: 2 })
  assert.equal(page1.items.length, 2)
  assert.ok(page1.nextCursor)
  const page2 = fx.search(alice, 'quokka', { limit: 2, cursor: page1.nextCursor! })
  assert.equal(page2.items.length, 1)
  assert.equal(page2.nextCursor, null, '到尾页游标为 null')
  const ids = [...page1.items, ...page2.items].map(i => i.messageId)
  assert.equal(new Set(ids).size, 3, '翻页不重复')
})

test('频道级群聊行仅 active 成员可检索;owner 天然可检索', (t) => {
  const fx = fixture(t)
  const channel = fx.channelOf('owner-chat', alice.id)
  fx.say(channel, null, 'user', alice.id, '频道级发言 flamingo')
  assert.equal(fx.search(alice, 'flamingo').items.length, 1, 'owner 可检索频道级行')
  joinChannel(fx, channel, bob.id)
  assert.equal(fx.search(bob, 'flamingo').items.length, 1, 'active 成员可检索频道级行')
  joinChannel(fx, channel, bob.id, 'left')
  assert.equal(fx.search(bob, 'flamingo').items.length, 0)
})

test('会话信箱(当前对话的事实源):人类消息与 Agent 行可检索;系统投递与无归属行不进检索面', (t) => {
  const fx = fixture(t)
  const channel = fx.channelOf('mailbox', alice.id)
  const sessionId = fx.sessionOf(channel, '信箱会话', alice.id)
  fx.post(channel, sessionId, 'human', alice.id, '人类消息里的关键词 mongoose')
  fx.post(channel, sessionId, 'agent', 'agent-mailbox', 'Agent 回复也提到 mongoose')
  fx.post(channel, sessionId, 'assign', 'agent-mailbox', '任务派发行 mongoose 不应被检索')
  // 缺 session_id 的信箱行无法证明归属:即使正文含关键词也不进检索面
  fx.post(channel, null, 'human', alice.id, '无归属行 mongoose')

  const hits = fx.search(alice, 'mongoose')
  assert.equal(hits.items.length, 2, '只有人类消息与 Agent 行')
  assert.deepEqual(hits.items.map(h => h.author.kind), ['agent', 'human'])
  assert.ok(hits.items.every(h => h.sessionId === sessionId && h.sessionTitle === '信箱会话'))
  assert.ok(hits.items.every(h => h.snippet.includes('mongoose')), '摘要必含关键词(前端据此高亮)')
  assert.equal(fx.search(bob, 'mongoose').items.length, 0, '非成员搜不到他人私有会话的信箱行')
  assert.equal(fx.search(admin, 'mongoose').items.length, 2, 'admin 可读(非工作项目)')
})

test('信箱正文按 JSON 落库:引号 / 反斜杠 / 换行 / % 按字面命中,JSON 结构字符不算正文', (t) => {
  const fx = fixture(t)
  const channel = fx.channelOf('json', alice.id)
  const sessionId = fx.sessionOf(channel, '转义会话', alice.id)
  fx.post(channel, sessionId, 'human', alice.id, '他说:"先跑 100% 再看 a\\b"\n第二行 ok')
  assert.equal(fx.search(alice, '"先跑 100%').items.length, 1, '引号与 % 按字面命中')
  assert.equal(fx.search(alice, 'a\\b').items.length, 1, '反斜杠按字面命中')
  assert.equal(fx.search(alice, '"\n第二行').items.length, 1, '真实换行按解码后的正文命中')
  // 字面的反斜杠 + n 不是正文里的换行
  assert.equal(fx.search(alice, '"\\n第二行').items.length, 0)
  assert.equal(fx.search(alice, '":"').items.length, 0, 'JSON 结构字符不算正文')
  assert.equal(fx.search(alice, '不存在的词').items.length, 0)
})

test('信箱匹配可跨文本 part,以解码后的可见正文为准', (t) => {
  const fx = fixture(t)
  const channel = fx.channelOf('multipart', alice.id)
  const sessionId = fx.sessionOf(channel, 'multipart', alice.id)
  const id = fx.post(channel, sessionId, 'human', alice.id, [{ text: 'Alpha' }, { text: 'Beta', data: 'hiddenField' }])

  const hits = fx.search(alice, 'alpha\nBETA').items
  assert.deepEqual(hits.map(i => i.messageId), [id])
  assert.equal(hits[0]?.snippet, 'Alpha\nBeta')
  assert.equal(fx.search(alice, 'hiddenField').items.length, 0)
})

test('两路来源合并:同毫秒、同 rowid 的信箱行与频道级行翻页不重不漏', (t) => {
  const fx = fixture(t)
  const channel = fx.channelOf('mixed', alice.id)
  const sessionId = fx.sessionOf(channel, '混合会话', alice.id)
  const legacyIds = [
    fx.say(channel, null, 'user', alice.id, '频道级行 puffin A'),
    fx.say(channel, null, 'agent', 'agent-y', '频道级行 puffin B'),
  ]
  const mailboxIds = [
    fx.post(channel, sessionId, 'human', alice.id, '信箱行 puffin C'),
    fx.post(channel, sessionId, 'agent', 'agent-x', '信箱行 puffin D'),
  ]
  const newer = fx.say(channel, null, 'user', alice.id, '较新的频道级行 puffin')
  const nonmatch = fx.post(channel, sessionId, 'human', alice.id, '较旧的信箱行')
  const at = '2026-12-12T10:00:00.000Z'
  fx.db.prepare('UPDATE chat_messages SET created_at = ?').run(at)
  fx.db.prepare('UPDATE messages SET created_at = ?').run(at)
  const newerAt = '2026-12-12T10:00:00.001Z'
  fx.db.prepare('UPDATE chat_messages SET created_at = ? WHERE id = ?').run(newerAt, newer)
  fx.db.prepare('UPDATE messages SET created_at = ? WHERE id = ?').run('2026-12-12T09:59:59.999Z', nonmatch)

  const expected = [newer, mailboxIds[1], mailboxIds[0], legacyIds[1], legacyIds[0]]
  const expectedCursors = [`${newerAt}::c3`, `${at}::m2`, `${at}::m1`, `${at}::c2`, null]
  let cursor: string | null = null
  for (const [i, id] of expected.entries()) {
    const page: ReturnType<Fixture['search']> = fx.search(alice, 'puffin', { limit: 1, ...(cursor ? { cursor } : {}) })
    assert.deepEqual(page.items.map(h => h.messageId), [id], '按时间、来源、rowid 翻页')
    assert.equal(page.nextCursor, expectedCursors[i], '游标指向本页末条,不指向多取的一条')
    cursor = page.nextCursor
  }
})

test('摘要在长小写展开前缀后仍包含原文中的命中', (t) => {
  const fx = fixture(t)
  const channel = fx.channelOf('snippet', alice.id)
  const session = fx.sessionOf(channel, 'snippet', alice.id)
  const body = `${'İ'.repeat(300)} needle ${'tail '.repeat(120)}`
  fx.post(channel, session, 'human', alice.id, body)
  fx.say(channel, null, 'user', alice.id, body)

  const { items } = fx.search(alice, 'NEEDLE')
  assert.equal(items.length, 2)
  for (const { snippet } of items) {
    assert.match(snippet, /^…İ+ needle (?:tail )+.*…$/u)
    assert.equal(snippet.length, 202, '200 个正文字符及两侧省略号')
  }
})

test('SQLite 匹配函数按可读范围和双来源游标返回真实正文命中', (t) => {
  const fx = fixture(t)
  const channel = fx.channelOf('scoped', alice.id)
  joinChannel(fx, channel, bob.id)
  const live = fx.sessionOf(channel, 'live', alice.id, { visibility: 'channel' })
  const privateId = fx.sessionOf(channel, 'private', alice.id)
  const mailbox = fx.post(channel, live, 'human', alice.id, [{ text: 'KELVIN' }, { text: 'ος' }])
  const newest = fx.post(channel, live, 'human', alice.id, 'Kelvin\nΟΣ')
  // Same timestamp: these nonmatches sort ahead of the first mailbox hit.
  for (let i = 0; i < 205; i++) fx.post(channel, live, 'human', alice.id, `unrelated-${i}`)
  fx.post(channel, privateId, 'human', alice.id, 'Kelvin\nΟΣ')
  fx.post(channel, live, 'assign', 'agent-scope', 'Kelvin\nΟΣ')
  const legacy = fx.say(channel, null, 'user', alice.id, 'Kelvin\nΟΣ')
  fx.say(channel, privateId, 'user', alice.id, 'Kelvin\nΟΣ')
  const at = '2026-12-12T10:00:00.000Z'
  const newerAt = '2026-12-12T10:00:00.001Z'
  fx.db.prepare('UPDATE messages SET created_at = ?').run(at)
  fx.db.prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(newerAt, newest)
  fx.db.prepare('UPDATE chat_messages SET created_at = ?').run(at)

  const q = 'kelvin\nΟΣ'
  const first = fx.search(bob, q, { limit: 1 })
  assert.deepEqual(first.items.map(i => i.messageId), [newest])
  assert.equal(first.nextCursor, `${newerAt}::m2`)
  const second = fx.search(bob, q, { limit: 1, cursor: first.nextCursor! })
  assert.deepEqual(second.items.map(i => i.messageId), [mailbox])
  assert.equal(second.nextCursor, `${at}::m1`)
  const third = fx.search(bob, q, { limit: 1, cursor: second.nextCursor! })
  assert.deepEqual(third.items.map(i => i.messageId), [legacy])
  assert.equal(third.nextCursor, null)
  assert.deepEqual(fx.search(bob, 'no such phrase'), { items: [], nextCursor: null })
  joinChannel(fx, channel, bob.id, 'left')
  assert.deepEqual(fx.search(bob, q), { items: [], nextCursor: null })
})

test('信箱行遵循 Workspace 过滤与归档排除', (t) => {
  const fx = fixture(t)
  const channelA = fx.channelOf('mb-ws-a', alice.id)
  const channelB = fx.channelOf('mb-ws-b', alice.id)
  const live = fx.sessionOf(channelA, 'A 活跃', alice.id)
  const dead = fx.sessionOf(channelA, 'A 归档', alice.id, { archived: true })
  fx.post(channelA, live, 'human', alice.id, 'A 频道的信箱行 narwhal')
  fx.post(channelA, dead, 'human', alice.id, 'A 归档会话的信箱行 narwhal')
  fx.post(channelB, fx.sessionOf(channelB, 'B 活跃', alice.id), 'human', alice.id, 'B 频道的信箱行 narwhal')
  fx.db.prepare('INSERT INTO workspaces (id, owner_user_id, name, created_at) VALUES (?, ?, ?, ?)').run('ws-mb', alice.id, 'w', new Date().toISOString())
  fx.db.prepare('INSERT INTO workspace_channels (workspace_id, channel_id, created_at) VALUES (?, ?, ?)').run('ws-mb', channelA, new Date().toISOString())

  assert.equal(fx.search(alice, 'narwhal').items.length, 2, '归档会话默认排除')
  assert.equal(fx.search(alice, 'narwhal', { includeArchived: true }).items.length, 3)
  const scoped = fx.search(alice, 'narwhal', { workspaceId: 'ws-mb' })
  assert.equal(scoped.items.length, 1, 'Workspace 过滤只检索挂载频道')
  assert.equal(scoped.items[0]!.channel.id, channelA)
})
