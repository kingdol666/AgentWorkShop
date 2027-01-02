/**
 * GET /api/workshop/agent-prefabs/catalog — 当前系统可发现的工具/Skill/MCP 能力目录。
 * 仅返回名称/来源/启用/审阅状态；不返回凭据或完整 MCP 配置。
 */
import { defineApiHandler } from '../../../utils/response'
import { resolveUser } from '../caller'
import { PREFAB_BASELINE_TOOL_IDS } from '../../../services/workshop/agent-prefabs/resolution'
import { buildCapabilityRegistry } from '../../../services/workshop/agent-prefabs/registry'

export default defineApiHandler((event) => {
  resolveUser(event)
  const bundle = buildCapabilityRegistry('', undefined, true)
  const aliases = new Map<string, string[]>()
  for (const [key, entry] of Object.entries(bundle.registry)) {
    const canonical = entry.kind + ':' + entry.id
    if (key !== canonical) aliases.set(canonical, [...(aliases.get(canonical) ?? []), key.slice(entry.kind.length + 1)])
  }
  const seen = new Set<string>()
  const entries = Object.values(bundle.registry).filter((entry) => {
    const key = `${entry.kind}:${entry.id}`
    if (entry.kind === 'tool' && bundle.registry['plugin-tool:' + entry.id]) return false
    if (seen.has(key)) return false
    seen.add(key)
    return true
  }).map(entry => ({
    ...entry,
    baseline: entry.kind === 'tool' && PREFAB_BASELINE_TOOL_IDS.includes(entry.id),
    aliases: aliases.get(entry.kind + ':' + entry.id),
  })).sort((a, b) => a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id))
  return { entries }
})
