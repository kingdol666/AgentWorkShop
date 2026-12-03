/**
 * 2026-12-03 全工作台 session 作用域迁移。
 *
 * - channel_agents.session_id / clone_of_agent_id / session_role：让成员实例直接可定位
 *   所属平台会话，避免每次 wireMember 扫描全频道 session；
 * - channel_events.session_id：事件历史可按会话分页/回放，支撑时间线/泳道/任务板；
 * - 只加列/索引，不改 SCHEMA_SQL 契约；历史事件按 task/agent 归属做 best-effort 回填。
 */
import type { DatabaseSync } from 'node:sqlite'
import { migrateAddColumn } from './migrations'

function hasColumn(db: DatabaseSync, table: string, column: string): boolean {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>)
    .some(row => row.name === column)
}

export function migrateSessionScopeColumns(db: DatabaseSync): void {
  const agentColumnIntroduced = !hasColumn(db, 'channel_agents', 'session_id')
  const eventColumnIntroduced = !hasColumn(db, 'channel_events', 'session_id')

  migrateAddColumn(db, 'channel_agents', 'session_id', 'TEXT')
  migrateAddColumn(db, 'channel_agents', 'clone_of_agent_id', 'TEXT')
  migrateAddColumn(db, 'channel_agents', 'session_role', 'TEXT')
  migrateAddColumn(db, 'channel_events', 'session_id', 'TEXT')
  db.exec('CREATE INDEX IF NOT EXISTS idx_channel_agents_session ON channel_agents(channel_id, session_id)')
  db.exec('CREATE INDEX IF NOT EXISTS idx_channel_events_session ON channel_events(channel_id, session_id, seq DESC)')

  if (agentColumnIntroduced) {
    const sessions = db.prepare('SELECT id, channel_id AS channelId, instance_kind AS instanceKind, member_map_json AS memberMapJson FROM channel_sessions').all() as Array<{
      id: string
      channelId: string
      instanceKind: string | null
      memberMapJson: string
    }>
    const leads = db.prepare('SELECT id, lead_agent_id AS leadAgentId FROM channels').all() as Array<{ id: string, leadAgentId: string | null }>
    const leadByChannel = new Map(leads.map(row => [row.id, row.leadAgentId]))
    const update = db.prepare(
      `UPDATE channel_agents
       SET session_id = ?, clone_of_agent_id = ?, session_role = ?
       WHERE id = ? AND channel_id = ? AND session_id IS NULL`,
    )
    for (const session of sessions) {
      // project 会话是身份映射（base lead -> 同一个 base lead），不是 clone；
      // 回填会把 project leader 误标成平台 session 成员，必须跳过。
      if (session.instanceKind === 'project') continue
      let map: Record<string, string>
      try {
        map = JSON.parse(session.memberMapJson || '{}') as Record<string, string>
      }
      catch {
        continue
      }
      const leadId = leadByChannel.get(session.channelId) ?? null
      for (const [baseId, cloneId] of Object.entries(map)) {
        if (!cloneId || baseId === cloneId) continue
        update.run(session.id, baseId, baseId === leadId ? 'lead' : 'worker', cloneId, session.channelId)
      }
    }
  }

  if (eventColumnIntroduced) {
    // 任务归属最可靠：task.session_id 是任务驱动改造时写入的事实。
    db.exec(`UPDATE channel_events
             SET session_id = (SELECT session_id FROM tasks WHERE tasks.id = channel_events.task_id)
             WHERE session_id IS NULL AND task_id IS NOT NULL`)
    // clone 成员归属：channel_agents.session_id 已在上面回填。
    // 只允许会话域事件，避免把 chat.*/daq.* 等频道级事件的发送方 clone 误标成会话。
    const SESSION_EVENT_TYPES = [
      'agent.message', 'agent.delta', 'agent.status.message', 'agent.block', 'agent.status',
      'a2a.message', 'a2a.artifact', 'error', 'task.status', 'task.progress',
      'hitl.request', 'hitl.resolved', 'agent.member', 'memory.saved',
    ]
    const typePlaceholders = SESSION_EVENT_TYPES.map(() => '?').join(', ')
    db.prepare(`UPDATE channel_events
             SET session_id = (SELECT session_id FROM channel_agents
                               WHERE channel_agents.id = channel_events.agent_id
                                 AND channel_agents.channel_id = channel_events.channel_id)
             WHERE session_id IS NULL AND agent_id IS NOT NULL AND type IN (${typePlaceholders})`)
      .run(...SESSION_EVENT_TYPES)
    // 会话消息：payload.metadata['x-aw-session-id']（SQLite JSON1 可用；坏 payload 忽略）。
    try {
      db.exec(`UPDATE channel_events
               SET session_id = json_extract(payload_json, '$.metadata."x-aw-session-id"')
               WHERE session_id IS NULL AND type = 'a2a.message'
                 AND json_valid(payload_json)
                 AND json_extract(payload_json, '$.metadata."x-aw-session-id"') IS NOT NULL`)
    }
    catch {
      // 老 SQLite 无 JSON1：新事件仍由 publish 写入 session_id，历史事件保留 NULL。
    }
  }
}
