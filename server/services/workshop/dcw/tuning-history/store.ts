/**
 * 调控历史事件存储与读侧投影/查询。
 *
 * 关键约束：
 * - 事件追加不可变，event_key(sourceId) 幂等；投影损坏/丢失可从事件重建。
 * - 查询全部 SQL 参数绑定；授权作用域由服务端 principal 解析后传入。
 * - 所有读取 fail-closed：作用域不完整返回空，不把“未指定过滤”解释成全库。
 */
import { createHash, createHmac, randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { AppError, ErrorCodes } from '../../../../utils/errors'
import {
  buildInitialRecord,
  diffParams,
  environmentFromLine,
  foldTuningEvents,
  normalizeParamSnapshots,
  normalizeWindowSnapshots,
  toSummary,
} from './assemble'
import type {
  BeginTuningActionInput,
  TuningAssessment,
  TuningChange,
  TuningDispatch,
  TuningEventInput,
  TuningEventRow,
  TuningHistoryPage,
  TuningHistoryRef,
  TuningJudgment,
  TuningKind,
  TuningOutcome,
  TuningQueryInput,
  TuningRecordV1,
  TuningRefs,
} from './types'

export interface TuningReadScope {
  /** admin/已证明全局权限；否则必须给出 lineIds + productIds 白名单 */
  unrestricted?: boolean
  channelId?: string | null
  lineIds?: string[]
  productIds?: string[]
  environments?: string[]
  recipeIds?: string[]
  /** 受限节点白名单：记录涉及的任一节点不可读时不返回整条（V1） */
  nodeIds?: string[]
  /** 人类按产线权限读取时允许无频道归属的历史 */
  allowEmptyChannel?: boolean
}

export interface TuningActionHandle {
  actionId: string
  record: TuningRecordV1
}

export interface AppendResult {
  inserted: boolean
  duplicate: boolean
  conflict: boolean
  eventSeq: number | null
}

export function tuningHistoryDisabled(): boolean {
  return process.env.AW_TUNING_HISTORY_DISABLED === '1'
}

/** REST 维护开关：显式 503，绝不把禁用状态伪装成空历史。 */
export function assertTuningHistoryEnabled(): void {
  if (tuningHistoryDisabled()) {
    throw new AppError(503, 'TUNING_HISTORY_DISABLED', '调控历史维护中（AW_TUNING_HISTORY_DISABLED=1），当前不可查询或追加；既有控制链路不受影响')
  }
}

function nowIso(): string {
  return new Date().toISOString()
}

function eventKeyOf(input: TuningEventInput): string {
  return `${input.actionId}:${input.type}:${input.sourceId}`
}

function payloadHash(payload: unknown): string {
  return createHash('sha256').update(JSON.stringify(payload ?? {})).digest('hex')
}

function withTransaction<T>(db: DatabaseSync, fn: () => T): T {
  db.prepare('BEGIN IMMEDIATE').run()
  try {
    const result = fn()
    db.prepare('COMMIT').run()
    return result
  }
  catch (err) {
    try {
      db.prepare('ROLLBACK').run()
    }
    catch { /* ignore rollback failure */ }
    throw err
  }
}

function ensureAnchorRecord(record: TuningRecordV1): TuningRecordV1 {
  record.refs ??= {
    runIds: [], approvalIds: [], optRecordIds: [], interventionIds: [], claimIds: [],
    memoryIds: [], reportIds: [], nodeIds: [], proposalId: null, improvementProposalId: null,
  }
  for (const key of ['runIds', 'approvalIds', 'optRecordIds', 'interventionIds', 'claimIds', 'memoryIds', 'reportIds', 'nodeIds'] as const) {
    if (!Array.isArray(record.refs[key])) (record.refs as unknown as Record<string, unknown>)[key] = []
  }
  return record
}

function upsertProjection(db: DatabaseSync, record: TuningRecordV1, intentSeq: number): void {
  ensureAnchorRecord(record)
  db.prepare(
    `INSERT INTO tuning_records
      (id, intent_seq, kind, status, outcome, completeness, line_id, product_id, recipe_id, environment,
       channel_id, session_id, task_id, condition_key, node_id,
       base_recipe_version, dispatch_recipe_version, result_recipe_version,
       created_at, updated_at, closed_at, record_json)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET
       kind=excluded.kind, status=excluded.status, outcome=excluded.outcome, completeness=excluded.completeness,
       line_id=excluded.line_id, product_id=excluded.product_id, recipe_id=excluded.recipe_id,
       environment=excluded.environment, channel_id=excluded.channel_id, session_id=excluded.session_id,
       task_id=excluded.task_id, condition_key=excluded.condition_key, node_id=excluded.node_id,
       base_recipe_version=excluded.base_recipe_version, dispatch_recipe_version=excluded.dispatch_recipe_version,
       result_recipe_version=excluded.result_recipe_version, updated_at=excluded.updated_at,
       closed_at=excluded.closed_at, record_json=excluded.record_json`,
  ).run(
    record.id, intentSeq, record.kind, record.status, record.outcome, record.completeness,
    record.lineId ?? '', record.productId ?? '', record.recipeId ?? '', record.environment ?? 'unknown',
    record.channelId ?? '', record.sessionId ?? '', record.taskId ?? '', record.conditionKey, record.refs.nodeIds[0] ?? '',
    record.baseRecipeVersion, record.dispatchRecipeVersion, record.resultRecipeVersion,
    record.createdAt, record.updatedAt, record.closedAt ?? null, JSON.stringify(record),
  )
  db.prepare('DELETE FROM tuning_record_refs WHERE record_id = ?').run(record.id)
  const refs: Array<[string, string]> = []
  const add = (kind: string, values: Array<string | null | undefined> | undefined) => {
    for (const v of values ?? []) if (v) refs.push([kind, String(v)])
  }
  add('run', record.refs.runIds)
  add('approval', record.refs.approvalIds)
  add('opt', record.refs.optRecordIds)
  add('intervention', record.refs.interventionIds)
  add('claim', record.refs.claimIds)
  add('memory', record.refs.memoryIds)
  add('report', record.refs.reportIds)
  add('node', record.refs.nodeIds)
  add('node', record.changes.map(c => c.nodeId))
  add('node', record.dispatch?.perNode.map(a => a.nodeId) ?? [])
  if (record.refs.proposalId) refs.push(['proposal', record.refs.proposalId])
  if (record.refs.improvementProposalId) refs.push(['improvement_proposal', record.refs.improvementProposalId])
  const seen = new Set<string>()
  const insert = db.prepare('INSERT OR IGNORE INTO tuning_record_refs(record_id, ref_kind, ref_id) VALUES (?,?,?)')
  for (const [kind, id] of refs) {
    const key = `${kind}:${id}`
    if (seen.has(key)) continue
    seen.add(key)
    insert.run(record.id, kind, id)
  }
}

function readEventsForAction(db: DatabaseSync, actionId: string): TuningEventRow[] {
  return db.prepare('SELECT * FROM tuning_events WHERE action_id = ? ORDER BY event_seq ASC').all(actionId) as unknown as TuningEventRow[]
}

export function rebuildProjectionForAction(db: DatabaseSync, actionId: string): TuningRecordV1 | null {
  const events = readEventsForAction(db, actionId)
  if (events.length === 0) return null
  const record = foldTuningEvents(events)
  if (!record) return null
  const intentSeq = Number(events[0]!.event_seq)
  upsertProjection(db, record, intentSeq)
  return record
}

export function appendTuningEvent(db: DatabaseSync, input: TuningEventInput): AppendResult {
  if (tuningHistoryDisabled()) return { inserted: false, duplicate: false, conflict: false, eventSeq: null }
  const key = eventKeyOf(input)
  const duplicateResult = (existing: { event_seq: number, payload_json: string }): AppendResult => {
    let conflict: boolean
    try {
      conflict = payloadHash(JSON.parse(existing.payload_json)) !== payloadHash(input.payload)
    }
    catch {
      conflict = true
    }
    if (conflict) console.warn(`[tuning-history] event key conflict (kept first): ${key}`)
    // 投影损坏/丢失是可由事件账修复的派生状态；重复事件也顺手补投影。
    try {
      const exists = db.prepare('SELECT 1 AS hit FROM tuning_records WHERE id = ?').get(input.actionId)
      if (!exists) rebuildProjectionForAction(db, input.actionId)
    }
    catch { /* projection repair must not mask duplicate result */ }
    return { inserted: false, duplicate: true, conflict, eventSeq: Number(existing.event_seq) }
  }
  const existingBefore = db.prepare('SELECT event_seq, payload_json FROM tuning_events WHERE event_key = ?').get(key) as { event_seq: number, payload_json: string } | undefined
  if (existingBefore) return duplicateResult(existingBefore)
  const occurredAt = input.occurredAt ?? nowIso()
  const writtenAt = nowIso()
  try {
    return withTransaction(db, () => {
      const res = db.prepare(
        `INSERT INTO tuning_events(event_key, action_id, source_id, type, occurred_at, written_at, payload_json)
         VALUES (?,?,?,?,?,?,?)
         ON CONFLICT(event_key) DO NOTHING`,
      ).run(key, input.actionId, input.sourceId, input.type, occurredAt, writtenAt, JSON.stringify(input.payload ?? {}))
      if (Number(res.changes) === 0) {
        const raced = db.prepare('SELECT event_seq, payload_json FROM tuning_events WHERE event_key = ?').get(key) as { event_seq: number, payload_json: string } | undefined
        if (!raced) throw new Error('tuning event unique conflict without row')
        return duplicateResult(raced)
      }
      const seq = Number(res.lastInsertRowid)
      rebuildProjectionForAction(db, input.actionId)
      return { inserted: true, duplicate: false, conflict: false, eventSeq: seq }
    })
  }
  catch (err) {
    console.error('[tuning-history] append event failed:', err instanceof Error ? err.message : err)
    throw err
  }
}

/** 记录意图；在首次定义变更/设备动作前调用。动作号由服务端生成，重试可传 actionId 复用。 */
export function beginTuningAction(db: DatabaseSync, input: BeginTuningActionInput): TuningActionHandle | null {
  if (tuningHistoryDisabled()) return null
  const record = buildInitialRecord(input)
  const result = appendTuningEvent(db, {
    actionId: record.id,
    type: 'intent',
    sourceId: 'intent',
    occurredAt: record.createdAt,
    payload: { record, sourceEventKey: record.sourceEventKey },
  })
  if (!result.inserted && result.duplicate) {
    const existing = getRecordById(db, record.id)
    if (existing) return { actionId: record.id, record: existing }
  }
  return { actionId: record.id, record }
}

export function appendAttemptStarted(db: DatabaseSync, actionId: string, attempt: {
  attemptId: string
  nodeId: string | null
  requestedValue: number
  baselineValue?: number | null
  at?: string
}): AppendResult {
  return appendTuningEvent(db, {
    actionId,
    type: 'attempt.started',
    sourceId: attempt.attemptId,
    occurredAt: attempt.at ?? nowIso(),
    payload: { attempt },
  })
}

export function appendDispatch(
  db: DatabaseSync,
  actionId: string,
  input: {
    runId?: string | null
    runIds?: string[]
    approvalIds?: string[]
    dispatch: TuningDispatch | null
    definitionStatus?: TuningRecordV1['definitionStatus']
    resultRecipeVersion?: number | null
    lineRunId?: string | null
    changes?: TuningChange[]
    hypothesis?: string
    rationale?: string
    expected?: TuningRecordV1['expected']
    historyRefs?: TuningHistoryRef[]
    sourceId?: string
  },
): AppendResult {
  const sourceId = input.sourceId ?? input.runId ?? 'dispatch'
  return appendTuningEvent(db, {
    actionId,
    type: 'dispatch',
    sourceId,
    payload: {
      runId: input.runId ?? null,
      runIds: input.runIds ?? (input.runId ? [input.runId] : []),
      approvalIds: input.approvalIds ?? [],
      dispatch: input.dispatch,
      definitionStatus: input.definitionStatus,
      resultRecipeVersion: input.resultRecipeVersion,
      lineRunId: input.lineRunId,
      changes: input.changes,
      hypothesis: input.hypothesis,
      rationale: input.rationale,
      expected: input.expected,
      historyRefs: input.historyRefs,
    },
  })
}

export function appendDefinition(
  db: DatabaseSync,
  actionId: string,
  input: {
    definitionStatus: TuningRecordV1['definitionStatus']
    resultRecipeVersion: number | null
    changes?: TuningChange[]
    hypothesis?: string
    rationale?: string
    expected?: TuningRecordV1['expected']
    historyRefs?: TuningHistoryRef[]
    conditionSnapshot?: TuningRecordV1['conditionSnapshot']
    conditionKey?: string | null
    conditionLabel?: string
    baseRecipeVersion?: number | null
    sourceId?: string
  },
): AppendResult {
  return appendTuningEvent(db, {
    actionId,
    type: 'definition',
    sourceId: input.sourceId ?? `definition:v${input.resultRecipeVersion ?? 'noop'}`,
    payload: {
      definitionStatus: input.definitionStatus,
      resultRecipeVersion: input.resultRecipeVersion,
      changes: input.changes,
      hypothesis: input.hypothesis,
      rationale: input.rationale,
      expected: input.expected,
      historyRefs: input.historyRefs,
      conditionSnapshot: input.conditionSnapshot,
      conditionKey: input.conditionKey,
      conditionLabel: input.conditionLabel,
      baseRecipeVersion: input.baseRecipeVersion,
    },
  })
}

export function findRecordIdsByRef(db: DatabaseSync, kind: string, refId: string): string[] {
  if (!refId) return []
  try {
    const rows = db.prepare('SELECT record_id FROM tuning_record_refs WHERE ref_kind = ? AND ref_id = ?').all(kind, refId) as Array<{ record_id: string }>
    return rows.map(r => r.record_id)
  }
  catch {
    return []
  }
}

export function appendJudgmentToRecords(
  db: DatabaseSync,
  match: { optRecordId?: string, runId?: string, interventionId?: string },
  judgment: TuningJudgment,
): number {
  if (tuningHistoryDisabled()) return 0
  const ids = new Set<string>()
  if (match.optRecordId) for (const id of findRecordIdsByRef(db, 'opt', match.optRecordId)) ids.add(id)
  if (match.runId) for (const id of findRecordIdsByRef(db, 'run', match.runId)) ids.add(id)
  if (match.interventionId) for (const id of findRecordIdsByRef(db, 'intervention', match.interventionId)) ids.add(id)
  let inserted = 0
  for (const actionId of ids) {
    const r = appendTuningEvent(db, {
      actionId,
      type: 'judgment',
      sourceId: judgment.id,
      occurredAt: judgment.at,
      payload: { judgment },
    })
    if (r.inserted) inserted++
  }
  return inserted
}

export function appendAssessmentToRecords(
  db: DatabaseSync,
  match: { interventionId?: string, optRecordId?: string },
  assessment: TuningAssessment,
): number {
  if (tuningHistoryDisabled()) return 0
  const ids = new Set<string>()
  if (match.interventionId) for (const id of findRecordIdsByRef(db, 'intervention', match.interventionId)) ids.add(id)
  if (match.optRecordId) for (const id of findRecordIdsByRef(db, 'opt', match.optRecordId)) ids.add(id)
  let inserted = 0
  for (const actionId of ids) {
    const r = appendTuningEvent(db, {
      actionId,
      type: 'assessment',
      sourceId: `${assessment.interventionId ?? match.interventionId ?? 'none'}:${assessment.statisticalVerdict}:${assessment.effect ?? ''}:${assessment.ciLow ?? ''}:${assessment.ciHigh ?? ''}:${assessment.mde ?? ''}`,
      payload: { assessment, optRecordId: match.optRecordId },
    })
    if (r.inserted) inserted++
  }
  return inserted
}

export function appendRollbackEvent(
  db: DatabaseSync,
  match: { optRecordId?: string, runId?: string, interventionId?: string },
  opts: { sourceId?: string, reason?: string, at?: string } = {},
): number {
  if (tuningHistoryDisabled()) return 0
  const ids = new Set<string>()
  if (match.optRecordId) for (const id of findRecordIdsByRef(db, 'opt', match.optRecordId)) ids.add(id)
  if (match.runId) for (const id of findRecordIdsByRef(db, 'run', match.runId)) ids.add(id)
  if (match.interventionId) for (const id of findRecordIdsByRef(db, 'intervention', match.interventionId)) ids.add(id)
  let n = 0
  for (const actionId of ids) {
    const r = appendTuningEvent(db, {
      actionId,
      type: 'rolledback',
      sourceId: opts.sourceId ?? 'rolledback',
      occurredAt: opts.at ?? nowIso(),
      payload: { reason: opts.reason ?? '' },
    })
    if (r.inserted) n++
  }
  return n
}

export function appendTuningRefs(db: DatabaseSync, actionId: string, refs: Partial<TuningRefs>, sourceId?: string): AppendResult {
  return appendTuningEvent(db, {
    actionId,
    type: 'refs',
    sourceId: sourceId ?? 'refs',
    payload: refs as Record<string, unknown>,
  })
}

export function appendTuningNote(db: DatabaseSync, actionId: string, lesson: {
  text: string
  by: 'agent' | 'user' | 'system'
  actor: string
  clientRequestId?: string
  at?: string
}): AppendResult {
  if (lesson.clientRequestId) {
    const key = `${actionId}:note:${lesson.clientRequestId}`
    const existing = db.prepare('SELECT event_seq FROM tuning_events WHERE event_key = ?').get(key) as { event_seq: number } | undefined
    if (existing) return { inserted: false, duplicate: true, conflict: false, eventSeq: Number(existing.event_seq) }
  }
  return appendTuningEvent(db, {
    actionId,
    type: 'note',
    sourceId: lesson.clientRequestId ?? `${lesson.actor}:${Date.now()}:${createHash('sha1').update(lesson.text).digest('hex').slice(0, 8)}`,
    payload: { lesson: { ...lesson, at: lesson.at ?? nowIso() } },
  })
}

export function markTuningSuperseded(db: DatabaseSync, actionId: string, byRecordId?: string): AppendResult {
  return appendTuningEvent(db, {
    actionId,
    type: 'superseded',
    sourceId: byRecordId ?? 'superseded',
    payload: { byRecordId: byRecordId ?? null },
  })
}

export function getRecordById(db: DatabaseSync, id: string): TuningRecordV1 | null {
  const row = db.prepare('SELECT record_json FROM tuning_records WHERE id = ?').get(id) as { record_json: string } | undefined
  if (!row) return null
  try {
    return JSON.parse(row.record_json) as TuningRecordV1
  }
  catch {
    return null
  }
}

export function listAllRecords(db: DatabaseSync): TuningRecordV1[] {
  const rows = db.prepare('SELECT record_json FROM tuning_records ORDER BY created_at DESC, id DESC').all() as Array<{ record_json: string }>
  const out: TuningRecordV1[] = []
  for (const row of rows) {
    try {
      out.push(JSON.parse(row.record_json) as TuningRecordV1)
    }
    catch { /* skip corrupt projection; rebuild can repair */ }
  }
  return out
}

/**
 * 启动核对：只读本地事件/写尝试状态，不触碰控制器，不重发，不自动改判定。
 * - 有 intent 且已有 dispatch：由投影处理，跳过；
 * - 有 attempt.started 无 dispatch：已进入动作边界，标 unknown；
 * - 只有 intent（无 attempt.started/dispatch）：可证明尚未进入动作边界，标 not_sent。
 */
export function reconcilePendingTuning(db: DatabaseSync, opts: { limit?: number } = {}): { notSent: string[], unknown: string[] } {
  if (tuningHistoryDisabled()) return { notSent: [], unknown: [] }
  const report = { notSent: [] as string[], unknown: [] as string[] }
  const limit = Math.min(2000, Math.max(1, Math.floor(Number(opts.limit) || 500)))
  const rows = db.prepare('SELECT id FROM tuning_records WHERE status IN (\'pending\',\'unknown\') OR completeness = \'partial\' ORDER BY created_at LIMIT ?').all(limit) as Array<{ id: string }>
  for (const row of rows) {
    const events = readEventsForAction(db, row.id)
    if (events.length === 0) continue
    const types = new Set(events.map(e => e.type))
    if (types.has('dispatch')) continue
    const record = getRecordById(db, row.id)
    if (!record) continue
    // 仅定义变更（无设备执行阶段）在中止后没有待执行设备动作；rollback+dispatch 即使定义已
    // committed 仍必须继续判断设备腿，不能提前跳过。
    if (record.kind === 'update' || (record.kind === 'rollback' && record.executionRequired !== true)) continue
    if (types.has('attempt.started')) {
      if (record.executionStatus !== 'unknown') {
        appendTuningEvent(db, {
          actionId: row.id,
          type: 'reconcile',
          sourceId: 'reconcile:unknown',
          payload: {
            executionStatus: 'unknown',
            verificationStatus: 'unknown',
            completeness: 'partial',
            status: 'unknown',
          },
        })
      }
      report.unknown.push(row.id)
    }
    else if (record.executionStatus === 'pending' || record.status === 'pending') {
      appendTuningEvent(db, {
        actionId: row.id,
        type: 'reconcile',
        sourceId: 'reconcile:not-sent',
        payload: {
          executionStatus: 'not_sent',
          verificationStatus: 'not_applicable',
          completeness: 'partial',
          status: 'closed',
          closedAt: nowIso(),
        },
      })
      report.notSent.push(row.id)
    }
  }
  return report
}

export function rebuildTuningProjection(db: DatabaseSync): number {
  if (tuningHistoryDisabled()) return 0
  const actions = db.prepare('SELECT DISTINCT action_id FROM tuning_events ORDER BY action_id').all() as Array<{ action_id: string }>
  return withTransaction(db, () => {
    db.prepare('DELETE FROM tuning_record_refs').run()
    db.prepare('DELETE FROM tuning_records').run()
    let count = 0
    for (const a of actions) {
      const record = rebuildProjectionForAction(db, a.action_id)
      if (record) count++
    }
    return count
  })
}

function sha256Short(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 24)
}

