/**
 * 合规三表仓储:审批历史(S4)/ 报警事件(S5)/ 审计日志(R1)/ 高危复核(R3)。
 * 全部走 CREATE IF NOT EXISTS 幂等表(见 database.ts v11-v14);写入失败不得击穿主链路
 * (调用方 catch 后仅计数/告警)。
 */
import type { DatabaseSync, SQLInputValue } from 'node:sqlite'

// ===== S4:工具审批历史 =====

export interface ApprovalHistoryRow {
  id: string
  agentId: string
  nodeId: string
  kind: string
  detail: string
  status: string
  comment: string
  decidedBy: string
  decidedName: string
  createdAt: string
  decidedAt: string | null
  /** 结构化审批载荷 JSON(整包方案审批的方案集+预检结果;空串=无载荷,文本降级) */
  payloadJson: string
  /** 多方案裁决序号(批准时选定的包下标;null=非结构化审批单/未携带) */
  choice: number | null
}

const APPROVAL_COLS = `id, agent_id AS agentId, node_id AS nodeId, kind, detail, status,
  comment, decided_by AS decidedBy, decided_name AS decidedName, created_at AS createdAt, decided_at AS decidedAt,
  payload_json AS payloadJson, choice`

export function createApprovalHistoryRepo(db: DatabaseSync) {
  const insertStmt = db.prepare(
    `INSERT OR REPLACE INTO approval_history
       (id, agent_id, node_id, kind, detail, status, comment, decided_by, decided_name, created_at, decided_at, payload_json, choice)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
  const listStmt = db.prepare(
    `SELECT ${APPROVAL_COLS} FROM approval_history ORDER BY created_at DESC LIMIT ?`,
  )

  return {
    upsert(a: {
      id: string
      agentId: string
      nodeId: string
      kind: string
      detail: string
      status: string
      comment: string
      decidedBy?: string
      decidedName?: string
      createdAt: string
      decidedAt?: string | null
      /** 结构化审批载荷(JSON 序列化后落 payload_json 列;缺省空串) */
      payloadJson?: string
      /** 多方案裁决序号(缺省 NULL) */
      choice?: number | null
    }): void {
      insertStmt.run(
        a.id, a.agentId, a.nodeId, a.kind, a.detail, a.status, a.comment,
        a.decidedBy ?? '', a.decidedName ?? '', a.createdAt, a.decidedAt ?? null,
        a.payloadJson ?? '', typeof a.choice === 'number' && Number.isInteger(a.choice) ? a.choice : null,
      )
    },
    /** 审批历史(重启后仍可查;cap 由调用方给,默认沿用内存 HISTORY_CAP 的量级) */
    list(limit = 200): ApprovalHistoryRow[] {
      return listStmt.all(limit as SQLInputValue) as unknown as ApprovalHistoryRow[]
    },
  }
}

// ===== S5:报警事件 =====

export interface AlarmEventRow {
  id: string
  nodeId: string
  nodeName: string
  metric: string
  value: number | null
  rule: string
  threshold: number | null
  ackedBy: string
  ackedAt: string | null
  escalation: number
  notifiedJson: string
  createdAt: string
}

const ALARM_COLS = `id, node_id AS nodeId, node_name AS nodeName, metric, value, rule, threshold,
  acked_by AS ackedBy, acked_at AS ackedAt, escalation, notified_json AS notifiedJson, created_at AS createdAt`

export function createAlarmEventRepo(db: DatabaseSync) {
  const insertStmt = db.prepare(
    `INSERT OR IGNORE INTO alarm_events
       (id, node_id, node_name, metric, value, rule, threshold, escalation, notified_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0, '[]', ?)`,
  )
  const ackStmt = db.prepare(
    `UPDATE alarm_events SET acked_by = ?, acked_at = ? WHERE id = ? AND acked_at IS NULL`,
  )
  const escalateStmt = db.prepare(
    `UPDATE alarm_events SET escalation = escalation + 1 WHERE id = ?`,
  )
  const notifyStmt = db.prepare(
    `UPDATE alarm_events SET notified_json = ? WHERE id = ?`,
  )
  const openStmt = db.prepare(
    `SELECT ${ALARM_COLS} FROM alarm_events WHERE acked_at IS NULL ORDER BY created_at DESC LIMIT ?`,
  )
  const listStmt = db.prepare(
    `SELECT ${ALARM_COLS} FROM alarm_events ORDER BY created_at DESC LIMIT ?`,
  )

  return {
    /** 按 id 取报警关联节点(产线权限判定用);不存在返回 undefined */
    nodeIdById(id: string): string | undefined {
      const r = db.prepare('SELECT node_id FROM alarm_events WHERE id = ?').get(id)
      // node_id 列是 TEXT NOT NULL,写入侧恒为 string(见 database.ts 的 alarm_events 定义);
      // 显式收窄后,调用方拿到的是 string|undefined,而不是 node:sqlite 的 SQLOutputValue 联合
      const v = r?.node_id
      return typeof v === 'string' ? v : undefined
    },

    /** 报警产生(同 node+metric 未确认报警幂等去重,防止高频越限刷表) */
    raise(a: {
      id: string
      nodeId: string
      nodeName: string
      metric: string
      value: number | null
      rule: string
      threshold: number | null
      createdAt: string
    }): boolean {
      const open = db.prepare(
        `SELECT id FROM alarm_events WHERE node_id = ? AND metric = ? AND acked_at IS NULL LIMIT 1`,
      ).get(a.nodeId, a.metric)
      if (open) return false
      insertStmt.run(a.id, a.nodeId, a.nodeName, a.metric, a.value, a.rule, a.threshold, a.createdAt)
      return true
    },
    ack(id: string, byUserId: string, byName: string, at: string): boolean {
      return ackStmt.run(byUserId, at, id).changes > 0
    },
    escalate(id: string): void {
      escalateStmt.run(id)
    },
    recordNotify(id: string, notifiedJson: string): void {
      notifyStmt.run(notifiedJson, id)
    },
    listOpen(limit = 100): AlarmEventRow[] {
      return openStmt.all(limit as SQLInputValue) as unknown as AlarmEventRow[]
    },
    list(limit = 200): AlarmEventRow[] {
      return listStmt.all(limit as SQLInputValue) as unknown as AlarmEventRow[]
    },
  }
}

// ===== R1:审计日志(OpsLog 运维日志:全操作记录 + 手动记录,按产线/产品/Recipe 隔离查询) =====

export interface AuditEntry {
  actor: string
  actorName: string
  /** 事件来源:user 人工 / agent 智能体 / system 系统兜底 */
  actorKind: 'user' | 'agent' | 'system'
  action: string
  targetKind?: string
  targetId?: string
  detail?: Record<string, unknown>
  at?: string
  /** OpsLog 维度:产线/产品/Recipe 隔离 + 分类 + 人读摘要(实时事件只渲染摘要,详情进日志管理) */
  lineId?: string
  productId?: string
  recipeId?: string
  kind?: 'write' | 'manual' | 'alarm' | 'line' | 'recipe' | 'rollback' | 'daq' | 'analysis' | 'system'
  summary?: string
  /** 严重级(2026-10-08 写控 ACK 鉴定):info 缺省 / warn(未证实) / error(写入失败);日志页红黄标 */
  level?: 'info' | 'warn' | 'error'
  /** 显式域标识:line(产线域)| system(全局审计);缺省按 lineId 推导,line 无 lineId 时 fail-closed 降级 system */
  scope?: 'line' | 'system'
}

/**
 * 域标识归一(写入侧单一事实源):显式 scope 优先;缺省按 lineId 推导;
 * scope=line 但无 lineId → fail-closed 降级 system。recordOps 与仓储 append 共用。
 */
export function normalizeAuditScope(lineId: string | null | undefined, requested?: 'line' | 'system'): 'line' | 'system' {
  const anchor = String(lineId ?? '').trim()
  const scope = requested ?? (anchor ? 'line' : 'system')
  return scope === 'line' && !anchor ? 'system' : scope
}

const AUDIT_COLS = `id, actor, actor_name AS actorName, actor_kind AS actorKind, action,
  target_kind AS targetKind, target_id AS targetId, detail_json AS detailJson, at,
  line_id AS lineId, product_id AS productId, recipe_id AS recipeId, kind, summary, level, scope`

export function createAuditRepo(db: DatabaseSync) {
  const insertStmt = db.prepare(
    `INSERT INTO audit_log (actor, actor_name, actor_kind, action, target_kind, target_id, detail_json, at,
       line_id, product_id, recipe_id, kind, summary, level, scope)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
  const stmtCache = new Map<string, ReturnType<DatabaseSync['prepare']>>()

  interface AuditQueryOpts {
    actor?: string
    targetId?: string
    action?: string
    /** 动作前缀(如 recipe. / dcw.write.):跨越 kind 归类取同一族事件 */
    actionPrefix?: string
    /** 显式域过滤:line=产线日志 / system=全局审计;省略=全部 */
    scope?: 'line' | 'system'
    /** @deprecated 兼容旧调用:等价于 scope='line' */
    lineOnly?: boolean
    lineId?: string
    /** 多产线可见集(非 admin 日志查询按授权产线过滤;空数组返回空结果) */
    lineIds?: string[]
    productId?: string
    recipeId?: string
    actorKind?: string
    kind?: string
    level?: string
    q?: string
    from?: string
    to?: string
    limit?: number
    /** R34-08 游标:取严格早于 (beforeTs, beforeId) 的行;同秒以 id 兜底防丢行 */
    beforeTs?: string
    beforeId?: string
  }

  function buildWhere(opts: AuditQueryOpts): { where: string[], args: SQLInputValue[] } {
    const where: string[] = []
    const args: SQLInputValue[] = []
    if (opts.scope) {
      where.push('scope = ?')
      args.push(opts.scope)
    }
    else if (opts.lineOnly) {
      where.push('scope = \'line\'')
    }
    if (opts.actor) {
      where.push('actor = ?')
      args.push(opts.actor)
    }
    if (opts.targetId) {
      where.push('target_id = ?')
      args.push(opts.targetId)
    }
    if (opts.action) {
      where.push('action = ?')
      args.push(opts.action)
    }
    if (opts.actionPrefix) {
      where.push('action LIKE ? ESCAPE \'\\\'')
      args.push(`${opts.actionPrefix.replace(/[\\%_]/g, m => `\\${m}`)}%`)
    }
    if (opts.lineId) {
      where.push('line_id = ?')
      args.push(opts.lineId)
    }
    if (opts.lineIds) {
      if (opts.lineIds.length === 0) return { where, args }
      where.push(`line_id IN (${opts.lineIds.map(() => '?').join(',')})`)
      args.push(...opts.lineIds)
    }
    if (opts.productId) {
      where.push('product_id = ?')
      args.push(opts.productId)
    }
    if (opts.recipeId) {
      where.push('recipe_id = ?')
      args.push(opts.recipeId)
    }
    if (opts.actorKind) {
      where.push('actor_kind = ?')
      args.push(opts.actorKind)
    }
    if (opts.kind) {
      where.push('kind = ?')
      args.push(opts.kind)
    }
    if (opts.level) {
      where.push('level = ?')
      args.push(opts.level)
    }
    if (opts.q) {
      where.push('(summary LIKE ? OR action LIKE ? OR actor_name LIKE ? OR detail_json LIKE ?)')
      const like = `%${opts.q}%`
      args.push(like, like, like, like)
    }
    if (opts.from) {
      // 用 julianday 比较绝对时刻:at 是带偏移的本地 ISO,跨时区历史行不能按字符串比大小
      where.push('julianday(at) >= julianday(?)')
      args.push(opts.from)
    }
    if (opts.to) {
      where.push('julianday(at) <= julianday(?)')
      args.push(opts.to)
    }
    if (opts.beforeTs) {
      if (opts.beforeId) {
        where.push('(julianday(at) < julianday(?) OR (julianday(at) = julianday(?) AND id < ?))')
        args.push(opts.beforeTs, opts.beforeTs, opts.beforeId)
      }
      else {
        where.push('julianday(at) < julianday(?)')
        args.push(opts.beforeTs)
      }
    }
    return { where, args }
  }

  return {
    append(e: AuditEntry): void {
      const lineId = String(e.lineId ?? '').trim()
      // 不变量:line 域必须有产线锚点;缺锚点降级 system,避免无归属行混入产线日志
      const scope = normalizeAuditScope(lineId, e.scope)
      insertStmt.run(
        e.actor, e.actorName ?? '', e.actorKind ?? 'user', e.action,
        e.targetKind ?? '', e.targetId ?? '', JSON.stringify(e.detail ?? {}),
        e.at ?? new Date().toISOString(),
        lineId, e.productId ?? '', e.recipeId ?? '', e.kind ?? '', e.summary ?? '', e.level ?? 'info', scope,
      )
    },
    query(opts: AuditQueryOpts): Array<Record<string, unknown>> {
      if (opts.lineIds?.length === 0) return []
      const { where, args } = buildWhere(opts)
      const key = `${where.join('|')}#${opts.lineIds?.length ?? 0}`
      let stmt = stmtCache.get(key)
      if (!stmt) {
        const sql = `SELECT ${AUDIT_COLS}
          FROM audit_log ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY julianday(at) DESC, id DESC LIMIT ?`
        stmt = db.prepare(sql)
        stmtCache.set(key, stmt)
      }
      // limit 在仓储层再收一次口:调用方漏校验时也不产生负数/超大结果集
      const limit = Math.max(1, Math.min(1000, Number(opts.limit) || 200))
      return stmt.all(...args, limit as SQLInputValue) as Array<Record<string, unknown>>
    },

    /** R34-08:同口径命中总数(与 query 共用过滤条件;游标分页 total 字段来源) */
    count(opts: Omit<AuditQueryOpts, 'limit'>): number {
      const { where, args } = buildWhere(opts)
      const sql = `SELECT COUNT(*) AS n FROM audit_log ${where.length ? `WHERE ${where.join(' AND ')}` : ''}`
      const row = db.prepare(sql).get(...args) as { n: number } | undefined
      return Number(row?.n ?? 0)
    },
  }
}

// ===== R3:高危管理操作复核 =====

export interface ApprovalRequestRow {
  id: string
  action: string
  targetId: string
  payloadJson: string
  summary: string
  requestedBy: string
  requestedName: string
  requestedAt: string
  status: string
  decidedBy: string
  decidedName: string
  decidedAt: string | null
  comment: string
}

const REQUEST_COLS = `id, action, target_id AS targetId, payload_json AS payloadJson, summary,
  requested_by AS requestedBy, requested_name AS requestedName, requested_at AS requestedAt,
  status, decided_by AS decidedBy, decided_name AS decidedName, decided_at AS decidedAt, comment`

export function createApprovalRequestRepo(db: DatabaseSync) {
  const insertStmt = db.prepare(
    `INSERT INTO approval_requests
       (id, action, target_id, payload_json, summary, requested_by, requested_name, requested_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  )
  const decideStmt = db.prepare(
    `UPDATE approval_requests SET status = ?, decided_by = ?, decided_name = ?, decided_at = ?, comment = ?
     WHERE id = ? AND status = 'pending'`,
  )
  const getStmt = db.prepare(`SELECT ${REQUEST_COLS} FROM approval_requests WHERE id = ?`)
  const consumeStmt = db.prepare(
    `UPDATE approval_requests SET status = 'consumed' WHERE id = ? AND status = 'approved'`,
  )
  const pendingStmt = db.prepare(
    `SELECT ${REQUEST_COLS} FROM approval_requests WHERE status = 'pending' ORDER BY requested_at DESC`,
  )
  const listStmt = db.prepare(
    `SELECT ${REQUEST_COLS} FROM approval_requests ORDER BY requested_at DESC LIMIT ?`,
  )

  return {
    request(a: { id: string, action: string, targetId: string, payload: unknown, summary: string, byUserId: string, byName: string, at: string }): void {
      insertStmt.run(a.id, a.action, a.targetId, JSON.stringify(a.payload ?? {}), a.summary, a.byUserId, a.byName, a.at)
    },
    decide(id: string, approved: boolean, byUserId: string, byName: string, comment: string, at: string): ApprovalRequestRow | null {
      const res = decideStmt.run(approved ? 'approved' : 'denied', byUserId, byName, at, comment, id)
      if (res.changes === 0) return null
      return getStmt.get(id) as unknown as ApprovalRequestRow
    },
    get(id: string): ApprovalRequestRow | null {
      return (getStmt.get(id) ?? null) as ApprovalRequestRow | null
    },
    /** 批准记录消费(执行侧放行时一次性核销;幂等:重复消费返回 false) */
    consume(id: string): boolean {
      return consumeStmt.run(id).changes > 0
    },
    listPending(): ApprovalRequestRow[] {
      return pendingStmt.all() as unknown as ApprovalRequestRow[]
    },
    list(limit = 200): ApprovalRequestRow[] {
      return listStmt.all(limit as SQLInputValue) as unknown as ApprovalRequestRow[]
    },
  }
}
