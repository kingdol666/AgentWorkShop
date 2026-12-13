/** GET /api/workshop/channels/:id/sessions/:sid/spaces —— 资料空间选择器状态。 */
import { getRouterParam } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { getWorkshopManager } from '@/server/plugins/workshop'
import { createSpacesRepo } from '@/server/services/workshop/spaces/repo'
import { sessionSpacesView } from '@/server/services/workshop/spaces/service'
import { defineApiHandler } from '@/server/utils/response'

export default defineApiHandler(async (event) => {
  const user = resolveUser(event)
  const channelId = getRouterParam(event, 'id') ?? ''
  const sessionId = getRouterParam(event, 'sid') ?? ''
  const manager = getWorkshopManager()
  manager.requireSessionRead(channelId, sessionId, user)
  const db = manager.deps.db
  return sessionSpacesView(db, createSpacesRepo(db), channelId, sessionId, user.id)
})
