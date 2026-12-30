import type { DatabaseSync } from 'node:sqlite'
import { getDcwLineRepo } from '../dcw/dcw-line.repo'

export type ParameterEnvironment = 'simulation' | 'production' | 'unknown'

/** 当前环境只用于提议和再验。历史证据不可根据后续修改的产线配置重新贴标。 */
export function currentParameterEnvironment(_db: DatabaseSync, lineId: string): ParameterEnvironment {
  const line = lineId && getDcwLineRepo().byId(lineId)
  if (!line) return 'unknown'
  if (line.simulated === true) return 'simulation'
  if (process.env.AW_BENCH_MODE === '1') return 'unknown'
  return line.simulated === false ? 'production' : 'unknown'
}

/**
 * e = intervention_events。写尝试在驱动调用前冻结 simulated，旧版可用同次调控的原始记录。
 * legacy 回填使用回填时的配置，不可作证。来源冲突或没有证据时禁止进入提议。
 */
export const interventionEnvironmentSql = `(
  SELECT CASE WHEN MIN(env) = MAX(env) THEN MIN(env) ELSE 'unknown' END FROM (
    SELECT CASE json_type(CASE WHEN json_valid(w.payload_json) THEN w.payload_json ELSE '{}' END, '$.simulated')
      WHEN 'true' THEN 'simulation' WHEN 'false' THEN 'production' END AS env
    FROM dcw_write_attempts w
    WHERE w.id = e.attempt_id AND w.line_id = e.line_id AND w.node_id = e.node_id
      AND (w.intervention_id = '' OR w.intervention_id = e.id)
    UNION ALL
    SELECT CASE json_extract(t.payload_json, '$.record.environment')
      WHEN 'sil' THEN 'simulation' WHEN 'production' THEN 'production' END
    FROM tuning_record_refs r JOIN tuning_events t ON t.action_id = r.record_id AND t.type = 'intent'
    WHERE r.ref_kind = 'intervention' AND r.ref_id = e.id AND json_valid(t.payload_json)
      AND json_extract(t.payload_json, '$.record.lineId') = e.line_id
      AND json_extract(t.payload_json, '$.record.origin') IN ('normal', 'proposal', 'sweep')
  )
)`

export function interventionEnvironment(db: DatabaseSync, interventionId: string, lineId: string): ParameterEnvironment {
  if (!interventionId || !lineId) return 'unknown'
  const row = db.prepare(`SELECT ${interventionEnvironmentSql} AS environment
    FROM intervention_events e WHERE e.id = ? AND e.line_id = ?`).get(interventionId, lineId)
  return row?.environment === 'simulation' || row?.environment === 'production' ? row.environment : 'unknown'
}
