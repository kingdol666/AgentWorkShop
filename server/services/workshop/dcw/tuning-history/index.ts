/**
 * R70 调控历史服务入口（控制器/判定/API/工具共用）。
 * 写入口全部 catch-and-warn：历史档案不可用不得改变既有控制/安全语义。
 */
import { randomUUID } from 'node:crypto'
import type { RecipeView, RecipeRunView, DcwWriteMeta } from '@/shared/dcw-protocol'
import { getAmlRuntime } from '../../aml/runtime'
import { getDcwLineRepo } from '../dcw-line.repo'
import { getActiveLineRun } from '../line-run'
import { diffParams, environmentFromLine, normalizeExpected } from './assemble'
import {
  appendAssessmentToRecords,
  appendAttemptStarted,
  appendDefinition,
  appendDispatch,
  appendJudgmentToRecords,
  appendRollbackEvent,
  appendTuningEvent,
  appendTuningRefs,
  beginTuningAction,
} from './store'
import type {
  BeginTuningActionInput,
  TuningAssessment,
  TuningAttempt,
  TuningChange,
  TuningDispatch,
  TuningEnvironment,
  TuningExpected,
  TuningHistoryRef,
  TuningJudgment,
  TuningKind,
  TuningParamSnapshot,
  TuningTrigger,
} from './types'

function dbOrNull() {
  try {
    return getAmlRuntime().db
  }
  catch {
    return null
  }
}

export function isTuningHistoryDisabled(): boolean {
  return process.env.AW_TUNING_HISTORY_DISABLED === '1'
}

export function tuningDb() {
  return getAmlRuntime().db
}

function cloneParams(params: RecipeView['params'] | undefined): TuningParamSnapshot[] {
  return (params ?? []).map(p => ({
    nodeId: p.nodeId,
    value: p.value,
    ...(p.templateRef ? { templateRef: p.templateRef } : {}),
    ...(p.min != null ? { min: p.min } : {}),
    ...(p.max != null ? { max: p.max } : {}),
    ...(p.stepLimit != null ? { stepLimit: p.stepLimit } : {}),
  }))
}

function effectiveParams(recipe: RecipeView, overrides: Array<{ nodeId: string, value: number }> | undefined): RecipeView['params'] {
  if (!overrides || overrides.length === 0) return recipe.params
  return recipe.params.map((p) => {
    const o = overrides.find(x => x.nodeId === p.nodeId)
    return o ? { ...p, value: o.value } : { ...p }
  })
}

function triggerOf(meta: DcwWriteMeta | undefined): TuningTrigger {
  if (!meta) return 'system'
  if (meta.source === 'agent') return 'agent'
  if (meta.source === 'manual') return 'user'
  return 'system'
}

export interface DispatchCaptureInput {
  actionId?: string
  recipe: RecipeView
  baselineSnapshot?: RecipeView['params']
  baselineVersion?: number | null
  overrides?: Array<{ nodeId: string, value: number }>
  trial?: boolean
  direct?: TuningChange
  rollback?: boolean
  trigger?: TuningTrigger
  origin?: BeginTuningActionInput['origin']
  actor?: DcwWriteMeta
  approvalIds?: string[]
  hypothesis?: string
  rationale?: string
  proposalId?: string | null
  historyRefs?: TuningHistoryRef[]
  expected?: TuningExpected | null
  environment?: TuningEnvironment
  lineRun?: ReturnType<typeof getActiveLineRun> | null
  existingAction?: boolean
  definitionStatus?: 'not_applicable' | 'unchanged' | 'committed'
}

export interface TuningCaptureHandle {
  actionId: string
  baseline: TuningParamSnapshot[]
  direct?: TuningChange
  token: string
}

