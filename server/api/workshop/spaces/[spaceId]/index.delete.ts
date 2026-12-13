/** DELETE /api/workshop/spaces/:spaceId —— 软删（检索立即排除，24h 后 GC blob）。 */
import { getRouterParam } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { getWorkshopManager } from '@/server/plugins/workshop'
import { createSpacesRepo } from '@/server/services/workshop/spaces/repo'
import { deleteSpaceForUser } from '@/server/services/workshop/spaces/service'
import { defineApiHandler } from '@/server/utils/response'

export default defineApiHandler(async (event) => {
  const user = resolveUser(event)
  const spaceId = getRouterParam(event, 'spaceId') ?? ''
  const db = getWorkshopManager().deps.db
  deleteSpaceForUser(db, createSpacesRepo(db), user.id, spaceId)
  return { ok: true }
})
