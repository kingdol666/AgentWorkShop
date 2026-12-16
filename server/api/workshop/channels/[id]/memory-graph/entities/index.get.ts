/** GET /api/workshop/channels/:id/memory-graph/entities —— 实体列表/搜索。 */
import { getQuery } from 'h3'
import { defineApiHandler } from '@/server/utils/response'
import { filterGraphBySessionAccess, graphContext } from '@/server/utils/memory-graph-api'

export default defineApiHandler(async (event) => {
  const ctx = graphContext(event, false)
  const { channelId, service } = ctx
  const q = getQuery(event)
  const list = (v: unknown): string[] | undefined => {
    const raw = String(v ?? '').trim()
    return raw ? raw.split(',').map(s => s.trim()).filter(Boolean) : undefined
  }
  const result = service.listEntities(channelId, {
    q: String(q.q ?? '').trim() || undefined,
    types: list(q.types),
    statuses: list(q.statuses),
    scopeKinds: list(q.scopeKinds) as never,
    scopeKeys: list(q.scopeKeys),
    ownerUserId: String(q.ownerUserId ?? '').trim() || undefined,
    limit: Number(q.limit ?? 100),
    offset: Number(q.offset ?? 0),
  })
  const items = filterGraphBySessionAccess(ctx, result.items)
  return { items, total: items.length }
})
