/** GET /api/workshop/dcw/exception-requests?recipeId=&status= —— 例外申请列表（人类会话）。 */
import { getQuery } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { defineApiHandler } from '@/server/utils/response'
import { listExceptionRequests } from '@/server/services/workshop/dcw/recipe-exceptions'

export default defineApiHandler(async (event) => {
  resolveUser(event)
  const q = getQuery(event)
  return { requests: listExceptionRequests({ recipeId: q.recipeId ? String(q.recipeId) : undefined, status: q.status ? String(q.status) : undefined }) }
})
