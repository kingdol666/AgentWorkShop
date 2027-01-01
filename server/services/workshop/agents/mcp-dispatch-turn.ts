import { randomUUID } from 'node:crypto'
import { currentExecutionScope, type ExecutionScope } from './execution-scope'

type Dispatch = (tool: string, args: Record<string, unknown>) => Promise<{ text: string, isError?: boolean }>
interface DispatchTurn {
  scope: ExecutionScope
  deliveryListed?: boolean
  sessionId: string | null
  role: 'lead' | 'worker'
  dispatch: Dispatch
}

// One process per leased assignment. Never resolve a grant from the agent token alone.
const turns = new Map<string, DispatchTurn>()
const keys = new WeakMap<ExecutionScope, string>()

export function openMcpDispatchTurn(scope: ExecutionScope, sessionId: string | null, role: 'lead' | 'worker', dispatch: Dispatch): void {
  scope.assertActive()
  if (!scope.taskId || !scope.executionLeaseId || !Number.isSafeInteger(scope.assignmentGeneration)
    || (role === 'lead' && !sessionId) || scope.signal.aborted || keys.has(scope)) throw new Error('invalid MCP dispatch turn')
  const key = randomUUID()
  turns.set(key, { scope, sessionId, role, dispatch })
  keys.set(scope, key)
  scope.signal.addEventListener('abort', () => {
    turns.delete(key)
    keys.delete(scope)
  }, { once: true })
}

/** Only the server launch context receives the ephemeral value. Never persist it in config or prompts. */
export function mcpDispatchEnv(agentId: string): Record<string, string> {
  const scope = currentExecutionScope()
  const key = scope?.agentId === agentId && keys.get(scope)
  return key ? { AW_MCP_DISPATCH_TURN: key } : {}
}

// Some ACP clients discover servers only on the first prompt. Check at the
// end of the turn, and only for a live assignment, never for chat or abort.
export function missingMcpDeliveryTool(agentId: string): boolean {
  const scope = currentExecutionScope()
  const key = scope?.agentId === agentId && keys.get(scope)
  const turn = key && turns.get(key)
  return !!turn && !turn.deliveryListed
}

export function resolveMcpDispatch(key: string | undefined, member: {
  id: string
  channelId: string
  role: string
  sessionId?: string | null
  sessionRole?: string | null
}) {
  const turn = key && turns.get(key)
  if (!turn || turn.sessionId !== (member.sessionId ?? null)
    || turn.role !== (member.sessionRole ?? member.role) || member.role !== 'worker'
    || turn.scope.agentId !== member.id || turn.scope.channelId !== member.channelId
    || turn.scope.signal.aborted) return
  try {
    // The per-tool gate below still enforces the budget except when settling a completed task.
    turn.scope.assertActive({ allowBudgetExhausted: true })
  }
  catch { return undefined }
  const allows = (tool: string) => tool === 'report_progress' || tool === 'complete_task'
    || tool === 'send_message_to_agent' || tool === 'broadcast_message' || tool === 'poll_messages'
    || ((tool === 'dispatch_task' || tool === 'supersede_task') && turn.role === 'lead' && !!turn.sessionId)
  return {
    allows,
    noteListed(tools: readonly { name: string }[]) {
      turn.deliveryListed = tools.some(tool => tool.name === 'complete_task')
    },
    async invoke(tool: string, args: Record<string, unknown>) {
      if (!allows(tool) || turn.scope.signal.aborted) return { text: '当前执行回合无权使用该工具。', isError: true }
      turn.scope.assertActive({ allowBudgetExhausted: tool === 'complete_task' })
      const ids = tool === 'dispatch_task' || tool === 'supersede_task'
        ? [args.parent_task_id, args.parentTaskId]
        : tool === 'report_progress' || tool === 'complete_task' ? [args.task_id, args.taskId] : []
      if (ids.some(id => id != null && id !== turn.scope.taskId)) {
        return { text: '目标任务与当前执行租约不一致。', isError: true }
      }
      return turn.dispatch(tool, args)
    },
  }
}
