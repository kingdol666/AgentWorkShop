/**
 * R42 人类超限例外审批 + 模式审计持久化（workshop.sqlite，CREATE TABLE IF NOT EXISTS）。
 * 例外 token 随机 32B 只存 SHA256；仅人类手动流程可创建/裁决；approved→consumed 为单次原子消费，
 * 且绑定 recipeId/version/params hash/actor/expiry。无任何 agent/auto 内部 settle 入口。
 */
import { DatabaseSync } from 'node:sqlite'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { ensureDataDir } from '@/shared/config/home.mjs'

let db: DatabaseSync | null = null
export function getGovernanceDb(): DatabaseSync {
  if (!db) {
    const path = join(ensureDataDir(), 'workshop.sqlite')
    db = new DatabaseSync(path)
    db.exec('PRAGMA busy_timeout=4000')
    db.exec('PRAGMA journal_mode=WAL')
    ensureGovernanceSchema(db)
  }
  return db
}
export function __setGovernanceDbForTests(d: DatabaseSync): void {
  db = d
  ensureGovernanceSchema(d)
}

export function ensureGovernanceSchema(d: DatabaseSync): void {
  d.exec(`CREATE TABLE IF NOT EXISTS recipe_exception_requests (
    id TEXT PRIMARY KEY,
    recipe_id TEXT NOT NULL,
    recipe_version INTEGER NOT NULL DEFAULT 0,
    line_id TEXT NOT NULL,
    params_json TEXT NOT NULL,
    params_hash TEXT NOT NULL,
    limits_json TEXT NOT NULL DEFAULT '{}',
    reason TEXT NOT NULL,
    risk TEXT NOT NULL,
    requested_by TEXT NOT NULL,
    requested_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    decided_by TEXT,
    decided_at TEXT,
    token_hash TEXT NOT NULL,
    consumed_at TEXT,
    audit_json TEXT NOT NULL DEFAULT '{}'
  )`)
  d.exec(`CREATE TABLE IF NOT EXISTS mode_audit (
    id TEXT PRIMARY KEY,
    scope TEXT NOT NULL,
    scope_id TEXT NOT NULL,
    from_mode TEXT,
    to_mode TEXT,
    actor TEXT NOT NULL,
    confirm INTEGER NOT NULL DEFAULT 0,
    effective_before TEXT,
    effective_after TEXT,
    prompt_version TEXT,
    at TEXT NOT NULL,
    detail_json TEXT NOT NULL DEFAULT '{}'
  )`)
  d.exec('CREATE INDEX IF NOT EXISTS idx_exception_recipe ON recipe_exception_requests(recipe_id, status)')
  d.exec('CREATE INDEX IF NOT EXISTS idx_mode_audit_scope ON mode_audit(scope, scope_id, at)')
}

export interface ExceptionParam { nodeId: string, value: number }
export interface ExceptionRow {
  id: string
  recipeId: string
  recipeVersion: number
  lineId: string
  params: ExceptionParam[]
  paramsHash: string
  limits: Record<string, unknown>
  reason: string
  risk: string
  requestedBy: string
  requestedAt: string
  expiresAt: string
  status: 'pending' | 'approved' | 'denied' | 'expired' | 'consumed'
  decidedBy: string | null
  decidedAt: string | null
  consumedAt: string | null
  audit: Record<string, unknown>
  tokenHash: string
}

export function hashParams(params: ExceptionParam[]): string {
  const norm = [...params].map(p => ({ nodeId: String(p.nodeId), value: Number(p.value) })).sort((a, b) => a.nodeId.localeCompare(b.nodeId))
  return createHash('sha256').update(JSON.stringify(norm)).digest('hex')
}
function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

function rowToException(r: Record<string, unknown>): ExceptionRow {
  return {
    id: String(r.id), recipeId: String(r.recipe_id), recipeVersion: Number(r.recipe_version ?? 0), lineId: String(r.line_id),
    params: JSON.parse(String(r.params_json ?? '[]')) as ExceptionParam[], paramsHash: String(r.params_hash),
    limits: JSON.parse(String(r.limits_json ?? '{}')) as Record<string, unknown>, reason: String(r.reason), risk: String(r.risk),
    requestedBy: String(r.requested_by), requestedAt: String(r.requested_at), expiresAt: String(r.expires_at),
    status: String(r.status) as ExceptionRow['status'], decidedBy: r.decided_by == null ? null : String(r.decided_by),
    decidedAt: r.decided_at == null ? null : String(r.decided_at), consumedAt: r.consumed_at == null ? null : String(r.consumed_at),
    audit: JSON.parse(String(r.audit_json ?? '{}')) as Record<string, unknown>, tokenHash: String(r.token_hash),
  }
}

