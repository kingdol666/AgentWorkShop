/**
 * 参数建议引擎（批次 M2/M3，2026-11-27）。
 *
 * **只读建议，绝不下发**：
 *  - 硬过滤：validated+deployed / line / product 或空 / node / recipeRevision / 有效窗口 / ≥2 独立证据；
 *  - 输出 1–3 条建议 + 必带 doNothing；无经验走 cold_start；全 refute 不重复该方向；
 *  - 每条建议带 intervention/daq 证据深链，落 parameter_proposals；
 *  - 下发仍必须走 recipe_trial/update/apply + HITL + 本体护栏；本模块没有任何设备写路径。
 */
import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { appendEvidenceVersion, getVersion, headVersionId } from './versions'
import type { EvidenceRef, ParameterClaim } from './types'
import { queryParameterExperience, type ParameterExperienceItem } from './claims'
import { directionOf, parameterPolarity, targetDirectionOf } from './parameter-effect'
import { currentParameterEnvironment, interventionEnvironment } from './parameter-environment'
import { collectInterventionFact } from '../runtime/memory/reflect-collector'
import type { TuningExpected } from '../dcw/tuning-history/types'

export interface ProposalInput {
  channelId: string
  lineId: string
  productId?: string
  recipeId?: string
  recipeRevision?: string
  nodeIds?: string[]
  currentValues?: Record<string, number>
  targetMetric?: string
  actor: string
}

export interface ProposalSuggestion {
  expected: TuningExpected
  id: string
  nodeId: string
  nodeName: string
  variable: string
  direction: 'increase' | 'decrease' | 'stable'
  fromValue: number | null
  toValue: number
  expectedEffect: number | null
  ciLow: number | null
  ciHigh: number | null
  targetDirection: string
  confidence: number
  mode: 'exploit' | 'explore' | 'cold_start'
  support: number
  refute: number
  evidence: Array<{ memoryId: string, claimId: string, interventionId: string, daqEvidenceId: string }>
  reasons: string[]
}

export interface ProposalResult {
  mode: 'exploit' | 'explore' | 'cold_start'
  suggestions: ProposalSuggestion[]
  doNothing: { kind: 'do_nothing', reason: string }
  messages: string[]
}

interface ProposalRow {
  id: string
  channelId: string
  lineId: string
  productId: string
  recipeId: string
  recipeRevision: string
  nodeId: string
  nodeName: string
  variable: string
  fromValue: number | null
  toValue: number | null
  expectedEffect: number | null
  ciLow: number | null
  ciHigh: number | null
  targetDirection: string
  confidence: number
  mode: string
  evidenceJson: string
  constraintsJson: string
  status: string
  appliedRecipeRevision: string
  feedbackJson: string
}

const SELECT_COLS = `id, channel_id AS channelId, line_id AS lineId, product_id AS productId, recipe_id AS recipeId,
  recipe_revision AS recipeRevision, node_id AS nodeId, node_name AS nodeName, variable, from_value AS fromValue,
  to_value AS toValue, expected_effect AS expectedEffect, ci_low AS ciLow, ci_high AS ciHigh,
  target_direction AS targetDirection, confidence, mode, evidence_json AS evidenceJson,
  constraints_json AS constraintsJson, status, applied_recipe_revision AS appliedRecipeRevision, feedback_json AS feedbackJson`

function objective(node: string | undefined, metric: unknown, direction: string, center: unknown, tolerance: unknown): TuningExpected | null {
  if (!node || (direction !== 'band' && direction !== 'increase' && direction !== 'decrease')) return null
  const targetMetric = typeof metric === 'string' && metric ? metric : node
  if (direction !== 'band') return { targetNodeId: node, targetMetric, direction }
  if (typeof center !== 'number' || typeof tolerance !== 'number' || !(tolerance > 0)) return null
  const lower = center - tolerance
  const upper = center + tolerance
  if (!Number.isFinite(lower) || !Number.isFinite(upper) || lower >= upper) return null
  return { targetNodeId: node, targetMetric, direction, lower, upper }
}

function sameObjective(a: TuningExpected | null | undefined, b: TuningExpected | null | undefined): boolean {
  if (!a?.targetNodeId || !b?.targetNodeId || a.targetNodeId !== b.targetNodeId
    || (a.targetMetric || a.targetNodeId) !== (b.targetMetric || b.targetNodeId) || a.direction !== b.direction) return false
  if (a.direction !== 'band') return a.lower == null && a.upper == null && b.lower == null && b.upper == null
  // 中心值和容差反算边界时允许浮点舍入，不采用执行器量程容差。
  return (['lower', 'upper'] as const).every((key) => {
    const x = a[key]
    const y = b[key]
    return typeof x === 'number' && typeof y === 'number' && Number.isFinite(x) && Number.isFinite(y)
      && Math.abs(x - y) <= 4 * Number.EPSILON * Math.max(1, Math.abs(x), Math.abs(y))
  })
}

