/**
 * 无会话历史 → 历史会话 回填脚本（scripts/migrate-sessionless-conversations.mjs）
 * 端到端：真实文件库 + 子进程执行 + 幂等复跑。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'

const { openWorkshopDb } = await import('../server/services/workshop/db/database')
const { createChannelRepo } = await import('../server/services/workshop/db/channel.repo')
const { createChannelAgentRepo } = await import('../server/services/workshop/db/channel-agent.repo')
const { createChannelSessionRepo } = await import('../server/services/workshop/db/channel-session.repo')

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const script = join(repoRoot, 'scripts', 'migrate-sessionless-conversations.mjs')

function fixture(dbPath: string) {
  const db = openWorkshopDb(dbPath)
  const channels = createChannelRepo(db)
  const agents = createChannelAgentRepo(db)
  const sessions = createChannelSessionRepo(db)
  const channel = channels.create({ name: '迁移频道', ownerUserId: 'u-1' })
  const lead = agents.create({ channelId: channel.id, templateId: null, name: 'Lead', harness: 'mock', role: 'lead' })
  channels.update(channel.id, { leadAgentId: lead.id })
  const legacySession = sessions.create({
    channelId: channel.id,
    title: '既有会话',
    memberMap: {},
    createdBy: 'u-1',
  })
  return { db, channel, lead, legacySession }
}

function insertTask(db: ReturnType<typeof fixture>['db'], input: {
  id: string
  channelId: string
  assigneeId: string
  title: string
  parentId?: string | null
  createdAt: string
}) {
  db.prepare(`INSERT INTO tasks (id, channel_id, parent_id, assignee_id, creator_id, title, state, created_at, updated_at)
    VALUES (?, ?, ?, ?, 'u-1', ?, 'COMPLETED', ?, ?)`)
    .run(input.id, input.channelId, input.parentId ?? null, input.assigneeId, input.title, input.createdAt, input.createdAt)
}

function insertMessage(db: ReturnType<typeof fixture>['db'], input: {
  id: string
  channelId: string
  taskId?: string | null
  role?: string
  actorUserId?: string | null
  text: string
  createdAt: string
  metadata?: Record<string, unknown>
}) {
  db.prepare(`INSERT INTO messages (id, channel_id, task_id, actor_user_id, role, parts_json, metadata_json, state, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'consumed', ?)`)
    .run(
      input.id,
      input.channelId,
      input.taskId ?? null,
      input.actorUserId ?? null,
      input.role ?? 'ROLE_USER',
      JSON.stringify([{ text: input.text }]),
      JSON.stringify(input.metadata ?? {}),
      input.createdAt,
    )
}

test('迁移脚本：任务树/零散消息/群聊/既有会话元数据都按会话归位，且幂等', () => {
  const dir = mkdtempSync(join(tmpdir(), 'aw-session-migrate-'))
  const dbPath = join(dir, 'workshop.sqlite')
  try {
    const f = fixture(dbPath)
    // 1) root + 子任务（都无 session）
    insertTask(f.db, { id: 't-root', channelId: f.channel.id, assigneeId: f.lead.id, title: '迁移根任务', createdAt: '2026-11-01T08:00:00Z' })
    insertTask(f.db, { id: 't-child', channelId: f.channel.id, assigneeId: f.lead.id, title: '迁移子任务', parentId: 't-root', createdAt: '2026-11-01T08:05:00Z' })
    insertMessage(f.db, { id: 'm-root', channelId: f.channel.id, taskId: 't-root', text: '根任务派发', createdAt: '2026-11-01T08:00:10Z' })
    insertMessage(f.db, { id: 'm-child', channelId: f.channel.id, taskId: 't-child', text: '子任务派发', createdAt: '2026-11-01T08:05:10Z' })
    // 2) 零散消息：同段 2 条 + 10 小时后 1 条 → 两个历史会话
    insertMessage(f.db, { id: 'm-a1', channelId: f.channel.id, text: '零散消息 A1', createdAt: '2026-11-02T10:00:00Z' })
    insertMessage(f.db, { id: 'm-a2', channelId: f.channel.id, text: '零散消息 A2', createdAt: '2026-11-02T10:01:00Z' })
    insertMessage(f.db, { id: 'm-b1', channelId: f.channel.id, text: '零散消息 B1', createdAt: '2026-11-02T20:00:00Z' })
    // 3) 群聊消息 + 投递台账
    f.db.prepare(`INSERT INTO chat_messages (id, channel_id, sender_type, sender_id, sender_name, text, mentions_json, client_message_id, created_at)
      VALUES ('c-1', ?, 'user', 'u-1', 'U', '历史群聊消息', '[]', 'client-c-1', '2026-11-03T09:00:00Z')`).run(f.channel.id)
    f.db.prepare(`INSERT INTO chat_deliveries (id, chat_message_id, channel_id, target_agent_id, status, created_at, updated_at)
      VALUES ('d-1', 'c-1', ?, ?, 'delivered', '2026-11-03T09:00:01Z', '2026-11-03T09:00:01Z')`).run(f.channel.id, f.lead.id)
    // 4) 既有会话：metadata 已盖章但列没落
    insertMessage(f.db, {
      id: 'm-existing',
      channelId: f.channel.id,
      text: '既有会话消息',
      createdAt: '2026-11-04T09:00:00Z',
      metadata: { 'x-aw-session-id': f.legacySession.id },
    })
    f.db.close()

    const runScript = (): { stats: Record<string, number>, remaining: Record<string, number> } => {
      const out = execFileSync(process.execPath, [script, '--db', dbPath, '--no-backup'], { encoding: 'utf8' })
      return JSON.parse(out.slice(out.indexOf('{')))
    }
    const first = runScript()
    assert.equal(first.remaining.tasks, 0)
    assert.equal(first.remaining.messages, 0)
    assert.equal(first.remaining.chatMessages, 0)
    assert.equal(first.remaining.chatDeliveries, 0)
    assert.ok(first.stats.sessionsCreated >= 4, '任务树 + 两个零散段 + 群聊段 = 至少 4 个会话')

    const db = openWorkshopDb(dbPath)
    try {
      const taskRows = db.prepare('SELECT id, session_id AS sessionId FROM tasks WHERE id IN (?, ?)').all('t-root', 't-child') as Array<{ id: string, sessionId: string }>
      assert.equal(taskRows.length, 2)
      assert.equal(taskRows[0]!.sessionId, taskRows[1]!.sessionId, '子任务继承 root 会话')
      const taskSession = db.prepare('SELECT title, status FROM channel_sessions WHERE id = ?').get(taskRows[0]!.sessionId) as { title: string, status: string }
      assert.equal(taskSession.title, '迁移根任务')
      assert.equal(taskSession.status, 'closed', '历史会话只读')

      const msgSessions = db.prepare('SELECT id, session_id AS sessionId FROM messages WHERE id IN (?, ?, ?)').all('m-a1', 'm-a2', 'm-b1') as Array<{ id: string, sessionId: string }>
      assert.equal(msgSessions[0]!.sessionId, msgSessions[1]!.sessionId, '同段消息共用一个历史会话')
      assert.notEqual(msgSessions[0]!.sessionId, msgSessions[2]!.sessionId, '超过间隔切段')

      const chat = db.prepare('SELECT session_id AS sessionId FROM chat_messages WHERE id = ?').get('c-1') as { sessionId: string }
      assert.ok(chat.sessionId, '群聊消息回填 session')
      const delivery = db.prepare('SELECT session_id AS sessionId FROM chat_deliveries WHERE id = ?').get('d-1') as { sessionId: string }
      assert.equal(delivery.sessionId, chat.sessionId, '投递台账跟随源消息')

      const existing = db.prepare('SELECT session_id AS sessionId FROM messages WHERE id = ?').get('m-existing') as { sessionId: string }
      assert.equal(existing.sessionId, f.legacySession.id, 'metadata 已盖章的消息归回原会话，不另造历史会话')
    }
    finally {
      db.close()
    }

    const second = runScript()
    assert.equal(second.stats.sessionsCreated, 0, '复跑不重复建会话')
    assert.equal(second.stats.tasksBackfilled, 0)
    assert.equal(second.stats.messagesBackfilled, 0)
  }
  finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
