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
  errorText?: string | null
  resultSummary?: AgentToolBlock['resultSummary']
  todos: AgentToolBlock['todos']
  /** 工作区相对文件路径（仅 read/edit/write 工具，服务端已做根内与敏感名过滤） */
  filePath?: string
  fileOp?: AgentToolBlock['fileOp']
  diff?: string
  diffTruncated?: boolean
  additions?: number
  deletions?: number
  /** 结束帧序号:完成态耗时 = 该帧时间 − 开始帧时间;运行中无值 */
  endSeq?: number
}

/** 与生产端 argsPreview 上限一致;重放/损坏载荷不放大显示面 */
const ARGS_PREVIEW_MAX = 200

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
export function projectToolCalls(events: AepEnvelope[], settled = false): ToolCallRow[] {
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
    if (block.argsPreview) row.args = block.argsPreview.slice(0, ARGS_PREVIEW_MAX)
    if (block.filePath) row.filePath = block.filePath
    if (block.fileOp) row.fileOp = block.fileOp
    if (block.diff !== undefined) row.diff = block.diff
    if (block.diffTruncated !== undefined) row.diffTruncated = block.diffTruncated
    if (block.additions !== undefined) row.additions = block.additions
    if (block.deletions !== undefined) row.deletions = block.deletions
    if (block.phase === 'end') {
      row.state = block.status === 'ok' || block.status === 'error' ? block.status : 'unknown'
      row.endSeq = event.seq
      row.result = block.resultPreview ?? row.result
      row.errorText = block.errorText ?? row.errorText
      row.resultSummary = block.resultSummary ?? row.resultSummary
    }
    if (block.todos) row.todos = block.todos
  }
  // A terminal turn without a matching tool result cannot establish success.
  if (settled) {
    for (const row of rows) {
      if (row.state === 'running') row.state = 'unknown'
    }
  }
  return rows
}
