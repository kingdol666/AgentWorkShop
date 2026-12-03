/**
 * 2026-12-03 任务可恢复暂停 / 硬超时 / 客户端幂等键。
 *
 * 只加列与索引；必须在 tasks legacy rebuild 之后执行（rebuild 的列清单不含这些新列时
 * 在 rebuild 之前加列会被丢失）。paused_at 是叠加层，不新增 TaskState。
 */
import type { DatabaseSync } from 'node:sqlite'
import { migrateAddColumn } from './migrations'
import { ROOT_BUDGET_MAX_MS } from '../../runtime/task-engine/root-budget'

function hasColumn(db: DatabaseSync, table: string, column: string): boolean {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>)
    .some(row => row.name === column)
}

export function migrateTaskRecoveryColumns(db: DatabaseSync): void {
  const introduced = !hasColumn(db, 'tasks', 'paused_at')
  migrateAddColumn(db, 'tasks', 'paused_at', 'TEXT')
  migrateAddColumn(db, 'tasks', 'pause_reason', 'TEXT')
  migrateAddColumn(db, 'tasks', 'resume_count', 'INTEGER NOT NULL DEFAULT 0')
  migrateAddColumn(db, 'tasks', 'hard_deadline_at', 'TEXT')
  migrateAddColumn(db, 'tasks', 'client_task_id', 'TEXT')
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_tasks_client_task_id
    ON tasks(channel_id, session_id, client_task_id) WHERE client_task_id IS NOT NULL`)
  db.exec('CREATE INDEX IF NOT EXISTS idx_tasks_paused ON tasks(channel_id, paused_at)')
  // 自动恢复尝试台账（与人工 resume_count 分开计数；dead assign 直接暂停，不复活）。
  db.exec(`CREATE TABLE IF NOT EXISTS task_recovery_attempts (
    task_id         TEXT PRIMARY KEY,
    channel_id      TEXT NOT NULL,
    session_id      TEXT,
    attempts        INTEGER NOT NULL DEFAULT 0,
    last_attempt_at TEXT,
    last_reason     TEXT
  )`)
  db.exec(`CREATE INDEX IF NOT EXISTS idx_task_recovery_attempts_channel
    ON task_recovery_attempts(channel_id, session_id)`)
  if (!introduced) return

  // 既有非终态 root 补硬上限；超过上限的旧任务不在这里直接处决，由 reaper 按统一策略暂停。
  const rows = db.prepare(
    `SELECT id, created_at AS createdAt FROM tasks WHERE parent_id IS NULL
       AND state NOT IN ('COMPLETED','FAILED','CANCELED')`,
  ).all() as Array<{ id: string, createdAt: string }>
  const update = db.prepare('UPDATE tasks SET hard_deadline_at = ? WHERE id = ?')
  for (const row of rows) {
    const created = Date.parse(row.createdAt)
    if (!Number.isFinite(created)) continue
    update.run(new Date(created + ROOT_BUDGET_MAX_MS).toISOString(), row.id)
  }
}
