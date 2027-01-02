import { computed, ref, watch, type Ref } from 'vue'
import { apiFetch } from '@/app/composables/workshop/apiClient'
import { apiErrorMessage } from '@/app/utils/api-error'
import type { AgentContextStats } from '#shared/workshop-protocol'
import type { CommandItem } from '@/app/utils/session-commands'
import type { IdeWorkspaceContext } from '@/app/composables/workshop/ide-types'
import type { WorkspaceMentionRef } from '@/app/composables/workshop/workspace-mentions'
import { useWorkshopApi, type SessionAgentMemberDto, type SessionRuntimeDto } from '@/app/composables/workshop/useWorkshopApi'

export interface ChatAttachment {
  id: string
  name: string
  size: number
  mimeType: string
}

export interface SessionSkill {
  id: string
  name: string
  description: string
  source: string
  origin?: string
  path?: string
}

export function sessionSkillItems(skills: SessionSkill[]): CommandItem[] {
  return skills.map(skill => ({
    id: `skill:${skill.id}`,
    label: `/${skill.name}`,
    description: skill.origin ? `${skill.origin} · ${skill.id.slice(-8)} · ${skill.description}` : skill.description,
    group: 'skills',
    skill,
  }))
}

export function useComposerSkillCatalog(base: string | Readonly<Ref<string>>, target: Readonly<Ref<string | undefined>>) {
  const skills = ref<SessionSkill[]>([])
  const loading = ref(false)
  const error = ref(false)
  let request = 0
  watch([() => typeof base === 'string' ? base : base.value, target], () => {
    ++request
    skills.value = []
    loading.value = false
    error.value = false
  }, { flush: 'sync' })

  async function load(): Promise<void> {
    const version = ++request
    const agentId = target.value
    if (!agentId) return
    loading.value = true
    error.value = false
    try {
      const result = await apiFetch<{ skills: SessionSkill[] }>({
        base: typeof base === 'string' ? base : base.value,
        path: `/skills?toAgentId=${encodeURIComponent(agentId)}`,
      })
      if (version === request) skills.value = result.skills
    }
    catch {
      if (version === request) {
        skills.value = []
        error.value = true
      }
    }
    finally {
      if (version === request) loading.value = false
    }
  }

  return { skills, loading, error, load }
}

interface ContextResponse {
  agentId: string
  harness: string
  capabilities: { contextStats: boolean, compact: boolean }
  context: AgentContextStats | null
}

export const composerCommands = ['task', 'goal', 'workflow', 'loop', 'context', 'compact', 'harness', 'model', 'skill', 'skills', 'new', 'help'] as const
export type ComposerCommand = typeof composerCommands[number]
export type SessionTaskMode = 'goal' | 'loop' | 'pipeline'

export type SessionComposerSend = { text: string, targetAgentId?: string, workspaceContext?: IdeWorkspaceContext, workspaceMentions?: WorkspaceMentionRef[] } & (
  | { kind: 'message', attachmentIds: string[] }
  | { kind: 'task', taskMode: SessionTaskMode }
)

export const sessionLoopDefaults = { intervalMs: 60_000, maxIterations: 3 }
// Allow the maximum OMP wait (10 minutes) plus request and engine-state overhead.
const COMPACT_REQUEST_TIMEOUT_MS = 630_000

export function sessionComposerPath(channelId: string, sessionId: string): string {
  return `/api/workshop/channels/${encodeURIComponent(channelId)}/sessions/${encodeURIComponent(sessionId)}`
}

export function uploadChatAttachment(base: string, file: File): Promise<ChatAttachment> {
  const body = new FormData()
  body.append('file', file)
  return apiFetch<ChatAttachment>({ base, path: '/attachments', init: { method: 'POST', body } })
}

