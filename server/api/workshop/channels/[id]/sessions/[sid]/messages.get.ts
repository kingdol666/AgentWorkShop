/**
 * GET /api/workshop/channels/:id/sessions/:sid/messages?limit=200&before=<iso>&beforeId=<id>
 *
 * 会话消息流（持久化历史，正序）。与频道级 /messages 的区别：
 *  - 服务端按会话归属过滤（session_id 列 + 本会话 clone 成员的 from/to 兜底），
 *    不再让前端从频道最近 500 行里猜归属 —— 繁忙频道会把老会话整段截掉；
 *  - 返回 sessionId/actorUserId/clientMessageId，前端据此把"人类消息/回执/任务结果"
 *    渲染成不同形态；
 *  - `before`/`beforeId` 为更早历史游标（取当前最旧一行的 createdAt + id），供「加载更早」翻页。
 *
 * 可见性同会话清单：channel 不可见 → 403/404；会话不属于该频道 → 404。
 */
import { getQuery, getRouterParam } from 'h3'
import { AppError } from '@/server/utils/errors'
import { resolveUser } from '@/server/api/workshop/caller'
import { defineApiHandler } from '@/server/utils/response'
import { getWorkshopManager } from '@/server/plugins/workshop'

export default defineApiHandler(async (event) => {
  const user = resolveUser(event)
  const channelId = getRouterParam(event, 'id')!
  const sessionId = getRouterParam(event, 'sid')!
  const query = getQuery(event)
  const limit = Math.min(500, Math.max(1, Number(query.limit ?? 200) || 200))
  const rawBefore = typeof query.before === 'string' ? query.before.trim() : ''
  const rawBeforeId = typeof query.beforeId === 'string' ? query.beforeId.trim() : ''
  // 游标是 (createdAt, id) 原文（createdAt 含时区偏移）；只接受可解析时间串 + 非空 id，
  // 两者始终以绑定参数进 SQL。
  if (rawBefore && Number.isNaN(Date.parse(rawBefore))) {
    throw new AppError(400, 'BAD_REQUEST', 'before 必须是可解析的时间戳')
  }
  const manager = getWorkshopManager()
  manager.getChannelForUser(channelId, user.id)
  const session = manager.getChannelSession(sessionId)
  if (!session || session.channelId !== channelId) {
    throw new AppError(404, 'NOT_FOUND', `会话不存在: ${sessionId}`)
  }
  return {
    sessionId,
    items: manager.listSessionMessages(channelId, sessionId, {
      limit,
      ...(rawBefore && rawBeforeId ? { before: { createdAt: rawBefore, id: rawBeforeId } } : {}),
    }),
  }
})
