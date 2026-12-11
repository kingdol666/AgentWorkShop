/**
 * Session Context（2026-11-07）增量迁移。
 *
 * 只做加列/加索引，不重建任何表：
 *  - tasks/messages/chat_messages/chat_deliveries/agent_memories 增加 session_id；
 *  - channel_sessions 增加 brief/summary/last_active_at/generation/archived_at；
 *  - project_work_item_attempts 增加 session_id（attempt → session 溯源）。
 *
 * 时序要求：本函数必须在 tasks 的 legacy 重建之前执行；两处 tasks_new 的
 * INSERT ... SELECT 列清单已同步带 session_id，避免重建时丢列。
 */
import type { DatabaseSync } from 'node:sqlite'
import { migrateAddColumn } from './migrations'

export function migrateSessionContextColumns(db: DatabaseSync): void {
  migrateAddColumn(db, 'channel_sessions', 'summary', 'TEXT NOT NULL DEFAULT \'\'')
  migrateAddColumn(db, 'channel_sessions', 'brief_json', 'TEXT NOT NULL DEFAULT \'{}\'')
  migrateAddColumn(db, 'channel_sessions', 'last_active_at', 'TEXT')
  migrateAddColumn(db, 'channel_sessions', 'generation', 'INTEGER NOT NULL DEFAULT 0')
  // 会话共享（2026-12-02）：visibility=private|channel；session_members 记录人工成员/邀请。
  // 首次引入列时回填：创建者成为 owner 成员；迁移出的历史会话改为频道公开（只读历史）。
  migrateSessionSharing(db)
  // 归档会话(2026-11-25):archived_at 非空 = 从所有会话清单隐藏,仅「设置 → 归档对话」可见。
  // 只加列不改 SCHEMA_SQL 契约(冻结版本哈希),旧库启动路径与本迁移一致。
  migrateAddColumn(db, 'channel_sessions', 'archived_at', 'TEXT')
  // Only opted-in new sessions are managed; existing sessions keep their cwd.
  migrateAddColumn(db, 'channel_sessions', 'work_directory_mode', 'TEXT NOT NULL DEFAULT \'legacy\' CHECK (work_directory_mode IN (\'legacy\', \'managed\'))')
  migrateAddColumn(db, 'channel_sessions', 'product_id', 'TEXT')
  migrateAddColumn(db, 'channel_sessions', 'line_id', 'TEXT')
  migrateAddColumn(db, 'channel_sessions', 'binding_snapshot_json', 'TEXT NOT NULL DEFAULT \'\'')
  migrateAddColumn(db, 'channel_sessions', 'binding_snapshot_hash', 'TEXT NOT NULL DEFAULT \'\'')
  migrateAddColumn(db, 'channel_sessions', 'binding_snapshot_revision', 'INTEGER NOT NULL DEFAULT 0')
  migrateAddColumn(db, 'tasks', 'session_id', 'TEXT')
  migrateAddColumn(db, 'messages', 'session_id', 'TEXT')
  // Session endpoint retries use a durable actor-scoped key; legacy mailbox rows remain NULL.
  migrateAddColumn(db, 'messages', 'actor_user_id', 'TEXT')
  migrateAddColumn(db, 'messages', 'client_message_id', 'TEXT')
  migrateAddColumn(db, 'chat_messages', 'session_id', 'TEXT')
  migrateAddColumn(db, 'chat_deliveries', 'session_id', 'TEXT')
  migrateAddColumn(db, 'agent_memories', 'session_id', 'TEXT NOT NULL DEFAULT \'\'')
  migrateAddColumn(db, 'project_work_item_attempts', 'session_id', 'TEXT')
  const channelCols = db.prepare('PRAGMA table_info(channels)').all() as Array<{ name: string }>
  if (channelCols.some(c => c.name === 'channel_mode')) migrateSessionChannelModeColumn(db)
}

