import { AsyncLocalStorage } from 'node:async_hooks'

/** Normal completion of a harness turn. The session may still have approved work to execute. */
export class ExecutionTurnSettled extends Error {}

/**
 * Trusted server-side scope for one turn. Task lease fields are present only
 * when a validated assignment or supervision root supplies them.
 */
export interface ExecutionScope {
  readonly taskId?: string
  readonly agentId: string
  readonly channelId: string
  /** 当前会话（批次 N：写尝试/干预台账的 session 归因；非授权依据） */
  readonly sessionId?: string
  /** Server-recorded mailbox message that initiated the turn. */
  readonly sourceMessageId?: string
  readonly assignmentGeneration?: number
  readonly executionLeaseId?: string
  readonly signal: AbortSignal
  readonly runtimeSignal?: AbortSignal
  /** 租约/预算校验；complete_task 可只校验租约（完成不是新的派发/写入） */
  readonly assertActive: (opts?: { allowBudgetExhausted?: boolean }) => void
}

const storage = new AsyncLocalStorage<ExecutionScope | undefined>()

export function currentExecutionScope(): ExecutionScope | undefined {
  return storage.getStore()
}

export function runWithExecutionScope<T>(scope: ExecutionScope | undefined, fn: () => T): T {
  // An unscoped call must not inherit the caller's ambient authority.
  return storage.run(scope, fn)
}
