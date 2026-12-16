/** GET /api/workshop/channels/:id/memory-graph/entities/:entityId —— 实体详情。 */
import { getRouterParam } from 'h3'
import { defineApiHandler } from '@/server/utils/response'
import { AppError } from '@/server/utils/errors'
import { filterGraphBySessionAccess, graphContext } from '@/server/utils/memory-graph-api'

export default defineApiHandler(async (event) => {
  const ctx = graphContext(event, false)
  const { channelId, service } = ctx
  const detail = service.entityDetail(channelId, getRouterParam(event, 'entityId')!)
  if (!filterGraphBySessionAccess(ctx, [detail.entity as { scopeKind?: string, scopeKey?: string }]).length) {
    throw new AppError(404, 'GRAPH_ENTITY_NOT_FOUND', '图谱实体不存在或不可见')
  }
  return detail
})