function parseIso(name: string, value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const s = String(value).trim()
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(s)) {
    throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `${name} 必须是带时区偏移的 ISO-8601 时间`)
  }
  const ms = Date.parse(s)
  if (!Number.isFinite(ms)) throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `${name} 必须是带有效日期的 ISO 时间`)
  return new Date(ms).toISOString()
}

function validateEnum<T extends string>(name: string, value: unknown, allowed: readonly T[]): T | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const v = String(value).trim()
  if (!allowed.includes(v as T)) throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `${name} 取值非法`)
  return v as T
}

interface QueryWhere {
  sql: string
  args: Array<string | number>
}

function scopeAllows(scope: TuningReadScope): boolean {
  if (scope.unrestricted) return true
  return Array.isArray(scope.lineIds) && scope.lineIds.length > 0
    && Array.isArray(scope.productIds) && scope.productIds.length > 0
    && (!scope.environments || scope.environments.length > 0)
}

function buildWhere(scope: TuningReadScope, input: TuningQueryInput, opts: { nodeFilter?: boolean } = {}): QueryWhere {
  const where: string[] = []
  const args: Array<string | number> = []
  if (!scopeAllows(scope)) return { sql: '1=0', args: [] }
  if (!scope.unrestricted) {
    where.push(`line_id IN (${scope.lineIds!.map(() => '?').join(',')})`)
    args.push(...scope.lineIds!)
    where.push(`product_id IN (${scope.productIds!.map(() => '?').join(',')})`)
    args.push(...scope.productIds!)
    if (scope.environments && scope.environments.length > 0) {
      where.push(`environment IN (${scope.environments.map(() => '?').join(',')})`)
      args.push(...scope.environments)
    }
    else {
      where.push('environment <> \'unknown\'')
    }
    if (scope.recipeIds && scope.recipeIds.length > 0) {
      where.push(`recipe_id IN (${scope.recipeIds.map(() => '?').join(',')})`)
      args.push(...scope.recipeIds)
    }
    else if (scope.recipeIds) {
      where.push('1=0')
    }
    if (scope.channelId) {
      if (scope.allowEmptyChannel) {
        where.push('(channel_id = ? OR channel_id = \'\')')
        args.push(scope.channelId)
      }
      else {
        where.push('channel_id = ?')
        args.push(scope.channelId)
      }
    }
    else if (!scope.allowEmptyChannel) {
      where.push('1=0')
    }
    if (scope.nodeIds) {
      if (scope.nodeIds.length === 0) where.push('1=0')
      else {
        where.push(`NOT EXISTS (SELECT 1 FROM tuning_record_refs r WHERE r.record_id = tuning_records.id AND r.ref_kind = 'node' AND r.ref_id NOT IN (${scope.nodeIds.map(() => '?').join(',')}))`)
        args.push(...scope.nodeIds)
      }
    }
  }
  if (input.lineId) {
    where.push('line_id = ?')
    args.push(input.lineId)
  }
  if (input.productId) {
    where.push('product_id = ?')
    args.push(input.productId)
  }
  if (input.recipeId) {
    where.push('recipe_id = ?')
    args.push(input.recipeId)
  }
  if (input.environment) {
    validateEnum('environment', input.environment, ['sil', 'production', 'unknown'] as const)
    where.push('environment = ?')
    args.push(input.environment)
  }
  if (input.channelId) {
    if (!scopeAllows(scope)) return { sql: '1=0', args: [] }
    if (scope.unrestricted || scope.channelId === input.channelId || scope.allowEmptyChannel) {
      where.push('channel_id = ?')
      args.push(input.channelId)
    }
    else {
      where.push('1=0')
    }
  }
  if (input.kind) {
    const k = validateEnum<TuningKind>('kind', input.kind, ['trial', 'apply', 'update', 'rollback', 'direct'] as const)
    where.push('kind = ?')
    args.push(k!)
  }
  if (input.outcome) {
    const o = validateEnum<TuningOutcome>('outcome', input.outcome, ['improved', 'degraded', 'no_resolvable_effect', 'inconclusive', 'unassessed'] as const)
    where.push('outcome = ?')
    args.push(o!)
  }
  const from = parseIso('from', input.from ?? input.since)
  const to = parseIso('to', input.to)
  if (from) {
    where.push('created_at >= ?')
    args.push(from)
  }
  if (to) {
    where.push('created_at <= ?')
    args.push(to)
  }
  if (input.conditionKey) {
    where.push('condition_key = ?')
    args.push(input.conditionKey)
  }
  else if (input.includeOtherConditions === false && input.currentConditionKey) {
    where.push('condition_key = ?')
    args.push(input.currentConditionKey)
  }
  if (opts.nodeFilter && input.nodeId) {
    where.push('EXISTS (SELECT 1 FROM tuning_record_refs n WHERE n.record_id = tuning_records.id AND n.ref_kind = \'node\' AND n.ref_id = ?)')
    args.push(input.nodeId)
  }
  return { sql: where.length ? where.join(' AND ') : (scope.unrestricted ? '1=1' : '1=0'), args }
}

