/**
 * mcp/catalog/index.mjs —— 唯一工具事实源聚合(纯 Node ESM,零别名依赖)。
 * 内置插件 mcp-adapter 与 mcp/aw-mcp-server.mjs(stdio)共用此目录,保证工具面零漂移。
 */
import { finalizeTool } from './helpers.mjs'
import { buildLegacyToolDefs } from './legacy-tools.mjs'
import { buildAgentConfigTools } from './agent-config.mjs'
import { buildTeamConfigTools } from './team-config.mjs'
import { buildChannelConfigTools } from './channel-config.mjs'
import { buildLineConfigTools } from './line-config.mjs'
import { buildNodeConfigTools } from './node-config.mjs'
import { buildMesConfigTools } from './mes-config.mjs'
import { buildOnboardingFlowTools } from './onboarding-flows.mjs'
import { buildSimTools } from './sim-tools.mjs'
import { buildProjectTools } from './project-tools.mjs'
import { buildGovernanceTools } from './governance-tools.mjs'
import { buildAmlTools } from './aml-tools.mjs'
import { buildSystemTools } from './system-tools.mjs'
import { buildPluginDevTools } from './plugin-dev-tools.mjs'

export const TOOL_GROUPS = [
  { id: 'core', label: '连接与自诊断', labelEn: 'Connection' },
  { id: 'lines', label: '产线与运行控制', labelEn: 'Lines' },
  { id: 'nodes', label: 'DAQ/DCW 节点与参数映射', labelEn: 'Nodes & Params' },
  { id: 'recipes', label: '产品/配方/批次与优化', labelEn: 'Recipes & Runs' },
  { id: 'mes', label: 'MES 接入与凭据引用', labelEn: 'MES' },
  { id: 'sim', label: 'PLC 模拟器与影子孪生', labelEn: 'Simulator & Twin' },
  { id: 'onboarding', label: '供给/锻造/验收组合', labelEn: 'Onboarding Flows' },
  { id: 'agents', label: 'Agent 定义/Prefab/提示词', labelEn: 'Agent Config' },
  { id: 'skills', label: '平台受管 Skill', labelEn: 'Managed Skills' },
  { id: 'teams', label: '团队与工具绑定', labelEn: 'Teams & Bindings' },
  { id: 'channels', label: '频道与成员配置', labelEn: 'Channels & Members' },
  { id: 'projects', label: 'Project 编组与编排', labelEn: 'Projects' },
  { id: 'governance', label: 'HITL/审批/权限/审计', labelEn: 'Governance' },
  { id: 'aml', label: 'AML 模型/数据/训练', labelEn: 'AML' },
  { id: 'ontology', label: '工业本体生命周期', labelEn: 'Ontology' },
  { id: 'twins', label: '3D 场景资产孪生', labelEn: 'Scene Twins' },
  { id: 'plugin-dev', label: '受控插件开发与热重载', labelEn: 'Plugin Dev' },
  { id: 'ops', label: '系统运维/消息/令牌', labelEn: 'Ops & Tokens' },
]

/** 'core' 预设精简工具分组(适合上下文窗口较小的外部模型；默认 'all' 全量) */
export const CORE_GROUP_IDS = new Set([
  'core', 'lines', 'nodes', 'recipes', 'mes', 'sim', 'onboarding', 'agents', 'teams', 'channels', 'projects', 'governance', 'ops',
])

/**
 * 按 tool_groups 设置过滤工具。
 * spec: 'all' | '' | 'core' | 逗号分隔分组 id(如 'core,lines,nodes,sim')
 */
export function filterToolsByGroups(tools, spec = 'all') {
  const raw = String(spec ?? 'all').trim()
  if (!raw || raw === 'all') return tools
  const allowed = raw === 'core'
    ? CORE_GROUP_IDS
    : new Set(raw.split(',').map(s => s.trim()).filter(Boolean))
  return tools.filter(t => allowed.has(t.group))
}

let _cached = null

/** 全量工具(未过滤),名称唯一性断言;供单测/skills 校验/stdio/插件共用 */
export function buildCatalogTools() {
  if (_cached) return _cached
  const raw = [
    ...buildLegacyToolDefs(),
    ...buildAgentConfigTools(),
    ...buildTeamConfigTools(),
    ...buildChannelConfigTools(),
    ...buildLineConfigTools(),
    ...buildNodeConfigTools(),
    ...buildMesConfigTools(),
    ...buildOnboardingFlowTools(),
    ...buildSimTools(),
    ...buildProjectTools(),
    ...buildGovernanceTools(),
    ...buildAmlTools(),
    ...buildSystemTools(),
    ...buildPluginDevTools(),
  ]
  const seen = new Set()
  const dups = []
  for (const d of raw) {
    if (seen.has(d.name)) dups.push(d.name)
    seen.add(d.name)
  }
  if (dups.length) throw new Error(`MCP 工具名重复: ${[...new Set(dups)].join(', ')}`)
  _cached = raw.map(finalizeTool)
  return _cached
}

export function catalogSummary() {
  const tools = buildCatalogTools()
  const groups = {}
  for (const t of tools) groups[t.group] = (groups[t.group] ?? 0) + 1
  return { total: tools.length, groups }
}
