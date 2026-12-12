/**
 * GET /api/workshop/search/messages?q=&workspaceId=&limit=&cursor=&includeArchived=
 * —— 群聊消息检索(R33 Stream D4)。
 *
 * 只返回调用方**可读**会话里的消息(可见性口径与会话访问面一致;详见
 * sessions/message-search.ts 头注)。q 去空白 2–200 字符;limit ≤ 50。
 * 返回 `{ items, nextCursor }`;无更多结果时 nextCursor 为 null。
 */
import { getQuery } from 'h3'
import { defineApiHandler } from '../../../utils/response'
import { resolveUser } from '../caller'
import { getWorkshopManager } from '../../../plugins/workshop'
import { searchChatMessages } from '../../../services/workshop/sessions/message-search'

export default defineApiHandler(async (event) => {
  const user = resolveUser(event)
  const q = getQuery(event)
  const manager = getWorkshopManager()
  const limitRaw = Number.parseInt(typeof q.limit === 'string' ? q.limit : '', 10)
  return searchChatMessages(manager.deps.db, {
    actor: { id: user.id, role: user.role },
    q: typeof q.q === 'string' ? q.q : '',
    ...(typeof q.workspaceId === 'string' && q.workspaceId !== '' ? { workspaceId: q.workspaceId } : {}),
    ...(Number.isFinite(limitRaw) && limitRaw > 0 ? { limit: limitRaw } : {}),
    ...(typeof q.cursor === 'string' && q.cursor !== '' ? { cursor: q.cursor } : {}),
    includeArchived: q.includeArchived === '1' || q.includeArchived === 'true',
  })
})