export function createExceptionRequest(input: {
  recipeId: string
  recipeVersion: number
  lineId: string
  params: ExceptionParam[]
  limits: Record<string, unknown>
  reason: string
  risk: string
  requestedBy: string
  ttlMs?: number
}): { request: ExceptionRow, token: string } {
  if (!input.reason.trim()) throw new Error('例外申请必须填写原因')
  if (!input.risk.trim()) throw new Error('例外申请必须填写风险评估')
  const ttl = Math.max(1000, Math.min(15 * 60_000, Number(input.ttlMs ?? 15 * 60_000)))
  const id = `ex-${randomUUID().slice(0, 12)}`
  const token = randomBytes(32).toString('hex')
  const now = new Date()
  const expiresAt = new Date(now.getTime() + ttl).toISOString()
  const paramsHash = hashParams(input.params)
  getGovernanceDb().prepare(`INSERT INTO recipe_exception_requests
    (id, recipe_id, recipe_version, line_id, params_json, params_hash, limits_json, reason, risk, requested_by, requested_at, expires_at, status, token_hash, audit_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`).run(
    id, input.recipeId, input.recipeVersion, input.lineId, JSON.stringify(input.params), paramsHash,
    JSON.stringify(input.limits), input.reason.trim(), input.risk.trim(), input.requestedBy,
    now.toISOString(), expiresAt, hashToken(token), JSON.stringify({ createdBy: input.requestedBy }),
  )
  return { request: getExceptionRequest(id)!, token }
}

export function getExceptionRequest(id: string): ExceptionRow | null {
  const r = getGovernanceDb().prepare('SELECT * FROM recipe_exception_requests WHERE id = ?').get(id) as Record<string, unknown> | undefined
  return r ? rowToException(r) : null
}

export function listExceptionRequests(filter?: { recipeId?: string, status?: string }): ExceptionRow[] {
  const rows = filter?.recipeId
    ? getGovernanceDb().prepare('SELECT * FROM recipe_exception_requests WHERE recipe_id = ? ORDER BY requested_at DESC LIMIT 200').all(filter.recipeId)
    : getGovernanceDb().prepare('SELECT * FROM recipe_exception_requests ORDER BY requested_at DESC LIMIT 200').all()
  return (rows as Record<string, unknown>[]).map(rowToException).filter(r => !filter?.status || r.status === filter.status)
}

/** 人类操作员裁决（调用方已做 human + operate 校验）。过期自动置 expired（非批准）。 */
export function decideExceptionRequest(id: string, decide: { approved: boolean, decidedBy: string, comment?: string }): { ok: true, request: ExceptionRow } | { ok: false, code: string, message: string } {
  const d = getGovernanceDb()
  const cur = getExceptionRequest(id)
  if (!cur) return { ok: false, code: 'NOT_FOUND', message: `例外申请不存在: ${id}` }
  if (cur.status !== 'pending') return { ok: false, code: 'EXCEPTION_INVALID', message: `例外申请状态为 ${cur.status}，不可重复裁决` }
  const now = new Date()
  if (Date.parse(cur.expiresAt) <= now.getTime()) {
    d.prepare('UPDATE recipe_exception_requests SET status=\'expired\', decided_by=?, decided_at=?, audit_json=? WHERE id=? AND status=\'pending\'')
      .run(decide.decidedBy, now.toISOString(), JSON.stringify({ ...cur.audit, expiredBeforeDecision: true }), id)
    return { ok: false, code: 'EXCEPTION_INVALID', message: '例外申请已过期，默认拒绝' }
  }
  const status = decide.approved ? 'approved' : 'denied'
  const info = d.prepare('UPDATE recipe_exception_requests SET status=?, decided_by=?, decided_at=?, audit_json=? WHERE id=? AND status=\'pending\'')
    .run(status, decide.decidedBy, now.toISOString(), JSON.stringify({ ...cur.audit, decision: status, comment: decide.comment ?? '' }), id)
  if (Number(info.changes) !== 1) return { ok: false, code: 'EXCEPTION_INVALID', message: '裁决竞争失败（状态已变化）' }
  return { ok: true, request: getExceptionRequest(id)! }
}

/** 批次执行前只读校验（不消费）：绑定域/actor/hash/时效/状态；通过后由每参数 guard 原子消费。 */
export function validateExceptionBatch(args: {
  exceptionId: string
  actor: string
  recipeId: string
  recipeVersion: number
  params: ExceptionParam[]
  nodes: ExceptionParam[]
}): { ok: true, row: ExceptionRow } | { ok: false, message: string } {
  const row = getExceptionRequest(args.exceptionId)
  if (!row) return { ok: false, message: `例外申请不存在: ${args.exceptionId}` }
  if (row.status !== 'approved') return { ok: false, message: `例外状态为 ${row.status}，仅 approved 可执行` }
  if (row.recipeId !== args.recipeId) return { ok: false, message: '例外绑定配方不匹配（跨 recipe 拒绝）' }
  if (row.recipeVersion !== args.recipeVersion) return { ok: false, message: `例外绑定配方版本不匹配（审批 v${row.recipeVersion}，执行 v${args.recipeVersion}）` }
  if (row.requestedBy !== args.actor) return { ok: false, message: '例外仅限申请人本人执行（actor 不匹配）' }
  if (Date.parse(row.expiresAt) <= Date.now()) return { ok: false, message: '例外已过期' }
  if (hashParams(args.params) !== row.paramsHash) return { ok: false, message: '参数哈希漂移：执行参数/值与例外申请不一致' }
  if (hashParams(args.nodes) !== row.paramsHash) return { ok: false, message: '实际下发参数与例外申请清单不一致' }
  return { ok: true, row }
}