function unitEvidence(item: ParameterExperienceItem): string {
  return item.runId ? `run:${item.runId}` : `event:${item.interventionId}`
}

function groupEvidence(items: ParameterExperienceItem[]): ParameterExperienceItem[] {
  // 同一 run 的多节点/多干预共享一个独立单元：组内只保留最早一条作为代表
  const seen = new Set<string>()
  const out: ParameterExperienceItem[] = []
  for (const item of items) {
    const unit = unitEvidence(item)
    if (seen.has(unit)) continue
    seen.add(unit)
    out.push(item)
  }
  return out
}

/**
 * 生成建议（幂等：同一 scope/节点/证据集不重复落库）。
 * 无合格经验 → cold_start + doNothing（不硬编方向）。
 */
export function proposeParameterAdjustment(db: DatabaseSync, input: ProposalInput): ProposalResult {
  const messages: string[] = []
  const items = queryParameterExperience(db, {
    environment: currentParameterEnvironment(db, input.lineId),
    lineId: input.lineId,
    productId: input.productId || undefined,
    recipeRevision: input.recipeRevision || undefined,
    deployedOnly: true,
    limit: 200,
    // 作用域（fail-closed）：建议只能基于本频道经验 + 本产线经验（与推荐/手册同口径）。
    scopeChannelIds: [input.channelId],
    scopeLineIds: input.lineId ? [input.lineId] : [],
  }).filter(item => !input.nodeIds || input.nodeIds.length === 0 || input.nodeIds.includes(item.nodeId))
    .filter(item => item.claimStatus === 'structured' && (item.verdict === 'identifiable_effect' || item.verdict === 'no_resolvable_effect'))
    .filter(item => !input.recipeId || item.recipeId === input.recipeId)
    .filter(item => !input.targetMetric || item.targetMetric === input.targetMetric || item.targetNodeId === input.targetMetric)

  const byNode = new Map<string, ParameterExperienceItem[]>()
  for (const item of items) {
    // 同节点的相反动作、不同指标或不同配方不能互相凑足两次独立证据。
    const key = JSON.stringify([item.nodeId, item.productId, item.recipeId, item.recipeRevision, item.direction,
      item.targetNodeId, item.targetMetric, item.targetDirection, item.targetValue, item.tolerance,
      item.targetDirection === 'band' ? [item.fromValue, item.toValue] : null])
    const list = byNode.get(key) ?? []
    list.push(item)
    byNode.set(key, list)
  }
  const suggestions: ProposalSuggestion[] = []
  for (const list of byNode.values()) {
    const support = groupEvidence(list.filter(i => i.verdict === 'identifiable_effect' && i.effect != null && i.polarity === 'support'))
    const refute = groupEvidence(list.filter(i => i.polarity === 'refute'))
    const first = support[0] ?? refute[0]
    if (!first) continue
    const nodeId = first.nodeId
    if (suggestions.some(s => s.nodeId === nodeId)) continue
    // 全 refute / 无支持 → 不重复该方向
    if (support.length === 0) {
      messages.push(`${first.nodeName || nodeId}：历史仅有负结论，不重复该方向。`)
      continue
    }
    // 独立证据门槛：同 run 多节点共享单元，至少 2 个单元
    if (support.length < 2) {
      messages.push(`${first.nodeName || nodeId}：独立证据不足 2 个（${support.length}），不生成建议，继续积累。`)
      continue
    }
    const effect = support.reduce((a, b) => a + (b.effect ?? 0), 0) / support.length
    const ciLow = support.map(s => s.ciLow).filter((v): v is number => v != null).sort((a, b) => a - b)[0] ?? null
    const ciHigh = support.map(s => s.ciHigh).filter((v): v is number => v != null).sort((a, b) => b - a)[0] ?? null
    const direction = first.direction === 'increase' || first.direction === 'decrease' ? first.direction : 'stable'
    if (direction === 'stable') continue
    if (first.fromValue == null || first.toValue == null) continue
    const delta = Math.abs(first.toValue - first.fromValue)
    const fromValue = input.currentValues?.[nodeId] ?? first.fromValue ?? null
    if (!Number.isFinite(fromValue)) {
      messages.push(`${first.nodeName || nodeId}：缺少当前值，无法给出 from→to；请在调用时提供 currentValues。`)
      continue
    }
    // 区间目标只可复用在同一前值、同一步幅上复现过的动作，不外推到目标另一侧。
    if (first.targetDirection === 'band' && first.fromValue !== fromValue) continue
    const toValue = direction === 'increase' ? fromValue + delta : fromValue - delta
    if (!Number.isFinite(toValue) || refute.some(r => r.verdict === 'identifiable_effect' && r.fromValue === fromValue && r.toValue === toValue)) continue
    const confidence = Math.max(0.2, Math.min(0.95, support.length / (support.length + refute.length + 1)))
    const evidence = support.map(s => ({
      memoryId: s.memoryId, claimId: s.claimId, interventionId: s.interventionId, daqEvidenceId: s.daqEvidenceId,
    }))
    const expected = objective(first.targetNodeId, first.targetMetric, first.targetDirection, first.targetValue, first.tolerance)
    if (!expected) continue
    const id = `prop-${randomUUID().slice(0, 12)}`
    const constraints = {
      expected,
      recipeId: input.recipeId || first.recipeId,
      recipeRevision: input.recipeRevision || first.recipeRevision,
      targetMetric: input.targetMetric ?? first.targetMetric,
      refuteClaimIds: list.filter(i => i.polarity === 'refute').map(i => i.claimId),
      note: '只读建议；下发必须走 recipe_trial/update + HITL + 本体护栏',
    }
    db.prepare(
      `INSERT INTO parameter_proposals
        (id, channel_id, line_id, product_id, recipe_id, recipe_revision, node_id, node_name, variable,
         from_value, to_value, expected_effect, ci_low, ci_high, target_direction, confidence, mode,
         evidence_json, constraints_json, status, applied_recipe_revision, proposal_id_origin, feedback_json, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'exploit', ?, ?, 'proposed', '', '', '{}', ?, ?, ?)`,
    ).run(id, input.channelId, input.lineId, input.productId || first.productId, input.recipeId || first.recipeId,
      input.recipeRevision || first.recipeRevision, nodeId, first.nodeName, first.variable,
      fromValue, toValue, effect, ciLow, ciHigh, first.targetDirection, confidence,
      JSON.stringify(evidence), JSON.stringify(constraints), input.actor, new Date().toISOString(), new Date().toISOString())
    suggestions.push({
      id, nodeId, nodeName: first.nodeName, variable: first.variable, direction, expected,
      fromValue, toValue, expectedEffect: effect, ciLow, ciHigh,
      targetDirection: first.targetDirection, confidence, mode: 'exploit',
      support: support.length, refute: refute.length, evidence,
      reasons: [
        `支持证据 ${support.length} 个独立单元 / 否证 ${refute.length}`,
        `期望效应 ${effect.toPrecision(4)}${ciLow != null && ciHigh != null ? `（CI[${ciLow.toPrecision(3)}, ${ciHigh.toPrecision(3)}]）` : ''}`,
        `配方修订 ${(input.recipeRevision ?? first.recipeRevision) || '(未限定)'}`,
      ],
    })
    if (suggestions.length >= 3) break
  }
  if (suggestions.length === 0) {
    return {
      mode: 'cold_start',
      suggestions: [],
      doNothing: { kind: 'do_nothing', reason: '无满足硬过滤的历史证据：保持当前配方并积累数据（cold_start）' },
      messages: [...messages, 'cold_start：没有可用的 validated+deployed 经验，不硬编方向。'],
    }
  }
  return {
    mode: 'exploit',
    suggestions,
    doNothing: { kind: 'do_nothing', reason: '证据不足/风险未接受时保持当前配方（始终可选项）' },
    messages,
  }
}

