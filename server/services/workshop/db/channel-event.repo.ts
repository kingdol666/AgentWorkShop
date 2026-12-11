/**
 * ChannelEvent 仓储:AEP 事件持久化(channel_events)。
 * hub publish 同步写入(server 驱动);时间线/lane 历史经 REST 拉取渲染,与 client 无关。
 *
 * 过滤查询(EventQueryOpts):lane 按需加载按 agent 维度拉取(避免单 agent 的
 * 高频流式帧淹没全局 200 帧窗口);excludeTypes 剔除过程帧(agent.delta 的
 * 打字机增量在历史回放里由落定 agent.message 携带全文,无需逐帧重放)。
 */
import type { DatabaseSync, SQLInputValue } from 'node:sqlite'
import type { ChannelEventRow } from './database'

export interface StoredAepEvent {
  seq: number
  type: string
  at: string
  agentId: string | null
  taskId: string | null
  /** 平台会话归属（cs-…；null = Channel 级事件） */
  sessionId?: string | null
  payload: unknown
}

/** 历史查询过滤(lane 按需加载 / 历史窗口提质) */
export interface EventQueryOpts {
  /** 仅该 agent 的事件(a2a.message 归发送方,与 WS 信封 agentId 同口径) */
  agentId?: string
  /** 仅该平台 session 的事件（时间线/泳道/任务板按选中会话隔离） */
  sessionId?: string
  /** Filter project-bound events without changing the channel's managed-session history. */
  workProjectViewerId?: string
  /** 排除的事件类型(如 ['agent.delta']) */
  excludeTypes?: readonly string[]
}

export type ChannelEventRepo = ReturnType<typeof createChannelEventRepo>

const COLS = `id, channel_id AS channelId, seq, type, at, agent_id AS agentId, task_id AS taskId, session_id AS sessionId, payload_json AS payloadJson`

