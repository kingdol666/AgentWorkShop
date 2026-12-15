/**
 * RecipeRollBackManagerInternal —— 内部:事件广播
 * (拆分层,承 RecipeRollBackManagerViews;方法体与原文件逐行一致)
 */
import { RecipeRollBackManagerViews } from './views'
import type { OptimizationRecord } from '../../../../../shared/dcw-protocol'
import { getActiveLineRun } from '../line-run'
import { getAgentNodeBindingRepo } from '../../agents/node-bindings.repo'
import { getDcwRecipeRepo } from '../dcw-recipe.repo'

export abstract class RecipeRollBackManagerInternal extends RecipeRollBackManagerViews {
  protected resolvePolicy(nodeId: string, actor: string, scope?: { lineId?: string, recipeId?: string | null }): 'auto_rollback' | 'approve_rollback' | 'observe_only' {
    const repo = getAgentNodeBindingRepo()
    const policyOf = (bindings: ReturnType<typeof repo.byAgent>): 'auto_rollback' | 'approve_rollback' | null => {
      if (scope?.recipeId) {
        const rb = bindings.find(b => b.kind === 'recipe' && b.nodeId === scope.recipeId)
        if (rb) return rb.mode === 'manual' ? 'approve_rollback' : 'auto_rollback'
      }
      if (scope?.lineId) {
        const lb = bindings.find(b => b.kind === 'line-recipe' && b.nodeId === scope.lineId)
        if (lb) return lb.mode === 'manual' ? 'approve_rollback' : 'auto_rollback'
      }
      return null
    }
    if (actor && actor !== 'system') {
      const mine = repo.byAgent(actor)
      const recipePolicy = policyOf(mine)
      if (recipePolicy) return recipePolicy
      const binding = mine.find(b => b.kind === 'dcw' && b.nodeId === nodeId)
      if (binding)
        return binding.mode === 'manual' ? 'approve_rollback' : 'auto_rollback'
    }
    const recipePolicy = policyOf(repo.all())
    if (recipePolicy) return recipePolicy
    const anyBinding = repo.byNode(nodeId).find(b => b.kind === 'dcw')
    return anyBinding ? (anyBinding.mode === 'manual' ? 'approve_rollback' : 'auto_rollback') : 'observe_only'
  }

  /** 写咽喉单点入册后把干预台账行号挂回优化记录(判定时据此回填判定/经验/本体证据)。 */
  linkRecordIntervention(recordId: string, interventionId: string): void {
    this.repo.updateRecord(recordId, { interventionId })
  }

  protected markGoodFromRecord(record: OptimizationRecord): void {
    if (!record.recipeId)
      return
    const repo = getDcwRecipeRepo()
    // 配方试验批次记录在 OptimizationRecord.recipeRunId 上;标记良好必须指向该试验批次
    // (其 paramsSnapshot 是合并后的完整配方快照),而不是开跑主线批次。
    if (record.recipeRunId) {
      const trial = repo.runById(record.recipeRunId)
      if (trial && trial.recipeId === record.recipeId) {
        repo.markGood(record.recipeId, record.recipeRunId)
        return
      }
    }
    const run = getActiveLineRun(record.lineId)
    if (run && run.recipeId === record.recipeId)
      repo.markGood(record.recipeId, run.runId)
  }

  protected emit(event: 'opened' | 'judged' | 'closed' | 'rolled-back', record: OptimizationRecord): void {
    this.broadcast?.('dcw.optimization.changed', { event, record })
  }
}
