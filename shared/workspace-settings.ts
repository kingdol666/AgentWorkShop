/**
 * Owner-only Workspace runtime settings. Unlike display settings these DO participate in agent and
 * session runtime, and every value is enforced server-side (memory access, knowledge tools, prompts).
 */

export const WORKSPACE_MEMORY_MODES = ['inherit', 'workspace', 'disabled'] as const
export type WorkspaceMemoryMode = typeof WORKSPACE_MEMORY_MODES[number]

export const WORKSPACE_KNOWLEDGE_MODES = ['inherit', 'workspace'] as const
export type WorkspaceKnowledgeMode = typeof WORKSPACE_KNOWLEDGE_MODES[number]

/** Longer instruction text is rejected server-side; the UI shows the same limit. */
export const WORKSPACE_INSTRUCTIONS_MAX_CHARS = 4000

export interface WorkspaceSettings {
  /**
   * inherit = channel/session policy only (legacy behaviour).
   * workspace = cross-channel memory reads stay inside the channels mounted in this Workspace.
   * disabled = sessions bound to this Workspace read and write no memory.
   * Turning memory off never deletes stored rows.
   */
  memory: { mode: WorkspaceMemoryMode }
  /**
   * enabled = this Workspace owns a knowledge library on the knowledge service.
   * mode workspace = only that library is reachable; inherit = it is added to the existing libraries.
   */
  knowledge: { enabled: boolean, mode: WorkspaceKnowledgeMode }
  /** Low-trust guidance appended to every turn in this Workspace; it never overrides system rules. */
  instructions: { enabled: boolean, text: string }
}

export const DEFAULT_WORKSPACE_SETTINGS: WorkspaceSettings = {
  memory: { mode: 'inherit' },
  knowledge: { enabled: false, mode: 'inherit' },
  instructions: { enabled: false, text: '' },
}

function recordOf(input: unknown): Record<string, unknown> {
  return input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {}
}

function oneOf<const T extends readonly string[]>(values: T, input: unknown, fallback: T[number]): T[number] {
  return values.includes(input as T[number]) ? input as T[number] : fallback
}

function textOf(input: unknown, maxChars: number): string {
  return typeof input === 'string' && input.length <= maxChars ? input : ''
}

/** Total parser: unknown, legacy or corrupt input falls back to the defaults field by field. */
export function parseWorkspaceSettings(input: unknown): WorkspaceSettings {
  const src = recordOf(input)
  const memory = recordOf(src.memory)
  const knowledge = recordOf(src.knowledge)
  const instructions = recordOf(src.instructions)
  return {
    memory: { mode: oneOf(WORKSPACE_MEMORY_MODES, memory.mode, DEFAULT_WORKSPACE_SETTINGS.memory.mode) },
    knowledge: {
      enabled: knowledge.enabled === true,
      mode: oneOf(WORKSPACE_KNOWLEDGE_MODES, knowledge.mode, DEFAULT_WORKSPACE_SETTINGS.knowledge.mode),
    },
    instructions: {
      enabled: instructions.enabled === true && textOf(instructions.text, WORKSPACE_INSTRUCTIONS_MAX_CHARS).trim().length > 0,
      text: textOf(instructions.text, WORKSPACE_INSTRUCTIONS_MAX_CHARS),
    },
  }
}

export function parseWorkspaceSettingsJson(json: string | null | undefined): WorkspaceSettings {
  if (!json) return parseWorkspaceSettings(null)
  try {
    return parseWorkspaceSettings(JSON.parse(json))
  }
  catch {
    return parseWorkspaceSettings(null)
  }
}

/** Deterministic per-Workspace library name on the knowledge service (id characters are kept as-is). */
export function workspaceKnowledgeLibraryName(workspaceId: string): string {
  const safe = workspaceId.replace(/[^A-Za-z0-9_-]/g, '')
  return safe ? `aw-ws-${safe}` : ''
}