function queryFingerprint(scope: TuningReadScope, input: TuningQueryInput): string {
  return sha256Short({
    s: {
      u: scope.unrestricted ? 1 : 0,
      c: scope.channelId ?? null,
      l: scope.lineIds ?? null,
      p: scope.productIds ?? null,
      e: scope.environments ?? null,
      r: scope.recipeIds ?? null,
      n: scope.nodeIds ?? null,
      a: scope.allowEmptyChannel ?? false,
    },
    i: {
      lineId: input.lineId ?? '',
      productId: input.productId ?? '',
      recipeId: input.recipeId ?? '',
      environment: input.environment ?? '',
      channelId: input.channelId ?? '',
      nodeId: input.nodeId ?? '',
      conditionKey: input.conditionKey ?? '',
      includeOtherConditions: input.includeOtherConditions ?? true,
      kind: input.kind ?? '',
      outcome: input.outcome ?? '',
      from: input.from ?? input.since ?? '',
      to: input.to ?? '',
    },
  })
}

interface CursorPayload { v: 1, q: string, c: string, id: string, m: number }
interface SignedCursorPayload extends CursorPayload { g: string }

// 游标签名密钥仅存在于服务端进程；浏览器只能回传，不能修改边界/排序键后重签。
const CURSOR_SIGNING_KEY = createHash('sha256')
  .update(process.env.AW_CURSOR_SECRET || process.env.NUXT_SESSION_PASSWORD || randomUUID())
  .digest()

