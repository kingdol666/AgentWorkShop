import { isAgentToolBlock, normalizeToolLine, type AgentToolBlock } from '#shared/agent-blocks'
import type { AepEnvelope } from '#shared/workshop-protocol'

export interface ToolCallRow {
  seq: number
  tool: string
  harness: string
  callId?: string
  state: 'running' | 'ok' | 'error' | 'unknown'
  args: string | null
  result: string | null
  resultSummary?: AgentToolBlock['resultSummary']
  todos: AgentToolBlock['todos']
}

export function structuredTool(event: AepEnvelope): AgentToolBlock | null {
  if (event.type !== 'agent.block') return null
  const { block } = event.payload as { block?: unknown }
  return isAgentToolBlock(block) ? block : null
}

export function toolFrame(event: AepEnvelope): AgentToolBlock | null {
  if (event.type === 'agent.status.message') {
    return normalizeToolLine(String((event.payload as { text?: string }).text ?? '').trim())
  }
  return structuredTool(event)
}

export function pendingLegacyCalls(rows: ToolCallRow[], tool: AgentToolBlock): ToolCallRow[] {
  return rows.filter(row => !row.callId && row.state === 'running' && row.tool === tool.tool
    && (!row.harness || !tool.harness || row.harness === tool.harness))
}

/** Replay and live frames pass through the same invocation reducer. */
export function projectToolCalls(events: AepEnvelope[]): ToolCallRow[] {
  const rows: ToolCallRow[] = []
  const calls = new Map<string, ToolCallRow>()
  for (const event of events) {
    const block = toolFrame(event)
    if (!block) continue
    const callId = block.callId ? JSON.stringify([block.harness, block.callId]) : undefined
    let row = callId ? calls.get(callId) : undefined
    if (!callId && block.phase === 'end') {
      const pending = pendingLegacyCalls(rows, block)
      if (pending.length === 1) row = pending[0]
    }
    if (!row) {
      row = { seq: event.seq, tool: block.tool, harness: block.harness, callId: block.callId, state: 'running', args: null, result: null, todos: undefined }
      rows.push(row)
      if (callId) calls.set(callId, row)
    }
    if (block.argsPreview) row.args = block.argsPreview
    if (block.phase === 'end') {
      row.state = block.status === 'ok' || block.status === 'error' ? block.status : 'unknown'
      row.result = block.resultPreview ?? row.result
      row.resultSummary = block.resultSummary ?? row.resultSummary
    }
    if (block.todos) row.todos = block.todos
  }
  return rows
}
