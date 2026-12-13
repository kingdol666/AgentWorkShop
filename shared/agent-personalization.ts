/**
 * Per-agent personalization, stored on the agent instance row and enforced server-side:
 * instructions are appended as a low-trust prompt block, capability switches are applied at both
 * tool injection and tool dispatch, and the memory switch uses the same gate as the disabled mode.
 */

export const AGENT_CUSTOM_INSTRUCTIONS_MAX_CHARS = 4000

/**
 * Tools an agent must keep: switching them off could strand the task lifecycle (receiving its
 * assignments, reading them, reporting progress or a result). Names must exist in the host tool
 * catalog; `tests/agent-personalization.test.ts` pins them.
 */
export const AGENT_PROTECTED_TOOLS: readonly string[] = [
  'poll_messages',
  'get_my_task_queue',
  'get_task_details',
  'report_progress',
  'complete_task',
  'refuse_task',
]

export interface AgentPersonalization {
  /** Custom instructions: off keeps the text without applying it (applies from the next turn). */
  customInstructions: { enabled: boolean, text: string }
  /** false = this agent reads and writes no memory (same gate as the disabled access mode). */
  memory: boolean
  /** false = knowledge-base tools are neither offered to nor callable by this agent. */
  knowledge: boolean
  /** Tool names switched off for this agent. Subtractive only; protected tools are rejected server-side. */
  disabledTools: string[]
}

export const DEFAULT_AGENT_PERSONALIZATION: AgentPersonalization = {
  customInstructions: { enabled: false, text: '' },
  memory: true,
  knowledge: true,
  disabledTools: [],
}

function recordOf(input: unknown): Record<string, unknown> {
  return input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {}
}

/** Total parser: unknown, legacy or corrupt input falls back to the defaults field by field. */
export function parseAgentPersonalization(input: unknown): AgentPersonalization {
  const src = recordOf(input)
  const customInstructions = recordOf(src.customInstructions)
  const text = typeof customInstructions.text === 'string' && customInstructions.text.length <= AGENT_CUSTOM_INSTRUCTIONS_MAX_CHARS
    ? customInstructions.text
    : ''
  return {
    customInstructions: { enabled: customInstructions.enabled === true && text.trim().length > 0, text },
    memory: src.memory !== false,
    knowledge: src.knowledge !== false,
    disabledTools: Array.isArray(src.disabledTools)
      ? [...new Set(src.disabledTools.filter((name): name is string => typeof name === 'string' && /^[a-z0-9_]{1,64}$/.test(name)))].sort()
      : [],
  }
}

export function parseAgentPersonalizationJson(json: string | null | undefined): AgentPersonalization {
  if (!json) return parseAgentPersonalization(null)
  try {
    return parseAgentPersonalization(JSON.parse(json))
  }
  catch {
    return parseAgentPersonalization(null)
  }
}

/** Tool names that must stay available to every agent. */
export function isAgentProtectedTool(toolName: string): boolean {
  return AGENT_PROTECTED_TOOLS.includes(toolName)
}

export function isKnowledgeTool(toolName: string): boolean {
  return toolName === 'kb_agent' || toolName === 'kb_agent_status' || /^kb_doc_/.test(toolName) || /^kb_space_/.test(toolName) || toolName === 'kb_catalog'
}