export function useSessionComposerTools(options: {
  channelId: string
  sessionId: string
  agents: () => Array<SessionAgentMemberDto & { sessionRole?: string }>
  target: Ref<string | null | undefined>
}) {
  const { t, n } = useI18n()
  const base = sessionComposerPath(options.channelId, options.sessionId)
  const api = useWorkshopApi()
  const compacted = ref(false)
  const error = ref('')
  const runtime = ref<SessionRuntimeDto>()
  const runtimeOpen = ref(false)
  const context = ref<ContextResponse>()
  const contextOpen = ref(false)
  const working = ref(false)
  let targetVersion = 0
  const agent = computed(() => {
    const enabled = options.agents().filter(item => item.enabled === 1)
    const target = options.target.value
    return target === undefined
      ? enabled.find(item => (item.sessionRole ?? item.role) === 'lead')
      : enabled.find(item => item.agentId === target)
  })
  const catalog = useComposerSkillCatalog(base, computed(() => agent.value?.agentId))
  const commandDefaults: Partial<Record<ComposerCommand, string>> = {
    workflow: 'Dispatch a pipeline task in this session',
    loop: `Repeat up to ${sessionLoopDefaults.maxIterations} times, ${sessionLoopDefaults.intervalMs / 1000} seconds apart`,
  }
  function commandDescription(command: ComposerCommand): string {
    const key = `sessionComposer.slash.command.${command}`
    const fallback = commandDefaults[command]
    return fallback ? t(key, fallback) : t(key)
  }
  const commands = computed<CommandItem[]>(() => composerCommands.map(command => ({
    id: command,
    label: `/${command}`,
    description: commandDescription(command),
    group: 'commands',
  })))
  const entries = computed<CommandItem[]>(() => [...commands.value, ...sessionSkillItems(catalog.skills.value)])

  async function loadRuntime(id: string, version = targetVersion): Promise<SessionRuntimeDto | undefined> {
    const result = (await api.getSessionRuntime(options.channelId, options.sessionId, id)).data?.runtime
    if (version !== targetVersion) return
    runtime.value = result
    return result
  }

  watch(() => agent.value?.agentId, (id) => {
    ++targetVersion
    runtime.value = undefined
    context.value = undefined
    contextOpen.value = false
    runtimeOpen.value = false
    compacted.value = false
    working.value = false
    error.value = ''
    if (id) void loadRuntime(id).catch(() => {})
  }, { immediate: true, flush: 'sync' })

  async function run(command: 'context' | 'compact' | 'harness' | 'model' | 'skills'): Promise<void> {
    if (command === 'skills') {
      await navigateTo({ path: '/settings', query: { tab: 'skills' } })
      return
    }
    if (working.value) return
    error.value = ''
    compacted.value = false
    const id = agent.value?.agentId
    if (!id) {
      error.value = t('sessionComposer.slash.noAgent')
      return
    }
    const version = targetVersion
    const signal = command === 'compact' ? AbortSignal.timeout(COMPACT_REQUEST_TIMEOUT_MS) : undefined
    working.value = true
    const path = `/runtime/${encodeURIComponent(id)}/context`
    try {
      if (command === 'harness' || command === 'model') {
        if (await loadRuntime(id, version)) runtimeOpen.value = true
        return
      }
      contextOpen.value = true
      const result = await apiFetch<ContextResponse>({
        base,
        path,
        timeoutMs: command === 'compact' ? COMPACT_REQUEST_TIMEOUT_MS : undefined,
        init: { method: command === 'compact' ? 'POST' : 'GET', signal },
      })
      if (version === targetVersion) {
        context.value = result
        compacted.value = command === 'compact'
      }
    }
    catch (err) {
      if (version !== targetVersion) return
      if (signal?.aborted) {
        error.value = t('sessionComposer.slash.compactTimeout', 'The request timed out. Compaction may still be running.')
        context.value = undefined
        const result = await apiFetch<ContextResponse>({ base, path }).catch(() => undefined)
        if (version === targetVersion) context.value = result
      }
      else {
        error.value = apiErrorMessage(err)
      }
    }
    finally {
      if (version === targetVersion) working.value = false
    }
  }

  const contextLabel = computed(() => {
    const usage = context.value?.context
    if (!usage) return t(context.value?.capabilities.contextStats === false ? 'sessionComposer.slash.contextUnsupported' : 'sessionComposer.slash.contextUnknown')
    return usage.contextWindow === null
      ? t('sessionComposer.slash.usedTokens', { used: n(usage.usedTokens) })
      : t('sessionComposer.slash.totalTokens', { used: n(usage.usedTokens), total: n(usage.contextWindow) })
  })

  return { base, agent, entries, commands, loadSkills: catalog.load, catalogLoading: catalog.loading, catalogError: catalog.error, error, runtime, runtimeOpen, context, contextOpen, contextLabel, compacted, working, run }
}
