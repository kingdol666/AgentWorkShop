/** GET /api/workshop/channels/:id/memory-graph/edges/:edgeId —— 关系详情 + 证据/claim。 */
import { getRouterParam } from 'h3'
import { defineApiHandler } from '@/server/utils/response'
import { AppError } from '@/server/utils/errors'
import { filterGraphBySessionAccess, graphContext } from '@/server/utils/memory-graph-api'

export default defineApiHandler(async (event) => {
  const ctx = graphContext(event, false)
  const { channelId, service } = ctx
  const detail = service.edgeDetail(channelId, getRouterParam(event, 'edgeId')!)
  if (!filterGraphBySessionAccess(ctx, [detail.edge as { scopeKind?: string, scopeKey?: string }]).length) {
    throw new AppError(404, 'GRAPH_EDGE_NOT_FOUND', '图谱关系不存在或不可见')
  }
  return detail
})
