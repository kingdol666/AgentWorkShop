/**
 * 调控历史的纯函数组装/投影折叠。
 * 不读设备、不做 IO；全部输入来自事件或权威记录快照。
 */
import { createHash, randomUUID } from 'node:crypto'
import type { RecipeDaqWindow, RecipeParam, RecipeView } from '@/shared/dcw-protocol'
import type {
  BeginTuningActionInput,
  TuningAssessment,
  TuningAttempt,
  TuningChange,
  TuningConditionSnapshot,
  TuningDispatch,
  TuningEnvironment,
  TuningEventRow,
  TuningExpected,
  TuningHistoryRef,
  TuningJudgeSummary,
  TuningJudgment,
  TuningKind,
  TuningLesson,
  TuningOutcome,
  TuningParamSnapshot,
  TuningRecordSummary,
  TuningRecordV1,
  TuningRefs,
  TuningWindowSnapshot,
} from './types'

/** 新动作动作号（调用方不可指定 record id 以外的身份；actionId 仅内部重试/复用作稳定键） */
export function newTuningActionId(): string {
  return `th-${randomUUID().slice(0, 8)}`
}

/**
 * 写入与同工况查询必须冻结同一版本的参数和限界。
 * 活动版本已被裁剪时按现有定义记账，避免把新参数标成旧版本。
 */
export function tuningRecipeSnapshot(recipe: RecipeView, active?: { recipeId: string, recipeVersion?: number } | null): RecipeView {
  const version = active?.recipeId === recipe.id ? active.recipeVersion : undefined
  const history = version ? recipe.paramsHistory?.find(h => h.version === version) : undefined
  return history ? { ...recipe, version: history.version, params: history.params } : recipe
}

export function environmentFromLine(line: { simulated?: boolean } | null | undefined): TuningEnvironment {
  if (!line) return 'unknown'
  return line.simulated === true ? 'sil' : 'production'
}

export function normalizeParamSnapshots(params: Array<RecipeParam | TuningParamSnapshot> | undefined): TuningParamSnapshot[] {
  return (params ?? [])
    .filter(p => p && String(p.nodeId ?? '').trim() && Number.isFinite(Number(p.value)))
    .map((p) => {
      const out: TuningParamSnapshot = {
        nodeId: String(p.nodeId).trim(),
        value: Number(p.value),
      }
      if ('templateRef' in p && p.templateRef) out.templateRef = p.templateRef
      if ('nodeName' in p && p.nodeName) out.nodeName = p.nodeName
      if (p.min != null && Number.isFinite(Number(p.min))) out.min = Number(p.min)
      if (p.max != null && Number.isFinite(Number(p.max))) out.max = Number(p.max)
      if (p.stepLimit != null && Number.isFinite(Number(p.stepLimit))) out.stepLimit = Number(p.stepLimit)
      return out
    })
    .sort((a, b) => a.nodeId.localeCompare(b.nodeId))
}

export function normalizeWindowSnapshots(windows: Array<RecipeDaqWindow | TuningWindowSnapshot> | undefined): TuningWindowSnapshot[] {
  return (windows ?? [])
    .filter(w => w && String(w.nodeId ?? '').trim())
    .map((w) => {
      const out: TuningWindowSnapshot = { nodeId: String(w.nodeId).trim() }
      if (w.min != null && Number.isFinite(Number(w.min))) out.min = Number(w.min)
      if (w.max != null && Number.isFinite(Number(w.max))) out.max = Number(w.max)
      return out
    })
    .sort((a, b) => a.nodeId.localeCompare(b.nodeId))
}

/**
 * 工况键 V1：冻结线/产品/环境/配方/基准版本 + 基准参数 + 监控窗口。
 * 缺基准或用重复节点时不伪造键（返回 null，调用方须保留缺失状态）。
 */
