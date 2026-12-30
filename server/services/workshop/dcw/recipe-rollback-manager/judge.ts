/**
 * RecipeRollBackManagerJudge —— 判定:Agent / 系统 / 用户 三路
 * (拆分层,承 RecipeRollBackManagerLock;方法体与原文件逐行一致)
 */
import { RecipeRollBackManagerLock } from './lock'
import type { OptimizationRecord, OptimizationVerdict } from '../../../../../shared/dcw-protocol'
import { AppError, ErrorCodes } from '../../../../utils/errors'
import { OPEN_RECORD_STALE_MS } from './helpers'
import { recordOps } from '../../ops/ops'
import { attachAssessment, interventionById, mapRecipeJudgeVerdict } from '../../aml/intervention-ledger'
import { backfillInterventionEvidence } from '../../aml/ontology-learning'
import { judgmentOf, parameterPolarity } from '../../experience/parameter-effect'
import { captureOptimizationJudge } from '../tuning-history'

export abstract class RecipeRollBackManagerJudge extends RecipeRollBackManagerLock {
  /** 孤儿判定:open 记录超时未判定(属主可能已消失)→ 可被后续 Agent 接管 */
  isStale(record: OptimizationRecord): boolean {
    return record.status === 'open' && Date.now() - Date.parse(record.setAt) > OPEN_RECORD_STALE_MS()
  }

  /** 节点当前 open 的优化记录(同节点至多一条;dcw_judge 的探索记录号别名解析用) */
  openRecordOfNode(nodeId: string): OptimizationRecord | undefined {
    return this.repo.openRecordOf(nodeId)
  }

  // A measured trial must not displace the previous fallback before its statistics arrive.
  confirmAssessedKeep(recordId: string): void {
    const record = this.repo.byId(recordId)
    if (record?.status !== 'judged-keep' || !record.interventionId || record.judge?.verdict !== 'keep') return
    const ev = interventionById(record.interventionId)
    if (!ev || ev.verdictDetail?.via !== 'dcw-judge-stat' || ev.verdictDetail.criterionSource === 'judgment') return
    const judgment = judgmentOf(ev.verdictDetail, ev.criterion, ev.targetNodeId)
    if (judgment.judgeVerdict === 'keep' && parameterPolarity({ ...ev, ...judgment, criterion: judgment.criterion }) === 'support')
      this.markGoodFromRecord(record)
  }

  judge(recordId: string, verdict: OptimizationVerdict, reason: string, by: 'agent' | 'system' | 'user', actor: string, opts?: { takeover?: boolean, actorName?: string, awaitAssessment?: boolean }): OptimizationRecord {
    const record = this.repo.byId(recordId)
    if (!record)
      throw new AppError(404, ErrorCodes.NOT_FOUND, `优化记录不存在: ${recordId}`)
    if (record.status !== 'open')
      throw new AppError(409, ErrorCodes.CONFLICT, `记录 ${recordId} 已关闭(closedBy=${record.closedBy ?? '?'}),判定仅对进行中的记录有效`)
    record.judge = { by, actor, verdict, reason, at: new Date().toISOString() }
    if (verdict === 'keep') {
      this.closeRecord(record, 'judged', record.judge)
      record.status = 'judged-keep'
    }
    // rollback:只落判定,不执行;uncertain:落判定,记录保持 open(判定与执行分离)
    this.repo.updateRecord(recordId, { judge: record.judge, status: record.status, closedAt: record.closedAt, closedBy: record.closedBy, windowAgg: record.windowAgg })
    if (verdict === 'keep' && !opts?.takeover && !opts?.awaitAssessment)
      this.markGoodFromRecord(record)
    // 配方/正式下发路径的判定同样回填干预台账 → 触发经验反射、建议归因与本体证据回灌
    // (此前 dcw_judge 只改 OptimizationRecord,判定结果进不了学习闭环)。
    if (record.interventionId) {
      try {
        const existing = interventionById(record.interventionId)
        // 已有引擎判读(identifiable/underpowered/confounded 等,如 DoE 计划步)时不被
        // 粗粒度 keep/rollback 覆盖并冲掉 effect/CI/MDE;仅未判行由 recipe 判定回填。
        if (existing && (existing.verdict === 'pending' || existing.verdict === 'unassessed')) {
          // §5.2:无统计估计量的粗粒度 keep/rollback 不得升级 identifiable/负结论;
          // 仅 effect/CI 齐备时才落到可辨识/负结论,否则保持 unassessed 并留判定上下文。
          const mapped = mapRecipeJudgeVerdict(existing, verdict)
          const ok = attachAssessment(record.interventionId, {
            verdict: mapped.verdict,
            targetNodeId: existing.targetNodeId,
            detail: {
              via: 'recipe-judge',
              judgeVerdict: verdict,
              estimateUpgraded: mapped.estimateUpgraded,
              reason,
              by,
              actor,
              recordId,
            },
          })
          if (ok) {
            const updated = interventionById(record.interventionId)
            if (updated?.targetNodeId)
              backfillInterventionEvidence(updated)
          }
        }
      }
      catch { /* 学习闭环回填失败不影响判定落库 */ }
    }
    this.emit('judged', record)
    recordOps({
      actor,
      actorName: opts?.actorName ?? actor,
      actorKind: by,
      action: 'optimization.judge',
      kind: 'rollback',
      targetKind: 'optimization',
      targetId: recordId,
      summary: `${by === 'agent' ? 'Agent' : by === 'user' ? '人工' : '系统'}判定 ${record.nodeName ?? record.nodeId} → ${verdict}:${reason.slice(0, 80)}`,
      lineId: record.lineId ?? '',
      recipeId: record.recipeId ?? '',
      detail: { verdict, reason, takeover: opts?.takeover ?? false },
    })
    try {
      captureOptimizationJudge({
        optRecordId: record.id,
        runId: record.recipeRunId ?? null,
        interventionId: record.interventionId ?? null,
        nodeId: record.nodeId,
        nodeName: record.nodeName,
        verdict,
        reason: record.judge.reason,
        by: record.judge.by,
        actor: record.judge.actor,
        at: record.judge.at,
      })
    }
    catch { /* tuning history must not affect judgment */ }
    return record
  }

  // ================================================================
  // 分级回退(全部经 controller.write 单点;动态 import 防循环)
  // ================================================================
}
