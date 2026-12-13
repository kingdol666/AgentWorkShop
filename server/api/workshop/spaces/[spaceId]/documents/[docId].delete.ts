/** DELETE /api/workshop/spaces/:spaceId/documents/:docId —— 软删资料（检索立即排除）。 */
import { getRouterParam } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { getWorkshopManager } from '@/server/plugins/workshop'
import { createSpacesRepo } from '@/server/services/workshop/spaces/repo'
import { deleteDocumentForUser } from '@/server/services/workshop/spaces/service'
import { AppError } from '@/server/utils/errors'
import { defineApiHandler } from '@/server/utils/response'

export default defineApiHandler(async (event) => {
  const user = resolveUser(event)
  const spaceId = getRouterParam(event, 'spaceId') ?? ''
  const docId = getRouterParam(event, 'docId') ?? ''
  const repo = createSpacesRepo(getWorkshopManager().deps.db)
  repo.requireSpace(spaceId, user.id)
  const document = repo.requireDocument(docId, user.id)
  if (document.spaceId !== spaceId) {
    throw new AppError(404, 'NOT_FOUND', '资料不存在')
  }
  deleteDocumentForUser(repo, user.id, docId)
  return { ok: true }
})
