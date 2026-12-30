/**
 * R57 实机复现回归：两步独立可辨识效应经验合并 → 晋升 → 部署后，参数建议仍 cold_start。
 *
 * 根因：
 *  - 反思器每次干预 verdict 生成一条独立经验记忆 + 一条结构化 claim；
 *  - mergeExperiences 只把 supportUnits 并集写进基行 evidence_json，兄弟记忆仍是 candidate；
 *  - queryParameterExperience(deployedOnly) 只按 c.memory_id = deployed 基行过滤，
 *    兄弟记忆的 claim 被排除 → 提议引擎永远只看到 1 个独立单元 → 独立证据不足 2。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { seedParameterAttempt } from './helpers/parameter-attempt'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-rsi-merge-proposal-'))
delete process.env.AW_BENCH_MODE

const { openWorkshopDb } = await import('../server/services/workshop/db/database')
const { configureAmlRuntime } = await import('../server/services/workshop/aml/runtime')
const { createMemoryRepo } = await import('../server/services/workshop/db/memory.repo')
const { getDcwLineRepo } = await import('../server/services/workshop/dcw/dcw-line.repo')
const { recordParameterClaim } = await import('../server/services/workshop/experience/claims')
const { mergeExperiences, promoteExperience } = await import('../server/services/workshop/experience/promote')
const { deployExperience } = await import('../server/services/workshop/experience/deploy')
const { proposeParameterAdjustment } = await import('../server/services/workshop/experience/parameter-proposal')

;(globalThis as unknown as { __workshopManager?: unknown }).__workshopManager = { channelModeOf: () => 'production_line_integrated' }

const db = openWorkshopDb(join(process.env.AW_HOME!, 'proposal.sqlite'))
configureAmlRuntime(db)
const now = new Date().toISOString()
db.prepare(`INSERT INTO channels (id, name, description, scenario_prompt, llm_json, workspace, enabled, version, line_id, channel_mode, owner_user_id, created_at, updated_at)
  VALUES ('c1','C1','','','','{}',1,1,'L1','production_line_integrated','u1',?,?)`).run(now, now)
const repo = createMemoryRepo(db)
getDcwLineRepo().create({ name: 'Production', simulated: false }).id = 'L1'

function seedExperience(eventId: string, effect: number) {
  const memoryId = repo.upsertExperience({
    channelId: 'c1', agentId: 'system:ledger', kind: 'experience',
    title: `干预判定 identifiable_effect：hold-pressure-sp ${eventId}`,
    titleFts: `干 预 判 定 ${eventId}`,
    content: `节点 hold-pressure-sp 干预效应 ${effect}`,
    importance: 0.9, dedupKey: `exp:${eventId}`,
    evidence: {
      interventionEventId: eventId,
      supportUnits: [{ id: `event:${eventId}`, kind: 'event', verdict: 'identifiable_effect' }],
    },
    scopeKind: 'line', scopeKey: 'L1', status: 'candidate',
  }).id
  const out = recordParameterClaim(db, {
    memoryId,
    fact: seedParameterAttempt(db, {
      source: 'intervention', channelId: 'c1', agentId: 'system:ledger', eventId,
      verdict: 'identifiable_effect', nodeName: 'hold-pressure-sp', nodeId: 'dcw-hold',
      targetNodeId: 'daq-weight', fromValue: 64.8, toValue: 66.6, actualValue: 66.6,
      recipeRunId: '', recipeId: 'R1', recipeRevision: '2', productId: 'P1', lineId: 'L1',
      taskId: '', sessionId: '', attemptId: `wa-${eventId}`,
      effect, ciLow: effect - 0.03, ciHigh: effect + 0.03, mde: 0.02,
      criterion: { metric: 'part_weight', op: '>', threshold: 32.5, mde: 0.02 },
    }, false),
  })
  assert.ok(out, 'structured claim should be recorded')
  return { memoryId, versionId: out!.versionId }
}

const a = seedExperience('intv-a', 0.1)
const b = seedExperience('intv-b', 0.12)

test('合并后的兄弟经验 claim 计入已部署经验的独立证据（不再 cold_start）', () => {
  const before = proposeParameterAdjustment(db, {
    channelId: 'c1', lineId: 'L1', productId: 'P1', recipeId: 'R1', recipeRevision: '2',
    nodeIds: ['dcw-hold'], currentValues: { 'dcw-hold': 68.4 }, targetMetric: 'part_weight', actor: 'u1',
  })
  assert.equal(before.mode, 'cold_start')

  const merged = mergeExperiences(db, { channelId: 'c1', memoryIds: [a.memoryId, b.memoryId], actor: 'u1' })
  assert.equal(merged.ok, true, merged.reasons.join('；'))
  const baseRow = repo.getById(a.memoryId)!
  const baseEvidence = JSON.parse(String(baseRow.evidenceJson)) as { mergedMemoryIds?: string[] }
  assert.deepEqual(baseEvidence.mergedMemoryIds, [b.memoryId])

  assert.equal(promoteExperience(db, { memoryId: a.memoryId, channelId: 'c1', to: 'validated', actor: 'u1' }).ok, true)
  const deployed = deployExperience(db, { memoryId: a.memoryId, channelId: 'c1', target: 'active', actor: 'u1' })
  assert.equal(deployed.ok, true, deployed.reasons.join('；'))

  const after = proposeParameterAdjustment(db, {
    channelId: 'c1', lineId: 'L1', productId: 'P1', recipeId: 'R1', recipeRevision: '2',
    nodeIds: ['dcw-hold'], currentValues: { 'dcw-hold': 68.4 }, targetMetric: 'part_weight', actor: 'u1',
  })
  assert.equal(after.mode, 'exploit', after.messages.join('；'))
  assert.equal(after.suggestions.length, 1)
  const s = after.suggestions[0]!
  assert.equal(s.support, 2)
  assert.equal(s.direction, 'increase')
  assert.equal(s.fromValue, 68.4)
  assert.ok(Math.abs(s.toValue - 70.2) < 1e-9)
  assert.ok(Math.abs((s.expectedEffect ?? 0) - 0.11) < 1e-9)
  assert.deepEqual(s.evidence.map(e => e.memoryId).sort(), [a.memoryId, b.memoryId].sort())
  assert.equal(after.doNothing.kind, 'do_nothing')
})

test('撤下部署后，合并组 claim 全部退出建议候选', () => {
  const withdrawn = deployExperience(db, { memoryId: a.memoryId, channelId: 'c1', target: 'withdrawn', actor: 'u1' })
  assert.equal(withdrawn.ok, true, withdrawn.reasons.join('；'))
  const after = proposeParameterAdjustment(db, {
    channelId: 'c1', lineId: 'L1', productId: 'P1', recipeId: 'R1', recipeRevision: '2',
    nodeIds: ['dcw-hold'], currentValues: { 'dcw-hold': 68.4 }, targetMetric: 'part_weight', actor: 'u1',
  })
  assert.equal(after.mode, 'cold_start')
  assert.equal(after.suggestions.length, 0)
})

test.after(() => db.close())
