/**
 * PATCH /api/workshop/channels/:id/agents/:agentId/personalization —— 更新成员个性化设置。
 * body = 完整 AgentPersonalization(strict zod):customInstructions(enabled+text ≤4000)/
 * memory/knowledge/disabledTools(≤64 项,^[a-z0-9_]{1,64}$)。
 * - 受保护工具在 disabledTools 中 → 400 AGENT_PROTECTED_TOOL;
 * - 既非 host 工具也非已注册插件工具 → 400 UNKNOWN_TOOL;
 * - 会话 clone 不接受直接修改(运行时跟随基础成员) → 400 AGENT_SESSION_CLONE;
 * - 权限与 [agentId].patch.ts 同规则;成功后经既有 unloadAgent 路径卸载成员及其全部
 *   会话 clone 的运行时(既有会话下一回合按新设置重装配;忙实例由空闲清扫器兜底)。
 */
import { z } from 'zod'
import { getRouterParam, readValidatedBody } from 'h3'
import { resolveUser } from '../../../../caller'
import { AppError } from '../../../../../../utils/errors'
import { defineApiHandler } from '../../../../../../utils/response'
import { getWorkshopManager } from '../../../../../../plugins/workshop'
import { assertNotMojibake } from '../../../../../../utils/mojibake-guard'
import { zValidator } from '../../../../../../utils/validate'
import { recordOps } from '../../../../../../services/workshop/ops/ops'
import { HOST_TOOLS } from '../../../../../../services/workshop/agents/host-tool-bridge/catalog'
import { listPluginTools } from '../../../../../../services/workshop/agents/plugin-tools'
import { agentPersonalizationOf, availableToolsFor } from '../../../../../../services/workshop/agents/personalization/resolve'
import { AGENT_CUSTOM_INSTRUCTIONS_MAX_CHARS, AGENT_PROTECTED_TOOLS, isAgentProtectedTool, parseAgentPersonalization } from '@/shared/agent-personalization'

const personalizationSchema = z.object({
  customInstructions: z.object({
    enabled: z.boolean(),
    text: z.string().max(AGENT_CUSTOM_INSTRUCTIONS_MAX_CHARS),
  }).strict(),
  memory: z.boolean(),
  knowledge: z.boolean(),
  disabledTools: z.array(z.string().regex(/^[a-z0-9_]{1,64}$/)).max(64),
}).strict()

export default defineApiHandler(async (event) => {
  const channelId = getRouterParam(event, 'id')!
  const agentId = getRouterParam(event, 'agentId')!
  const manager = getWorkshopManager()
  const user = resolveUser(event)
  const channel = manager.getChannelForUser(channelId, user.id)
  manager.requireWritable(channel.ownerUserId, user, 'channel')
  const body = await readValidatedBody(event, zValidator(personalizationSchema))
  const member = manager.deps.repos.channelAgents.findByChannelAgent(channelId, agentId)
  if (!member) throw new AppError(404, 'NOT_FOUND', `成员不存在: ${agentId}`)
  if (member.cloneOfAgentId || member.createdVia === 'session-agent-create') {
    throw new AppError(400, 'AGENT_SESSION_CLONE', '会话成员的个性化跟随会话内设置，请在会话成员抽屉或对应基础成员处修改')
  }
  const { customInstructions } = body
  assertNotMojibake(customInstructions.text, { source: 'customInstructions.text' })
  if (customInstructions.enabled && !customInstructions.text.trim()) {
    throw new AppError(400, 'INVALID_CUSTOM_INSTRUCTIONS', '启用自定义指令时不能为空文本')
  }
  // 受保护工具不可关闭(否则会搁浅任务生命周期);未知名字直接拒绝,不做静默去重。
  const known = new Set<string>([...HOST_TOOLS.map(t => t.name), ...listPluginTools().keys()])
  for (const name of body.disabledTools) {
    if (isAgentProtectedTool(name)) {
      throw new AppError(400, 'AGENT_PROTECTED_TOOL', `工具 ${name} 受保护，不能被关闭(${AGENT_PROTECTED_TOOLS.join(', ')})`)
    }
    if (!known.has(name)) {
      throw new AppError(400, 'UNKNOWN_TOOL', `未知工具: ${name}(必须是当前目录中的 host 工具或已注册插件工具)`)
    }
  }
  // 规范化后落库(与共享 parser 同一形状;disabledTools 去重排序)
  const stored = parseAgentPersonalization(body)
  manager.deps.repos.channelAgents.update(agentId, { personalizationJson: JSON.stringify(stored) })
  try {
    recordOps({
      actor: user.id,
      actorName: user.name,
      actorKind: 'user',
      action: 'agent.personalization.update',
      kind: 'system',
      targetKind: 'channel_agent',
      targetId: agentId,
      summary: `成员「${member.name}」个性化已更新(指令${stored.customInstructions.enabled ? '开' : '关'}/记忆${stored.memory ? '开' : '关'}/知识${stored.knowledge ? '开' : '关'}/关闭工具 ${stored.disabledTools.length} 项)`,
      lineId: channel.lineId ?? '',
    })
  }
  catch { /* 审计失败不影响设置 */ }
  // 既有卸载路径(与成员 PATCH 的 updateChannelAgent 同款裸 await):成员 + 其全部
  // 会话 clone;忙实例由 unloadAgent 闸门跳过,空闲清扫器在下一窗口卸载重装
  // (绝不打断在途回合)。
  await manager.unloadAgent(channelId, agentId)
  for (const clone of manager.deps.repos.channelAgents.listClonesOf(channelId, agentId)) {
    await manager.unloadAgent(channelId, clone.id)
  }
  return {
    agentId,
    personalization: agentPersonalizationOf(manager.deps.db, manager.deps.repos.channelAgents.findByChannelAgent(channelId, agentId)!),
    availableTools: availableToolsFor(member.role === 'lead' ? 'lead' : 'worker', channelId),
  }
})
