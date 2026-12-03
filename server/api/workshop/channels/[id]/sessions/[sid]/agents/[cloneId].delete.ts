/** DELETE /api/workshop/channels/:id/sessions/:sid/agents/:cloneId —— 从手工会话移除 worker clone。 */
import { getRouterParam } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { defineApiHandler } from '@/server/utils/response'
import { getWorkshopManager } from '@/server/plugins/workshop'

export default defineApiHandler(async (event) => {
  const channelId = getRouterParam(event, 'id')!
  const sessionId = getRouterParam(event, 'sid')!
  const cloneId = getRouterParam(event, 'cloneId')!
  const user = resolveUser(event)
  return getWorkshopManager().removeSessionAgent(channelId, sessionId, cloneId, user)
})
