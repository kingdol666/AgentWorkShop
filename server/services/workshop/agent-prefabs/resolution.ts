/**
 * AgentPrefab 有效能力解析（纯函数，无 I/O）。
 *
 * 规则：
 *  - 无 binding → legacy，保留工具面的角色裁剪，继承 Skill 和已审只读 MCP；
 *  - 有 binding 但 revision/快照缺失 → prefab 模式且 requiredMissing 含 __prefab__，由 runtime fail closed；
 *  - 能力 = prefab 选择 ∩ 系统 registry enabled/reviewed ∩ Channel/Project 策略 ∩ 当前 harness 受管能力；
 *  - 平台基础协作/任务工具默认保留，可显式排除（但仍受 Channel/Project 策略约束）；
 *  - slot 只按发布定义校验/限长，不允许覆盖系统指令或授权。
 */
import { LEAD_ONLY_TOOL_NAMES, memberToolRole } from '../agents/tool-classes'
import { BindingSlotError, validateBindingSlots } from './service'
import type {
  AgentCapabilityInput,
  AgentCapabilityResolution,
  AgentPrefabDraft,
  CapabilityState,
  PrefabCapabilityRef,
  PrefabCapabilityRegistryEntry,
} from './types'

/** 平台基础协作/任务面（与 host-tool-bridge 的 OBSERVER_COLLAB_TOOL_NAMES 同源；测试锁定一致性） */
export const PREFAB_BASELINE_TOOL_IDS = [
  'send_message_to_agent',
  'broadcast_message',
  'poll_messages',
  'read_channel_mail',
  'list_other_teams',
  'save_memory',
  'search_memory',
  'search_other_teams_memory',
  'send_cross_channel_message',
  'submit_task',
  'complete_task',
  'supersede_task',
  'report_progress',
  'refuse_task',
  'cancel_task',
  'get_my_task_queue',
  'get_task_details',
  'list_channel_tasks',
  'list_team_agents',
  'activate_skill',
]

const TOOL_KINDS = new Set(['tool', 'plugin-tool', 'mcp-tool'])

function state(ref: PrefabCapabilityRef, reason?: string): CapabilityState {
  return { kind: ref.kind, id: ref.id, label: ref.label, reason }
}

function registryKey(kind: string, id: string): string {
  return `${kind}:${id}`
}

function channelAllows(input: AgentCapabilityInput, id: string): boolean {
  if (Array.isArray(input.channelPolicy.disabledToolIds) && input.channelPolicy.disabledToolIds.includes(id)) return false
  if (input.channelPolicy.mode !== 'selected') return true
  return Array.isArray(input.channelPolicy.enabledToolIds)
    ? input.channelPolicy.enabledToolIds.includes(id)
    : false
}

function projectAllows(input: AgentCapabilityInput, id: string): boolean {
  const allowed = input.projectScope?.allowedToolIds
  if (allowed === undefined || allowed === null) return true
  return allowed.includes(id)
}

function roleAllows(input: AgentCapabilityInput, id: string, entry?: PrefabCapabilityRegistryEntry): boolean {
  const role = memberToolRole(input.member, id)
  return (role === 'lead' || !LEAD_ONLY_TOOL_NAMES.has(id)) && (entry?.roles?.includes(role) ?? true)
}

// Treat a plugin reference and its older tool alias as one grant. Never materialize
// inherited entries in the immutable draft: future additions should follow policy.
function canonicalKey(input: AgentCapabilityInput, ref: PrefabCapabilityRef): string {
  const id = input.registry[registryKey(ref.kind, ref.id)]?.id ?? ref.id
  return registryKey(ref.kind === 'plugin-tool' ? 'tool' : ref.kind, id)
}

function effectiveRefs(input: AgentCapabilityInput, prefab: AgentPrefabDraft) {
  const refs = [...prefab.capabilities]
  if (input.binding && prefab.capabilityMode !== 'all') return refs
  const seen = new Set(refs.map(ref => canonicalKey(input, ref)))
  for (const entry of Object.values(input.registry)) {
    // Legacy host tools are already scoped in hostToolsForRole and dispatch.
    if (!input.binding && entry.kind !== 'skill' && entry.kind !== 'mcp-tool') continue
    const key = canonicalKey(input, entry)
    if (seen.has(key)) continue
    refs.push({ kind: entry.kind, id: entry.id, label: entry.label })
    seen.add(key)
  }
  return refs
}

