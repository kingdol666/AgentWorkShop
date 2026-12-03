/**
 * GET /api/workshop/channels/:id/sessions/stats —— 频道会话轻量计数。
 * 与分页列表使用同一访问谓词；非成员返回 403（不泄露私有会话数量）。
 */
import { getRouterParam } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { defineApiHandler } from '@/server/utils/response'
import { getWorkshopManager } from '@/server/plugins/workshop'

export default defineApiHandler(async (event) => {
  const user = resolveUser(event)
  const channelId = getRouterParam(event, 'id')!
  const manager = getWorkshopManager()
  const counts = manager.channelSessionCounts(channelId, user)
  if (!counts) {
    // 非成员：只给 0/不可见，不抛 404 让前端能区分“无权限”与“频道不存在”。
    return { channelId, visible: false, total: 0, active: 0, closed: 0 }
  }
  return { channelId, visible: true, ...counts }
})