/** 索引必须在 tasks 重建之后创建（rebuild 会丢索引）。 */
export function ensureSessionIndexes(db: DatabaseSync): void {
  db.exec('CREATE INDEX IF NOT EXISTS idx_channel_sessions_active ON channel_sessions(channel_id, status, created_at DESC)')
  db.exec('CREATE INDEX IF NOT EXISTS idx_channel_sessions_archived ON channel_sessions(channel_id, archived_at)')
  db.exec('CREATE INDEX IF NOT EXISTS idx_channel_sessions_project ON channel_sessions(project_id, project_work_item_id, status)')
  db.exec('CREATE INDEX IF NOT EXISTS idx_tasks_session ON tasks(channel_id, session_id, state, created_at)')
  db.exec('CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session_id, created_at)')
  db.exec('DROP INDEX IF EXISTS idx_messages_client_idempotency')
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_client_idempotency ON messages(channel_id, session_id, actor_user_id, client_message_id) WHERE session_id IS NOT NULL AND actor_user_id IS NOT NULL AND client_message_id IS NOT NULL')
  db.exec('CREATE INDEX IF NOT EXISTS idx_chat_messages_session ON chat_messages(session_id, created_at DESC)')
  db.exec('CREATE INDEX IF NOT EXISTS idx_chat_deliveries_session ON chat_deliveries(session_id, status)')
  db.exec('CREATE INDEX IF NOT EXISTS idx_memories_session ON agent_memories(session_id, agent_id, created_at DESC)')
  db.exec('CREATE INDEX IF NOT EXISTS idx_project_attempt_session ON project_work_item_attempts(session_id)')
}

/** Freeze the channel mode for legacy sessions exactly once. */
export function migrateSessionChannelModeColumn(db: DatabaseSync): void {
  const cols = db.prepare('PRAGMA table_info(channel_sessions)').all() as Array<{ name: string }>
  if (cols.some(c => c.name === 'channel_mode')) return
  db.exec('ALTER TABLE channel_sessions ADD COLUMN channel_mode TEXT NOT NULL DEFAULT \'generic\' CHECK (channel_mode IN (\'generic\', \'production_line_integrated\'))')
  db.exec('UPDATE channel_sessions SET channel_mode = COALESCE((SELECT channel_mode FROM channels WHERE channels.id = channel_sessions.channel_id), \'generic\')')
}

/**
 * 会话共享（2026-12-02）增量迁移。
 *
 * - visibility: private（默认）| channel（频道公开，成员可读可加入）
 * - session_members: 人工成员/邀请（owner|member × invited|active|declined|left）
 *
 * 首次引入列时回填创建者为 owner/active；migration 生成的历史会话改为频道公开。
 * 二次启动不再回填，避免覆盖用户后来改回的 private。
 */
export function migrateSessionSharing(db: DatabaseSync): void {
  const cols = db.prepare('PRAGMA table_info(channel_sessions)').all() as Array<{ name: string }>
  const introduced = !cols.some(c => c.name === 'visibility')
  migrateAddColumn(db, 'channel_sessions', 'visibility', 'TEXT NOT NULL DEFAULT \'private\' CHECK (visibility IN (\'private\', \'channel\'))')
  db.exec('CREATE TABLE IF NOT EXISTS session_members (session_id TEXT NOT NULL REFERENCES channel_sessions(id) ON DELETE CASCADE, user_id TEXT NOT NULL, role TEXT NOT NULL DEFAULT \'member\' CHECK (role IN (\'owner\', \'member\')), status TEXT NOT NULL DEFAULT \'invited\' CHECK (status IN (\'invited\', \'active\', \'declined\', \'left\')), invited_by TEXT, created_at TEXT NOT NULL, joined_at TEXT, PRIMARY KEY (session_id, user_id))')
  db.exec('CREATE INDEX IF NOT EXISTS idx_session_members_user ON session_members(user_id, status)')
  db.exec('CREATE INDEX IF NOT EXISTS idx_session_members_session ON session_members(session_id, status)')
  if (!introduced) return
  db.exec('INSERT OR IGNORE INTO session_members (session_id, user_id, role, status, invited_by, created_at, joined_at) SELECT id, created_by, \'owner\', \'active\', NULL, created_at, created_at FROM channel_sessions WHERE created_by_kind = \'user\' AND created_by IS NOT NULL AND length(created_by) = 36 AND substr(created_by, 9, 1) = \'-\' AND substr(created_by, 14, 1) = \'-\' AND substr(created_by, 19, 1) = \'-\' AND substr(created_by, 24, 1) = \'-\'')
  db.exec('UPDATE channel_sessions SET visibility = \'channel\' WHERE created_by = \'migration\'')
}
