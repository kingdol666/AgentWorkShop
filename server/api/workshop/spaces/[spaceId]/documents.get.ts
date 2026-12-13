/** GET /api/workshop/spaces/:spaceId/documents —— 资料列表（含解析状态与错误码）。 */
import { getQuery, getRouterParam } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { getWorkshopManager } from '@/server/plugins/workshop'
import { createSpacesRepo } from '@/server/services/workshop/spaces/repo'
import { citationRef } from '@/server/services/workshop/spaces/search'
import { publicDocument } from '@/server/services/workshop/spaces/service'
import { defineApiHandler } from '@/server/utils/response'

export default defineApiHandler(async (event) => {
  const user = resolveUser(event)
  const spaceId = getRouterParam(event, 'spaceId') ?? ''
  const query = getQuery(event)
  const limit = Math.min(500, Math.max(1, Number(query.limit ?? 200) || 200))
  const repo = createSpacesRepo(getWorkshopManager().deps.db)
  repo.requireSpace(spaceId, user.id)
  const documents = repo.listDocuments(spaceId, user.id, { limit }).map(document => ({
    ...publicDocument(document),
    refBase: citationRef(document.spaceId, document.id, 0).replace(/#c0$/, ''),
  }))
  return { documents }
})
