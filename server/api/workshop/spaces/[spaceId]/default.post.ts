/** POST /api/workshop/spaces/:spaceId/default —— 设为默认（每人唯一）。 */
import { getRouterParam } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { getWorkshopManager } from '@/server/plugins/workshop'
import { createSpacesRepo } from '@/server/services/workshop/spaces/repo'
import { setDefaultSpaceForUser } from '@/server/services/workshop/spaces/service'
import { defineApiHandler } from '@/server/utils/response'

export default defineApiHandler(async (event) => {
  const user = resolveUser(event)
  const spaceId = getRouterParam(event, 'spaceId') ?? ''
  const db = getWorkshopManager().deps.db
  return setDefaultSpaceForUser(db, createSpacesRepo(db), user.id, spaceId)
})
