/**
 * POST /api/workshop/sessions/invites/:sid/decline —— 拒绝会话邀请。
 */
import { getRouterParam } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { defineApiHandler } from '@/server/utils/response'
import { getWorkshopManager } from '@/server/plugins/workshop'

export default defineApiHandler(async (event) => {
  const user = resolveUser(event)
  const sessionId = getRouterParam(event, 'sid')!
  return getWorkshopManager().declineSessionInvite(sessionId, user)
})