export function resolveAgentCapabilitySet(input: AgentCapabilityInput): AgentCapabilityResolution {
  const empty: AgentCapabilityResolution = {
    mode: 'legacy',
    bindingHash: null,
    toolIds: [],
    skillIds: [],
    active: [],
    disabled: [],
    missing: [],
    denied: [],
    unsupported: [],
    reasons: {},
    prompt: { role: '', scenario: '', slots: [] },
    slotErrors: [],
    requiredMissing: [],
  }
  const bindingHash = input.binding?.contentHash ?? null
  if (input.binding && !input.prefab) {
    return {
      ...empty,
      mode: 'prefab',
      bindingHash,
      reasons: { __prefab__: 'prefab revision 快照缺失或已撤销' },
      requiredMissing: ['__prefab__'],
    }
  }

  const prefab: AgentPrefabDraft = input.binding
    ? input.prefab!
    : {
        name: '', description: '', visibility: 'private', prompt: { slots: [] }, profile: {}, capabilities: [],
      }
  let slotValues: Record<string, string>
  try {
    slotValues = input.binding ? validateBindingSlots(prefab, input.slotValues ?? input.binding.slotValues, true) : {}
  }
  catch (err) {
    const required = err instanceof BindingSlotError && prefab.prompt.slots.some(slot => slot.key === err.slotKey && slot.required)
    return {
      ...empty,
      mode: 'prefab',
      bindingHash,
      slotErrors: [err instanceof Error ? err.message : String(err)],
      requiredMissing: required ? [`slot:${err.slotKey}`] : [],
    }
  }

  const active: CapabilityState[] = []
  const disabled: CapabilityState[] = []
  const missing: CapabilityState[] = []
  const denied: CapabilityState[] = []
  const unsupported: CapabilityState[] = []
  const reasons: Record<string, string> = {}
  const requiredMissing: string[] = []
  const toolIds = new Set<string>()
  const skillIds = new Set<string>()

  const excluded = new Set(prefab.excludedCapabilities?.map(ref => canonicalKey(input, ref)))
  const refs = effectiveRefs(input, prefab)
  const toolSupport = new Set(input.harness.managedToolIds)
  const skillSupport = new Set(input.harness.managedSkillIds)
  for (const ref of refs) {
    const key = registryKey(ref.kind, ref.id)
    const entry = input.registry[key]
    // Skill 名称别名由 registry 仅在唯一时注册；harness 和激活入口都使用 revision id。
    const id = entry?.id ?? ref.id
    const toolName = ref.kind === 'skill' ? 'activate_skill' : id
    if (excluded.has(canonicalKey(input, ref)) || excluded.has(registryKey('tool', toolName))) {
      disabled.push(state(ref, '预制件已排除'))
      reasons[key] = '预制件已排除'
    }
    else if (!entry) {
      missing.push(state(ref, 'registry 中不存在'))
      reasons[key] = 'registry 中不存在'
    }
    else if (ref.version !== undefined && ref.version !== entry.version) {
      missing.push(state(ref, 'registry 能力版本不匹配'))
      reasons[key] = 'registry 能力版本不匹配'
    }
    else if (!entry.enabled) {
      disabled.push(state(ref, '系统已停用'))
      reasons[key] = '系统已停用'
    }
    else if (ref.kind === 'skill' && entry.disableModelInvocation && !input.userInvocation) {
      disabled.push(state(ref, '仅限用户主动调用'))
      reasons[key] = '仅限用户主动调用'
    }
    else if (entry.reviewStatus && entry.reviewStatus !== 'approved') {
      disabled.push(state(ref, `审阅状态 ${entry.reviewStatus}`))
      reasons[key] = `审阅状态 ${entry.reviewStatus}`
    }
    else if (TOOL_KINDS.has(ref.kind) && (!roleAllows(input, ref.id, entry) || !roleAllows(input, entry.id))) {
      denied.push(state(ref, '成员角色不允许'))
      reasons[key] = '成员角色不允许'
    }
    else if (!channelAllows(input, toolName)
      || (ref.kind === 'skill' && input.channelPolicy.disabledToolIds?.includes(registryKey('skill', id)))) {
      denied.push(state(ref, 'Channel 工具策略不允许'))
      reasons[key] = 'Channel 工具策略不允许'
    }
    else if (!projectAllows(input, toolName)) {
      denied.push(state(ref, 'Project 作用域不允许'))
      reasons[key] = 'Project 作用域不允许'
    }
    else if (!toolSupport.has(toolName) || (ref.kind === 'skill' && !skillSupport.has(id))) {
      unsupported.push(state(ref, '当前 harness 未声明受管支持'))
      reasons[key] = '当前 harness 未声明受管支持'
    }
    else {
      active.push({
        ...state({ ...ref, id, label: entry.label ?? ref.label }),
        version: entry.version, origin: entry.origin, description: entry.description,
      })
      if (ref.kind === 'skill') skillIds.add(id)
      else if (input.binding || ref.kind === 'mcp-tool') toolIds.add(id)
      continue
    }
    if (ref.required) requiredMissing.push(key)
  }

  // 基础协作工具不占选择名额，但显式引用失败时不借 baseline 回退。
  const explicit = new Set(refs.map(ref => canonicalKey(input, ref)))
  for (const id of PREFAB_BASELINE_TOOL_IDS) {
    if (!input.binding && id !== 'activate_skill') continue
    if (explicit.has(registryKey('tool', id)) || excluded.has(registryKey('tool', id))) continue
    if (!roleAllows(input, id, input.registry[registryKey('tool', id)]) || !channelAllows(input, id) || !projectAllows(input, id)) continue
    toolIds.add(id)
  }
  // 激活工具随有效 Skill 集合出现，空集合不暴露。
  if (skillIds.size === 0) toolIds.delete('activate_skill')

  return {
    mode: input.binding ? 'prefab' : 'legacy',
    bindingHash,
    toolIds: [...toolIds].sort(),
    skillIds: [...skillIds].sort(),
    active,
    disabled,
    missing,
    denied,
    unsupported,
    reasons,
    prompt: {
      role: prefab.prompt.role ?? '',
      scenario: prefab.prompt.scenario ?? '',
      slots: prefab.prompt.slots.map(slot => ({
        key: slot.key,
        label: slot.label,
        text: Object.hasOwn(slotValues, slot.key) ? slotValues[slot.key]! : '',
      })),
    },
    slotErrors: [],
    requiredMissing: [...new Set(requiredMissing)].sort(),
  }
}
