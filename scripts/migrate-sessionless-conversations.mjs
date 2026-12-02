#!/usr/bin/env node
/**
 * 无会话历史 → 随机会话 回填迁移（2026-12-02 会话驱动改造）。
 *
 * 背景：会话驱动上线后，对话时间线/任务线一律按 session_id 拉取。历史数据里
 * `chat_messages` / `messages` / `tasks` 大量行的 session_id 为 NULL（群聊与
 * 频道级直派任务），这些内容在新对话页没有可依托的会话。本脚本把它们归并成
 * 「历史会话」：
 *
 *   1. 每个 root 任务树（root + 子任务 + 其 task_id 消息）→ 一个会话；
 *   2. 其余无任务归属的消息按时间间隔（默认 6h）切段 → 每段一个会话；
 *   3. 群聊消息（chat_messages）按同一间隔切段 → 每段一个会话，
 *      其投递台账与来源信箱消息同步回填；
 *   4. 兜底：任务已有会话但消息缺列的，按 task_id / 群聊来源链补齐。
 *
 * 会话是**只读历史**：status=closed、member_map 为空（不克隆成员、不启动运行时），
 * 因此不会占用活动会话配额，也不会误发新消息。
 *
 * 安全与可重复：
 *  - 默认先 `VACUUM INTO` 备份（--no-backup 可关）；
 *  - 全部 SQL 走参数绑定；只处理 session_id IS NULL 的行 → 幂等；
 *  - --dry-run 在事务内执行后 ROLLBACK，只报告将创建/回填的数量。
 *
 * 用法：
 *   node scripts/migrate-sessionless-conversations.mjs --home D:/aw-home [--dry-run]
 *   node scripts/migrate-sessionless-conversations.mjs --db D:/aw-home/data/workshop.sqlite
 *   可选：--gap-hours 6 --channel <channelId> --no-backup
 */
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const DEFAULT_GAP_HOURS = 6

/**
 * 按时间间隔把行切成「对话段」。
 * @param {Array<Record<string, any>>} rows
 * @param {number} gapMs
 * @returns {Array<Array<Record<string, any>>>}
 */
export function splitByGap(rows, gapMs) {
  const sorted = [...rows].sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
  const groups = []
  let current = []
  let prev = 0
  for (const row of sorted) {
    const at = Date.parse(row.createdAt)
    const ms = Number.isFinite(at) ? at : prev
    if (current.length > 0 && ms - prev > gapMs) {
      groups.push(current)
      current = []
    }
    current.push(row)
    prev = ms
  }
  if (current.length > 0) groups.push(current)
  return groups
}

/** 从消息 parts_json 里取第一段非空文本（用于会话标题） */
function firstTextOfParts(partsJson) {
  try {
    const parts = JSON.parse(partsJson ?? '[]')
    if (!Array.isArray(parts)) return ''
    for (const part of parts) {
      if (part && typeof part.text === 'string' && part.text.trim()) return part.text.trim()
    }
  }
  catch {
    // 坏 JSON 视为无文本
  }
  return ''
}

/** 标题清洗：单行、去空白、截断 60 字 */
export function cleanTitle(raw, fallback = '历史对话') {
  const line = String(raw ?? '').replace(/\s+/g, ' ').trim()
  if (!line) return fallback
  return line.slice(0, 60)
}

function parseArgs(argv) {
  const opts = {
    db: '',
    home: process.env.AW_HOME ?? '',
    dryRun: false,
    backup: true,
    gapHours: DEFAULT_GAP_HOURS,
    channel: '',
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const next = () => {
      const value = argv[++i]
      if (!value) throw new Error(`${arg} 缺少取值`)
      return value
    }
    if (arg === '--db') opts.db = next()
    else if (arg === '--home') opts.home = next()
    else if (arg === '--dry-run') opts.dryRun = true
    else if (arg === '--no-backup') opts.backup = false
    else if (arg === '--gap-hours') opts.gapHours = Number(next())
    else if (arg === '--channel') opts.channel = next()
    else if (arg === '--help' || arg === '-h') {
      console.log('用法: node scripts/migrate-sessionless-conversations.mjs --home <AW_HOME> [--dry-run] [--gap-hours 6] [--channel <id>] [--no-backup]')
      process.exit(0)
    }
    else throw new Error(`未知参数: ${arg}`)
  }
  if (!Number.isFinite(opts.gapHours) || opts.gapHours <= 0) throw new Error('--gap-hours 必须是正数')
  const dbPath = opts.db || (opts.home ? join(opts.home, 'data', 'workshop.sqlite') : '')
  if (!dbPath) throw new Error('必须提供 --db 或 --home（或设置 AW_HOME）')
  return { ...opts, dbPath: resolve(dbPath) }
}

