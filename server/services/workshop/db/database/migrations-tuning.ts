/**
 * R70 调控历史表（additive，幂等）。
 * 事件账 tuning_events 是事实源；tuning_records 是可重建读侧投影，
 * tuning_record_refs 支撑按 run/opt/intervention/node 的关联检索。
 */
import type { DatabaseSync } from 'node:sqlite'

const STATEMENTS: readonly string[] = [
  'CREATE TABLE IF NOT EXISTS tuning_events ('
  + 'event_seq INTEGER PRIMARY KEY AUTOINCREMENT, '
  + 'event_key TEXT NOT NULL UNIQUE, '
  + 'action_id TEXT NOT NULL, source_id TEXT NOT NULL, type TEXT NOT NULL, '
  + 'occurred_at TEXT NOT NULL, written_at TEXT NOT NULL, payload_json TEXT NOT NULL)',
  'CREATE INDEX IF NOT EXISTS idx_tuning_events_action ON tuning_events(action_id, event_seq)',
  'CREATE TABLE IF NOT EXISTS tuning_records ('
  + 'id TEXT PRIMARY KEY, intent_seq INTEGER NOT NULL DEFAULT 0, '
  + 'kind TEXT NOT NULL, status TEXT NOT NULL, outcome TEXT NOT NULL DEFAULT \'unassessed\', '
  + 'completeness TEXT NOT NULL DEFAULT \'partial\', '
  + 'line_id TEXT NOT NULL DEFAULT \'\', product_id TEXT NOT NULL DEFAULT \'\', '
  + 'recipe_id TEXT NOT NULL DEFAULT \'\', environment TEXT NOT NULL DEFAULT \'unknown\', '
  + 'channel_id TEXT NOT NULL DEFAULT \'\', session_id TEXT NOT NULL DEFAULT \'\', '
  + 'task_id TEXT NOT NULL DEFAULT \'\', condition_key TEXT, node_id TEXT NOT NULL DEFAULT \'\', '
  + 'base_recipe_version INTEGER, dispatch_recipe_version INTEGER, result_recipe_version INTEGER, '
  + 'created_at TEXT NOT NULL, updated_at TEXT NOT NULL, closed_at TEXT, record_json TEXT NOT NULL)',
  'CREATE INDEX IF NOT EXISTS idx_tuning_scope ON tuning_records(channel_id, line_id, product_id, environment, recipe_id, condition_key, created_at DESC)',
  'CREATE INDEX IF NOT EXISTS idx_tuning_line ON tuning_records(line_id, created_at DESC)',
  'CREATE INDEX IF NOT EXISTS idx_tuning_recipe ON tuning_records(recipe_id, created_at DESC)',
  'CREATE TABLE IF NOT EXISTS tuning_record_refs ('
  + 'record_id TEXT NOT NULL, ref_kind TEXT NOT NULL, ref_id TEXT NOT NULL, '
  + 'PRIMARY KEY (record_id, ref_kind, ref_id))',
  'CREATE INDEX IF NOT EXISTS idx_tuning_ref_lookup ON tuning_record_refs(ref_kind, ref_id)',
  'CREATE TABLE IF NOT EXISTS tuning_history_lookups ('
  + 'lookup_id TEXT PRIMARY KEY, actor_id TEXT NOT NULL DEFAULT \'\', '
  + 'channel_id TEXT NOT NULL DEFAULT \'\', session_id TEXT NOT NULL DEFAULT \'\', '
  + 'task_id TEXT NOT NULL DEFAULT \'\', context_fingerprint TEXT NOT NULL DEFAULT \'\', '
  + 'started_at TEXT NOT NULL, completed_at TEXT, status TEXT NOT NULL, '
  + 'record_ids_json TEXT NOT NULL DEFAULT \'[]\')',
  'CREATE INDEX IF NOT EXISTS idx_tuning_lookup_actor ON tuning_history_lookups(actor_id, started_at DESC)',
]

export function migrateTuningHistory(db: DatabaseSync): void {
  // 固定 DDL、无外部输入；逐语句 prepare 执行，确保首次打开旧库即可幂等迁移。
  for (const sql of STATEMENTS) db.prepare(sql).run()
}
