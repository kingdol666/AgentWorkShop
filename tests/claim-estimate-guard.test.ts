/**
 * R34-03 claim verdict/claimStatus 口径守卫(§5.2):
 *  - effect 或 CI 任一为空 → 不得 support/structured,降级 unverified/unknown;
 *  - 有完整统计估计的 identifiable_effect 保持 supported/structured(对照行不变);
 *  - 人工定性 keep 无估计量不得升级 identifiable_effect;
 *  - 反射蒸馏不得把无估计量的 identifiable_effect 判为 positive。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-claim-guard-'))
delete process.env.AW_BENCH_MODE

const { openWorkshopDb } = await import('../server/services/workshop/db/database')
const { configureAmlRuntime } = await import('../server/services/workshop/aml/runtime')
const { createMemoryRepo } = await import('../server/services/workshop/db/memory.repo')
const { recordParameterClaim, resyncClaimsForIntervention } = await import('../server/services/workshop/experience/claims')
const { distillInterventionFact } = await import('../server/services/workshop/runtime/memory/reflector')
const ledger = await import('../server/services/workshop/aml/intervention-ledger')

const db = openWorkshopDb(join(process.env.AW_HOME!, 'guard.sqlite'))
configureAmlRuntime(db)
const now = new Date().toISOString()
db.prepare(`INSERT INTO channels (id, name, description, scenario_prompt, llm_json, workspace, enabled, version, line_id, created_at, updated_at)
  VALUES ('c1','C1','','','','{}',1,1,'L1',?,?)`).run(now, now)
const repo = createMemoryRepo(db)

function makeExperience(key: string) {
  return repo.upsertExperience({
    channelId: 'c1', agentId: 'a1', kind: 'experience',
    title: '测试主张', titleFts: '测 试 主 张', content: '测试内容', importance: 0.7,
    taskId: 'task-1', sessionId: 's-1', dedupKey: key, outcome: 'positive',
    evidence: { interventionEventId: 'intv-x' }, scopeKind: 'line', scopeKey: 'L1', status: 'candidate',
  }).id
}

const baseFact = {
  source: 'intervention' as const,
  channelId: 'c1', agentId: 'system:ledger',
  nodeName: '保压压力SP', nodeId: 'dcw-hold', targetNodeId: 'daq-thickness',
  fromValue: 60, toValue: 62, actualValue: 62, recipeRunId: 'run-1',
  recipeId: 'R1', recipeRevision: '3', productId: 'P1', lineId: 'L1',
  taskId: 'task-1', sessionId: 's-1', attemptId: 'wat-1',
  criterion: { metric: 'wall_thickness', op: 'gt', threshold: null, mde: null, basis: 'explore' },
}

test('无统计估计(effect/CI 全空)的 identifiable_effect 不得落 structured/support', () => {
  const memoryId = makeExperience('exp:int:intv-guard-1')
  const fact = { ...baseFact, eventId: 'intv-guard-1', verdict: 'identifiable_effect' as const, effect: null, ciLow: null, ciHigh: null, mde: null }
  const out = recordParameterClaim(db, { memoryId, fact })
  assert.ok(out?.claimId)
  const row = db.prepare('SELECT * FROM experience_claims WHERE memory_id = ?').get(memoryId) as Record<string, unknown>
  assert.equal(row.claim_status, 'unverified', '无估计量不得标 structured')
  assert.equal(row.polarity, 'unknown', '无估计量不得标 support')
})

test('有完整 effect/CI 的 identifiable_effect 保持 structured/support(对照行不变)', () => {
  const memoryId = makeExperience('exp:int:intv-guard-2')
  const fact = { ...baseFact, eventId: 'intv-guard-2', verdict: 'identifiable_effect' as const, effect: 0.42, ciLow: 0.3, ciHigh: 0.54, mde: 0.1 }
  const out = recordParameterClaim(db, { memoryId, fact })
  assert.ok(out?.claimId)
  const row = db.prepare('SELECT * FROM experience_claims WHERE memory_id = ?').get(memoryId) as Record<string, unknown>
  assert.equal(row.claim_status, 'structured')
  assert.equal(row.polarity, 'support')
})

test('反射蒸馏:无估计量的 identifiable_effect 不得判 positive', () => {
  const d = distillInterventionFact({
    ...baseFact, eventId: 'ie-guard-1', verdict: 'identifiable_effect', effect: null, ciLow: null, ciHigh: null, mde: null,
  })
  assert.ok(d)
  assert.notEqual(d!.outcome, 'positive', '无统计估计不得蒸馏为正效应经验')
})

test('recipe-judge keep:无估计量不升级 identifiable_effect;有估计量才升级', () => {
  const noEstimate = ledger.mapRecipeJudgeVerdict({ effect: null, ciLow: null, ciHigh: null }, 'keep')
  assert.notEqual(noEstimate.verdict, 'identifiable_effect', '无估计量 keep 不得升 identifiable_effect')
  assert.equal(noEstimate.verdict, 'unassessed')

  const withEstimate = ledger.mapRecipeJudgeVerdict({ effect: -1.9419, ciLow: -1.9807, ciHigh: -1.9032, mde: 0.0618 }, 'keep')
  assert.equal(withEstimate.verdict, 'identifiable_effect')
})

test('台账降级后既有 claim 同源重算为 unverified/unknown', () => {
  const ledgerId = ledger.recordIntervention({
    nodeId: 'dw-rsync', lineId: 'L1', fromValue: 60, toValue: 62, actualValue: 62,
    path: 'agent', actor: 'ag-c', targetNodeId: 'daq-thickness',
  })
  const memoryId = makeExperience('exp:int:intv-rsync')
  const fact = { ...baseFact, eventId: ledgerId, verdict: 'identifiable_effect' as const, effect: 0.42, ciLow: 0.3, ciHigh: 0.54, mde: 0.1 }
  recordParameterClaim(db, { memoryId, fact })
  // 台账被粗粒度 keep 重标为 identifiable,但估计量被清空(无统计估计)
  ledger.attachAssessment(ledgerId, { verdict: 'identifiable_effect', effect: null, ciLow: null, ciHigh: null, mde: null })
  const changed = resyncClaimsForIntervention(db, ledgerId)
  assert.ok(changed >= 1)
  const row = db.prepare('SELECT * FROM experience_claims WHERE intervention_id = ?').get(ledgerId) as Record<string, unknown>
  assert.equal(row.claim_status, 'unverified')
  assert.equal(row.polarity, 'unknown')
})
