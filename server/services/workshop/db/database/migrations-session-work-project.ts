/**
 * 工作目录仓库（2026-12-11）增量迁移：只建表/加列，不改 SCHEMA_SQL 契约。
 *
 * channel_sessions.work_project_id 非空 = 会话绑定用户选择的工作目录；
 * 此时 work_directory_mode 保持 legacy（不再派发受管目录），
 * 项目根由 session_work_projects.root_path 唯一决定。
 */
import type { DatabaseSync } from 'node:sqlite'
import { migrateAddColumn } from './migrations'

export function migrateSessionWorkProjects(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS session_work_projects (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    name TEXT NOT NULL,
    root_path TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    last_used_at TEXT
  )`)
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_session_work_projects_owner_root ON session_work_projects(owner_id, root_path)')
  db.exec('CREATE INDEX IF NOT EXISTS idx_session_work_projects_owner ON session_work_projects(owner_id, updated_at DESC)')
  migrateAddColumn(db, 'channel_sessions', 'work_project_id', 'TEXT')
  db.exec('CREATE INDEX IF NOT EXISTS idx_channel_sessions_work_project ON channel_sessions(work_project_id)')
}