/** 记录一次下发意图（必须在首次设备动作前调用）。返回句柄供结束时补全。 */
export function captureDispatchStart(input: DispatchCaptureInput): TuningCaptureHandle | null {
  const db = dbOrNull()
  if (!db || isTuningHistoryDisabled()) return null
  try {
    const line = getDcwLineRepo().byId(input.recipe.lineId)
    const environment = input.environment ?? environmentFromLine(line)
    const baseline = cloneParams(input.baselineSnapshot ?? input.recipe.params)
    // 单点写的前态与配方基准各自冻结。回到配方值也可能是一次真实调整。
    const changes = input.direct
      ? [input.direct]
      : diffParams(baseline, effectiveParams(input.recipe, input.overrides))
    const lineRun = input.lineRun === undefined ? getActiveLineRun(input.recipe.lineId) : input.lineRun
    const kind: TuningKind = input.rollback ? 'rollback' : input.trial ? 'trial' : input.direct ? 'direct' : 'apply'
    const actionId = input.actionId
    const meta = input.actor
    const existing = actionId ? db.prepare('SELECT id FROM tuning_records WHERE id = ?').get(actionId) : undefined
    if (existing && actionId) {
      return { actionId, baseline, direct: input.direct, token: actionId }
    }
    const begin: BeginTuningActionInput = {
      actionId,
      kind,
      trigger: input.trigger ?? triggerOf(meta),
      origin: input.origin ?? (meta?.proposalId || input.proposalId ? 'proposal' : 'normal'),
      lineId: input.recipe.lineId,
      productId: input.recipe.productId,
      recipeId: input.recipe.id,
      recipeName: input.recipe.name,
      environment,
      channelId: meta?.channelId ?? '',
      sessionId: meta?.sessionId ?? '',
      taskId: meta?.taskId ?? '',
      actor: { by: input.trigger ?? triggerOf(meta), actor: meta?.actor ?? 'system', actorName: meta?.actorName ?? '' },
      lineRunId: lineRun?.runId ?? null,
      baseRecipeVersion: input.baselineVersion ?? input.recipe.version ?? null,
      dispatchRecipeVersion: input.recipe.version ?? null,
      resultRecipeVersion: null,
      baselineParams: baseline,
      windows: input.recipe.daqWindows,
      changes,
      hypothesis: input.hypothesis ?? meta?.hypothesis ?? '',
      rationale: input.rationale ?? '',
      expected: normalizeExpected(input.expected),
      historyRefs: input.historyRefs,
      proposalId: input.proposalId ?? meta?.proposalId ?? null,
      links: {},
      sourceEventKey: `run-intent:${kind}:${input.recipe.id}`,
    }
    const handle = beginTuningAction(db, begin)
    if (!handle) return null
    if (input.approvalIds?.length) {
      appendTuningRefs(db, handle.actionId, { approvalIds: input.approvalIds }, 'approvals')
    }
    return { actionId: handle.actionId, baseline, direct: input.direct, token: handle.actionId }
  }
  catch (err) {
    console.warn('[tuning-history] captureDispatchStart failed (control unaffected):', err instanceof Error ? err.message : String(err))
    return null
  }
}

export function captureAttemptStarted(handle: TuningCaptureHandle | null | undefined, attempt: {
  attemptId?: string
  nodeId: string | null
  requestedValue: number
  baselineValue?: number | null
}): void {
  if (!handle) return
  const db = dbOrNull()
  if (!db) return
  try {
    appendAttemptStarted(db, handle.actionId, {
      attemptId: attempt.attemptId ?? `att-${randomUUID().slice(0, 10)}`,
      nodeId: attempt.nodeId,
      requestedValue: attempt.requestedValue,
      baselineValue: attempt.baselineValue ?? null,
    })
  }
  catch { /* no-op: history must not block driver start */ }
}

