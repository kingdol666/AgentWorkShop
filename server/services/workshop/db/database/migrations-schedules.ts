/**
 * 定时任务/通知偏好增量迁移(R33 Stream D)。
 *
 * - scheduled_tasks.run_at:once(一次性)模式的触发时刻(ISO instant;interval/daily 恒为空串)。
 *   只加列不重建:存量 interval/daily 计划零行为变化(见契约 D1)。
 * - user_notification_prefs:用户级通知外送偏好(每用户一行;webhook_url 空串 = 未配置外送)。
 *
 * 两处均幂等,由 open.ts 在契约 schema 之后调用(与 migrations-memory-policy 同纪律)。
 */
import type { DatabaseSync } from 'node:sqlite'
import { migrateAddColumn } from './migrations'

export function migrateScheduleOnceColumns(db: DatabaseSync): void {
  migrateAddColumn(db, 'scheduled_tasks', 'run_at', 'TEXT NOT NULL DEFAULT \'\'')
  db.prepare(`UPDATE scheduled_tasks SET run_at = '' WHERE run_at IS NULL`).run()
}

export function ensureUserNotificationPrefsTable(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS user_notification_prefs (
      user_id     TEXT PRIMARY KEY,
      webhook_url TEXT NOT NULL DEFAULT '',
      updated_at  TEXT NOT NULL
    );
  `)
}
