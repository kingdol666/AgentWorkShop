/** GET /api/workshop/spaces/:spaceId/documents/:docId/chunks —— 分块预览（引用定位用）。 */
import { getRouterParam } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { getWorkshopManager } from '@/server/plugins/workshop'
import { createSpacesRepo } from '@/server/services/workshop/spaces/repo'
import { citationRef } from '@/server/services/workshop/spaces/search'
import { AppError } from '@/server/utils/errors'
import { defineApiHandler } from '@/server/utils/response'

export default defineApiHandler(async (event) => {
  const user = resolveUser(event)
  const spaceId = getRouterParam(event, 'spaceId') ?? ''
  const docId = getRouterParam(event, 'docId') ?? ''
  const repo = createSpacesRepo(getWorkshopManager().deps.db)
  repo.requireSpace(spaceId, user.id)
  const document = repo.requireDocument(docId, user.id)
  if (document.spaceId !== spaceId) throw new AppError(404, 'NOT_FOUND', '资料不存在')
  const chunks = repo.listChunks(docId).map(chunk => ({
    ...chunk,
    ref: citationRef(spaceId, docId, chunk.chunkIndex),
  }))
  return {
    document: { id: document.id, name: document.name, status: document.status, chunkCount: document.chunkCount },
    chunks,
  }
})
