/**
 * POST /api/workshop/channels/:id/sessions/:sid/members/leave —— 成员离开会话。
 * 创建者不能退（409 SESSION_OWNER_CANNOT_LEAVE），需关闭会话。
 */
import { getRouterParam } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { defineApiHandler } from '@/server/utils/response'
import { getWorkshopManager } from '@/server/plugins/workshop'

export default defineApiHandler(async (event) => {
  const user = resolveUser(event)
  const channelId = getRouterParam(event, 'id')!
  const sessionId = getRouterParam(event, 'sid')!
  return getWorkshopManager().leaveSession(channelId, sessionId, user)
})
