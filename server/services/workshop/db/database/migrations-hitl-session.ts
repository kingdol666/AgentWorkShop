/**
 * 2026-12-03 HITL 平台会话列。
 *
 * 既有 `session_id` 是**引擎会话**（omp/codex 原生会话 id，用于重启对账），
 * 与平台 Channel 会话（cs-…）不是同一维度。pending 快照/HITL 历史按平台 session
 * 过滤必须有独立列；只加列 + 索引，不改既有行语义（旧行为 NULL = 未知）。
 */
import type { DatabaseSync } from 'node:sqlite'
import { migrateAddColumn } from './migrations'

export function migrateHitlPlatformSession(db: DatabaseSync): void {
  migrateAddColumn(db, 'hitl_requests', 'platform_session_id', 'TEXT')
  db.exec('CREATE INDEX IF NOT EXISTS idx_hitl_platform_session ON hitl_requests(channel_id, platform_session_id)')
}