export function captureDispatchFinish(handle: TuningCaptureHandle | null | undefined, input: {
  run: RecipeRunView
  recipe?: RecipeView
  approvalIds?: string[]
  changes?: TuningChange[]
  hypothesis?: string
  rationale?: string
  expected?: TuningExpected | null
  historyRefs?: TuningHistoryRef[]
}): void {
  if (!handle) return
  const db = dbOrNull()
  if (!db) return
  try {
    const baselineMap = new Map(handle.baseline.map(p => [p.nodeId, p.value]))
    const run = input.run
    const results = run.results ?? []
    const perNode = results.map((r) => {
      const verdict = r.verify?.verdict ?? (r.ok ? 'unverified' : 'failed')
      const status = verdict === 'verified' || r.ack === 'readback-verified'
        ? 'verified'
        : verdict === 'failed'
          ? 'failed'
          : (!r.ok || r.ack === 'unverified') ? 'unknown' : 'unverified'
      const readback = status === 'verified' ? (r as { readback?: number | null }).readback : null
      return {
        attemptId: (r as { attemptId?: string | null }).attemptId ?? null,
        nodeId: r.nodeId,
        ...(r.templateRef ? { templateRef: r.templateRef } : {}),
        requestedValue: Number(r.value),
        baselineValue: r.nodeId ? baselineMap.get(r.nodeId) ?? null : null,
        actualValue: readback != null && Number.isFinite(Number(readback)) ? Number(readback) : null,
        readbackValue: readback != null && Number.isFinite(Number(readback)) ? Number(readback) : null,
        transportAck: r.ack ?? null,
        independentReadback: status === 'verified' ? true : status === 'unverified' ? null : false,
        ok: r.ok,
        status,
        ...(r.message ? { message: String(r.message).slice(0, 500) } : {}),
        runId: run.id,
        at: new Date().toISOString(),
      } as const
    })
    const verified = perNode.filter(a => a.status === 'verified').length
    const unverified = perNode.filter(a => a.status === 'unverified').length
    const failed = perNode.filter(a => a.status === 'failed').length
    const dispatch = {
      at: new Date().toISOString(),
      total: perNode.length,
      verified,
      unverified,
      failed,
      runIds: [run.id],
      approvalIds: [...new Set((input.approvalIds ?? []).filter(Boolean))],
      perNode: perNode.map(a => ({ ...a })),
    }
    const res = appendDispatch(db, handle.actionId, {
      runId: run.id,
      runIds: [run.id],
      approvalIds: input.approvalIds,
      dispatch,
      changes: input.changes,
      hypothesis: input.hypothesis,
      rationale: input.rationale,
      expected: input.expected,
      historyRefs: input.historyRefs,
      sourceId: run.id,
    })
    if (res.inserted) {
      try {
        const intvRows = db.prepare('SELECT id FROM intervention_events WHERE recipe_run_id = ?').all(run.id) as Array<{ id: string }>
        if (intvRows.length) appendTuningRefs(db, handle.actionId, { interventionIds: intvRows.map(x => x.id) }, `interventions:${run.id}`)
      }
      catch { /* provenance table may be absent in minimal fixtures */ }
    }
  }
  catch (err) {
    console.warn('[tuning-history] captureDispatchFinish failed (control unaffected):', err instanceof Error ? err.message : String(err))
  }
}

/** 单点 direct/rollback 写的执行结果（无配方 run，使用写尝试账本 id 关联）。 */
export function captureDirectFinish(handle: TuningCaptureHandle | null | undefined, input: {
  nodeId: string | null
  requestedValue: number
  ok: boolean
  ack?: string | null
  readback?: number | null
  message?: string
  attemptId?: string | null
  at?: string
}): void {
  if (!handle) return
  const db = dbOrNull()
  if (!db || isTuningHistoryDisabled()) return
  try {
    const baselineValue = handle.direct
      ? handle.direct.fromValue
      : handle.baseline.find(p => p.nodeId === input.nodeId)?.value ?? null
    const verified = input.ok && (input.ack === 'readback-verified') && input.readback != null && Number.isFinite(Number(input.readback))
    const status: TuningAttempt['status'] = verified ? 'verified' : input.ok ? (input.ack === 'unverified' ? 'unknown' : 'unverified') : 'failed'
    const at = input.at ?? new Date().toISOString()
    const attempt: TuningAttempt = {
      attemptId: input.attemptId ?? null,
      nodeId: input.nodeId,
      requestedValue: input.requestedValue,
      baselineValue,
      ...(handle.direct ? { baselineSource: handle.direct.fromSource } : {}),
      actualValue: verified ? Number(input.readback) : null,
      readbackValue: verified ? Number(input.readback) : null,
      transportAck: input.ack ?? null,
      independentReadback: verified ? true : status === 'unverified' ? null : false,
      ok: input.ok,
      status,
      ...(input.message ? { message: input.message.slice(0, 500) } : {}),
      at,
    }
    const dispatch: TuningDispatch = {
      at,
      total: 1,
      verified: status === 'verified' ? 1 : 0,
      unverified: status === 'unverified' ? 1 : 0,
      failed: status === 'failed' ? 1 : 0,
      runIds: [],
      approvalIds: [],
      perNode: [attempt],
    }
    appendDispatch(db, handle.actionId, { runId: null, dispatch, sourceId: `direct:${input.attemptId ?? at}` })
  }
  catch (err) {
    console.warn('[tuning-history] captureDirectFinish failed (control unaffected):', err instanceof Error ? err.message : String(err))
  }
}

