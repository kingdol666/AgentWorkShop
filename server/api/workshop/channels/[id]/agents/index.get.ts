/**
 * GET /api/workshop/channels/:id/agents —— channel 成员列表。
 * 双轨鉴权:用户 token(owner/遗留公共可见)或 agent token(本 channel 成员)。
 * - channel 不存在 → 404 NOT_FOUND
 *
 * 2026-10-28 安全修复:响应不再回显 agent token(worker 借此冒充 lead);
 * config 仅属主/admin 可见,且由 DTO 剔除启动类敏感键。
 */
import { getRouterParam } from 'h3'
import { resolveUser, resolveCallerOrNull } from '../../../caller'
import { defineApiHandler } from '../../../../../utils/response'
import { AppError } from '../../../../../utils/errors'
import { getWorkshopManager } from '../../../../../plugins/workshop'
import { channelAgentSummaries } from '../../../../../services/workshop/agents/agent-dto'
import { frozenBindingMembers } from '../../../../../services/workshop/agents/session-clone'
import { createChannelSessionRepo } from '../../../../../services/workshop/db/channel-session.repo'
import { agentPersonalizationOf } from '../../../../../services/workshop/agents/personalization/resolve'

export default defineApiHandler(async (event) => {
  const channelId = getRouterParam(event, 'id')!
  const manager = getWorkshopManager()
  // 双轨:优先按用户 token;无用户 token 时接受本 channel 成员的 agent token
  let user: { id: string, role: string } | null = null
  let callerSession: string | null = null
  try {
    user = resolveUser(event)
    manager.getChannelForUser(channelId, user.id)
  }
  catch (err) {
    const caller = resolveCallerOrNull(event)
    if (!caller || caller.channelId !== channelId) throw err
    user = null
    callerSession = manager.sessionIdOfAgent(channelId, caller.id)
  }
  const channel = (await manager.listChannels()).find(c => c.id === channelId)
  if (!channel) throw new AppError(404, 'NOT_FOUND', `channel 不存在: ${channelId}`)
  const includeConfig = Boolean(user && (user.role === 'admin' || channel.ownerUserId === user.id))
  // 与绑定写入守卫同一条规则:未关闭会话/项目实例的成员只能查看,界面据此不提供绑定/解绑。
  const frozenPrefabMembers = frozenBindingMembers(createChannelSessionRepo(manager.deps.db).listByChannel(channelId))
  const agents = (await manager.listChannelAgents(channelId)).filter((agent) => {
    const sessionId = manager.sessionIdOfAgent(channelId, agent.id)
    if (user) return manager.canReadWorkProjectSession(channelId, sessionId, user)
    return !manager.isWorkProjectSessionId(sessionId) || sessionId === callerSession
  })
  // R33:条目附个性化(会话 clone 返回基础成员的生效设置;additive 字段,既有消费者零影响)。
  // 自定义指令文本与 config 同一可见性(属主/admin):能读到成员列表 ≠ 可管理该频道
  // (遗留无主公共频道对任何登录用户可读),开关与能力面照常返回,只收掉文本。
  const mayManage = includeConfig
  const rows = manager.deps.repos.channelAgents.listByChannel(channelId)
  const rowById = new Map(rows.map(row => [row.id, row]))
  return channelAgentSummaries(agents, { includeConfig, frozenPrefabMembers }).map((item) => {
    const row = rowById.get(item.id)
    if (!row) return item
    const personalization = agentPersonalizationOf(manager.deps.db, row)
    return {
      ...item,
      personalization: mayManage
        ? personalization
        : { ...personalization, customInstructions: { ...personalization.customInstructions, text: '' } },
    }
  })
})