function cursorSignature(p: CursorPayload): string {
  return createHmac('sha256', CURSOR_SIGNING_KEY)
    .update(JSON.stringify({ v: p.v, q: p.q, c: p.c, id: p.id, m: p.m }))
    .digest('base64url')
}

function encodeCursor(c: CursorPayload): string {
  return Buffer.from(JSON.stringify({ ...c, g: cursorSignature(c) }), 'utf8').toString('base64url')
}

function decodeCursor(raw: string): CursorPayload {
  try {
    const p = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as SignedCursorPayload
    if (p?.v !== 1 || typeof p.q !== 'string' || typeof p.c !== 'string' || typeof p.id !== 'string'
      || !Number.isInteger(p.m) || p.m < 0 || typeof p.g !== 'string' || p.g !== cursorSignature(p)) {
      throw new Error('bad cursor')
    }
    return { v: p.v, q: p.q, c: p.c, id: p.id, m: p.m }
  }
  catch {
    throw new AppError(400, ErrorCodes.VALIDATION_ERROR, '游标无效')
  }
}

export function queryTuningHistory(db: DatabaseSync, scope: TuningReadScope, input: TuningQueryInput): TuningHistoryPage {
  const limit = Number.isFinite(Number(input.limit)) ? Math.min(100, Math.max(1, Math.floor(Number(input.limit)))) : 20
  if (!input.lineId || !input.productId || !input.recipeId) {
    if (!scope.unrestricted) return { items: [], nextCursor: null, total: 0, conditions: [] }
    throw new AppError(400, ErrorCodes.VALIDATION_ERROR, '查询调控历史必须指定 lineId、productId、recipeId')
  }
  const fingerprint = queryFingerprint(scope, input)
  const cursor = input.cursor ? decodeCursor(input.cursor) : null
  if (cursor && cursor.q !== fingerprint) throw new AppError(400, ErrorCodes.VALIDATION_ERROR, '游标与查询条件不匹配')
  let maxSeq = cursor?.m
  if (maxSeq == null) {
    const maxRow = db.prepare('SELECT COALESCE(MAX(intent_seq), 0) AS m FROM tuning_records').get() as { m: number }
    maxSeq = Number(maxRow.m)
  }
  const base = buildWhere(scope, input, { nodeFilter: true })
  const whereParts = [base.sql, 'intent_seq <= ?']
  const args: Array<string | number> = [...base.args, maxSeq]
  if (cursor) {
    whereParts.push('(created_at < ? OR (created_at = ? AND id < ?))')
    args.push(cursor.c, cursor.c, cursor.id)
  }
  const orderArgs: Array<string | number> = []
  let orderExpr = 'created_at DESC, id DESC'
  if (input.currentConditionKey) {
    orderExpr = `CASE WHEN condition_key = ? THEN 0 ELSE 1 END, created_at DESC, id DESC`
    orderArgs.push(input.currentConditionKey)
  }
  const rows = db.prepare(
    `SELECT record_json FROM tuning_records WHERE ${whereParts.join(' AND ')} ORDER BY ${orderExpr} LIMIT ?`,
  ).all(...args, ...orderArgs, limit + 1) as Array<{ record_json: string }>
  const hasMore = rows.length > limit
  const pageRows = rows.slice(0, limit)
  const items = pageRows.map((row) => {
    try {
      return toSummary(JSON.parse(row.record_json) as TuningRecordV1)
    }
    catch {
      return null
    }
  }).filter((x): x is NonNullable<typeof x> => x !== null)
  const last = items[items.length - 1]
  const nextCursor = hasMore && last ? encodeCursor({ v: 1, q: fingerprint, c: last.createdAt, id: last.id, m: maxSeq }) : null
  const countRow = db.prepare(`SELECT COUNT(*) AS n FROM tuning_records WHERE ${base.sql} AND intent_seq <= ?`).get(...base.args, maxSeq) as { n: number }
  const condRows = db.prepare(
    `SELECT condition_key AS conditionKey, COUNT(*) AS n, MAX(record_json) AS sample FROM tuning_records WHERE ${base.sql} AND intent_seq <= ? AND condition_key IS NOT NULL GROUP BY condition_key ORDER BY n DESC LIMIT 50`,
  ).all(...base.args, maxSeq) as Array<{ conditionKey: string, n: number, sample: string }>
  const conditions = condRows.map((r) => {
    let label = r.conditionKey
    try {
      label = (JSON.parse(r.sample) as TuningRecordV1).conditionLabel || label
    }
    catch { /* keep key */ }
    return { conditionKey: r.conditionKey, conditionLabel: label, count: Number(r.n) }
  })
  return { items, nextCursor, total: Number(countRow.n), conditions }
}