const activeBatch = new Map<string, { paramsHash: string, actor: string, until: number }>()

/** 统一写守卫消费：仅 approved 且人类 actor/绑定/hash/时效全部一致才放行；单次原子消费。 */
export function consumeApprovedException(args: {
  exceptionId: string
  recipeId?: string
  recipeVersion?: number
  actor?: string
  params: ExceptionParam[]
  target?: ExceptionParam
  validateOnly?: boolean
}): { ok: true } | { ok: false, message: string } {
  const row = getExceptionRequest(args.exceptionId)
  if (!row) return { ok: false, message: `例外申请不存在: ${args.exceptionId}` }
  const now = Date.now()
  if (args.recipeId && row.recipeId !== args.recipeId) return { ok: false, message: '例外绑定配方不匹配（跨 recipe 拒绝）' }
  if (args.recipeVersion != null && row.recipeVersion !== args.recipeVersion) return { ok: false, message: `例外绑定配方版本不匹配（审批 v${row.recipeVersion}，执行 v${args.recipeVersion}）` }
  if (!args.actor || row.requestedBy !== args.actor) return { ok: false, message: '例外仅限申请人本人在人类手动路径执行（actor 不匹配）' }
  if (Date.parse(row.expiresAt) <= now) {
    getGovernanceDb().prepare('UPDATE recipe_exception_requests SET status=\'expired\' WHERE id=? AND status IN (\'pending\',\'approved\')').run(row.id)
    return { ok: false, message: '例外已过期' }
  }
  const wantHash = hashParams(args.params)
  if (wantHash !== row.paramsHash) return { ok: false, message: '参数哈希漂移：执行参数/值与原例外申请不一致' }
  if (args.target) {
    const hit = row.params.find(p => p.nodeId === args.target!.nodeId && Math.abs(Number(p.value) - Number(args.target!.value)) < 1e-9)
    if (!hit) return { ok: false, message: `目标参数 ${args.target.nodeId}=${args.target.value} 不在例外批准清单内` }
  }
  if (row.status === 'consumed') {
    const a = activeBatch.get(row.id)
    if (a && a.paramsHash === wantHash && a.actor === args.actor && now < a.until) return { ok: true }
    return { ok: false, message: '例外 token 已消费（禁止重放）' }
  }
  if (row.status !== 'approved') return { ok: false, message: `例外状态为 ${row.status}，未批准不可执行` }
  if (args.validateOnly) return { ok: true }
  const d = getGovernanceDb()
  const info = d.prepare('UPDATE recipe_exception_requests SET status=\'consumed\', consumed_at=? WHERE id=? AND status=\'approved\' AND expires_at > ?')
    .run(new Date(now).toISOString(), row.id, new Date(now).toISOString())
  if (Number(info.changes) !== 1) return { ok: false, message: '例外单次消费失败（并发/状态变化/过期）' }
  activeBatch.set(row.id, { paramsHash: wantHash, actor: args.actor, until: now + 60_000 })
  return { ok: true }
}

/** 模式审计（每回合/每次切换）。 */
export function recordModeAudit(entry: {
  scope: 'channel' | 'line' | 'binding' | 'session_binding' | 'turn'
  scopeId: string
  fromMode?: string | null
  toMode?: string | null
  actor: string
  confirm?: boolean
  effectiveBefore?: string | null
  effectiveAfter?: string | null
  promptVersion?: string | null
  detail?: Record<string, unknown>
}): void {
  try {
    getGovernanceDb().prepare(`INSERT INTO mode_audit
      (id, scope, scope_id, from_mode, to_mode, actor, confirm, effective_before, effective_after, prompt_version, at, detail_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      `ma-${randomUUID().slice(0, 12)}`, entry.scope, entry.scopeId, entry.fromMode ?? null, entry.toMode ?? null,
      entry.actor, entry.confirm ? 1 : 0, entry.effectiveBefore ?? null, entry.effectiveAfter ?? null,
      entry.promptVersion ?? null, new Date().toISOString(), JSON.stringify(entry.detail ?? {}),
    )
  }
  catch { /* 审计失败不改变主流程（另有 ops 日志） */ }
}

export function listModeAudit(filter?: { scope?: string, scopeId?: string }): Array<Record<string, unknown>> {
  const rows = filter?.scopeId
    ? getGovernanceDb().prepare('SELECT * FROM mode_audit WHERE scope_id = ? ORDER BY at DESC LIMIT 200').all(filter.scopeId)
    : getGovernanceDb().prepare('SELECT * FROM mode_audit ORDER BY at DESC LIMIT 200').all()
  return (rows as Record<string, unknown>[]).filter(r => !filter?.scope || r.scope === filter.scope)
}
