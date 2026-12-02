/**
 * GET /api/workshop/channels/:id/sessions/:sid/tasks —— 会话任务线。
 *
 * 服务端按会话归属过滤（任务行 session_id + 本会话 clone 的 assignee 兜底），
 * 返回 root + 子任务整棵树（正序）；前端按 parentId 只渲染 root、点开看详情。
 * 可见性同会话清单：频道不可见 → 403/404；会话不属于该频道 → 404。
 */
import { getRouterParam } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { defineApiHandler } from '@/server/utils/response'
import { getWorkshopManager } from '@/server/plugins/workshop'

export default defineApiHandler(async (event) => {
  const user = resolveUser(event)
  const channelId = getRouterParam(event, 'id')!
  const sessionId = getRouterParam(event, 'sid')!
  const manager = getWorkshopManager()
  manager.requireSessionRead(channelId, sessionId, user)
  return manager.listSessionTasks(channelId, sessionId)
})
