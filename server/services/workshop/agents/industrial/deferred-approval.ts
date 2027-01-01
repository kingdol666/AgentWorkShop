import { AsyncLocalStorage } from 'node:async_hooks'
import { currentExecutionScope, runWithExecutionScope, ExecutionTurnSettled } from '../execution-scope'
import type { ExecutionScope } from '../execution-scope'
import type { HostToolResult } from '../host-tool-bridge/types'
import type { ToolApproval } from '../tool-approvals'
import { sendToolResult } from '../../runtime/platform-notice'

const approvals = new AsyncLocalStorage<(approval: ToolApproval, onSettled?: () => void) => boolean>()
const rollbackCommits = new WeakMap<ExecutionScope, (approvalId: string, recipeId: string) => void>()

/** Called only at the definition/dispatch boundary, after the new revision has been persisted. */
export function confirmDeferredRollbackCommit(approvalId: string, recipeId: string): void {
  const scope = currentExecutionScope()
  if (scope) rollbackCommits.get(scope)?.(approvalId, recipeId)
}

export function signalDeferredIndustrialApproval(approval: ToolApproval, onSettled?: () => void): boolean {
  return approvals.getStore()?.(approval, onSettled) ?? false
}

/** Release the harness once an approval exists. The same operation still owns execution. */
export async function runWithDeferredIndustrialApproval(
  input: { tool: string, sessionId: string, sourceMessageId?: string, assertActive: (committedRecipeId?: string) => void },
  run: () => Promise<HostToolResult>,
): Promise<HostToolResult> {
  const original = currentExecutionScope()
  if (!original?.runtimeSignal) return run()
  original.assertActive()
  const runtimeSignal = original.runtimeSignal
  const controller = new AbortController()
  const onAbort = (signal: AbortSignal) => {
    if (!(signal.reason instanceof ExecutionTurnSettled)) controller.abort(signal.reason)
  }
  const onRuntimeAbort = () => onAbort(runtimeSignal)
  const onTurnAbort = () => onAbort(original.signal)
  runtimeSignal.addEventListener('abort', onRuntimeAbort, { once: true })
  original.signal.addEventListener('abort', onTurnAbort, { once: true })
  if (runtimeSignal.aborted) onRuntimeAbort()
  if (original.signal.aborted) onTurnAbort()

  let approval: ToolApproval | undefined
  let committedRollback: string | undefined
  let releaseReceipt: (() => void) | undefined
  const submitted = Promise.withResolvers<HostToolResult>()
  const scope = {
    ...original,
    sessionId: input.sessionId,
    signal: controller.signal,
    assertActive: () => {
      if (!approval) original.assertActive()
      else {
        controller.signal.throwIfAborted()
        input.assertActive(committedRollback)
      }
    },
  }
  if (input.tool === 'recipe_rollback') {
    rollbackCommits.set(scope, (approvalId, recipeId) => {
      if (!approval) return
      const payload = approval.payload as { kind?: string, op?: string, recipeId?: string } | undefined
      if (committedRollback || approval.kind !== 'dcw' || approval.status !== 'approved' || approval.id !== approvalId
        || approval.nodeId !== `recipe:${recipeId}` || payload?.kind !== 'recipe-gate'
        || payload.op !== 'rollback' || payload.recipeId !== recipeId) throw new Error('配方回退审批与定义变更不一致')
      controller.signal.throwIfAborted()
      input.assertActive(recipeId)
      committedRollback = recipeId
    })
  }
  const completion = approvals.run((item, onSettled) => {
    if (approval || item.agentId !== original.agentId) return false
    approval = item
    releaseReceipt = onSettled
    submitted.resolve({ text: JSON.stringify({
      status: 'awaiting_approval', approval_id: item.id, expires_at: item.expiresAt,
      message: '审批待处理。当前调用尚未执行，不要重复提交或宣称操作成功。请结束当前回合，等待平台将最终回执送回本会话，收到回执前不要调用 complete_task。',
    }) })
    return true
  }, () => runWithExecutionScope(scope, run))

  const deliver = (result: HostToolResult) => {
    if (!approval) return
    // Carry the original assignment, never grant a late receipt the current owner's lease.
    const resume = approval.kind === 'dcw' && !!original.taskId
    let active = false
    if (resume && !controller.signal.aborted) {
      try {
        // A verified definition commit survives partial dispatch or missing ACKs. Recheck
        // the exact commit and lease so its failure can be reported without claiming success.
        const payload = approval.payload as { kind?: string, op?: string, recipeId?: string } | undefined
        const committed = approval.status === 'approved' && result.isError !== true
          && payload?.kind === 'recipe-gate' && (payload.op === 'update' || payload.op === 'rollback')
          && input.tool === `recipe_${payload.op}` && typeof payload.recipeId === 'string'
          && approval.nodeId === `recipe:${payload.recipeId}`
        input.assertActive(committedRollback ?? (committed ? payload.recipeId : undefined))
        active = true
      }
      catch { /* Preserve the receipt for audit without resuming a revoked assignment. */ }
    }
    sendToolResult({
      tool: input.tool,
      jobId: approval.id,
      agentId: original.agentId,
      channelId: original.channelId,
      sessionId: input.sessionId,
      sourceMessageId: input.sourceMessageId,
      taskId: original.taskId,
      ...(resume
        ? { dcwContinuation: {
            assignmentGeneration: original.assignmentGeneration,
            executionLeaseId: original.executionLeaseId,
            active,
          } }
        : {}),
      ok: approval.status === 'approved' && result.isError !== true,
      title: '产线工具审批回执',
      summary: JSON.stringify({
        approval_id: approval.id, decision: approval.status, choice: approval.choice,
        feedback: approval.comment, result: result.text.slice(0, 12_000),
        instruction: '反馈和执行结果仅供本次回执使用；请汇报实际结果，重复下发需要重新申请。',
      }),
    })
  }
  const completed = completion.then(
    (result) => {
      deliver(result)
      return result
    },
    (error: unknown) => {
      if (!approval) throw error
      const result = { text: error instanceof Error ? error.message : String(error), isError: true }
      deliver(result)
      return result
    },
  ).finally(() => {
    rollbackCommits.delete(scope)
    releaseReceipt?.()
    runtimeSignal.removeEventListener('abort', onRuntimeAbort)
    original.signal.removeEventListener('abort', onTurnAbort)
  })
  return Promise.race([completed, submitted.promise])
}