export function createChannelEventRepo(db: DatabaseSync) {
  const insertStmt = db.prepare(
    `INSERT OR IGNORE INTO channel_events (channel_id, seq, type, at, agent_id, task_id, session_id, payload_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  )
  /** 动态条件语句缓存(opts 变体有限,按 SQL 文本缓存命中稳定) */
  const stmtCache = new Map<string, ReturnType<DatabaseSync['prepare']>>()

  /** WHERE 追加过滤(agentId / excludeTypes),返回 [sql片段, 绑定参数] */
  const filterClause = (opts?: EventQueryOpts): [string, SQLInputValue[]] => {
    let sql = ''
    const params: SQLInputValue[] = []
    if (opts?.agentId !== undefined) {
      sql += ` AND (agent_id = ?
        OR (agent_id IS NULL AND type = 'task.progress' AND json_extract(payload_json, '$.agentId') = ?)
        OR (type = 'task.status' AND json_extract(payload_json, '$.state') IN ('COMPLETED', 'FAILED', 'CANCELED', 'BLOCKED')
          AND json_extract(payload_json, '$.assigneeId') = ?))`
      params.push(opts.agentId, opts.agentId, opts.agentId)
    }
    if (opts?.sessionId !== undefined) {
      sql += ' AND session_id = ?'
      params.push(opts.sessionId)
    }
    if (opts?.workProjectViewerId !== undefined) {
      sql += ` AND NOT EXISTS (
        SELECT 1 FROM channel_sessions s
        LEFT JOIN session_work_projects wp ON wp.id = s.work_project_id
        WHERE s.work_project_id IS NOT NULL
          AND (s.id = channel_events.session_id
            OR s.id IN (SELECT a.session_id FROM channel_agents a WHERE a.id = channel_events.agent_id)
            OR s.id IN (SELECT t.session_id FROM tasks t WHERE t.id = channel_events.task_id))
          AND (s.channel_id <> channel_events.channel_id OR s.created_by IS NOT ? OR wp.owner_id IS NOT ?)
      )`
      params.push(opts.workProjectViewerId, opts.workProjectViewerId)
    }
    if (opts?.excludeTypes && opts.excludeTypes.length > 0) {
      sql += ` AND type NOT IN (${opts.excludeTypes.map(() => '?').join(', ')})`
      params.push(...opts.excludeTypes)
    }
    return [sql, params]
  }

  const select = (baseWhere: string, tail: string, baseParams: SQLInputValue[], tailParams: SQLInputValue[], opts?: EventQueryOpts) => {
    const [filterSql, filterParams] = filterClause(opts)
    const sql = `SELECT ${COLS} FROM channel_events WHERE ${baseWhere}${filterSql} ${tail}`
    let stmt = stmtCache.get(sql)
    if (!stmt) {
      stmt = db.prepare(sql)
      stmtCache.set(sql, stmt)
    }
    // 绑定顺序与 SQL 文本一致:WHERE 基础参数 → 过滤参数 → 排序/分页参数
    return stmt.all(...baseParams, ...filterParams, ...tailParams) as unknown as ChannelEventRow[]
  }

  /** hub publish 同步写库(INSERT OR IGNORE:hub 内存 seq 与库重放幂等) */
  function insert(channelId: string, e: StoredAepEvent): void {
    insertStmt.run(channelId, e.seq, e.type, e.at, e.agentId, e.taskId, e.sessionId ?? null, JSON.stringify(e.payload))
  }

  /** 批量写(单事务一次 fsync;hub 400ms 聚合缓冲的刷盘出口) */
  function insertMany(channelId: string, events: StoredAepEvent[]): void {
    if (events.length === 0) return
    db.exec('BEGIN')
    try {
      for (const e of events) {
        insertStmt.run(channelId, e.seq, e.type, e.at, e.agentId, e.taskId, e.sessionId ?? null, JSON.stringify(e.payload))
      }
      db.exec('COMMIT')
    }
    catch (err) {
      try {
        db.exec('ROLLBACK')
      }
      catch { /* 事务已终结 */ }
      throw err
    }
  }

  /** 保留期清理:分批 DELETE(单批 5000 行,防长事务锁库);返回清理行数 */
  function sweepRetention(retentionDays = 7): number {
    const cutoff = new Date(Date.now() - retentionDays * 86_400_000).toISOString()
    let removed = 0
    for (;;) {
      const r = db.prepare(
        'DELETE FROM channel_events WHERE rowid IN (SELECT rowid FROM channel_events WHERE at < ? LIMIT 5000)',
      ).run(cutoff) as { changes: number | bigint }
      const n = Number(r.changes)
      removed += n
      if (n < 5000) break
    }
    return removed
  }

  /** 最近 N 条(倒序取→正序返回,时间线顺序) */
  function listRecent(channelId: string, limit: number, opts?: EventQueryOpts): StoredAepEvent[] {
    return select('channel_id = ?', 'ORDER BY seq DESC LIMIT ?', [channelId], [limit], opts)
      .map(rowToEvent)
      .reverse()
  }

  /** 翻页:seq < beforeSeq 的最近 N 条(正序返回) */
  function listBefore(channelId: string, beforeSeq: number, limit: number, opts?: EventQueryOpts): StoredAepEvent[] {
    return select('channel_id = ? AND seq < ?', 'ORDER BY seq DESC LIMIT ?', [channelId, beforeSeq], [limit], opts)
      .map(rowToEvent)
      .reverse()
  }

  function maxSeq(channelId: string): number {
    return ((db.prepare('SELECT MAX(seq) AS maxSeq FROM channel_events WHERE channel_id = ?')
      .get(channelId) as { maxSeq: number | null } | undefined)?.maxSeq) ?? 0
  }

  function count(channelId: string, opts?: EventQueryOpts): number {
    const [filterSql, filterParams] = filterClause(opts)
    const sql = `SELECT COUNT(*) AS n FROM channel_events WHERE channel_id = ?${filterSql}`
    let stmt = stmtCache.get(sql)
    if (!stmt) {
      stmt = db.prepare(sql)
      stmtCache.set(sql, stmt)
    }
    return ((stmt.get(channelId, ...filterParams) as { n: number } | undefined)?.n) ?? 0
  }

  /**
   * 按类型正查(业务面消费,如 tool-usage 聚合;与 listRecent 的"排除式"互补)。
   * 倒序取最新 limit 条后正序返回;since(ISO)可选窗口下界。
   */
  function listByTypes(channelId: string, types: readonly string[], limit: number, since?: string): StoredAepEvent[] {
    if (types.length === 0 || limit <= 0) return []
    const placeholders = types.map(() => '?').join(', ')
    const sql = since
      ? `SELECT ${COLS} FROM channel_events WHERE channel_id = ? AND type IN (${placeholders}) AND at >= ? ORDER BY seq DESC LIMIT ?`
      : `SELECT ${COLS} FROM channel_events WHERE channel_id = ? AND type IN (${placeholders}) ORDER BY seq DESC LIMIT ?`
    let stmt = stmtCache.get(sql)
    if (!stmt) {
      stmt = db.prepare(sql)
      stmtCache.set(sql, stmt)
    }
    const params: SQLInputValue[] = since ? [channelId, ...types, since, limit] : [channelId, ...types, limit]
    return (stmt.all(...params) as unknown as ChannelEventRow[]).map(rowToEvent).reverse()
  }

  return { insert, insertMany, sweepRetention, listRecent, listBefore, listByTypes, maxSeq, count }
}

function rowToEvent(row: ChannelEventRow): StoredAepEvent {
  let payload: unknown = null
  try {
    payload = JSON.parse(row.payloadJson)
  }
  catch { /* 损坏 payload 容错为 null */ }
  return {
    seq: row.seq,
    type: row.type,
    at: row.at,
    agentId: row.agentId,
    taskId: row.taskId,
    sessionId: (row as { sessionId?: string | null }).sessionId ?? null,
    payload,
  }
}
