/**
 * POST /api/workshop/channels/:id/sessions/:sid/members/join —— 加入公开会话。
 * 私有会话 403 SESSION_PRIVATE；已加入幂等返回 current access。
 */
import { getRouterParam } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { defineApiHandler } from '@/server/utils/response'
import { getWorkshopManager } from '@/server/plugins/workshop'

export default defineApiHandler(async (event) => {
  const user = resolveUser(event)
  const channelId = getRouterParam(event, 'id')!
  const sessionId = getRouterParam(event, 'sid')!
  return getWorkshopManager().joinPublicSession(channelId, sessionId, user)
})