function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (!existsSync(opts.dbPath)) throw new Error(`数据库不存在: ${opts.dbPath}`)
  const gapMs = opts.gapHours * 60 * 60 * 1000
  const db = new DatabaseSync(opts.dbPath)

  const backupPath = `${opts.dbPath}.pre-session-migration-${new Date().toISOString().replace(/[:.]/g, '-')}.bak`
  if (opts.backup && !opts.dryRun) {
    db.prepare('VACUUM INTO ?').run(backupPath)
    console.log(`[backup] ${backupPath}`)
  }

  const stats = {
    channels: 0,
    sessionsCreated: 0,
    tasksBackfilled: 0,
    messagesBackfilled: 0,
    chatMessagesBackfilled: 0,
    chatDeliveriesBackfilled: 0,
  }

  const listChannels = db.prepare('SELECT id, name, channel_mode AS channelMode FROM channels')
  const listSessions = db.prepare('SELECT id, title, member_map_json AS memberMapJson, status FROM channel_sessions WHERE channel_id = ?')
  const insertSession = db.prepare(`
    INSERT INTO channel_sessions
      (id, channel_id, title, status, memory_policy, member_map_json, created_by, created_at, closed_at,
       created_by_kind, instance_kind, summary, brief_json, last_active_at, generation, channel_mode, visibility)
    VALUES (?, ?, ?, 'closed', 'session', '{}', 'migration', ?, ?, 'user', 'manual', ?, ?, ?, 0, ?, 'channel')
  `)
  const listTasks = db.prepare(`
    SELECT id, channel_id AS channelId, parent_id AS parentId, title, session_id AS sessionId,
           created_at AS createdAt, updated_at AS updatedAt
    FROM tasks WHERE channel_id = ?
  `)
  const updateTaskSession = db.prepare('UPDATE tasks SET session_id = ? WHERE id = ? AND session_id IS NULL')
  const listTaskMessages = db.prepare(`
    SELECT id, task_id AS taskId, session_id AS sessionId, role, parts_json AS partsJson,
           created_at AS createdAt
    FROM messages WHERE channel_id = ? AND task_id = ? AND session_id IS NULL
  `)
  const updateMessageSession = db.prepare('UPDATE messages SET session_id = ? WHERE id = ? AND session_id IS NULL')
  // 历史消息 metadata 已盖会话戳但列未落：直接归回原会话（不要另造历史会话）
  const sweepMetaSession = db.prepare(`
    UPDATE messages
    SET session_id = json_extract(metadata_json, '$.x-aw-session-id')
    WHERE channel_id = ? AND session_id IS NULL
      AND json_extract(metadata_json, '$.x-aw-session-id') IN (
        SELECT id FROM channel_sessions WHERE channel_id = ?
      )
  `)
  // 历史消息 metadata 指向任务：归到该任务所在会话
  const sweepMetaTask = db.prepare(`
    UPDATE messages
    SET session_id = (SELECT t.session_id FROM tasks t WHERE t.id = json_extract(messages.metadata_json, '$.x-aw-task-id'))
    WHERE channel_id = ? AND session_id IS NULL
      AND json_extract(metadata_json, '$.x-aw-task-id') IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM tasks t
        WHERE t.id = json_extract(messages.metadata_json, '$.x-aw-task-id')
          AND t.session_id IS NOT NULL
      )
  `)
  const listOrphanMessages = db.prepare(`
    SELECT id, task_id AS taskId, session_id AS sessionId, role, actor_user_id AS actorUserId,
           parts_json AS partsJson, created_at AS createdAt
    FROM messages
    WHERE channel_id = ? AND session_id IS NULL
      AND (task_id IS NULL OR task_id NOT IN (SELECT id FROM tasks WHERE channel_id = ?))
    ORDER BY created_at ASC
  `)
  const listChatMessages = db.prepare(`
    SELECT id, channel_id AS channelId, session_id AS sessionId, sender_type AS senderType,
           text, created_at AS createdAt
    FROM chat_messages WHERE channel_id = ? AND session_id IS NULL
    ORDER BY created_at ASC
  `)
  const updateChatSession = db.prepare('UPDATE chat_messages SET session_id = ? WHERE id = ? AND session_id IS NULL')
  const updateDeliveryByChat = db.prepare(`
    UPDATE chat_deliveries SET session_id = ?
    WHERE chat_message_id = ? AND session_id IS NULL
  `)
  const updateMailboxByChat = db.prepare(`
    UPDATE messages SET session_id = ?
    WHERE channel_id = ? AND session_id IS NULL
      AND json_extract(metadata_json, '$.x-aw-source-chat-message-id') = ?
  `)
  // 兜底：任务已归属会话，但消息缺列（历史中断/重投）
  const sweepTaskMessages = db.prepare(`
    UPDATE messages
    SET session_id = (SELECT t.session_id FROM tasks t WHERE t.id = messages.task_id)
    WHERE channel_id = ? AND session_id IS NULL AND task_id IS NOT NULL
      AND EXISTS (SELECT 1 FROM tasks t WHERE t.id = messages.task_id AND t.session_id IS NOT NULL)
  `)
  // 兜底：父任务已归属会话，但子任务缺列（多级树逐层向上收敛）
  const sweepChildTasks = db.prepare(`
    UPDATE tasks
    SET session_id = (SELECT p.session_id FROM tasks p WHERE p.id = tasks.parent_id)
    WHERE channel_id = ? AND session_id IS NULL AND parent_id IS NOT NULL
      AND EXISTS (SELECT 1 FROM tasks p WHERE p.id = tasks.parent_id AND p.session_id IS NOT NULL)
  `)
  const sweepChatDeliveries = db.prepare(`
    UPDATE chat_deliveries
    SET session_id = (SELECT c.session_id FROM chat_messages c WHERE c.id = chat_deliveries.chat_message_id)
    WHERE channel_id = ? AND session_id IS NULL
      AND EXISTS (SELECT 1 FROM chat_messages c WHERE c.id = chat_deliveries.chat_message_id AND c.session_id IS NOT NULL)
  `)

  const newSessionId = (existing) => {
    for (let i = 0; i < 10; i++) {
      const id = `cs-${randomUUID().slice(0, 8)}`
      if (!existing.has(id) && !db.prepare('SELECT 1 FROM channel_sessions WHERE id = ?').get(id)) return id
    }
    throw new Error('无法生成唯一会话 id')
  }

  const createHistorySession = (channel, existingIds, input) => {
    const id = newSessionId(existingIds)
    existingIds.add(id)
    insertSession.run(
      id,
      channel.id,
      input.title,
      input.createdAt,
      input.closedAt,
      input.summary,
      JSON.stringify({ migrated: true, source: 'sessionless-backfill', kind: input.kind }),
      input.lastActiveAt,
      channel.channelMode ?? 'generic',
    )
    stats.sessionsCreated += 1
    return id
  }

  db.exec('BEGIN IMMEDIATE')
  try {
    const channels = opts.channel
      ? listChannels.all().filter(row => row.id === opts.channel)
      : listChannels.all()
    for (const channel of channels) {
      stats.channels += 1
      const existingIds = new Set(listSessions.all(channel.id).map(row => row.id))
      const tasks = listTasks.all(channel.id)
      const byId = new Map(tasks.map(task => [task.id, task]))
      const rootOf = (task) => {
        let current = task
        const guard = new Set()
        while (current?.parentId && !guard.has(current.id)) {
          guard.add(current.id)
          const parent = byId.get(current.parentId)
          if (!parent) break
          current = parent
        }
        return current
      }
      // 1. root 任务树 → 历史会话
      const roots = tasks.filter(task => !task.parentId && !task.sessionId)
      for (const root of roots) {
        const tree = tasks.filter(task => rootOf(task)?.id === root.id)
        const sessionId = createHistorySession(channel, existingIds, {
          title: cleanTitle(root.title, '历史任务'),
          createdAt: root.createdAt,
          closedAt: tree.reduce((latest, task) => String(task.updatedAt) > latest ? String(task.updatedAt) : latest, root.updatedAt),
          lastActiveAt: tree.reduce((latest, task) => String(task.updatedAt) > latest ? String(task.updatedAt) : latest, root.updatedAt),
          summary: '迁移自无会话任务（只读历史）',
          kind: 'task',
        })
        for (const task of tree) {
          if (!task.sessionId) {
            const result = updateTaskSession.run(sessionId, task.id)
            stats.tasksBackfilled += Number(result.changes ?? 0)
          }
          for (const message of listTaskMessages.all(channel.id, task.id)) {
            const result = updateMessageSession.run(sessionId, message.id)
            stats.messagesBackfilled += Number(result.changes ?? 0)
          }
        }
      }

      // 1b. metadata 已带会话/任务戳的旧消息先归位（避免被误切成新的历史会话）
      stats.messagesBackfilled += Number(sweepMetaSession.run(channel.id, channel.id).changes ?? 0)
      stats.messagesBackfilled += Number(sweepMetaTask.run(channel.id).changes ?? 0)

      // 2. 其余无会话消息 → 按时间间隔切段
      const orphanMessages = listOrphanMessages.all(channel.id, channel.id)
      for (const group of splitByGap(orphanMessages, gapMs)) {
        const human = group.find(m => m.role === 'ROLE_USER' && m.actorUserId)
        const title = cleanTitle(firstTextOfParts((human ?? group[0])?.partsJson), `${channel.name || '频道'} · 历史对话`)
        const first = group[0]
        const last = group[group.length - 1]
        const sessionId = createHistorySession(channel, existingIds, {
          title: `历史对话 · ${title}`.slice(0, 60),
          createdAt: first?.createdAt ?? new Date().toISOString(),
          closedAt: last?.createdAt ?? null,
          lastActiveAt: last?.createdAt ?? null,
          summary: '迁移自无会话消息（只读历史）',
          kind: 'message',
        })
        for (const message of group) {
          const result = updateMessageSession.run(sessionId, message.id)
          stats.messagesBackfilled += Number(result.changes ?? 0)
        }
      }

      // 3. 群聊消息 → 按时间间隔切段；同步投递/来源信箱消息
      const chatMessages = listChatMessages.all(channel.id)
      for (const group of splitByGap(chatMessages, gapMs)) {
        const human = group.find(m => m.senderType === 'user' && m.text?.trim())
        const title = cleanTitle(human?.text ?? group[0]?.text, `${channel.name || '频道'} · 历史群聊`)
        const first = group[0]
        const last = group[group.length - 1]
        const sessionId = createHistorySession(channel, existingIds, {
          title: `历史群聊 · ${title}`.slice(0, 60),
          createdAt: first?.createdAt ?? new Date().toISOString(),
          closedAt: last?.createdAt ?? null,
          lastActiveAt: last?.createdAt ?? null,
          summary: '迁移自无会话群聊（只读历史）',
          kind: 'chat',
        })
        for (const message of group) {
          const result = updateChatSession.run(sessionId, message.id)
          stats.chatMessagesBackfilled += Number(result.changes ?? 0)
          stats.chatDeliveriesBackfilled += Number(updateDeliveryByChat.run(sessionId, message.id).changes ?? 0)
          stats.messagesBackfilled += Number(updateMailboxByChat.run(sessionId, channel.id, message.id).changes ?? 0)
        }
      }

      // 4. 兜底回填（任务/群聊已归属但消息缺列）
      // 子任务沿父链逐层收敛（最多 20 层，正常任务树远小于此）
      for (let depth = 0; depth < 20; depth++) {
        const changed = Number(sweepChildTasks.run(channel.id).changes ?? 0)
        if (!changed) break
        stats.tasksBackfilled += changed
      }
      stats.messagesBackfilled += Number(sweepTaskMessages.run(channel.id).changes ?? 0)
      stats.chatDeliveriesBackfilled += Number(sweepChatDeliveries.run(channel.id).changes ?? 0)
    }

    if (opts.dryRun) db.exec('ROLLBACK')
    else db.exec('COMMIT')
  }
  catch (err) {
    try {
      db.exec('ROLLBACK')
    }
    catch {
      // already rolled back
    }
    throw err
  }

  // 迁移后核对：按频道统计仍无会话的行（dry-run 时事务已回滚，此处是迁移前基线）
  const remaining = {
    tasks: db.prepare('SELECT COUNT(*) AS n FROM tasks WHERE session_id IS NULL').get().n,
    messages: db.prepare('SELECT COUNT(*) AS n FROM messages WHERE session_id IS NULL').get().n,
    chatMessages: db.prepare('SELECT COUNT(*) AS n FROM chat_messages WHERE session_id IS NULL').get().n,
    chatDeliveries: db.prepare('SELECT COUNT(*) AS n FROM chat_deliveries WHERE session_id IS NULL').get().n,
  }
  console.log(JSON.stringify({ dryRun: opts.dryRun, db: opts.dbPath, stats, remaining }, null, 2))
  db.close()
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    main()
  }
  catch (err) {
    console.error(`[migrate-sessionless-conversations] ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  }
}
