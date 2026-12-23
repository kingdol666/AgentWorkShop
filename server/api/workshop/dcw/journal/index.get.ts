/**
 * GET /api/workshop/dcw/journal —— 参数变更账本查询(在册历史;append-only)。
 * 查询参数:nodeId / lineId / source / limit。
 * 2026-10-28:显式 lineId 需只读授权;未指定时按调用者可见产线过滤。
 */
import { getQuery } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { defineApiHandler } from '@/server/utils/response'
import { AppError, ErrorCodes } from '@/server/utils/errors'
import { getRecipeRollBackManager } from '@/server/services/workshop/dcw/recipe-rollback-manager'
import { filterRowsByLine, requireLineForResource } from '@/server/services/workshop/line-scope'

export default defineApiHandler(async (event) => {
  const user = resolveUser(event)
  const q = getQuery(event)
  const lineId = q.lineId ? String(q.lineId) : undefined
  if (lineId) requireLineForResource(user, lineId, '产线', 'readonly')
  const limit = Number.isFinite(Number(q.limit ?? 100)) ? Math.min(Number(q.limit ?? 100), 500) : 100
  const beforeAt = q.before_at ? String(q.before_at) : (q.beforeAt ? String(q.beforeAt) : undefined)
  const beforeId = q.before_id ? String(q.before_id) : (q.beforeId ? String(q.beforeId) : undefined)
  if ((beforeAt && !beforeId) || (beforeId && !beforeAt)) {
    throw new AppError(400, ErrorCodes.VALIDATION_ERROR, '游标 before_at 与 before_id 必须同时提供')
  }
  const filter = {
    nodeId: q.nodeId ? String(q.nodeId) : undefined,
    lineId,
    source: q.source ? String(q.source) : undefined,
  }
  const manager = getRecipeRollBackManager()
  const anchors = filterRowsByLine(user, manager.journal({ ...filter, limit, ...(beforeAt ? { beforeAt, beforeId } : {}) }), a => a.lineId)
  const total = filterRowsByLine(user, manager.journal({ ...filter, limit: Number.MAX_SAFE_INTEGER }), a => a.lineId).length
  const last = anchors[anchors.length - 1]
  const nextCursor = last ? { beforeAt: last.at, beforeId: last.id } : null
  return {
    anchors,
    /** count = 当前页长度(非总数);total 为同口径命中总数 */
    count: anchors.length,
    total,
    hasMore: anchors.length === limit,
    nextCursor,
  }
})
