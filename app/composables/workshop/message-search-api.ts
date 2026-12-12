/**
 * 会话消息搜索 —— API 形状隔离层(Stream E2 前端)。
 *
 * 契约(Stream D4):
 *   GET /api/workshop/search/messages?q=&workspaceId=&limit=&cursor=
 *   → { items: [{ messageId, sessionId, channel: { id, name }, sessionTitle, snippet,
 *        createdAt, author: { kind: 'human' | 'agent', name } }], nextCursor }
 * 授权在服务端(仅调用方可读的会话);cursor 非空 = 还有下一页。
 * 服务端形状如有微调,只改这一个文件。
 */
import { apiFetch } from '~/composables/workshop/apiClient'

export interface MessageSearchHit {
  messageId: string
  sessionId: string
  channel: { id: string, name: string }
  sessionTitle: string
  snippet: string
  createdAt: string
  author: { kind: 'human' | 'agent', name: string }
}

export interface MessageSearchPage {
  items: MessageSearchHit[]
  nextCursor: string | null
}

export function searchMessages(opts: { q: string, workspaceId?: string | null, limit?: number, cursor?: string | null }): Promise<MessageSearchPage> {
  const query = new URLSearchParams({ q: opts.q })
  if (opts.workspaceId) query.set('workspaceId', opts.workspaceId)
  if (opts.limit) query.set('limit', String(opts.limit))
  if (opts.cursor) query.set('cursor', opts.cursor)
  return apiFetch<MessageSearchPage>({
    base: '',
    path: `/api/workshop/search/messages?${query.toString()}`,
    retries: 1,
  }).then(page => ({
    items: Array.isArray(page?.items) ? page.items : [],
    nextCursor: typeof page?.nextCursor === 'string' && page.nextCursor ? page.nextCursor : null,
  }))
}
