/**
 * 从既有 DCW 权威 JSON 记录做有界、确定性回填（legacy）。
 * 只读旧记录构档，不触设备、不生成 claims/建议/审批；重跑按 run/版本引用幂等跳过。
 * 缺字段保留 legacy/partial 语义，不编造 hypothesis、readback 或效果。
 */
import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { OptimizationRecord, RecipeRunView, RecipeView } from '@/shared/dcw-protocol'
import { getDcwRecipeRepo } from '../dcw-recipe.repo'
import { getRecipeRollBackManager } from '../recipe-rollback-manager'
import { getDcwLineRepo } from '../dcw-line.repo'
import { environmentFromLine, diffParams, summarizeDispatchFromResults } from './assemble'
import {
  appendAssessmentToRecords, appendDefinition, appendDispatch, appendJudgmentToRecords,
  appendRollbackEvent, appendTuningEvent, appendTuningRefs, beginTuningAction, findRecordIdsByRef, getRecordById,
} from './store'
import type { TuningAssessment, TuningChange, TuningJudgment } from './types'

export interface BackfillReport {
  dryRun: boolean
  scannedRuns: number
  scannedVersions: number
  createdRuns: number
  createdVersions: number
  skippedExisting: number
  skippedIncomplete: number
  createdRecordIds: string[]
}

function legacyId(key: string): string {
  return `th-${createHash('sha256').update(key).digest('hex').slice(0, 8)}`
}

function legacyComplete(db: DatabaseSync, actionId: string): boolean {
  try {
    return Boolean(db.prepare('SELECT 1 AS hit FROM tuning_events WHERE action_id = ? AND type = \'legacy.complete\' LIMIT 1').get(actionId))
  }
  catch { return false }
}

function alreadyCovered(db: DatabaseSync, actionId: string): boolean {
  const record = getRecordById(db, actionId)
  if (!record) return false
  // 真实在线写入产生的同源版本/批次档案优先于 legacy 回填，不能被回填复制一份。
  return record.origin !== 'legacy' || legacyComplete(db, actionId)
}

function markLegacyComplete(db: DatabaseSync, actionId: string): void {
  appendTuningEvent(db, {
    actionId,
    type: 'legacy.complete',
    sourceId: 'complete',
    payload: { completed: true },
  })
}

function baselineForRun(recipe: RecipeView, run: RecipeRunView, opts: OptimizationRecord[]): RecipeView['params'] {
  const history = (recipe.paramsHistory ?? []).find(h => h.version === (run.recipeVersion ?? -1))
  if (history?.params?.length) return history.params.map(p => ({ ...p }))
  const snapshot = (run.paramsSnapshot?.length ? run.paramsSnapshot : recipe.params).map(p => ({ ...p }))
  for (const o of opts) {
    for (const ch of o.params ?? []) {
      if (ch.from != null) {
        const p = snapshot.find(x => x.nodeId === ch.nodeId)
        if (p) p.value = ch.from
      }
    }
  }
  return snapshot
}

function interventionAssessment(db: DatabaseSync, interventionId?: string): TuningAssessment | null {
  if (!interventionId) return null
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
    const num = (v: unknown): number | null => typeof v === 'number' && Number.isFinite(v) ? v : null
    return {
      interventionId,
      targetNodeId: row.target_node_id == null ? null : String(row.target_node_id),
      targetMetric: detail.targetMetric == null ? null : String(detail.targetMetric),
      windowSeconds: num(detail.windowSeconds),
      baselineMean: num(detail.baselineMean ?? detail.preMean),
      postMean: num(detail.postMean),
      effect: num(row.effect),
      ciLow: num(row.ci_low),
      ciHigh: num(row.ci_high),
      mde: num(row.mde),
      sampleCount: num(detail.sampleCount),
      statisticalVerdict: String(row.verdict ?? 'unassessed'),
      method: detail.via == null ? null : String(detail.via),
    }
  }
  catch {
    return null
  }
}

/**
 * @param db 已初始化的 workshop.sqlite；调用方负责在测试/脚本中 configureAmlRuntime(db)
 */
