/**
 * 能力目录 registry：把平台工具/插件工具/Skill revision/MCP 已审工具投影为可发现输入。
 * 只读投影；真正授权仍由 resolver + dispatch + broker 再次判定。
 */
import { resolveRunMode } from '@/shared/config/home.mjs'
import { ACTIVATE_SKILL_TOOL, HOST_TOOLS } from '../agents/host-tool-bridge/catalog'
import { LEAD_ONLY_TOOL_NAMES } from '../agents/tool-classes'
import { listPluginTools, pluginOfTool } from '../agents/plugin-tools'
import { getChannelPluginsRepo } from '../db/channel-plugins.repo'
import { listManifests } from '../mcp-client/config'
import { listNativeSkills } from '../skills/native'
import { listManagedRevisions } from '../skills/store'
import type { PrefabCapabilityRegistryEntry } from './types'

// An unavailable optional source must not take down report_progress or
// complete_task. Its missing required references still block a new assignment.
const warned = new Set<string>()
function optionalSource<T>(source: string, load: () => T[]): T[] {
  try {
    return load()
  }
  catch {
    if (!warned.has(source)) {
      warned.add(source)
      console.warn('[agent-prefabs] unavailable capability directory:', source)
    }
    return []
  }
}

export interface CapabilityRegistryBundle {
  registry: Record<string, PrefabCapabilityRegistryEntry>
  managedToolIds: string[]
  managedSkillIds: string[]
}

export function buildCapabilityRegistry(channelId: string, configRoot?: string, refresh = false): CapabilityRegistryBundle {
  const root = configRoot ?? resolveRunMode().configRoot
  const registry: Record<string, PrefabCapabilityRegistryEntry> = {}
  // 受管 Skill 的激活工具可被策略关闭，不是独立的预制体能力。
  const toolIds = new Set<string>([ACTIVATE_SKILL_TOOL.name])
  const skillIds = new Set<string>()

  for (const tool of HOST_TOOLS) {
    registry[`tool:${tool.name}`] = {
      kind: 'tool', id: tool.name, enabled: true, label: tool.label, description: tool.description, origin: 'platform',
      roles: LEAD_ONLY_TOOL_NAMES.has(tool.name) ? ['lead'] : undefined,
    }
    toolIds.add(tool.name)
  }

  let channelPlugins: Map<string, boolean> | null = null
  try {
    channelPlugins = getChannelPluginsRepo().explicitFor(channelId)
  }
  catch { /* 插件仓储不可用：保守不额外放行，插件工具仍按 registry 自身 */ }
  try {
    for (const [name, tool] of listPluginTools()) {
      const owner = pluginOfTool(name)
      // 同名内置工具优先，不能将插件的能力声明用于内置 handler。
      if (name === ACTIVATE_SKILL_TOOL.name || registry[`tool:${name}`]?.kind === 'tool') continue
      const enabled = !owner || channelPlugins?.get(owner) !== false
      const definition = { id: name, enabled, label: tool.label ?? name, description: tool.description, roles: tool.roles, origin: owner ?? undefined }
      registry[`plugin-tool:${name}`] = { kind: 'plugin-tool', ...definition }
      // 兼容以 tool 类型引用插件工具的旧编辑器输入；保持相同的 enabled / roles 约束。
      registry[`tool:${name}`] = { kind: 'tool', ...definition }
      toolIds.add(name)
    }
  }
  catch { /* 插件工具注册表不可用：不发布插件能力 */ }

  const managedRevisions = optionalSource('managed', () => listManagedRevisions(root))
  for (const revision of managedRevisions) {
    registry[`skill:${revision.id}`] = {
      kind: 'skill',
      id: revision.id,
      enabled: revision.enabled,
      version: revision.contentHash,
      reviewStatus: 'approved',
      label: revision.name,
      origin: 'managed',
      description: revision.description,
      disableModelInvocation: revision.disableModelInvocation,
    }
    skillIds.add(revision.id)
  }
  // 名称别名只在唯一时注册，避免同名 Skill 静默串用
  const byName = new Map<string, string[]>()
  for (const revision of managedRevisions) {
    const list = byName.get(revision.name) ?? []
    list.push(revision.id)
    byName.set(revision.name, list)
  }
  for (const [name, ids] of byName) {
    if (ids.length !== 1) continue
    const id = ids[0]!
    registry[`skill:${name}`] = { ...registry[`skill:${id}`]! }
  }

  // 本机目录条目只通过稳定 id 固定，不允许同名文件接管一个失效的受管别名。
  for (const skill of optionalSource('native', () => listNativeSkills({ refresh }))) {
    registry[`skill:${skill.id}`] = {
      kind: 'skill', id: skill.id, enabled: true, version: skill.contentHash,
      origin: skill.origin, label: skill.name, description: skill.description,
      disableModelInvocation: skill.disableModelInvocation,
    }
    skillIds.add(skill.id)
  }

  for (const manifest of optionalSource('MCP', () => listManifests(root))) {
    if (!Array.isArray(manifest.tools)) continue
    for (const tool of manifest.tools) {
      if (!tool || typeof tool.exposedName !== 'string' || !/^mcp_[a-z0-9_]{1,60}$/.test(tool.exposedName)) continue
      // An ambiguous exposed name cannot select a server or override a platform tool.
      if (registry['tool:' + tool.exposedName]) continue
      const previous = registry['mcp-tool:' + tool.exposedName]
      if (previous) {
        previous.enabled = false
        continue
      }
      const enabled = manifest.enabled === true && !!tool.schemaHash && tool.classification === 'read' && tool.reviewStatus === 'approved' && manifest.dataSharing === 'shared-safe'
      const entry: PrefabCapabilityRegistryEntry = {
        kind: 'mcp-tool',
        id: tool.exposedName,
        enabled,
        version: tool.schemaHash,
        origin: manifest.id,
        description: tool.description,
        reviewStatus: tool.reviewStatus,
        label: `${manifest.label}/${tool.upstreamName}`,
      }
      registry[`mcp-tool:${tool.exposedName}`] = entry
      if (tool.id && !registry['mcp-tool:' + tool.id]) registry['mcp-tool:' + tool.id] = entry
      toolIds.add(tool.exposedName)
    }
  }

  return {
    registry,
    managedToolIds: [...toolIds].sort(),
    managedSkillIds: [...skillIds].sort(),
  }
}