/** 一条建议只归因一个动作，不能为另一配方、整批其它节点或反向动作背书。 */
export function validateProposalForDispatch(
  db: DatabaseSync,
  proposalId: string,
  ctx: {
    channelId: string
    lineId: string
    productId: string
    recipeId: string
    recipeRevision: string
    nodeId: string
    fromValue: number | null
    toValue: number
    expected?: TuningExpected | null
  },
): { ok: true, proposal: ProposalRow } | { ok: false, reason: string } {
  const row = db.prepare(`SELECT ${SELECT_COLS} FROM parameter_proposals WHERE id = ?`).get(proposalId) as ProposalRow | undefined
  if (!row) return { ok: false, reason: '建议不存在' }
  if (row.channelId !== ctx.channelId) return { ok: false, reason: '建议不属于当前频道' }
  if (row.lineId !== ctx.lineId) return { ok: false, reason: '建议不属于当前产线' }
  if (row.status !== 'proposed' && row.status !== 'approved') return { ok: false, reason: `建议状态 ${row.status} 不可下发` }
  if (!row.recipeId || row.recipeId !== ctx.recipeId || row.productId !== ctx.productId)
    return { ok: false, reason: '建议不属于当前配方或产品' }
  if (ctx.nodeId !== row.nodeId) return { ok: false, reason: '建议节点与本次下发不符' }
  if (!row.recipeRevision || ctx.recipeRevision !== row.recipeRevision) {
    return { ok: false, reason: `配方修订已变化（建议 ${row.recipeRevision}，当前 ${ctx.recipeRevision}），建议已过期` }
  }
  if (!Number.isFinite(ctx.fromValue) || ctx.fromValue !== row.fromValue || !Number.isFinite(ctx.toValue) || ctx.toValue !== row.toValue)
    return { ok: false, reason: '实读前值或下发目标与参数建议不一致，请按当前设定重新评估' }
  // 过往已生成的建议也必须重新满足当前支持条件，避免回退/撤下部署后沿用旧建议编号。
  let refs: ProposalSuggestion['evidence']
  let priorRefutations: unknown
  try {
    refs = JSON.parse(row.evidenceJson)
    const constraints = JSON.parse(row.constraintsJson)
    priorRefutations = constraints?.refuteClaimIds
    if (!sameObjective(ctx.expected, constraints?.expected))
      return { ok: false, reason: '请按建议的 expected 登记相同的目标节点、指标、方向和区间；旧建议请重新生成' }
  }
  catch { return { ok: false, reason: '建议证据无法解析' } }
  const filter = {
    environment: currentParameterEnvironment(db, row.lineId),
    lineId: row.lineId, productId: row.productId, nodeId: row.nodeId, recipeRevision: row.recipeRevision,
    scopeChannelIds: [row.channelId], scopeLineIds: [row.lineId], limit: 200,
  }
  const eligible = queryParameterExperience(db, { ...filter, deployedOnly: true })
  const support = eligible.filter(item => item.polarity === 'support' && item.claimStatus === 'structured'
    && item.nodeId === row.nodeId && item.targetDirection === row.targetDirection && item.recipeId === row.recipeId
    && Array.isArray(refs) && refs.some(ref => ref?.claimId === item.claimId && ref.interventionId === item.interventionId && ref.memoryId === item.memoryId))
  if (!Array.isArray(refs) || support.length !== refs.length || groupEvidence(support).length < 2
    || row.fromValue == null || row.toValue == null || row.fromValue === row.toValue
    || support.some(s => s.direction !== directionOf(row.fromValue, row.toValue)
      || s.targetNodeId !== support[0]!.targetNodeId || s.targetMetric !== support[0]!.targetMetric
      || s.targetValue !== support[0]!.targetValue || s.tolerance !== support[0]!.tolerance
      || s.recipeRevision !== support[0]!.recipeRevision || s.productId !== support[0]!.productId
      || (row.targetDirection === 'band' && (s.fromValue !== row.fromValue || s.toValue !== row.toValue)))) {
    return { ok: false, reason: '当前证据已不足以支持该建议，请重新评估' }
  }
  // 新的同工况反例即使仍在候选阶段也足以暂停旧建议；不把候选正例计为支持。
  const first = support[0]!
  if (!sameObjective(ctx.expected, objective(first.targetNodeId, first.targetMetric, first.targetDirection, first.targetValue, first.tolerance)))
    return { ok: false, reason: '当前登记目标与支持证据的目标不一致' }
  const refuted = queryParameterExperience(db, filter).some(r => r.claimStatus === 'structured' && r.polarity === 'refute'
    && r.nodeId === row.nodeId && r.recipeId === row.recipeId && r.recipeRevision === first.recipeRevision
    && r.productId === first.productId && r.fromValue === row.fromValue && r.toValue === row.toValue
    && r.targetNodeId === first.targetNodeId && r.targetMetric === first.targetMetric
    && r.targetDirection === first.targetDirection && r.targetValue === first.targetValue && r.tolerance === first.tolerance
    && (r.verdict === 'identifiable_effect' || !Array.isArray(priorRefutations) || !priorRefutations.includes(r.claimId)))
  if (refuted) return { ok: false, reason: '同一工况与动作已有否证，请重新评估' }
  return { ok: true, proposal: row }
}

