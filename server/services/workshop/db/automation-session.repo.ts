/**
 * AutomationSessionRepo —— 自动化入口的会话复用锚（2026-12-10 R21 修复）。
 *
 * 背景：schedule / 跨频道 / 外部 A2A 等无人类 session 的入口，R19 起走
 * `withNewConversation` 每次新建会话且永不关闭；默认每频道上限 8，第 9 次直接
 * 429 SESSION_LIMIT（R21 实测）。这里按 scope（如 `schedule:<id>`）持久化一个
 * 会话 id，入口先复用 active 会话；关闭/失效时惰性重建并覆盖。
 */
import type { DatabaseSync } from 'node:sqlite'

export interface AutomationSessionRow {
  scopeKey: string
  channelId: string
  sessionId: string
  updatedAt: string
}

export type AutomationSessionRepo = ReturnType<typeof createAutomationSessionRepo>

export function createAutomationSessionRepo(db: DatabaseSync) {
  const select = db.prepare(
    'SELECT scope_key AS scopeKey, channel_id AS channelId, session_id AS sessionId, updated_at AS updatedAt FROM automation_sessions WHERE scope_key = ?',
  )
  const upsert = db.prepare(
    `INSERT INTO automation_sessions (scope_key, channel_id, session_id, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(scope_key) DO UPDATE SET
       channel_id = excluded.channel_id,
       session_id = excluded.session_id,
       updated_at = excluded.updated_at`,
  )
  const remove = db.prepare('DELETE FROM automation_sessions WHERE scope_key = ?')
  return {
    get(scopeKey: string): AutomationSessionRow | undefined {
      return select.get(scopeKey) as AutomationSessionRow | undefined
    },
    set(scopeKey: string, channelId: string, sessionId: string): void {
      upsert.run(scopeKey, channelId, sessionId, new Date().toISOString())
    },
    remove(scopeKey: string): void {
      remove.run(scopeKey)
    },
  }
}