export function getTuningRecordScoped(db: DatabaseSync, scope: TuningReadScope, id: string): TuningRecordV1 | null {
  if (!id) return null
  if (!scopeAllows(scope)) return null
  const base = buildWhere(scope, { lineId: '', productId: '', recipeId: '' }, { nodeFilter: false })
  const row = db.prepare(`SELECT record_json FROM tuning_records WHERE id = ? AND ${base.sql}`).get(id, ...base.args) as { record_json: string } | undefined
  if (!row) return null
  try {
    return JSON.parse(row.record_json) as TuningRecordV1
  }
  catch {
    return null
  }
}

export function recordTuningNote(db: DatabaseSync, id: string, input: {
  text: string
  by: 'agent' | 'user' | 'system'
  actor: string
  clientRequestId?: string
}): { record: TuningRecordV1, inserted: boolean } | null {
  const text = String(input.text ?? '').trim()
  if (!text || [...text].length > 500) throw new AppError(400, ErrorCodes.VALIDATION_ERROR, '备注需为 1–500 个字符')
  const record = getRecordById(db, id)
  if (!record) return null
  const clientRequestId = input.clientRequestId ? input.clientRequestId.trim().slice(0, 120) : undefined
  if (clientRequestId) {
    const existing = record.lessons?.find(l => l.clientRequestId === clientRequestId)
    if (existing) {
      if (existing.actor !== input.actor || existing.by !== input.by || existing.text !== text) {
        throw new AppError(409, 'IDEMPOTENCY_CONFLICT', '相同 clientRequestId 已用于不同的备注内容或操作者')
      }
      return { record, inserted: false }
    }
  }
  const result = appendTuningNote(db, id, {
    text,
    by: input.by,
    actor: input.actor,
    ...(clientRequestId ? { clientRequestId } : {}),
  })
  const fresh = getRecordById(db, id)
  return fresh ? { record: fresh, inserted: result.inserted } : null
}

