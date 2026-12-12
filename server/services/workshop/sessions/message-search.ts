/**
 * MessageSearch —— 会话消息全文检索(R33 Stream D4)。
 *
 * 检索面 = 会话时间线的两类文本来源,共用同一套「调用方可读会话」白名单:
 *  1. 会话信箱 `messages`(会话驱动对话的事实源):人类消息(ROLE_USER 且 actor_user_id 非空)
 *     与 Agent 行(ROLE_AGENT 且 from_agent_id 非空;含回复与任务结果文本)。任务派发这类
 *     系统投递(无 actor 的 ROLE_USER)与 metadata 永不进检索面;
 *  2. 旧版频道级群聊 `chat_messages`(历史数据;sender_type IN ('user','agent'))。
 *
 * 对可见正文(信箱先解码)做整串转小写后的字面子串匹配。q 去空白后须 2–200 字符。
 *
 * **授权是本模块的存在理由**(契约 D4):只检索调用方可读会话,逐条口径与
 * 会话访问面(sessionAccessOf.canRead)一致:
 *  - 调用者必须是频道 active 成员(或频道 owner / 系统 admin;遗留无主频道拒绝);
 *  - 工作项目会话:仅项目 owner(管理员也不放行,与管理面同口径);
 *  - 普通会话:创建者 / active 会话成员 / 频道 owner / admin / visibility='channel';
 *  - 已归档会话仅在 includeArchived=1 时进入检索;
 *  - workspaceId 过滤:Workspace 必须归调用者所有,且只在其挂载频道内检索。
 *
 * 实现说明:逐频道展开可读会话白名单,两路来源 UNION 后全局排序。游标 = (created_at,
 * 来源, rowid):两张表的 rowid 各自独立,带来源标记才能跨表同毫秒不丢不重。
 * 子串匹配需扫描范围内的正文,不新增索引、不引入 FTS(契约 D4)。
 */
import type { DatabaseSync } from 'node:sqlite'
import { AppError } from '../../../utils/errors'
import { userRepository } from '../../../repositories/user.repository'

export interface MessageSearchHit {
  messageId: string
  sessionId: string | null
  channel: { id: string, name: string }
  sessionTitle: string
  snippet: string
  createdAt: string
  author: { kind: 'human' | 'agent', name: string }
}

export interface MessageSearchParams {
  actor: { id: string, role: string }
  q: string
  workspaceId?: string
  limit?: number
  cursor?: string
  includeArchived?: boolean
}

interface ChannelScope {
  channelId: string
  channelName: string
  /** 该频道内可检索的会话白名单(频道级群聊行 session_id IS NULL 对 active 成员恒开放) */
  readableSessionIds: Set<string>
}

interface Cursor {
  createdAt: string
  source: string
  rowid: number
}

interface MatchRow {
  id: string
  channelId: string
  sessionId: string | null
  src: string
  rid: number
  createdAt: string
  senderType: string
  senderName: string
  actorUserId: string | null
  fromAgentId: string | null
  /** 信箱行 = parts_json;频道级行 = 纯文本 */
  text: string
}

/** 会话信箱(messages) */
const MAILBOX = 'm'
/** 旧版频道级群聊(chat_messages) */
const LEGACY = 'c'
const MATCH_FUNCTION = 'aw_message_search_matches'
const registeredSearchDbs = new WeakSet<DatabaseSync>()
const MIN_Q = 2
const MAX_Q = 200
const DEFAULT_LIMIT = 20
const MAX_LIMIT = 50
const SNIPPET_MAX = 200

