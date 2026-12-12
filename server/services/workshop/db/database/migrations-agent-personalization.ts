/**
 * R33 Agent 个性化（channel_agents.personalization_json）。
 *
 * 只加列，不改 SCHEMA_SQL 契约（与 migrations-memory-policy 同口径）：
 *  - 空串 = 未设置，运行时按 DEFAULT_AGENT_PERSONALIZATION 生效（默认行为零变化）；
 *  - 会话 clone 行不落个性化副本：运行时解析到基础成员（见 agents/personalization/resolve.ts），
 *    因此 PATCH 基础成员后卸载 clone 运行时即可让既有会话下一回合生效。
 */
import type { DatabaseSync } from 'node:sqlite'
import { migrateAddColumn } from './migrations'

export function migrateChannelAgentPersonalization(db: DatabaseSync): void {
  migrateAddColumn(db, 'channel_agents', 'personalization_json', 'TEXT NOT NULL DEFAULT \'\'')
}
