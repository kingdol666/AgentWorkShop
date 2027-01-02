/**
 * 运行时解析：从持久化成员 + 发布 revision + 平台 registry 计算一份有效能力。
 * 所有调用方（prompt、catalog、dispatch、Skill 激活）共享同一结果；dispatch 仍会在
 * 执行瞬间重新解析，以撤销/停用/成员状态变化即时生效。
 */
import type { DatabaseSync } from 'node:sqlite'
import type { ChannelAgentRow } from '../db/database'
import { createChannelAgentRepo } from '../db/channel-agent.repo'
import { createAgentPrefabService, parseAgentPrefabBinding } from './service'
import { buildCapabilityRegistry } from './registry'
import { resolveAgentCapabilitySet } from './resolution'
import { PROJECT_LEADER_TOOL_NAMES } from '../projects/tool-surface'
import { agentPersonalizationOf } from '../agents/personalization/resolve'
import { getPolicySnapshot } from '../tools/policy'
import type { AgentCapabilityResolution, AgentPrefabBinding, AgentPrefabDraft } from './types'
import { readSessionRuntimeOverrides, type SessionRuntimeOverrides } from '../sessions/runtime-overrides'

export interface ResolvedAgentRuntime {
  member: ChannelAgentRow
  binding: AgentPrefabBinding | null
  resolution: AgentCapabilityResolution
  draft: AgentPrefabDraft | null
  bindingError?: string
  /** 会话级 runtime 覆盖（无行则 {}；wire 据此应用 model/prompt） */
  overrides?: SessionRuntimeOverrides
}

function emptyPrefabResolution(reason: string): AgentCapabilityResolution {
  return {
    mode: 'prefab',
    bindingHash: null,
    toolIds: [],
    skillIds: [],
    active: [],
    disabled: [],
    missing: [],
    denied: [],
    unsupported: [],
    reasons: { __prefab__: reason },
    prompt: { role: '', scenario: '', slots: [] },
    slotErrors: [],
    requiredMissing: ['__prefab__'],
  }
}

export function resolveRuntimeForAgent(db: DatabaseSync, agentId: string, options?: { userInvocation?: boolean }): ResolvedAgentRuntime | null {
  const member = createChannelAgentRepo(db).findById(agentId)
  return member ? resolveRuntimeForMember(db, member, options) : null
}

/** Resolve capabilities from a member already read from the workshop DB. */
export function resolveRuntimeForMember(
  db: DatabaseSync,
  memberRow: ChannelAgentRow,
  options?: { ignoreStoredOverrides?: boolean, userInvocation?: boolean, dispatchTool?: string },
): ResolvedAgentRuntime {
  const overrides = options?.ignoreStoredOverrides ? {} : readSessionRuntimeOverrides(db, memberRow.id)
  const effectiveMember: ChannelAgentRow = {
    ...memberRow,
    ...(overrides.harness ? { harness: overrides.harness } : {}),
    ...(overrides.prefabBinding ? { prefabBindingJson: JSON.stringify(overrides.prefabBinding) } : {}),
  }
  let binding: AgentPrefabBinding | null = null
  let bindingError: string | undefined
  try {
    binding = parseAgentPrefabBinding(effectiveMember.prefabBindingJson)
  }
  catch (err) {
    bindingError = err instanceof Error ? err.message : String(err)
  }
  if (bindingError) {
    return { member: effectiveMember, binding: null, resolution: emptyPrefabResolution(bindingError), draft: null, bindingError, overrides }
  }

  const loaded = binding ? createAgentPrefabService(db).loadRevision(binding.prefabId, binding.revision) : null
  if (binding && loaded && binding.contentHash !== loaded.revision.contentHash) {
    const bindingError = 'AgentPrefab 绑定 contentHash 与发布 revision 不匹配'
    return { member: effectiveMember, binding, resolution: emptyPrefabResolution(bindingError), draft: null, bindingError, overrides }
  }
  // Unbound ordinary host calls already pass all role, project, channel and
  // personalization gates. Avoid scanning skill roots on every progress event.
  const tool = options?.dispatchTool
  const ordinary = tool && tool !== 'activate_skill' && !tool.startsWith('mcp_')
  const bundle = (binding ? loaded : !ordinary) ? buildCapabilityRegistry(memberRow.channelId) : null
  const policy = bundle ? getPolicySnapshot(memberRow.channelId) : null
  const channelPolicy = {
    mode: policy?.mode ?? 'all',
    enabledToolIds: policy?.mode === 'selected'
      ? [...policy.settings.entries()].filter(([, enabled]) => enabled === true).map(([name]) => name)
      : null,
    disabledToolIds: [
      ...[...(policy?.settings ?? [])].filter(([, enabled]) => enabled === false).map(([name]) => name),
      ...agentPersonalizationOf(db, effectiveMember).disabledTools,
    ],
  }
  const resolution = resolveAgentCapabilitySet({
    userInvocation: options?.userInvocation,
    binding,
    member: {
      id: memberRow.id,
      channelId: memberRow.channelId,
      role: memberRow.role === 'lead' ? 'lead' : 'worker',
      sessionId: memberRow.sessionId,
      sessionRole: memberRow.sessionRole,
      harness: effectiveMember.harness,
    },
    channelPolicy,
    projectScope: memberRow.agentKind === 'project_leader'
      ? { allowedToolIds: [...PROJECT_LEADER_TOOL_NAMES], leader: true }
      : null,
    harness: { managedToolIds: bundle?.managedToolIds ?? null, managedSkillIds: bundle?.managedSkillIds ?? null },
    registry: bundle?.registry ?? {},
    prefab: loaded?.draft ?? null,
  })
  return { member: effectiveMember, binding, resolution, draft: loaded?.draft ?? null, overrides }
}

/** 供 host-tool 目录/dispatch 使用的全局入口（manager 尚未初始化时返回 null）。 */
export function resolveRuntimeForAgentGlobal(agentId: string): ResolvedAgentRuntime | null {
  const db = (globalThis as { __workshopManager?: { deps?: { db?: DatabaseSync } } }).__workshopManager?.deps?.db
  return db ? resolveRuntimeForAgent(db, agentId) : null
}

/** legacy 模式 = 不限制；prefab 模式只允许解析出的 toolIds */
export function prefabAllowsTool(resolution: AgentCapabilityResolution, toolName: string): boolean {
  if (resolution.mode === 'legacy') return true
  return resolution.toolIds.includes(toolName)
}

/** 需要阻断新作业的条件（required 缺失 / slot 必填缺失 / revision 缺失） */
export function prefabBlockedReason(resolution: AgentCapabilityResolution): string | null {
  if (resolution.mode !== 'prefab') return null
  if (resolution.requiredMissing.length === 0 && resolution.slotErrors.length === 0) return null
  return `AgentPrefab 必需能力/插槽不可用：${[...resolution.requiredMissing, ...resolution.slotErrors].join('; ')}`
}
