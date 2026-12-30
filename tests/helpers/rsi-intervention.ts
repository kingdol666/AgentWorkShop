import type { DatabaseSync } from 'node:sqlite'
import { recordWriteIntent } from '../../server/services/workshop/dcw/write-attempt-ledger'

/** 两组带独立回读和判读窗的干预。默认值对应需降低 IAE 的正例。 */
export function seedJudgedIntervention(db: DatabaseSync, id: string, recipeId: string, options: {
  fromValue?: number | null
  toValue?: number
  detail?: Record<string, unknown>
  nodeId?: string
  noSnapshot?: boolean
} = {}) {
  const now = new Date().toISOString()
  const detail = {
    via: 'dcw-judge-stat', judgeVerdict: 'keep', targetMetric: 'daq-iae',
    criterion: { metric: 'daq-iae', direction: 'min', op: 'lt' },
    windowSeconds: 300, preMean: 12, postMean: 10.52, preSampleCount: 83, postSampleCount: 82,
    ...options.detail,
  }
  const effect = detail.postMean - detail.preMean
  const toValue = options.toValue ?? 218.5
  db.prepare(`INSERT INTO intervention_events
    (id, ts, line_id, node_id, from_value, to_value, actual_value, ack, path, channel_id, recipe_id,
     target_node_id, verdict, effect, ci_low, ci_high, verdict_json, created_at, updated_at)
    VALUES (?, ?, 'line-1', 'dcw-sp', ?, ?, ?, 'readback-verified', 'recipe', 'ch-1', ?, ?,
      'identifiable_effect', ?, ?, ?, ?, ?, ?)`).run(
    id, now, options.fromValue === undefined ? 220 : options.fromValue, toValue, toValue, recipeId,
    detail.targetMetric, effect, effect - 0.02, effect + 0.02, JSON.stringify(detail), now, now,
  )
  if (!options.noSnapshot) {
    const nodeId = options.nodeId ?? 'dcw-sp'
    const attempt = recordWriteIntent(db, { nodeId, lineId: 'line-1', payloadHash: id, payload: { simulated: true } })
    db.prepare('UPDATE intervention_events SET node_id = ?, attempt_id = ? WHERE id = ?').run(nodeId, attempt, id)
  }
  return { interventionEventId: id }
}
