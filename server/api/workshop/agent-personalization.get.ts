/**
 * GET /api/workshop/agent-personalization —— 可管理 Agent 的个性化聚合清单。
 * 范围 = 调用者可管理的频道(owner/admin,与成员 PATCH 同一 requireWritable 口径);
 * 条目 = 频道基础成员与会话本地 worker(cloneOfAgentId 为空 —— 会话 clone 跟随
 * 基础成员,不单列,避免同一设置出现两份可编辑入口)。逐频道一次查询。
 */
import { resolveUser } from './caller'
import { defineApiHandler } from '../../utils/response'
import { getWorkshopManager } from '../../plugins/workshop'
import { parseAgentPersonalizationJson } from '@/shared/agent-personalization'

export default defineApiHandler(async (event) => {
  const user = resolveUser(event)
  const manager = getWorkshopManager()
  const out: Array<{ channelId: string, channelName: string, agentId: string, name: string, role: string, personalization: ReturnType<typeof parseAgentPersonalizationJson> }> = []
  for (const channel of manager.listChannelsVisibleTo(user)) {
    try {
      manager.requireWritable(channel.ownerUserId, user, 'channel')
    }
    catch {
      // 可见但不可管理(遗留公共频道等)→ 不进管理清单
      continue
    }
    const rows = manager.deps.repos.channelAgents.listByChannel(channel.id)
    for (const row of rows) {
      if (row.cloneOfAgentId) continue
      out.push({
        channelId: channel.id,
        channelName: channel.name,
        agentId: row.id,
        name: row.name,
        role: row.role,
        personalization: parseAgentPersonalizationJson(row.personalizationJson),
      })
    }
  }
  return out
})
