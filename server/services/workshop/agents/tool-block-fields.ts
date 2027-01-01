import {
  AGENT_TOOL_CALL_ID_MAX,
  AGENT_TOOL_TODO_MAX,
  AGENT_TOOL_TODO_TEXT_MAX,
  type AgentToolBlock,
  type AgentToolTodo,
} from '@/shared/agent-blocks'

const PLAN_FIELDS = new Map([
  ['todo', 'todos'],
  ['todowrite', 'todos'],
  ['todo_write', 'todos'],
  ['write_todos', 'todos'],
  ['update_plan', 'plan'],
])

function objectOf(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function planField(tool: string): string | undefined {
  return typeof tool === 'string' ? PLAN_FIELDS.get(tool.toLowerCase()) : undefined
}

export function isPlanTool(tool: string): boolean {
  return planField(tool) !== undefined
}

export function toolCallFields(id: unknown): Pick<AgentToolBlock, 'callId'> {
  return typeof id === 'string' && id.length > 0 && id.length <= AGENT_TOOL_CALL_ID_MAX && !/[^\w.:|-]/.test(id)
    ? { callId: id }
    : {}
}

// Only inspect labels from the explicit checklist schema. Drop the entire label on a
// sensitive match, before clipping; never use these checks to authorize raw output.
const PRIVATE_LABEL = [
  /\b(?:api[ _-]?key|access[ _-]?key|secret|password|passwd|token|cookie|authorization)\b\s*["'`]?\s*(?:[:=]|\bis\b)/i,
  /\bbearer\s+\S|\b(?:sk[-_]|gh[pousr]_|xox[baprs]-|AKIA|eyJ)[\w-]{8,}|\b[\w+/-]{32,}\b/i,
  /\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b|\b(?:\d[ -]*?){13,19}\b/i,
  /:\/\/|(?:^|\s)(?:[A-Z]:\\|~?\/|\.\.?[\\/]|\\\\)|(?:^|[\\/\s])\.env\b/i,
  /\b(?:system|developer|internal)\s+prompt\b|[<>{}`\p{Cc}\p{Cf}]/iu,
]

function todoOf(value: unknown): AgentToolTodo | undefined {
  const row = objectOf(value)
  const status = row?.status
  if (status !== 'pending' && status !== 'in_progress' && status !== 'completed') return undefined
  const label = row?.content ?? row?.step ?? row?.text
  if (typeof label !== 'string') return undefined
  if (label.length > 4096) return { text: '[已省略]', status }
  const text = label.replace(/\s+/gu, ' ').trim()
  if (PRIVATE_LABEL.some(pattern => pattern.test(text))) return { text: '[已省略]', status }
  if (!text) return undefined
  return {
    text: text.length > AGENT_TOOL_TODO_TEXT_MAX ? `${text.slice(0, AGENT_TOOL_TODO_TEXT_MAX - 1)}…` : text,
    status,
  }
}

function collectTodos(groups: readonly unknown[][]): AgentToolTodo[] | undefined {
  const todos: AgentToolTodo[] = []
  let remaining = AGENT_TOOL_TODO_MAX * 2
  let hasSnapshot = true
  for (const group of groups) {
    for (const row of group.slice(0, remaining)) {
      remaining--
      const item = todoOf(row)
      if (item) todos.push(item)
      else if (objectOf(row)?.status !== 'abandoned') hasSnapshot = false
      if (todos.length >= AGENT_TOOL_TODO_MAX) return todos
    }
    if (remaining === 0) break
  }
  // Empty and all-abandoned lists clear the visible snapshot; malformed input does not.
  return todos.length || hasSnapshot ? todos : undefined
}

export function toolStartTodos(tool: string, args: unknown): Pick<AgentToolBlock, 'todos'> {
  const key = planField(tool)
  const list = key && objectOf(args)?.[key]
  // Native OMP operations can be partial updates (e.g. append/done); only its
  // result has a complete snapshot. Other recognized tools accept full lists.
  const todos = Array.isArray(list) ? collectTodos([list]) : undefined
  return todos ? { todos } : {}
}

function toolResultTodos(tool: string, result: unknown): AgentToolTodo[] | undefined {
  const key = planField(tool)
  if (!key) return undefined
  const body = objectOf(result)
  const details = objectOf(body?.details)
  if (tool.toLowerCase() === 'todo' && Array.isArray(details?.phases)) {
    const phaseRows = details.phases.slice(0, AGENT_TOOL_TODO_MAX).map(phase => objectOf(phase)?.tasks)
    if (phaseRows.every(Array.isArray)) return collectTodos(phaseRows)
    return undefined
  }
  const list = details?.[key] ?? body?.[key]
  return Array.isArray(list) ? collectTodos([list]) : undefined
}

/** Project statistics only. Native/host output, details.summary and error text
 * are tool/model data with no user-visible provenance. Never serialize them. */
export function toolResultFields(tool: string, result: unknown, isError: boolean): Pick<AgentToolBlock, 'resultPreview' | 'resultSummary' | 'todos'> {
  const todos = isError ? undefined : toolResultTodos(tool, result)
  if (todos) return { todos, resultPreview: `待办摘要：${todos.length} 项`, resultSummary: { kind: 'checklist', count: todos.length } }
  if (typeof result === 'string') {
    return result ? { resultPreview: `文本结果（${result.length} 字符）`, resultSummary: { kind: 'text', count: result.length } } : {}
  }
  const content = Array.isArray(result) ? result : objectOf(result)?.content
  if (Array.isArray(content)) return { resultPreview: `结果条目：${content.length} 项`, resultSummary: { kind: 'items', count: content.length } }
  return result != null ? { resultPreview: '已返回结构化结果', resultSummary: { kind: 'structured' } } : {}
}

// Only project known platform outcomes. Neither the arbitrary model-visible message
// nor any approval identifiers, arguments or nested details are safe for the timeline.
const CONTROL_TOOLS = new Set([
  'recipe_create', 'recipe_update', 'recipe_apply', 'recipe_trial', 'recipe_rollback', 'recipe_propose',
  'line_start', 'line_stop', 'dcw_judge', 'optimization_explore',
])

export function toolEndFields(tool: string, result: unknown, isError: boolean) {
  if (CONTROL_TOOLS.has(tool)) {
    const body = objectOf(result)
    const content = Array.isArray(result) ? result : body?.content
    const part = Array.isArray(content) && content.length === 1 ? objectOf(content[0]) : undefined
    const raw = typeof result === 'string' ? result : part?.type === 'text' ? part.text : undefined
    const text = typeof raw === 'string' && raw.length <= 4096 ? raw.trim() : ''
    if (isError && text.startsWith('稳态保护：')) {
      const reason = /^稳态保护：稳态信号 #\d{1,4}：全窗极差超限$/.test(text)
        ? '稳态保护：全窗极差超限'
        : text.startsWith('稳态保护：调节间隔至少') ? '稳态保护：调节间隔未满足' : '稳态保护：下发条件未满足'
      return { status: 'error' as const, errorText: reason, resultPreview: reason, text: `🔧 ${tool} ❌ 失败: ${reason}` }
    }
    if (!isError) {
      let receipt = body
      if (text.startsWith('{')) {
        try {
          receipt = objectOf(JSON.parse(text))
        }
        catch { /* Keep unrecognized output opaque. */ }
      }
      if (receipt?.status === 'awaiting_approval' && typeof receipt.approval_id === 'string' && receipt.approval_id) {
        return { status: 'unknown' as const, errorText: null, resultPreview: '待审批，尚未执行', text: `🔧 ${tool} ⏳ 待审批，尚未执行` }
      }
    }
  }
  const fields = toolResultFields(tool, result, isError)
  const summary = fields.resultPreview
  return {
    ...fields, status: isError ? 'error' as const : 'ok' as const, errorText: null,
    text: `🔧 ${tool} ${isError ? '❌ 失败' : '✅ 完成'}${summary ? ': ' + summary : ''}`,
  }
}