export function backfillTuningHistory(db: DatabaseSync, opts: { dryRun?: boolean } = {}): BackfillReport {
  const dryRun = opts.dryRun === true
  const report: BackfillReport = {
    dryRun, scannedRuns: 0, scannedVersions: 0, createdRuns: 0, createdVersions: 0,
    skippedExisting: 0, skippedIncomplete: 0, createdRecordIds: [],
  }
  const recipeRepo = getDcwRecipeRepo()
  const rb = getRecipeRollBackManager()

  // 1) 优化记录按 run 分组 → trial/apply 批次档案 + 判定/评估/回退（legacy）。
  const records = rb.records({ limit: 1_000_000 })
  const groups = new Map<string, OptimizationRecord[]>()
  for (const r of records) {
    if (!r.recipeRunId) continue
    const list = groups.get(r.recipeRunId) ?? []
    list.push(r)
    groups.set(r.recipeRunId, list)
  }
  for (const [runId, group] of groups) {
    report.scannedRuns++
    const first = group[0]!
    const run = recipeRepo.runById(runId)
    const recipe = recipeRepo.byId(run?.recipeId ?? first.recipeId ?? '')
    if (!run || !recipe) {
      report.skippedIncomplete++
      continue
    }
    const existingRunIds = findRecordIdsByRef(db, 'run', runId)
    if (existingRunIds.some(id => alreadyCovered(db, id))) {
      report.skippedExisting++
      continue
    }
    if (dryRun) {
      report.createdRuns++
      continue
    }
    const baseline = baselineForRun(recipe, run, group)
    const existingHistory = (recipe.paramsHistory ?? []).find(h => h.version === (run.recipeVersion ?? -1))
    const baselineVersion = existingHistory ? existingHistory.version : (run.recipeVersion ?? null)
    const changes: TuningChange[] = []
    for (const o of group) {
      for (const p of o.params ?? []) {
        if (!changes.some(c => c.nodeId === p.nodeId)) {
          changes.push({
            nodeId: p.nodeId,
            ...(p.templateRef ? { templateRef: p.templateRef } : {}),
            fromValue: p.from ?? null,
            toValue: p.to,
            delta: p.from == null ? null : p.to - p.from,
          })
        }
      }
    }
    if (changes.length === 0) changes.push(...diffParams(baseline, run.paramsSnapshot ?? recipe.params))
    const line = getDcwLineRepo().byId(recipe.lineId)
    const actionId = legacyId(`run:${runId}`)
    const hypothesis = group.map(o => o.hypothesis).filter(Boolean)[0] ?? ''
    const trigger = first.agentId ? 'agent' : 'system'
    const handle = beginTuningAction(db, {
      actionId,
      kind: changes.length > 0 ? 'trial' : 'apply',
      trigger,
      origin: 'legacy',
      lineId: recipe.lineId,
      productId: recipe.productId,
      recipeId: recipe.id,
      recipeName: recipe.name,
      environment: environmentFromLine(line),
      channelId: first.channelId ?? '',
      taskId: first.taskId ?? '',
      actor: { by: trigger, actor: first.agentId ?? 'system', actorName: first.agentId ?? 'system' },
      baseRecipeVersion: baselineVersion,
      dispatchRecipeVersion: run.recipeVersion ?? null,
      resultRecipeVersion: null,
      baselineParams: baseline,
      windows: recipe.daqWindows,
      changes,
      hypothesis,
      rationale: '',
      sourceEventKey: `legacy-run:${runId}`,
      createdAt: run.startedAt,
    })
    if (!handle) {
      report.skippedIncomplete++
      continue
    }
    const baselineMap = new Map(baseline.map(p => [p.nodeId, p.value]))
    const dispatch = summarizeDispatchFromResults(run.results ?? [], {
      at: run.startedAt,
      runIds: [run.id],
      approvalIds: [],
      baseline: baselineMap,
    })
    // 历史结果中的值来自实际批次；没有独立回读字段时保持 null。
    appendDispatch(db, handle.actionId, {
      runId: run.id,
      runIds: [run.id],
      dispatch,
      changes,
      hypothesis,
      sourceId: `legacy-run:${run.id}`,
    })
    const optIds = group.map(o => o.id)
    const intvIds = group.map(o => o.interventionId).filter((x): x is string => !!x)
    appendTuningRefs(db, handle.actionId, { optRecordIds: optIds, interventionIds: intvIds, nodeIds: group.flatMap(o => o.params.map(p => p.nodeId)) }, `legacy-refs:${run.id}`)
    for (const o of group) {
      if (o.judge) {
        const assessment = interventionAssessment(db, o.interventionId)
        const judgment: TuningJudgment = {
          id: `j:${o.id}:${o.judge.at}`,
          optRecordId: o.id,
          ...(o.interventionId ? { interventionId: o.interventionId } : {}),
          nodeId: o.nodeId,
          nodeName: o.nodeName,
          verdict: o.judge.verdict,
          reason: o.judge.reason,
          by: o.judge.by,
          actor: o.judge.actor,
          at: o.judge.at,
          assessment,
        }
        appendJudgmentToRecords(db, { runId: run.id, optRecordId: o.id, interventionId: o.interventionId }, judgment)
        if (assessment) {
          appendAssessmentToRecords(db, { interventionId: o.interventionId, optRecordId: o.id }, assessment)
        }
      }
      if (o.status === 'rolled-back') {
        appendRollbackEvent(db, { runId: run.id, optRecordId: o.id, interventionId: o.interventionId }, { sourceId: `legacy-rollback:${o.id}` })
      }
    }
    if (getRecordById(db, handle.actionId)) {
      markLegacyComplete(db, handle.actionId)
      report.createdRuns++
      report.createdRecordIds.push(handle.actionId)
    }
  }

  // 2) 配方版本账本 → 定义 update/rollback（legacy）；只取真实 ledger 行，旧口径行不造归因。
  for (const recipe of recipeRepo.list()) {
    const rows = (recipe.paramsHistory ?? []).filter(h => h.ledger === true && h.version > 1).sort((a, b) => a.version - b.version)
    for (const row of rows) {
      report.scannedVersions++
      const existing = db.prepare(
        'SELECT id FROM tuning_records WHERE recipe_id = ? AND result_recipe_version = ? AND kind IN (\'update\',\'rollback\')',
      ).get(recipe.id, row.version) as { id: string } | undefined
      if (existing && alreadyCovered(db, existing.id)) {
        report.skippedExisting++
        continue
      }
      const prev = [...(recipe.paramsHistory ?? [])].filter(h => h.version < row.version).sort((a, b) => b.version - a.version)[0]
      if (!prev) {
        report.skippedIncomplete++
        continue
      }
      const changes = diffParams(prev.params, row.params)
      if (changes.length === 0) continue
      if (dryRun) {
        report.createdVersions++
        continue
      }
      const line = getDcwLineRepo().byId(recipe.lineId)
      const kind = /回退|revert|rollback/i.test(String(row.description ?? '')) ? 'rollback' : 'update'
      const trigger = row.by === 'user' || row.by === 'agent' || row.by === 'system' ? row.by : 'system'
      const actionId = legacyId(`version:${recipe.id}:${row.version}`)
      const handle = beginTuningAction(db, {
        actionId,
        kind,
        trigger,
        origin: 'legacy',
        lineId: recipe.lineId,
        productId: recipe.productId,
        recipeId: recipe.id,
        recipeName: recipe.name,
        environment: environmentFromLine(line),
        actor: { by: trigger, actor: row.actor ?? 'system', actorName: row.actorName ?? '' },
        baseRecipeVersion: prev.version,
        dispatchRecipeVersion: null,
        resultRecipeVersion: row.version,
        baselineParams: prev.params,
        windows: recipe.daqWindows,
        changes,
        hypothesis: '',
        rationale: String(row.description ?? ''),
        definitionStatus: 'committed',
        sourceEventKey: `legacy-version:${recipe.id}:${row.version}`,
        createdAt: row.at,
      })
      if (!handle) {
        report.skippedIncomplete++
        continue
      }
      appendDefinition(db, handle.actionId, {
        definitionStatus: 'committed',
        resultRecipeVersion: row.version,
        changes,
        rationale: String(row.description ?? ''),
        sourceId: `legacy-definition:${recipe.id}:v${row.version}`,
      })
      markLegacyComplete(db, handle.actionId)
      report.createdVersions++
      report.createdRecordIds.push(handle.actionId)
    }
  }
  return report
}