export function computeConditionKey(input: {
  lineId?: string
  productId?: string
  environment?: TuningEnvironment
  recipeId?: string
  baseRecipeVersion?: number | null
  conditionId?: string | null
  params: TuningParamSnapshot[]
  windows: TuningWindowSnapshot[]
}): string | null {
  if (!input.lineId || !input.productId || !input.environment || !input.recipeId || input.environment === 'unknown') return null
  const params = normalizeParamSnapshots(input.params)
  const windows = normalizeWindowSnapshots(input.windows)
  const nodeIds = params.map(p => p.nodeId)
  if (params.length === 0 || new Set(nodeIds).size !== nodeIds.length) return null
  if (params.some(p => !Number.isFinite(p.value))) return null
  const canonical = {
    v: 1,
    lineId: input.lineId,
    productId: input.productId,
    environment: input.environment,
    recipeId: input.recipeId,
    baseRecipeVersion: input.baseRecipeVersion ?? null,
    conditionId: input.conditionId ?? null,
    params: params.map(p => ({
      nodeId: p.nodeId,
      value: Object.is(p.value, -0) ? 0 : p.value,
      min: p.min ?? null,
      max: p.max ?? null,
      stepLimit: p.stepLimit ?? null,
    })),
    windows: windows.map(w => ({
      nodeId: w.nodeId,
      min: w.min ?? null,
      max: w.max ?? null,
    })),
  }
  return `ck_v1_${createHash('sha256').update(JSON.stringify(canonical)).digest('hex').slice(0, 24)}`
}

export function diffParams(
  before: Array<RecipeParam | TuningParamSnapshot>,
  after: Array<RecipeParam | TuningParamSnapshot>,
): TuningChange[] {
  const beforeMap = new Map(before.map(p => [p.nodeId, p]))
  const changes: TuningChange[] = []
  for (const next of after) {
    const prev = beforeMap.get(next.nodeId)
    const fromValue = prev && Number.isFinite(Number(prev.value)) ? Number(prev.value) : null
    const toValue = Number(next.value)
    if (!Number.isFinite(toValue)) continue
    if (fromValue != null && Object.is(fromValue, toValue)) continue
    const out: TuningChange = {
      nodeId: next.nodeId,
      fromValue,
      toValue,
      delta: fromValue == null ? null : toValue - fromValue,
    }
    if (next.templateRef) out.templateRef = next.templateRef
    if ('nodeName' in next && next.nodeName) out.nodeName = next.nodeName
    if (next.min != null) out.min = next.min
    if (next.max != null) out.max = next.max
    if (next.stepLimit != null) out.stepLimit = next.stepLimit
    changes.push(out)
  }
  return changes
}

export function normalizeExpected(input: TuningExpected | null | undefined): TuningExpected | null {
  if (!input || typeof input !== 'object') return null
  const out: TuningExpected = {}
  if (input.targetNodeId) out.targetNodeId = String(input.targetNodeId)
  if (input.targetMetric) out.targetMetric = String(input.targetMetric)
  if (input.direction === 'increase' || input.direction === 'decrease' || input.direction === 'band') out.direction = input.direction
  if (input.mde != null && Number.isFinite(Number(input.mde))) out.mde = Number(input.mde)
  if (input.lower != null && Number.isFinite(Number(input.lower))) out.lower = Number(input.lower)
  if (input.upper != null && Number.isFinite(Number(input.upper))) out.upper = Number(input.upper)
  return Object.keys(out).length ? out : null
}