export interface DefinitionCaptureInput {
  kind: 'update' | 'rollback'
  recipeBefore: RecipeView
  recipeAfter: RecipeView
  trigger?: TuningTrigger
  actor?: { by?: TuningTrigger, actor?: string, actorName?: string }
  hypothesis?: string
  rationale?: string
  expected?: TuningExpected | null
  historyRefs?: TuningHistoryRef[]
  actionId?: string
  definitionStatus?: 'committed' | 'unchanged'
  triggerOrigin?: BeginTuningActionInput['origin']
  channelId?: string
  sessionId?: string
  taskId?: string
}

/** 记录定义变更（update / 仅定义回退）。没有真实版本变化时由调用方跳过。 */
export function captureDefinitionChange(input: DefinitionCaptureInput): string | null {
  const db = dbOrNull()
  if (!db || isTuningHistoryDisabled()) return null
  try {
    const before = input.recipeBefore
    const after = input.recipeAfter
    const changes = diffParams(before.params, after.params)
    const line = getDcwLineRepo().byId(after.lineId)
    const env = environmentFromLine(line)
    const actionId = input.actionId
    let handleId = actionId
    const existing = actionId ? db.prepare('SELECT id FROM tuning_records WHERE id = ?').get(actionId) : undefined
    const trigger: TuningTrigger = input.trigger ?? input.actor?.by ?? 'system'
    const definitionStatus = input.definitionStatus ?? ((after.version ?? 1) !== (before.version ?? 1) ? 'committed' : 'unchanged')
    if (!existing) {
      const handle = beginTuningAction(db, {
        actionId,
        kind: input.kind,
        trigger,
        origin: input.triggerOrigin ?? 'normal',
        lineId: after.lineId,
        productId: after.productId,
        recipeId: after.id,
        recipeName: after.name,
        environment: env,
        channelId: input.channelId ?? '',
        sessionId: input.sessionId ?? '',
        taskId: input.taskId ?? '',
        actor: { by: trigger, actor: input.actor?.actor ?? 'system', actorName: input.actor?.actorName ?? '' },
        baseRecipeVersion: before.version ?? null,
        dispatchRecipeVersion: null,
        resultRecipeVersion: after.version ?? null,
        baselineParams: before.params,
        windows: after.daqWindows,
        changes,
        hypothesis: input.hypothesis ?? '',
        rationale: input.rationale ?? '',
        expected: normalizeExpected(input.expected),
        historyRefs: input.historyRefs,
        executionRequired: input.kind === 'update' ? false : undefined,
        definitionStatus,
        sourceEventKey: `definition:${input.kind}:${after.id}:v${after.version ?? 0}`,
      } as BeginTuningActionInput)
      if (!handle) return null
      handleId = handle.actionId
    }
    if (!handleId) return null
    appendDefinition(db, handleId, {
      definitionStatus,
      resultRecipeVersion: after.version ?? null,
      changes,
      hypothesis: input.hypothesis,
      rationale: input.rationale,
      expected: input.expected,
      historyRefs: input.historyRefs,
      sourceId: `v${after.version ?? 0}:${changes.map(c => `${c.nodeId}:${c.fromValue}->${c.toValue}`).join(',')}`,
    })
    return handleId
  }
  catch (err) {
    console.warn('[tuning-history] captureDefinitionChange failed (control unaffected):', err instanceof Error ? err.message : String(err))
    return null
  }
}

