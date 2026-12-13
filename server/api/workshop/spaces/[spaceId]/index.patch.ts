/** PATCH /api/workshop/spaces/:spaceId —— 改名/描述/可见性。 */
import { getRouterParam, readBody } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { getWorkshopManager } from '@/server/plugins/workshop'
import { createSpacesRepo } from '@/server/services/workshop/spaces/repo'
import { updateSpaceForUser } from '@/server/services/workshop/spaces/service'
import { defineApiHandler } from '@/server/utils/response'

export default defineApiHandler(async (event) => {
  const user = resolveUser(event)
  const spaceId = getRouterParam(event, 'spaceId') ?? ''
  const body = await readBody(event) as Record<string, unknown> | null
  const db = getWorkshopManager().deps.db
  return updateSpaceForUser(db, createSpacesRepo(db), user.id, spaceId, body ?? {})
})
