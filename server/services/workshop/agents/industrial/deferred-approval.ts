import { AsyncLocalStorage } from 'node:async_hooks'
import { currentExecutionScope, runWithExecutionScope, ExecutionTurnSettled } from '../execution-scope'
import type { HostToolResult } from '../host-tool-bridge/types'
import type { ToolApproval } from '../tool-approvals'
import { sendToolResult } from '../../runtime/platform-notice'

const approvals = new AsyncLocalStorage<(approval: ToolApproval, onSettled?: () => void) => boolean>()

export function signalDeferredIndustrialApproval(approval: ToolApproval, onSettled?: () => void): boolean {
  return approvals.getStore()?.(approval, onSettled) ?? false
}

/** Release the harness once an approval exists. The same operation still owns execution. */
export async function runWithDeferredIndustrialApproval(
  input: { tool: string, sessionId: string, sourceMessageId?: string, assertActive: () => void },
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
        input.assertActive()
      }
    },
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
    sendToolResult({
      tool: input.tool,
      jobId: approval.id,
      agentId: original.agentId,
      channelId: original.channelId,
      sessionId: input.sessionId,
      sourceMessageId: input.sourceMessageId,
      taskId: original.taskId,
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
    releaseReceipt?.()
    runtimeSignal.removeEventListener('abort', onRuntimeAbort)
    original.signal.removeEventListener('abort', onTurnAbort)
  })
  return Promise.race([completed, submitted.promise])
}
