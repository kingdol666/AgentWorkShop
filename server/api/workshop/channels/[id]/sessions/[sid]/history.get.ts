/**
 * GET /api/workshop/channels/:id/sessions/:sid/history?limit=80&includeInternal=1
 * 有界 session 历史。默认只返回人类时间线；includeInternal=1 时附带 Agent→Agent 内部消息。
 */
import { getQuery, getRouterParam } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { defineApiHandler } from '@/server/utils/response'
import { getWorkshopManager } from '@/server/plugins/workshop'

export default defineApiHandler(async (event) => {
  const user = resolveUser(event)
  const channelId = getRouterParam(event, 'id')!
  const sessionId = getRouterParam(event, 'sid')!
  const q = getQuery(event)
  const limit = Math.min(200, Math.max(1, Number(q.limit ?? 80) || 80))
  const includeInternal = q.includeInternal === '1' || q.includeInternal === 'true'
  const manager = getWorkshopManager()
  manager.requireSessionRead(channelId, sessionId, user)
  return manager.getSessionHistory(sessionId, limit, { includeInternal })
})