export function markProposalStatus(db: DatabaseSync, proposalId: string, status: string, patch: { appliedRecipeRevision?: string, feedback?: Record<string, unknown> } = {}): void {
  try {
    db.prepare(
      `UPDATE parameter_proposals SET status = ?, applied_recipe_revision = COALESCE(?, applied_recipe_revision),
         feedback_json = ?, updated_at = ? WHERE id = ? AND status IN ('proposed', 'approved')`,
    ).run(status, patch.appliedRecipeRevision ?? null, JSON.stringify(patch.feedback ?? {}), new Date().toISOString(), proposalId)
  }
  catch { /* 建议状态失败不影响下发 */ }
}

/**
 * 判定回写（M3）：proposal 状态 + 追加证据版本（继承 head 状态）。
 * 使用与结构化主张相同的目标方向和处置语义。
 */
export function attributeProposal(db: DatabaseSync, proposalId: string, event: {
  verdict: string
  effect?: number | null
  ciLow?: number | null
  ciHigh?: number | null
  mde?: number | null
  interventionId: string
}): { ok: boolean, updated: number } {
  try {
    const row = db.prepare(`SELECT ${SELECT_COLS} FROM parameter_proposals WHERE id = ?`).get(proposalId) as ProposalRow | undefined
    if (!row) return { ok: false, updated: 0 }
    const fact = collectInterventionFact(db, event.interventionId)
    const environment = interventionEnvironment(db, event.interventionId, row.lineId)
    if (environment === 'unknown' || !fact || fact.channelId !== row.channelId || fact.lineId !== row.lineId
      || fact.nodeId !== row.nodeId || fact.recipeId !== row.recipeId || (fact.recipeRevision ?? '') !== row.recipeRevision
      || (fact.productId ?? '') !== row.productId || fact.fromValue !== row.fromValue || fact.toValue !== row.toValue)
      return { ok: false, updated: 0 }
    const verdict = fact.verdict
    const polarity = parameterPolarity(fact)
    const judged = objective(fact.targetNodeId, fact.criterion?.metric, targetDirectionOf(fact.criterion), fact.criterion?.targetValue, fact.criterion?.tolerance)
    if (!sameObjective(judged, JSON.parse(row.constraintsJson)?.expected)) return { ok: false, updated: 0 }
    const outcome = polarity === 'unknown' ? 'needs_more_data' : polarity
    let evidence: Array<{ memoryId: string }> = []
    try {
      evidence = JSON.parse(row.evidenceJson) as Array<{ memoryId: string }>
    }
    catch { evidence = [] }
    if (!Array.isArray(evidence) || !evidence.length) return { ok: false, updated: 0 }
    const versions = evidence.map((ref) => {
      const head = ref?.memoryId && headVersionId(db, ref.memoryId)
      return head ? getVersion(db, head) : null
    })
    if (versions.some(v => !v || (v.claim as ParameterClaim).environment !== environment)) return { ok: false, updated: 0 }
    const now = new Date().toISOString()
    let updated = 0
    for (const [i, ref] of evidence.entries()) {
      const version = versions[i]!
      const claim = version.claim as ParameterClaim
      const ev: EvidenceRef = {
        id: `intv:${event.interventionId}`,
        sourceKind: 'task',
        environment,
        observedAt: now,
        supportUnitId: `event:${event.interventionId}`,
        polarity,
      }
      try {
        appendEvidenceVersion(db, {
          experienceId: ref.memoryId,
          scope: version.scope,
          claim,
          content: `判定回写：${verdict}${fact.effect != null ? `，effect=${fact.effect}` : ''}`,
          observedAt: now,
          evidence: [ev],
          idempotencyKey: `proposal-feedback:${proposalId}:${event.interventionId}`,
        })
        updated++
      }
      catch { /* 单个经验更新失败不影响其余 */ }
    }
    if (updated === 0) return { ok: false, updated: 0 }
    db.prepare(
      `UPDATE parameter_proposals SET status = ?, feedback_json = ?, updated_at = ? WHERE id = ?`,
    ).run('assessed', JSON.stringify({
      verdict,
      outcome,
      effect: fact.effect ?? null,
      ciLow: fact.ciLow ?? null,
      ciHigh: fact.ciHigh ?? null,
      mde: fact.mde ?? null,
      interventionId: event.interventionId,
      assessedAt: now,
    }), now, proposalId)
    return { ok: true, updated }
  }
  catch {
    return { ok: false, updated: 0 }
  }
}