/** 信箱行的可见正文 = 各文本 part 以换行拼接;损坏或非文本行回退空串(不进检索面) */
function visibleTextOf(raw: string): string {
  try {
    const parts: unknown = JSON.parse(raw)
    if (!Array.isArray(parts)) return ''
    return parts
      .map(part => (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string' ? (part as { text: string }).text : ''))
      .join('\n')
  }
  catch {
    return ''
  }
}

/** needle 已在查询入口转小写;正文必须整串转小写,不能逐字符匹配。 */
function matchesText(raw: unknown, needle: string, mailbox: boolean): boolean {
  if (typeof raw !== 'string') return false
  const text = mailbox ? visibleTextOf(raw) : raw
  return text.toLowerCase().includes(needle)
}

function registerMatchFunction(db: DatabaseSync): void {
  if (registeredSearchDbs.has(db)) return
  db.function(MATCH_FUNCTION, { deterministic: true, directOnly: true }, (raw, needle, mailbox) => (
    typeof needle === 'string' && matchesText(raw, needle, mailbox === 1) ? 1 : 0
  ))
  registeredSearchDbs.add(db)
}

/** 匹配点周围 ≤200 字符的摘要;无匹配(理论不可达)回退头部截断 */
function snippetOf(text: string, needle: string): string {
  const folded = text.toLowerCase()
  const at = folded.indexOf(needle)
  if (at < 0) return text.slice(0, SNIPPET_MAX)
  const foldedEnd = at + needle.length
  let matchStart = at
  let matchEnd = foldedEnd
  if (folded.length !== text.length) {
    // Dotted İ expands when lowercased. Contextual sigma changes the value, not the width.
    let sourceOffset = 0
    let foldedOffset = 0
    for (const ch of text) {
      const next = foldedOffset + ch.toLowerCase().length
      if (foldedOffset <= at && at < next) matchStart = sourceOffset
      sourceOffset += ch.length
      if (next >= foldedEnd) {
        matchEnd = sourceOffset
        break
      }
      foldedOffset = next
    }
  }
  const start = Math.max(0, matchStart - Math.max(0, Math.floor((SNIPPET_MAX - (matchEnd - matchStart)) / 2)))
  const end = Math.min(text.length, start + SNIPPET_MAX)
  const body = text.slice(start, end)
  return `${start > 0 ? '…' : ''}${body}${end < text.length ? '…' : ''}`
}

/**
 * 解析游标 `${createdAt}::<来源><rowid>`(来源 m = 会话信箱,c = 频道级群聊);
 * 非法游标 → 400(不回落首页,避免「翻页死循环」)。无来源标记的旧式游标按频道级群聊解读。
 */
function parseCursor(raw: string | undefined): Cursor | null {
  if (!raw) return null
  const at = raw.lastIndexOf('::')
  const createdAt = at > 0 ? raw.slice(0, at) : ''
  const key = raw.slice(at + 2)
  const tagged = key.match(/^([mc])(\d+)$/u)
  const source = tagged ? tagged[1]! : LEGACY
  const rowid = Number(tagged ? tagged[2] : key)
  if (!createdAt || Number.isNaN(Date.parse(createdAt)) || !Number.isSafeInteger(rowid) || rowid <= 0) {
    throw new AppError(400, 'BAD_REQUEST', 'cursor 无效')
  }
  return { createdAt, source, rowid }
}

function cursorText(cursor: Cursor): string {
  return `${cursor.createdAt}::${cursor.source}${cursor.rowid}`
}

function userNameOf(id: string): string {
  try {
    return userRepository.findById(id)?.name ?? ''
  }
  catch {
    return ''
  }
}

function agentNameOf(db: DatabaseSync, id: string): string {
  try {
    return (db.prepare('SELECT name FROM channel_agents WHERE id = ?').get(id) as { name?: string } | undefined)?.name ?? ''
  }
  catch {
    return ''
  }
}

export function searchChatMessages(db: DatabaseSync, params: MessageSearchParams): { items: MessageSearchHit[], nextCursor: string | null } {
  const q = params.q.trim()
  if (q.length < MIN_Q || q.length > MAX_Q) {
    throw new AppError(400, 'BAD_REQUEST', `q 须为 ${MIN_Q}–${MAX_Q} 个字符`)
  }
  const limit = Math.min(Math.max(params.limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT)
  const needle = q.toLowerCase()
  const scopes = resolveReadableScopes(db, params.actor, params.workspaceId, params.includeArchived === true)
  if (scopes.length === 0) return { items: [], nextCursor: null }
  const cursor = parseCursor(params.cursor)
  registerMatchFunction(db)

  const sessionIds = [...new Set(scopes.flatMap(scope => [...scope.readableSessionIds]))]
  const sessionMark = sessionIds.map(() => '?').join(', ')
  const channelMark = scopes.map(() => '?').join(', ')
  const branches: string[] = []
  const args: Array<string | number> = []
  if (sessionIds.length > 0) {
    // 会话信箱:只认带可读 session_id 的行;缺 session_id 的旧行无法证明归属,不进检索面
    branches.push(
      `SELECT m.id AS id, m.channel_id AS channelId, m.session_id AS sessionId, '${MAILBOX}' AS src, m.rowid AS rid,
         m.created_at AS createdAt, '' AS senderType, '' AS senderName,
         m.actor_user_id AS actorUserId, m.from_agent_id AS fromAgentId, m.parts_json AS text
       FROM messages m
       WHERE m.session_id IN (${sessionMark})
         AND ((m.role = 'ROLE_USER' AND m.actor_user_id IS NOT NULL) OR (m.role = 'ROLE_AGENT' AND m.from_agent_id IS NOT NULL))
         AND ${MATCH_FUNCTION}(m.parts_json, ?, 1)`,
    )
    args.push(...sessionIds, needle)
  }
  // 频道级群聊:session_id IS NULL 的行对频道 active 成员开放;带 session_id 的行随会话可读性
  const legacySessionClause = sessionIds.length > 0 ? `(c.session_id IS NULL OR c.session_id IN (${sessionMark}))` : 'c.session_id IS NULL'
  branches.push(
    `SELECT c.id AS id, c.channel_id AS channelId, c.session_id AS sessionId, '${LEGACY}' AS src, c.rowid AS rid,
       c.created_at AS createdAt, c.sender_type AS senderType, c.sender_name AS senderName,
       NULL AS actorUserId, NULL AS fromAgentId, c.text AS text
     FROM chat_messages c
     WHERE c.channel_id IN (${channelMark}) AND ${legacySessionClause}
       AND c.sender_type IN ('user', 'agent')
       AND ${MATCH_FUNCTION}(c.text, ?, 0)`,
  )
  args.push(...scopes.map(scope => scope.channelId), ...sessionIds, needle)

  const pageCursorSql = cursor
    ? `WHERE (julianday(createdAt) < julianday(?) OR (julianday(createdAt) = julianday(?) AND (src < ? OR (src = ? AND rid < ?))))`
    : ''
  const pageCursorArgs = cursor ? [cursor.createdAt, cursor.createdAt, cursor.source, cursor.source, cursor.rowid] : []
  const stmt = db.prepare(
    `SELECT * FROM (${branches.join(' UNION ALL ')}) ${pageCursorSql}
     ORDER BY julianday(createdAt) DESC, src DESC, rid DESC LIMIT ?`,
  )
  const rows = stmt.all(...args, ...pageCursorArgs, limit + 1) as unknown as MatchRow[]
  // Project only the returned page, not the lookahead match used to decide whether it has a successor.
  const page = rows.slice(0, limit)

  const channelNameById = new Map(scopes.map(scope => [scope.channelId, scope.channelName]))
  const titleById = new Map<string, string>()
  const items = page.map((row): MessageSearchHit => {
    let sessionTitle = ''
    if (row.sessionId) {
      if (!titleById.has(row.sessionId)) {
        const session = db.prepare('SELECT title FROM channel_sessions WHERE id = ?').get(row.sessionId) as { title: string } | undefined
        titleById.set(row.sessionId, session?.title ?? '')
      }
      sessionTitle = titleById.get(row.sessionId) ?? ''
    }
    const author = row.src === MAILBOX
      ? (row.actorUserId ? { kind: 'human' as const, name: userNameOf(row.actorUserId) } : { kind: 'agent' as const, name: agentNameOf(db, row.fromAgentId ?? '') })
      : { kind: row.senderType === 'agent' ? 'agent' as const : 'human' as const, name: row.senderName || row.senderType }
    const text = row.src === MAILBOX ? visibleTextOf(row.text) : row.text
    return {
      messageId: row.id,
      sessionId: row.sessionId,
      channel: { id: row.channelId, name: channelNameById.get(row.channelId) ?? row.channelId.slice(0, 8) },
      sessionTitle,
      snippet: snippetOf(text, needle),
      createdAt: row.createdAt,
      author,
    }
  })

  const last = page[page.length - 1]
  const nextCursor = rows.length > limit && last ? cursorText({ createdAt: last.createdAt, source: last.src, rowid: last.rid }) : null
  return { items, nextCursor }
}

/**
 * 逐频道解析可检索范围(成员资格 + 会话可读性 + 归档过滤在这里完成;
 * SQL 只按白名单收敛,不重复判权)。
 */
function resolveReadableScopes(db: DatabaseSync, actor: { id: string, role: string }, workspaceId: string | undefined, includeArchived: boolean): ChannelScope[] {
  // Workspace 过滤:必须归调用者所有;检索面收敛到其挂载频道(仍逐频道判成员/可读)
  let channelIds: string[] | null = null
  if (workspaceId !== undefined && workspaceId !== '') {
    const ws = db.prepare('SELECT id, owner_user_id AS ownerUserId FROM workspaces WHERE id = ?').get(workspaceId) as { id: string, ownerUserId: string } | undefined
    if (!ws) throw new AppError(404, 'NOT_FOUND', `Workspace 不存在: ${workspaceId}`)
    if (ws.ownerUserId !== actor.id) throw new AppError(403, 'SCOPE_VIOLATION', 'Workspace 不属于当前用户')
    channelIds = (db.prepare('SELECT channel_id AS channelId FROM workspace_channels WHERE workspace_id = ?').all(workspaceId) as Array<{ channelId: string }>)
      .map(r => r.channelId)
    if (channelIds.length === 0) return []
  }

  const channelRows = channelIds
    ? channelIds
        .map(id => db.prepare('SELECT id, name, owner_user_id AS ownerUserId FROM channels WHERE id = ?').get(id))
        .filter((c): c is { id: string, name: string, ownerUserId: string | null } => !!c)
    : db.prepare('SELECT id, name, owner_user_id AS ownerUserId FROM channels').all() as Array<{ id: string, name: string, ownerUserId: string | null }>

  const isAdmin = actor.role === 'admin'
  const scopes: ChannelScope[] = []
  for (const channel of channelRows) {
    // 成员资格(镜像 requireChannelMember:admin 全量;owner 天然成员;遗留无主频道拒绝)
    const isChannelOwner = channel.ownerUserId !== null && channel.ownerUserId === actor.id
    if (!isAdmin && !isChannelOwner) {
      if (channel.ownerUserId === null) continue
      const member = db.prepare(`SELECT 1 FROM channel_members WHERE channel_id = ? AND user_id = ? AND status = 'active' LIMIT 1`).get(channel.id, actor.id)
      if (!member) continue
    }
    const scope: ChannelScope = { channelId: channel.id, channelName: channel.name, readableSessionIds: new Set() }
    // 频道 owner / admin 全会话可读(工作项目会话仍按项目所有权单独判)
    const seeAll = isAdmin || isChannelOwner
    const sessions = db.prepare(
      `SELECT id, title, created_by AS createdBy, visibility, archived_at AS archivedAt, work_project_id AS workProjectId
       FROM channel_sessions WHERE channel_id = ?`,
    ).all(channel.id) as Array<{ id: string, title: string, createdBy: string | null, visibility: string, archivedAt: string | null, workProjectId: string | null }>
    for (const session of sessions) {
      if (session.archivedAt && !includeArchived) continue
      if (session.workProjectId != null) {
        // 工作项目会话:项目 owner 唯一可读(admin 亦不例外,与管理面同口径)
        if (workProjectOwnerOf(db, session.workProjectId, session.createdBy) === actor.id) {
          scope.readableSessionIds.add(session.id)
        }
        continue
      }
      if (seeAll || session.createdBy === actor.id || session.visibility === 'channel') {
        scope.readableSessionIds.add(session.id)
        continue
      }
      const member = db.prepare(`SELECT 1 FROM session_members WHERE session_id = ? AND user_id = ? AND status = 'active' LIMIT 1`).get(session.id, actor.id)
      if (member) scope.readableSessionIds.add(session.id)
    }
    scopes.push(scope)
  }
  return scopes
}

/** 工作项目会话的 owner(历史 created_by/project-owner 不一致时两边都无权,与管理面一致) */
function workProjectOwnerOf(db: DatabaseSync, workProjectId: string, createdBy: string | null): string | null {
  const project = db.prepare('SELECT owner_id AS ownerId FROM session_work_projects WHERE id = ?').get(workProjectId) as { ownerId: string } | undefined
  return project && createdBy !== null && project.ownerId === createdBy ? project.ownerId : null
}