export function normalizeHistoryRefs(refs: TuningHistoryRef[] | undefined): TuningHistoryRef[] {
  if (!Array.isArray(refs)) return []
  const out: TuningHistoryRef[] = []
  const seen = new Set<string>()
  for (const ref of refs) {
    if (!ref || (!ref.lookupId && !ref.recordId)) continue
    const clean: TuningHistoryRef = {}
    if (ref.lookupId) clean.lookupId = String(ref.lookupId).trim().slice(0, 120)
    if (ref.recordId) clean.recordId = String(ref.recordId).trim().slice(0, 120)
    const key = `${clean.lookupId ?? ''}|${clean.recordId ?? ''}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(clean)
  }
  return out.slice(0, 64)
}

export function emptyRefs(): TuningRefs {
  return {
    runIds: [],
    approvalIds: [],
    optRecordIds: [],
    interventionIds: [],
    claimIds: [],
    memoryIds: [],
    reportIds: [],
    nodeIds: [],
    proposalId: null,
    improvementProposalId: null,
  }
}

function uniqPush<T>(arr: T[], values: T[]): void {
  for (const v of values) if (v != null && !arr.includes(v)) arr.push(v)
}

export function buildInitialRecord(input: BeginTuningActionInput): TuningRecordV1 {
  const now = input.createdAt && Number.isFinite(Date.parse(input.createdAt)) ? new Date(input.createdAt).toISOString() : new Date().toISOString()
  const params = normalizeParamSnapshots(input.baselineParams)
  const windows = normalizeWindowSnapshots(input.windows)
  const environment = input.environment ?? 'unknown'
  const conditionSnapshot: TuningConditionSnapshot = { params, windows }
  const conditionKey = computeConditionKey({
    lineId: input.lineId,
    productId: input.productId,
    environment,
    recipeId: input.recipeId,
    baseRecipeVersion: input.baseRecipeVersion ?? null,
    conditionId: input.conditionId ?? null,
    params,
    windows,
  })
  const conditionLabel = [
    input.recipeName || input.recipeId,
    input.baseRecipeVersion != null ? `v${input.baseRecipeVersion}` : 'v?',
    `${params.length} 参数`,
    `${windows.length} 窗口`,
  ].join(' / ')
  const kind: TuningKind = input.kind
  return {
    id: input.actionId ?? newTuningActionId(),
    schemaVersion: 1,
    kind,
    trigger: input.trigger ?? 'system',
    origin: input.origin ?? 'normal',
    lineId: input.lineId ?? '',
    productId: input.productId ?? '',
    recipeId: input.recipeId ?? '',
    recipeName: input.recipeName ?? '',
    environment,
    channelId: input.channelId ?? '',
    sessionId: input.sessionId ?? '',
    taskId: input.taskId ?? '',
    ...(input.actor ? { actor: input.actor } : {}),
    lineRunId: input.lineRunId ?? null,
    contextSegmentId: input.contextSegmentId ?? null,
    conditionId: input.conditionId ?? null,
    baseRecipeVersion: input.baseRecipeVersion ?? null,
    dispatchRecipeVersion: input.dispatchRecipeVersion ?? null,
    resultRecipeVersion: input.resultRecipeVersion ?? null,
    conditionKey,
    conditionLabel,
    conditionSnapshot,
    changes: input.changes ?? [],
    hypothesis: String(input.hypothesis ?? ''),
    rationale: String(input.rationale ?? ''),
    expected: normalizeExpected(input.expected),
    historyRefs: normalizeHistoryRefs(input.historyRefs),
    executionRequired: input.executionRequired ?? (kind === 'trial' || kind === 'apply' || kind === 'direct'),
    definitionStatus: input.definitionStatus ?? (kind === 'trial' || kind === 'apply' || kind === 'direct' ? 'not_applicable' : 'unknown'),
    executionStatus: kind === 'update' || (kind === 'rollback' && input.executionRequired === false) ? 'not_applicable' : 'pending',
    verificationStatus: 'not_applicable',
    dispatch: null,
    judgments: [],
    assessments: [],
    judgeSummary: { keep: 0, rollback: 0, uncertain: 0, pending: 0, latest: null },
    outcome: 'unassessed',
    completeness: 'partial',
    lessons: [],
    refs: (() => {
      const refs = emptyRefs()
      if (input.proposalId) refs.proposalId = input.proposalId
      refs.nodeIds = [...new Set([...(input.baselineParams ?? []), ...(input.changes ?? [])].map(p => p.nodeId).filter(Boolean))]
      return refs
    })(),
    links: input.links ?? {},
    status: 'pending',
    sourceEventKey: input.sourceEventKey ?? `intent:${input.kind}`,
    createdAt: now,
    updatedAt: now,
    closedAt: null,
  }
}

export function attemptFromRunResult(
  result: { nodeId: string | null, templateRef?: string, nodeName?: string, value: number, ok: boolean, message?: string, ack?: string, verify?: { verdict: string }, readback?: number | null },
  opts: { runId: string, at: string, baseline?: number | null, attemptId?: string | null } = { runId: '', at: '' },
): TuningAttempt {
  const verdict = result.verify?.verdict ?? (result.ok ? 'unverified' : 'failed')
  let status: TuningAttempt['status']
  if (verdict === 'verified' || result.ack === 'readback-verified') status = 'verified'
  else if (verdict === 'unverified' || result.ok) status = 'unverified'
  else status = 'failed'
  return {
    attemptId: opts.attemptId ?? null,
    nodeId: result.nodeId,
    ...(result.templateRef ? { templateRef: result.templateRef } : {}),
    requestedValue: Number(result.value),
    baselineValue: opts.baseline ?? null,
    actualValue: result.readback != null && Number.isFinite(Number(result.readback)) ? Number(result.readback) : null,
    readbackValue: result.readback != null && Number.isFinite(Number(result.readback)) ? Number(result.readback) : null,
    transportAck: result.ack ?? null,
    independentReadback: status === 'verified' ? true : status === 'unverified' ? null : false,
    ok: result.ok,
    status,
    ...(result.message ? { message: String(result.message).slice(0, 500) } : {}),
    runId: opts.runId || null,
    ...(opts.at ? { at: opts.at } : {}),
  }
}

export function summarizeDispatchFromResults(
  results: Array<{ nodeId: string | null, templateRef?: string, value: number, ok: boolean, message?: string, ack?: string, verify?: { verdict: string }, readback?: number | null }>,
  opts: { at: string, runIds: string[], approvalIds?: string[], baseline?: Map<string, number> },
): TuningDispatch {
  const perNode = results.map(r => attemptFromRunResult(r, {
    runId: opts.runIds[0] ?? '',
    at: opts.at,
    baseline: r.nodeId ? opts.baseline?.get(r.nodeId) ?? null : null,
  }))
  const verified = perNode.filter(r => r.status === 'verified').length
  const unverified = perNode.filter(r => r.status === 'unverified').length
  const failed = perNode.filter(r => r.status === 'failed').length
  return {
    at: opts.at,
    total: perNode.length,
    verified,
    unverified,
    failed,
    runIds: [...new Set(opts.runIds.filter(Boolean))],
    approvalIds: [...new Set((opts.approvalIds ?? []).filter(Boolean))],
    perNode,
  }
}

export function summarizeJudges(judgments: TuningJudgment[], hasDispatch: boolean): TuningJudgeSummary {
  const summary: TuningJudgeSummary = { keep: 0, rollback: 0, uncertain: 0, pending: 0, latest: null }
  for (const j of judgments) {
    if (j.verdict === 'keep') summary.keep++
    else if (j.verdict === 'rollback') summary.rollback++
    else summary.uncertain++
    summary.latest = { verdict: j.verdict, reason: j.reason, at: j.at }
  }
  summary.pending = judgments.length === 0 && hasDispatch ? 1 : 0
  return summary
}

/**
 * 统计效果口径：处置/回读不参与推断；无方向/无 MDE/无有效 CI → 不可判断。
 * 源评估为 no_resolvable_effect 时原样保留，不把“未检出”说成零变化或等效。
 */
export function deriveOutcome(record: Pick<TuningRecordV1, 'assessments' | 'expected' | 'judgments'>): TuningOutcome {
  const a = record.assessments[record.assessments.length - 1]
  if (!a) return 'unassessed'
  if (a.statisticalVerdict === 'no_resolvable_effect') return 'no_resolvable_effect'
  if (a.statisticalVerdict !== 'identifiable_effect') return 'inconclusive'
  const effect = a.effect
  if (typeof effect !== 'number' || !Number.isFinite(effect)) return 'inconclusive'
  const dir = record.expected?.direction
  if (dir === 'band') {
    if (!record.expected?.targetNodeId || a.targetNodeId !== record.expected.targetNodeId) return 'inconclusive'
    const lower = record.expected?.lower
    const upper = record.expected?.upper
    const { baselineMean: pre, postMean: post, ciLow, ciHigh } = a
    if (lower == null || upper == null || pre == null || post == null || ciLow == null || ciHigh == null
      || ![lower, upper, pre, post, ciLow, ciHigh].every(Number.isFinite) || lower >= upper || ciLow > ciHigh
      || !((effect > 0 && ciLow > 0) || (effect < 0 && ciHigh < 0))
      || Math.abs(post - pre - effect) > 1e-8 * Math.max(1, Math.abs(effect))) return 'inconclusive'
    // 与参数经验判据一致：带内远离中心不可计作改善；接近但尚未进入目标带也不算达标。
    const center = lower / 2 + upper / 2
    const before = Math.abs(pre - center)
    const after = Math.abs(post - center)
    if (after > before) return 'degraded'
    if (after === before || post <= lower || post >= upper) return 'inconclusive'
    return 'improved'
  }
  if (dir !== 'increase' && dir !== 'decrease') return 'inconclusive'
  const mde = a.mde ?? record.expected?.mde
  if (mde == null || !Number.isFinite(mde) || mde <= 0) return 'inconclusive'
  if (a.ciLow == null || a.ciHigh == null) return 'inconclusive'
  if (!(a.ciLow > 0 || a.ciHigh < 0)) return 'inconclusive'
  const favorableCI = dir === 'increase' ? a.ciLow > 0 : a.ciHigh < 0
  if (Math.abs(effect) <= mde) return 'inconclusive'
  return favorableCI ? 'improved' : 'degraded'
}

function recompute(record: TuningRecordV1): TuningRecordV1 {
  record.judgeSummary = summarizeJudges(record.judgments, Boolean(record.dispatch))
  record.outcome = deriveOutcome(record)
  const definitionOnly = (record.kind === 'update' || record.kind === 'rollback') && record.executionRequired !== true
  if (record.rolledBack) {
    record.status = 'rolled-back'
    record.closedAt ??= record.updatedAt
  }
  else if (definitionOnly && (record.definitionStatus === 'committed' || record.definitionStatus === 'unchanged')) {
    record.status = 'closed'
    record.closedAt ??= record.updatedAt
    record.executionStatus = 'not_applicable'
    record.completeness = record.origin === 'legacy' ? 'legacy' : 'complete'
  }
  else if (record.judgments.length > 0 || record.assessments.length > 0) {
    record.status = 'judged'
  }
  else if (record.executionStatus === 'unknown') {
    record.status = 'unknown'
  }
  else if (record.dispatch) {
    record.status = record.executionStatus === 'failed' ? 'failed' : 'dispatched'
  }
  if (record.dispatch) {
    const total = record.dispatch.total
    const allKnown = record.dispatch.perNode.every(a => a.status !== 'unknown')
    if (record.executionStatus === 'unknown' || !allKnown) {
      record.completeness = 'partial'
      record.status = record.status === 'judged' ? 'judged' : 'unknown'
      record.executionStatus = record.executionStatus === 'unknown' ? 'unknown' : record.executionStatus
    }
    else if (total > 0) {
      record.completeness = record.origin === 'legacy' ? 'legacy' : 'complete'
    }
  }
  else if (record.origin === 'legacy') {
    record.completeness = 'legacy'
  }
  else if (record.status === 'pending' || record.executionStatus === 'pending') {
    record.completeness = 'partial'
  }
  return record
}

function ensureRefs(record: TuningRecordV1): TuningRefs {
  if (!record.refs) record.refs = emptyRefs()
  for (const key of ['runIds', 'approvalIds', 'optRecordIds', 'interventionIds', 'claimIds', 'memoryIds', 'reportIds', 'nodeIds'] as const) {
    if (!Array.isArray(record.refs[key])) (record.refs as unknown as Record<string, unknown>)[key] = []
  }
  return record.refs
}

/** 将按 event_seq 排序的事件折叠成读侧记录。事件不可变，追加事件只补充事实。 */
export function foldTuningEvents(events: TuningEventRow[]): TuningRecordV1 | null {
  let record: TuningRecordV1 | null = null
  const judgmentsByKey = new Map<string, number>()
  for (const ev of events) {
    let payload: Record<string, unknown>
    try {
      payload = JSON.parse(ev.payload_json) as Record<string, unknown>
    }
    catch {
      continue
    }
    if (ev.type === 'intent') {
      if (payload.record && typeof payload.record === 'object') {
        record = payload.record as TuningRecordV1
        record.updatedAt = ev.written_at
      }
      continue
    }
    if (!record) continue
    record.updatedAt = ev.written_at
    if (ev.type === 'attempt.started') {
      const a = payload.attempt as { attemptId?: string, nodeId?: string | null, requestedValue?: number, at?: string } | undefined
      if (a?.attemptId) {
        if (!Array.isArray((record as unknown as { _startedAttempts?: unknown[] })._startedAttempts)) {
          (record as unknown as { _startedAttempts?: unknown[] })._startedAttempts = []
        }
        (record as unknown as { _startedAttempts: Array<unknown> })._startedAttempts.push(a)
        record.executionStatus = 'pending'
        record.completeness = 'partial'
      }
    }
    else if (ev.type === 'dispatch') {
      const dispatch = payload.dispatch as TuningDispatch | null | undefined
      if (dispatch) {
        record.dispatch = dispatch
        record.dispatchedAt ??= dispatch.at
        const total = dispatch.total
        const unknownCount = dispatch.perNode.filter(a => a.status === 'unknown').length
        if (unknownCount > 0) {
          record.executionStatus = 'unknown'
          record.verificationStatus = 'unknown'
        }
        else if (total > 0 && dispatch.verified === total) {
          record.executionStatus = 'accepted'
          record.verificationStatus = 'verified'
        }
        else if (total > 0 && dispatch.failed === total) {
          record.executionStatus = 'failed'
          record.verificationStatus = 'not_applicable'
        }
        else if (dispatch.failed > 0 || (dispatch.verified > 0 && dispatch.unverified > 0)) {
          record.executionStatus = 'partial'
          record.verificationStatus = dispatch.verified > 0 ? 'partial' : 'unverified'
        }
        else if (dispatch.unverified > 0) {
          record.executionStatus = 'accepted'
          record.verificationStatus = 'unverified'
        }
        else {
          record.executionStatus = 'failed'
          record.verificationStatus = 'not_applicable'
        }
        const refs = ensureRefs(record)
        uniqPush(refs.runIds, dispatch.runIds ?? [])
        uniqPush(refs.approvalIds, dispatch.approvalIds ?? [])
        uniqPush(refs.nodeIds, dispatch.perNode.map(a => a.nodeId).filter((id): id is string => !!id))
        if (payload.runId) uniqPush(refs.runIds, [String(payload.runId)])
      }
      if (payload.definitionStatus) record.definitionStatus = payload.definitionStatus as TuningRecordV1['definitionStatus']
      if (payload.resultRecipeVersion != null) record.resultRecipeVersion = Number(payload.resultRecipeVersion)
      if (typeof payload.lineRunId === 'string' || payload.lineRunId === null) record.lineRunId = payload.lineRunId as string | null
      if (Array.isArray(payload.changes) && payload.changes.length > 0 && record.changes.length === 0) {
        record.changes = payload.changes as TuningChange[]
      }
      if (typeof payload.hypothesis === 'string' && !record.hypothesis) record.hypothesis = payload.hypothesis
      if (typeof payload.rationale === 'string' && !record.rationale) record.rationale = payload.rationale
      if (payload.expected) record.expected = normalizeExpected(payload.expected as TuningExpected)
      if (Array.isArray(payload.historyRefs)) record.historyRefs = normalizeHistoryRefs(payload.historyRefs as TuningHistoryRef[])
    }
    else if (ev.type === 'definition') {
      if (payload.definitionStatus) record.definitionStatus = payload.definitionStatus as TuningRecordV1['definitionStatus']
      if (payload.resultRecipeVersion != null) record.resultRecipeVersion = Number(payload.resultRecipeVersion)
      if (Array.isArray(payload.changes) && payload.changes.length > 0) record.changes = payload.changes as TuningChange[]
      if (typeof payload.hypothesis === 'string' && !record.hypothesis) record.hypothesis = payload.hypothesis
      if (typeof payload.rationale === 'string' && !record.rationale) record.rationale = payload.rationale
      if (payload.expected) record.expected = normalizeExpected(payload.expected as TuningExpected)
      if (Array.isArray(payload.historyRefs)) record.historyRefs = normalizeHistoryRefs(payload.historyRefs as TuningHistoryRef[])
      if (payload.conditionSnapshot && typeof payload.conditionSnapshot === 'object') {
        const snap = payload.conditionSnapshot as TuningConditionSnapshot
        record.conditionSnapshot = {
          params: normalizeParamSnapshots(snap.params),
          windows: normalizeWindowSnapshots(snap.windows),
        }
      }
      if (typeof payload.conditionKey === 'string' || payload.conditionKey === null) record.conditionKey = payload.conditionKey as string | null
      if (typeof payload.conditionLabel === 'string') record.conditionLabel = payload.conditionLabel
      if (payload.baseRecipeVersion != null) record.baseRecipeVersion = Number(payload.baseRecipeVersion)
    }
    else if (ev.type === 'judgment') {
      const j = payload.judgment as TuningJudgment | undefined
      if (j && typeof j === 'object') {
        const key = j.id || `${j.optRecordId ?? ''}:${j.at ?? ''}:${j.verdict ?? ''}`
        if (!judgmentsByKey.has(key)) {
          judgmentsByKey.set(key, record.judgments.length)
          record.judgments.push(j)
        }
        else {
          const idx = judgmentsByKey.get(key)!
          record.judgments[idx] = { ...record.judgments[idx], ...j }
        }
        const refs = ensureRefs(record)
        if (j.optRecordId) uniqPush(refs.optRecordIds, [j.optRecordId])
        if (j.interventionId) uniqPush(refs.interventionIds, [j.interventionId])
        if (j.nodeId) uniqPush(refs.nodeIds, [j.nodeId])
      }
    }
    else if (ev.type === 'assessment') {
      const a = payload.assessment as TuningAssessment | undefined
      if (a && typeof a === 'object') {
        const key = `${a.interventionId ?? payload.optRecordId ?? ''}|${a.statisticalVerdict ?? ''}|${a.effect ?? ''}|${a.ciLow ?? ''}|${a.ciHigh ?? ''}|${a.mde ?? ''}`
        const idx = record.assessments.findIndex(x =>
          `${x.interventionId ?? ''}|${x.statisticalVerdict ?? ''}|${x.effect ?? ''}|${x.ciLow ?? ''}|${x.ciHigh ?? ''}|${x.mde ?? ''}` === key,
        )
        if (idx < 0) record.assessments.push(a)
        else record.assessments[idx] = { ...record.assessments[idx], ...a }
        const refs = ensureRefs(record)
        if (a.interventionId) uniqPush(refs.interventionIds, [a.interventionId])
        if (a.targetNodeId) uniqPush(refs.nodeIds, [a.targetNodeId])
        // 将评估与对应判定关联（按 intervention/opt 匹配；无判定时成为独立评估）
        const targetJournal = record.judgments.find(j =>
          (a.interventionId && j.interventionId === a.interventionId)
          || (payload.optRecordId && j.optRecordId === payload.optRecordId),
        )
        if (targetJournal) targetJournal.assessment = { ...(targetJournal.assessment ?? {}), ...a }
      }
    }
    else if (ev.type === 'rolledback') {
      record.rolledBack = true
      record.closedAt ??= ev.written_at
      const refs = ensureRefs(record)
      if (payload.optRecordId) uniqPush(refs.optRecordIds, [String(payload.optRecordId)])
    }
    else if (ev.type === 'note') {
      const lesson = payload.lesson as TuningLesson | undefined
      if (lesson) {
        if (!record.lessons.some(l => l.clientRequestId && lesson.clientRequestId && l.clientRequestId === lesson.clientRequestId)) {
          record.lessons.push(lesson)
        }
      }
    }
    else if (ev.type === 'refs') {
      const refs = ensureRefs(record)
      for (const key of ['runIds', 'approvalIds', 'optRecordIds', 'interventionIds', 'claimIds', 'memoryIds', 'reportIds', 'nodeIds'] as const) {
        if (Array.isArray(payload[key])) uniqPush(refs[key], (payload[key] as unknown[]).map(String).filter(Boolean))
      }
      if (payload.proposalId) refs.proposalId = String(payload.proposalId)
      if (payload.improvementProposalId) refs.improvementProposalId = String(payload.improvementProposalId)
    }
    else if (ev.type === 'reconcile') {
      if (payload.executionStatus) record.executionStatus = payload.executionStatus as TuningRecordV1['executionStatus']
      if (payload.verificationStatus) record.verificationStatus = payload.verificationStatus as TuningRecordV1['verificationStatus']
      if (payload.status) record.status = payload.status as TuningRecordV1['status']
      if (payload.completeness) record.completeness = payload.completeness as TuningRecordV1['completeness']
      if (payload.closedAt) record.closedAt = String(payload.closedAt)
    }
    else if (ev.type === 'superseded') {
      record.status = 'superseded'
      record.closedAt ??= ev.written_at
      if (payload.byRecordId) {
        record.links = { ...(record.links ?? {}), supersededByRecordId: String(payload.byRecordId) }
      }
    }
  }
  if (!record) return null
  delete (record as unknown as { _startedAttempts?: unknown[] })._startedAttempts
  return recompute(record)
}

export function toSummary(r: TuningRecordV1): TuningRecordSummary {
  return {
    id: r.id,
    kind: r.kind,
    trigger: r.trigger,
    origin: r.origin,
    lineId: r.lineId,
    productId: r.productId,
    recipeId: r.recipeId,
    recipeName: r.recipeName,
    environment: r.environment,
    channelId: r.channelId ?? '',
    sessionId: r.sessionId ?? '',
    taskId: r.taskId ?? '',
    baseRecipeVersion: r.baseRecipeVersion,
    dispatchRecipeVersion: r.dispatchRecipeVersion,
    resultRecipeVersion: r.resultRecipeVersion,
    conditionKey: r.conditionKey,
    conditionLabel: r.conditionLabel,
    hypothesis: r.hypothesis,
    rationale: r.rationale,
    changes: r.changes,
    outcome: r.outcome,
    completeness: r.completeness,
    status: r.status,
    judgeSummary: r.judgeSummary,
    dispatchSummary: r.dispatch
      ? {
          verified: r.dispatch.verified,
          unverified: r.dispatch.unverified,
          failed: r.dispatch.failed,
          total: r.dispatch.total,
          at: r.dispatch.at,
        }
      : null,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    closedAt: r.closedAt ?? null,
  }
}

export function outcomeFromStatisticalVerdict(verdict: string, effect?: number | null): TuningOutcome {
  if (verdict === 'no_resolvable_effect') return 'no_resolvable_effect'
  if (verdict === 'identifiable_effect' && effect != null) return 'inconclusive'
  return 'inconclusive'
}