/** 预先创建回退动作（定义回退与下发共用，保证一条档案串联）。 */
export function beginRollbackAction(input: {
  actionId?: string
  recipeBefore: RecipeView
  recipeAfter?: RecipeView
  actor?: { by?: TuningTrigger, actor?: string, actorName?: string }
  rationale?: string
  origin?: BeginTuningActionInput['origin']
  environment?: TuningEnvironment
  lineRunId?: string | null
  historyRefs?: TuningHistoryRef[]
  channelId?: string
  sessionId?: string
  taskId?: string
}): TuningCaptureHandle | null {
  const db = dbOrNull()
  if (!db || isTuningHistoryDisabled()) return null
  try {
    const before = input.recipeBefore
    const after = input.recipeAfter ?? before
    const line = getDcwLineRepo().byId(before.lineId)
    const env = input.environment ?? environmentFromLine(line)
    const trigger = input.actor?.by ?? 'agent'
    const handle = beginTuningAction(db, {
      actionId: input.actionId,
      kind: 'rollback',
      trigger,
      origin: input.origin ?? 'normal',
      lineId: before.lineId,
      productId: before.productId,
      recipeId: before.id,
      recipeName: before.name,
      environment: env,
      channelId: input.channelId ?? '',
      sessionId: input.sessionId ?? '',
      taskId: input.taskId ?? '',
      actor: { by: trigger, actor: input.actor?.actor ?? 'system', actorName: input.actor?.actorName ?? '' },
      lineRunId: input.lineRunId ?? getActiveLineRun(before.lineId)?.runId ?? null,
      baseRecipeVersion: before.version ?? null,
      dispatchRecipeVersion: before.version ?? null,
      resultRecipeVersion: after.version ?? before.version ?? null,
      baselineParams: before.params,
      windows: before.daqWindows,
      changes: diffParams(before.params, after.params),
      hypothesis: '',
      rationale: input.rationale ?? '',
      historyRefs: input.historyRefs,
      executionRequired: true,
      definitionStatus: 'unknown',
      sourceEventKey: `rollback-intent:${before.id}`,
    } as BeginTuningActionInput)
    return handle ? { actionId: handle.actionId, baseline: cloneParams(before.params), token: handle.actionId } : null
  }
  catch (err) {
    console.warn('[tuning-history] beginRollbackAction failed (control unaffected):', err instanceof Error ? err.message : String(err))
    return null
  }
}

export function captureRollbackDefinition(handle: TuningCaptureHandle | null, input: {
  recipeBefore: RecipeView
  recipeAfter: RecipeView
  rationale?: string
}): void {
  if (!handle) return
  const db = dbOrNull()
  if (!db) return
  try {
    const changes = diffParams(input.recipeBefore.params, input.recipeAfter.params)
    const status = (input.recipeAfter.version ?? 1) !== (input.recipeBefore.version ?? 1) ? 'committed' : 'unchanged'
    appendDefinition(db, handle.actionId, {
      definitionStatus: status,
      resultRecipeVersion: input.recipeAfter.version ?? null,
      changes,
      rationale: input.rationale,
      sourceId: `rollback-def:v${input.recipeAfter.version ?? 0}`,
    })
  }
  catch (err) {
    console.warn('[tuning-history] captureRollbackDefinition failed:', err instanceof Error ? err.message : String(err))
  }
}

function assessmentFromIntervention(db: NonNullable<ReturnType<typeof dbOrNull>>, interventionId: string): TuningAssessment | null {
  try {
    const row = db.prepare('SELECT * FROM intervention_events WHERE id = ?').get(interventionId) as Record<string, unknown> | undefined
    if (!row) return null
    let detail: Record<string, unknown> = {}
    try {
      detail = JSON.parse(String(row.verdict_json ?? '{}')) as Record<string, unknown>
    }
    catch {
      detail = {}
    }
    const num = (v: unknown): number | null => typeof v === 'number' && Number.isFinite(v) ? v : (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null)
    return {
      interventionId,
      targetNodeId: row.target_node_id == null ? null : String(row.target_node_id),
      targetMetric: detail.targetMetric == null ? null : String(detail.targetMetric),
      windowSeconds: num(detail.windowSeconds ?? detail.windowMs),
      windowStartMs: num(detail.windowStartMs ?? detail.postStartMs ?? detail.preStartMs),
      windowEndMs: num(detail.windowEndMs ?? detail.postEndMs),
      baselineMean: num(detail.baselineMean ?? detail.preMean),
      postMean: num(detail.postMean),
      effect: num(row.effect),
      ciLow: num(row.ci_low),
      ciHigh: num(row.ci_high),
      mde: num(row.mde),
      sampleCount: num(detail.sampleCount ?? detail.postSampleCount),
      preSampleCount: num(detail.preSampleCount),
      postSampleCount: num(detail.postSampleCount),
      dataQuality: detail.dataQuality == null ? null : String(detail.dataQuality),
      evidenceStatus: detail.evidenceStatus == null ? null : String(detail.evidenceStatus),
      statisticalVerdict: String(row.verdict ?? 'unassessed'),
      method: detail.via == null ? null : String(detail.via),
    }
  }
  catch {
    return null
  }
}

