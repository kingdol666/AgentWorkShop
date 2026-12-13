/** GET /api/workshop/spaces/:spaceId —— 空间详情（owner-only，他人/他区一律 404）。 */
import { getRouterParam } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { getWorkshopManager } from '@/server/plugins/workshop'
import { createSpacesRepo } from '@/server/services/workshop/spaces/repo'
import { spaceDetail } from '@/server/services/workshop/spaces/service'
import { defineApiHandler } from '@/server/utils/response'

export default defineApiHandler(async (event) => {
  const user = resolveUser(event)
  const spaceId = getRouterParam(event, 'spaceId') ?? ''
  const db = getWorkshopManager().deps.db
  return spaceDetail(db, createSpacesRepo(db), user.id, spaceId)
})
