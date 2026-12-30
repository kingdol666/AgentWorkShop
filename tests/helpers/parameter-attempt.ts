import type { DatabaseSync } from 'node:sqlite'
import { linkWriteAttemptIntervention, markWriteDispatched, recordWriteIntent, settleWriteAttempt } from '../../server/services/workshop/dcw/write-attempt-ledger'
import type { InterventionFact } from '../../server/services/workshop/runtime/memory/reflector'

/** 在测试数据库中保留与主张完全一致的写入上下文与判定，供建议生成和下发再验。 */
export function seedParameterAttempt(db: DatabaseSync, fact: InterventionFact, simulated: boolean): InterventionFact {
  const now = new Date().toISOString()
  const attemptId = recordWriteIntent(db, {
    nodeId: fact.nodeId!, lineId: fact.lineId, payloadHash: 'fixture', payload: { simulated },
  })
  markWriteDispatched(db, attemptId)
  settleWriteAttempt(db, attemptId, 'verified')
  db.prepare(`INSERT INTO intervention_events
    (id, ts, line_id, node_id, from_value, to_value, actual_value, ack, path, channel_id, recipe_id,
     target_node_id, verdict, effect, ci_low, ci_high, criterion_json, created_at, updated_at, attempt_id,
     recipe_revision, product_id, recipe_run_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'readback-verified', 'recipe', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    fact.eventId, now, fact.lineId!, fact.nodeId!, fact.fromValue ?? null, fact.toValue ?? null, fact.actualValue ?? null,
    fact.channelId, fact.recipeId!, fact.targetNodeId!, fact.verdict, fact.effect ?? null, fact.ciLow ?? null,
    fact.ciHigh ?? null, JSON.stringify(fact.criterion), now, now, attemptId, fact.recipeRevision!, fact.productId!, fact.recipeRunId ?? null,
  )
  linkWriteAttemptIntervention(db, attemptId, fact.eventId)
  return { ...fact, ack: 'readback-verified', attemptId }
}
