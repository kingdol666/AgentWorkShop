/** GET /api/workshop/spaces/:spaceId/jobs —— 最近解析任务（失败原因可见）。 */
import { getRouterParam } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { getWorkshopManager } from '@/server/plugins/workshop'
import { createSpacesRepo } from '@/server/services/workshop/spaces/repo'
import { defineApiHandler } from '@/server/utils/response'

export default defineApiHandler(async (event) => {
  const user = resolveUser(event)
  const spaceId = getRouterParam(event, 'spaceId') ?? ''
  const repo = createSpacesRepo(getWorkshopManager().deps.db)
  repo.requireSpace(spaceId, user.id)
  return { jobs: repo.listJobs(spaceId, user.id) }
})
