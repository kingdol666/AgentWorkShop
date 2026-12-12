/**
 * GET /api/workshop/channels/:id/agents/:agentId/personalization —— 读取成员个性化设置。
 * - 权限与 [agentId].patch.ts 同规则(getChannelForUser + requireWritable);
 * - 会话 clone(cloneOfAgentId 非空)返回基础成员的生效设置(运行时即按基础成员执行),
 *   availableTools 仍按 clone 自身的角色/频道计算;
 * - 成员不存在 → 404 NOT_FOUND。
 */
import { getRouterParam } from 'h3'
import { resolveUser } from '../../../../caller'
import { AppError } from '../../../../../../utils/errors'
import { defineApiHandler } from '../../../../../../utils/response'
import { getWorkshopManager } from '../../../../../../plugins/workshop'
import { agentPersonalizationOf, availableToolsFor } from '../../../../../../services/workshop/agents/personalization/resolve'

export default defineApiHandler(async (event) => {
  const channelId = getRouterParam(event, 'id')!
  const agentId = getRouterParam(event, 'agentId')!
  const manager = getWorkshopManager()
  const user = resolveUser(event)
  const channel = manager.getChannelForUser(channelId, user.id)
  manager.requireWritable(channel.ownerUserId, user, 'channel')
  const member = manager.deps.repos.channelAgents.findByChannelAgent(channelId, agentId)
  if (!member) throw new AppError(404, 'NOT_FOUND', `成员不存在: ${agentId}`)
  return {
    agentId,
    personalization: agentPersonalizationOf(manager.deps.db, member),
    availableTools: availableToolsFor(member.role === 'lead' ? 'lead' : 'worker', channelId),
  }
})