/** 只有真实统计引擎结论才进入 assessments；粗粒度 keep/rollback 不是统计评估。 */
function isStatisticalAssessment(a: TuningAssessment | null): a is TuningAssessment {
  if (!a) return false
  if (a.statisticalVerdict === 'unassessed' || a.statisticalVerdict === 'superseded') return false
  if (a.statisticalVerdict === 'identifiable_effect' || a.statisticalVerdict === 'no_resolvable_effect') return true
  // 其他统计引擎结论（如 underpowered）仅当带有效估计量时才保存，避免空壳污染。
  return typeof a.effect === 'number' && Number.isFinite(a.effect)
    && typeof a.ciLow === 'number' && Number.isFinite(a.ciLow)
    && typeof a.ciHigh === 'number' && Number.isFinite(a.ciHigh)
}

export function captureOptimizationJudge(input: {
  optRecordId: string
  runId?: string | null
  interventionId?: string | null
  nodeId?: string | null
  nodeName?: string | null
  verdict: 'keep' | 'rollback' | 'uncertain'
  reason: string
  by: 'agent' | 'system' | 'user'
  actor: string
  at?: string
}): number {
  const db = dbOrNull()
  if (!db || isTuningHistoryDisabled()) return 0
  try {
    const at = input.at ?? new Date().toISOString()
    const rawAssessment = input.interventionId ? assessmentFromIntervention(db, input.interventionId) : null
    const assessment = isStatisticalAssessment(rawAssessment) ? rawAssessment : null
    const judgment: TuningJudgment = {
      id: `j:${input.optRecordId}:${at}`,
      optRecordId: input.optRecordId,
      ...(input.interventionId ? { interventionId: input.interventionId } : {}),
      ...(input.nodeId ? { nodeId: input.nodeId } : {}),
      ...(input.nodeName ? { nodeName: input.nodeName } : {}),
      verdict: input.verdict,
      reason: input.reason,
      by: input.by,
      actor: input.actor,
      at,
      assessment,
    }
    const n = appendJudgmentToRecords(db, {
      optRecordId: input.optRecordId,
      ...(input.runId ? { runId: input.runId } : {}),
      ...(input.interventionId ? { interventionId: input.interventionId } : {}),
    }, judgment)
    if (assessment && n === 0) {
      appendAssessmentToRecords(db, { interventionId: input.interventionId ?? undefined, optRecordId: input.optRecordId }, assessment)
    }
    return n
  }
  catch (err) {
    console.warn('[tuning-history] captureOptimizationJudge failed:', err instanceof Error ? err.message : String(err))
    return 0
  }
}

export function captureAssessmentAttached(interventionId: string): number {
  const db = dbOrNull()
  if (!db || isTuningHistoryDisabled()) return 0
  try {
    const assessment = assessmentFromIntervention(db, interventionId)
    if (!isStatisticalAssessment(assessment)) return 0
    return appendAssessmentToRecords(db, { interventionId }, assessment)
  }
  catch (err) {
    console.warn('[tuning-history] captureAssessmentAttached failed:', err instanceof Error ? err.message : String(err))
    return 0
  }
}

export function captureRollbackExecuted(input: {
  optRecordId?: string
  runId?: string | null
  interventionId?: string | null
  reason?: string
  sourceId?: string
}): number {
  const db = dbOrNull()
  if (!db || isTuningHistoryDisabled()) return 0
  try {
    return appendRollbackEvent(db, {
      optRecordId: input.optRecordId,
      runId: input.runId ?? undefined,
      interventionId: input.interventionId ?? undefined,
    }, { reason: input.reason, sourceId: input.sourceId })
  }
  catch (err) {
    console.warn('[tuning-history] captureRollbackExecuted failed:', err instanceof Error ? err.message : String(err))
    return 0
  }
}

export function markSuperseded(optRecordId: string, byRecordId?: string): void {
  const db = dbOrNull()
  if (!db) return
  try {
    const rows = db.prepare('SELECT record_id FROM tuning_record_refs WHERE ref_kind = \'opt\' AND ref_id = ?').all(optRecordId) as Array<{ record_id: string }>
    for (const row of rows) {
      appendTuningEvent(db, {
        actionId: row.record_id,
        type: 'superseded',
        sourceId: byRecordId ?? `opt:${optRecordId}`,
        payload: { byRecordId: byRecordId ?? null },
      })
    }
  }
  catch { /* ignore */ }
}

export { buildInitialRecord, computeConditionKey, deriveOutcome, toSummary } from './assemble'
export * from './store'
export * from './types'