export function createLookup(db: DatabaseSync, input: {
  actorId: string
  channelId?: string
  sessionId?: string
  taskId?: string
  contextFingerprint: string
  status: string
  recordIds: string[]
}): string {
  if (tuningHistoryDisabled()) throw new AppError(503, 'TUNING_HISTORY_DISABLED', '调控历史维护中，不能创建查询回执')
  const id = `tlookup-${randomUUID().slice(0, 12)}`
  db.prepare(
    `INSERT INTO tuning_history_lookups(lookup_id, actor_id, channel_id, session_id, task_id, context_fingerprint, started_at, completed_at, status, record_ids_json)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
  ).run(id, input.actorId, input.channelId ?? '', input.sessionId ?? '', input.taskId ?? '', input.contextFingerprint, nowIso(), nowIso(), input.status, JSON.stringify(input.recordIds.slice(0, 20)))
  return id
}

export function getLookup(db: DatabaseSync, lookupId: string): {
  lookupId: string
  actorId: string
  channelId: string
  sessionId: string
  taskId: string
  contextFingerprint: string
  startedAt: string
  completedAt: string | null
  status: string
  recordIds: string[]
} | null {
  const row = db.prepare('SELECT * FROM tuning_history_lookups WHERE lookup_id = ?').get(lookupId) as Record<string, unknown> | undefined
  if (!row) return null
  let recordIds: string[]
  try {
    recordIds = JSON.parse(String(row.record_ids_json ?? '[]')) as string[]
  }
  catch {
    recordIds = []
  }
  return {
    lookupId: String(row.lookup_id),
    actorId: String(row.actor_id ?? ''),
    channelId: String(row.channel_id ?? ''),
    sessionId: String(row.session_id ?? ''),
    taskId: String(row.task_id ?? ''),
    contextFingerprint: String(row.context_fingerprint ?? ''),
    startedAt: String(row.started_at ?? ''),
    completedAt: row.completed_at == null ? null : String(row.completed_at),
    status: String(row.status ?? ''),
    recordIds,
  }
}

/** 供调用方从快照构造变更集（不访问文件/设备） */
export function diffSnapshots(
  before: Array<{ nodeId: string, value: number, min?: number, max?: number, stepLimit?: number, templateRef?: string }>,
  after: Array<{ nodeId: string, value: number, min?: number, max?: number, stepLimit?: number, templateRef?: string }>,
): TuningChange[] {
  return diffParams(before, after)
}

export function environmentForLine(line: { simulated?: boolean } | null | undefined) {
  return environmentFromLine(line)
}

export function paramSnapshots(params: Array<{ nodeId: string, value: number, min?: number, max?: number, stepLimit?: number, templateRef?: string }> | undefined) {
  return normalizeParamSnapshots(params)
}

export function windowSnapshots(windows: Array<{ nodeId: string, min?: number, max?: number }> | undefined) {
  return normalizeWindowSnapshots(windows)
}
