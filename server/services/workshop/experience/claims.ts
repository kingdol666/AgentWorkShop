/**
 * 参数经验主张（批次 M，2026-11-26）。
 *
 * 把一次干预判定固化成**可查询的结构化主张**，并回指事实链：
 *   intervention_id（操作/审批/值） + daq_evidence_id（前后数采） + run/task/session。
 *
 * 纪律：
 *  - 只读投影，不写配方/设备；
 *  - 证据追加必须继承 head 的 lifecycle/deployment（appendEvidenceVersion）；
 *  - 历史空 claim 标 legacy-unverified，不参与提议；
 *  - verdict=underpowered/confounded 不计 support/refute；no_resolvable_effect 记 refute。
 */
import type { DatabaseSync } from 'node:sqlite'
import { appendEvidenceVersion } from './versions'
import type { EvidenceRef, ParameterClaim } from './types'
import type { InterventionFact } from '../runtime/memory/reflector'
import { directionOf, judgmentOf, parameterPolarity, targetDirectionOf, type Judgment } from './parameter-effect'
import { currentParameterEnvironment, interventionEnvironment, interventionEnvironmentSql, type ParameterEnvironment } from './parameter-environment'

export interface ParameterClaimInput {
  memoryId: string
  fact: InterventionFact
}

interface MemoryLite {
  id: string
  channel_id: string
  agent_id: string
  title: string
  content: string
  scope_kind: string
  scope_key: string
  task_id: string | null
  session_id: string
}

/**
 * 写入结构化主张 + 不可变经验版本 + 证据锚点。
 * 幂等：同一 (eventId, memoryId) 重复调用只更新同一行；版本层按 idempotencyKey replay 返回原版本。
 */
export function recordParameterClaim(db: DatabaseSync, input: ParameterClaimInput): { claimId: string, versionId: string } | null {
  const fact = input.fact
  const memory = db.prepare(
    `SELECT id, channel_id, agent_id, title, content, scope_kind, scope_key, task_id, session_id
       FROM agent_memories WHERE id = ? AND kind = 'experience' AND deleted_at IS NULL`,
  ).get(input.memoryId) as MemoryLite | undefined
  if (!memory) return null

  const evidenceRow = db.prepare(
    'SELECT id FROM operation_daq_evidence WHERE intervention_id = ? AND written_node_id = ? AND target_node_id = ? AND line_id = ?',
  ).get(fact.eventId, fact.nodeId ?? '', fact.targetNodeId || fact.nodeId || '', fact.lineId ?? '') as { id?: string } | undefined

  const verdict = fact.verdict
  const polarity = parameterPolarity(fact)
  const claimStatus: ParameterClaim['claimStatus'] = verdict === 'unassessed' || (verdict === 'identifiable_effect' && polarity === 'unknown')
    ? 'unverified'
    : 'structured'
  const scopeKind: ParameterClaim['domain'] = 'parameter'
  const lineId = fact.lineId ?? ''
  const productId = fact.productId ?? ''
  const scope = memory.scope_kind === 'product'
    ? { kind: 'product' as const, key: memory.scope_key }
    : memory.scope_kind === 'line'
      ? { kind: 'line' as const, key: memory.scope_key }
      : { kind: 'channel' as const, key: '' }

  const claim: ParameterClaim = {
    domain: scopeKind,
    productId,
    recipeRevision: fact.recipeRevision ?? '',
    variable: fact.nodeName || fact.nodeId || '',
    unit: fact.unit ?? '',
    direction: directionOf(fact.fromValue, fact.toValue),
    condition: fact.hypothesis ?? '',
    polarity,
    lineId,
    nodeId: fact.nodeId ?? '',
    nodeName: fact.nodeName ?? '',
    recipeId: fact.recipeId ?? '',
    fromValue: fact.fromValue ?? null,
    toValue: fact.toValue ?? null,
    targetMetric: typeof fact.criterion?.metric === 'string' ? fact.criterion.metric : fact.targetNodeId ?? '',
    targetDirection: targetDirectionOf(fact.criterion),
    targetNodeId: fact.targetNodeId ?? '',
    interventionId: fact.eventId,
    daqEvidenceId: evidenceRow?.id ?? '',
    runId: fact.recipeRunId ?? '',
    taskId: fact.taskId ?? '',
    effect: fact.effect ?? null,
    ciLow: fact.ciLow ?? null,
    ciHigh: fact.ciHigh ?? null,
    mde: fact.mde ?? null,
    verdict,
    environment: interventionEnvironment(db, fact.eventId, lineId),
    observedAt: new Date().toISOString(),
    claimStatus,
  }

  const evidence: EvidenceRef = {
    id: `intv:${fact.eventId}`,
    sourceKind: 'task',
    environment: claim.environment,
    observedAt: claim.observedAt,
    // 同一次整批下发共享一个独立单元，避免把 run 内多节点拆成多条独立证据
    supportUnitId: fact.recipeRunId ? `run:${fact.recipeRunId}` : `event:${fact.eventId}`,
    ...(fact.taskId ? { taskId: fact.taskId } : {}),
    ...(fact.recipeRunId ? { runId: fact.recipeRunId } : {}),
    polarity: claim.polarity,
  }

  let versionId = ''
  try {
    const version = appendEvidenceVersion(db, {
      experienceId: memory.id,
      scope,
      claim,
      content: memory.content,
      observedAt: claim.observedAt,
      evidence: [evidence],
      idempotencyKey: `param-claim:${fact.eventId}`,
    })
    versionId = version.versionId
  }
  catch (err) {
    // 版本层失败不丢主张：仍落 claim（version_id 空），但 claim_status 降为 unverified
    if (claim.claimStatus === 'structured') claim.claimStatus = 'unverified'
    void err
  }

  const claimId = `pcl-${fact.eventId}`
  const now = new Date().toISOString()
  db.prepare(
    `INSERT INTO experience_claims
      (claim_id, memory_id, version_id, event_id, source_kind, domain, line_id, product_id, node_id, node_name,
       variable, unit, recipe_id, recipe_revision, from_value, to_value, direction, target_node_id, target_metric,
       target_direction, effect, ci_low, ci_high, mde, verdict, polarity, environment, observed_at, claim_status,
       intervention_id, daq_evidence_id, run_id, task_id, valid_from, valid_to, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'intervention', 'parameter', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
     ON CONFLICT(event_id, memory_id) DO UPDATE SET
       version_id = excluded.version_id, memory_id = excluded.memory_id, claim_status = excluded.claim_status,
       from_value = excluded.from_value, to_value = excluded.to_value, direction = excluded.direction,
       target_node_id = excluded.target_node_id, target_metric = excluded.target_metric, target_direction = excluded.target_direction,
       daq_evidence_id = excluded.daq_evidence_id, effect = excluded.effect, ci_low = excluded.ci_low,
       ci_high = excluded.ci_high, mde = excluded.mde, verdict = excluded.verdict, polarity = excluded.polarity,
       updated_at = excluded.updated_at`,
  ).run(
    claimId, memory.id, versionId, fact.eventId,
    lineId, productId, claim.nodeId, claim.nodeName,
    claim.variable, claim.unit, claim.recipeId, claim.recipeRevision,
    claim.fromValue, claim.toValue, claim.direction, claim.targetNodeId, claim.targetMetric,
    claim.targetDirection, claim.effect, claim.ciLow, claim.ciHigh, claim.mde,
    claim.verdict, claim.polarity, claim.environment, claim.observedAt, claim.claimStatus,
    claim.interventionId, claim.daqEvidenceId, claim.runId, claim.taskId,
    claim.observedAt, now, now,
  )
  return { claimId, versionId }
}

export interface ParameterExperienceFilter {
  lineId?: string
  /** 决策时必须提供当前环境。审计查询不指定时可查看历史和未知环境。 */
  environment?: ParameterEnvironment
  productId?: string
  nodeId?: string
  variable?: string
  recipeRevision?: string
  verdict?: string
  /** true = 只返回 validated + deployed(active/canary) */
  deployedOnly?: boolean
  /** 默认排除 legacy-unverified */
  includeLegacy?: boolean
  limit?: number
  /**
   * 作用域白名单（2026-11-28 审核轮，fail-closed）：
   *  - 频道档主张（无 line/product 锚点）只允许来自 `scopeChannelIds` 里的频道；
   *  - 产线档按 `scopeLineIds` 跨频道共享（RLS 语义），产品档同理；
   *  - **三个都不给 = 编译成 (1=0)**：忘传不会退化成"查全库"。
   * 加这个字段的根因：`experience_claims` 没有 channel 列，之前只按主张级条件过滤，
   * 任意外部入口都能读到全库所有 owner 的经验正文（REST 端点只校验 URL 频道归属）。
   */
  scopeChannelIds?: string[]
  scopeLineIds?: string[]
  scopeProductIds?: string[]
}

export interface ParameterExperienceItem {
  environment: ParameterEnvironment
  claimId: string
  memoryId: string
  /** 主张所属记忆行的频道（作用域白名单与工具侧二次校验用） */
  channelId: string
  versionId: string
  title: string
  content: string
  lineId: string
  productId: string
  nodeId: string
  nodeName: string
  variable: string
  unit: string
  recipeId: string
  recipeRevision: string
  fromValue: number | null
  toValue: number | null
  targetNodeId: string
  direction: string
  targetMetric: string
  targetDirection: string
  effect: number | null
  ciLow: number | null
  ciHigh: number | null
  mde: number | null
  verdict: string
  polarity: string
  claimStatus: string
  memoryStatus: string
  lifecycle: string
  deployment: string
  interventionId: string
  daqEvidenceId: string
  runId: string
  observedAt: string
  judgeVerdict: Judgment['judgeVerdict']
  assessment: Judgment['assessment']
  targetValue: number | null
  tolerance: number | null
  daq: { windowSeconds: number, preMean: number | null, postMean: number | null, sampleCount: number, rawAvailable: boolean, joinQuality: string } | null
}

export function queryParameterExperience(db: DatabaseSync, filter: ParameterExperienceFilter = {}): ParameterExperienceItem[] {
  const where: string[] = []
  const args: Array<string | number> = []
  const add = (sql: string, ...values: Array<string | number>): void => {
    where.push(sql)
    args.push(...values)
  }
  if (!filter.includeLegacy) where.push(`c.claim_status != 'legacy-unverified'`)
  if (filter.lineId) add('c.line_id = ?', filter.lineId)
  if (filter.environment !== undefined) {
    if (filter.environment !== 'simulation' && filter.environment !== 'production') return []
    // 旧版曾将模拟线经生产服务写入的证据标为 production。须与原始事实一致才可提议。
    add('c.environment = ? AND resolved_environment = c.environment', filter.environment)
  }
  if (filter.productId) add('(c.product_id = ? OR c.product_id = \'\')', filter.productId)
  if (filter.nodeId) add('(c.node_id = ? OR c.target_node_id = ?)', filter.nodeId, filter.nodeId)
  if (filter.variable) add('(c.variable = ? OR c.node_name = ?)', filter.variable, filter.variable)
  if (filter.recipeRevision) add('(c.recipe_revision = ? OR c.recipe_revision = \'\')', filter.recipeRevision)
  if (filter.verdict) add('c.verdict = ?', filter.verdict)
  if (filter.deployedOnly) {
    // 部署资格：active/canary 的 validated 经验，外加其通过合并纳入的兄弟经验记忆。
    // 兄弟经验本体仍是 candidate（部署只发生在基行），但其结构化主张是基行独立证据并集的
    // 事实来源；只看 c.memory_id 会让合并后的证据在提议引擎里退化成单条。
    const active = db.prepare(
      `SELECT m.id, m.evidence_json AS evidenceJson
         FROM agent_memories m
         JOIN experience_heads h ON h.experience_id = m.id
         JOIN experience_versions v ON v.version_id = h.version_id
        WHERE m.status = 'validated' AND COALESCE(v.deployment, 'none') IN ('active','canary')`,
    ).all() as Array<{ id: string, evidenceJson: string | null }>
    const deployedIds = new Set<string>()
    for (const row of active) {
      deployedIds.add(String(row.id))
      try {
        const ev = JSON.parse(String(row.evidenceJson || '{}')) as Record<string, unknown>
        if (Array.isArray(ev.mergedMemoryIds)) {
          for (const id of ev.mergedMemoryIds) {
            if (typeof id === 'string' && id.length > 0) deployedIds.add(id)
          }
        }
      }
      catch { /* 坏证据 JSON 不影响已激活记忆自身 */ }
    }
    if (deployedIds.size === 0) where.push('(1=0)')
    else add(`m.id IN (${[...deployedIds].map(() => '?').join(', ')})`, ...[...deployedIds])
  }
  // 作用域白名单（fail-closed）：三个维度都没给 → (1=0)，绝不退化成全库。
  // 必须在其它条件之后 append，args 顺序与 WHERE 文本顺序一一对应。
  {
    const chs = filter.scopeChannelIds ?? []
    const lns = filter.scopeLineIds ?? []
    const prs = filter.scopeProductIds ?? []
    const ors: string[] = []
    if (chs.length > 0) {
      ors.push(`(COALESCE(c.line_id, '') = '' AND COALESCE(c.product_id, '') = '' AND m.channel_id IN (${chs.map(() => '?').join(', ')}))`)
      args.push(...chs)
    }
    if (lns.length > 0) {
      ors.push(`(COALESCE(c.line_id, '') != '' AND c.line_id IN (${lns.map(() => '?').join(', ')}))`)
      args.push(...lns)
    }
    if (prs.length > 0) {
      // 产品档不要求 line_id 为空（评审发现 8）：产品档主张常同时带产线锚点，
      // 强制 line_id='' 会让双锚点主张落不进任何分支；归属仍由 product 白名单约束。
      ors.push(`(COALESCE(c.product_id, '') != '' AND c.product_id IN (${prs.map(() => '?').join(', ')}))`)
      args.push(...prs)
    }
    where.push(ors.length > 0 ? `(${ors.join(' OR ')})` : '(1=0)')
  }
  const requested = filter.limit ?? 50
  const limit = Number.isFinite(requested) ? Math.min(Math.max(Math.trunc(requested), 1), 200) : 50
  const rows = db.prepare(
    `SELECT c.*, m.title, m.content, m.channel_id AS channelId, m.status AS memory_status,
            v.lifecycle, v.deployment,
            d.pre_stats_json, d.post_stats_json, d.sample_count, d.raw_available, d.join_quality,
            d.id AS resolved_daq_evidence_id, d.pre_from_ms, d.pre_to_ms,
            e.verdict_json, e.criterion_json, e.ack, e.actual_value, e.id AS ledger_id,
            ${interventionEnvironmentSql} AS resolved_environment,
            (e.verdict = c.verdict AND e.effect IS c.effect AND e.ci_low IS c.ci_low AND e.ci_high IS c.ci_high
              AND e.from_value IS c.from_value AND e.to_value IS c.to_value AND e.node_id = c.node_id AND e.line_id = c.line_id
              AND COALESCE(e.target_node_id, '') = c.target_node_id) AS same_assessment
       FROM experience_claims c
       JOIN agent_memories m ON m.id = c.memory_id AND m.deleted_at IS NULL
       LEFT JOIN experience_heads h ON h.experience_id = c.memory_id
       LEFT JOIN experience_versions v ON v.version_id = h.version_id
       LEFT JOIN intervention_events e ON e.id = c.intervention_id
       LEFT JOIN operation_daq_evidence d ON d.intervention_id = c.intervention_id
         AND d.written_node_id = c.node_id AND d.line_id = c.line_id
         AND d.target_node_id = COALESCE(NULLIF(c.target_node_id, ''), c.node_id)
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY c.observed_at DESC LIMIT ?`,
  ).all(...args, limit) as Array<Record<string, unknown>>
  return rows.map((r) => {
    const parse = (v: unknown): Record<string, unknown> => {
      if (typeof v !== 'string' || !v) return {}
      try {
        return (JSON.parse(v) ?? {}) as Record<string, unknown>
      }
      catch {
        return {}
      }
    }
    const pre = parse(r.pre_stats_json)
    const post = parse(r.post_stats_json)
    const verdict = String(r.verdict ?? 'unassessed')
    const estimate = {
      effect: typeof r.effect === 'number' ? r.effect : null,
      ciLow: typeof r.ci_low === 'number' ? r.ci_low : null,
      ciHigh: typeof r.ci_high === 'number' ? r.ci_high : null,
    }
    const fromValue = typeof r.from_value === 'number' ? r.from_value : null
    const toValue = typeof r.to_value === 'number' ? r.to_value : null
    const targetNodeId = String(r.target_node_id ?? '')
    const judgment = judgmentOf(r.verdict_json, r.criterion_json, targetNodeId)
    const stale = !!r.ledger_id && !r.same_assessment
    // 仅孤立的结构化主张可依赖已存的目标方向。有台账时以原始判据为准。
    const criterion: Judgment['criterion'] = r.ledger_id ? judgment.criterion : { direction: String(r.target_direction ?? '') }
    const expected = stale
      ? 'unknown'
      : parameterPolarity({
          ...judgment, ...estimate, verdict, criterion, fromValue, toValue, ack: String(r.ack ?? ''),
          actualValue: typeof r.actual_value === 'number' ? r.actual_value : null,
        })
    // 原始版本留存；历史冲突可降级或否证，检索不自动把旧记录升级为支持。
    const polarity = expected === 'support' && r.polarity !== 'support' ? 'unknown' : expected
    const status = String(r.claim_status ?? 'unverified')
    const unverified = stale || verdict === 'unassessed' || (verdict === 'identifiable_effect' && polarity === 'unknown')
    return {
      claimId: String(r.claim_id ?? ''),
      environment: r.environment === r.resolved_environment && (r.environment === 'production' || r.environment === 'simulation')
        ? r.environment
        : 'unknown',
      memoryId: String(r.memory_id ?? ''),
      channelId: String(r.channelId ?? ''),
      versionId: String(r.version_id ?? ''),
      title: String(r.title ?? ''),
      content: String(r.content ?? ''),
      lineId: String(r.line_id ?? ''),
      productId: String(r.product_id ?? ''),
      nodeId: String(r.node_id ?? ''),
      nodeName: String(r.node_name ?? ''),
      variable: String(r.variable ?? ''),
      unit: String(r.unit ?? ''),
      recipeId: String(r.recipe_id ?? ''),
      recipeRevision: String(r.recipe_revision ?? ''),
      fromValue,
      toValue,
      direction: directionOf(fromValue, toValue),
      targetNodeId,
      targetMetric: String(r.target_metric || targetNodeId),
      targetDirection: targetDirectionOf(criterion),
      targetValue: typeof criterion?.targetValue === 'number' ? criterion.targetValue : null,
      tolerance: typeof criterion?.tolerance === 'number' ? criterion.tolerance : null,
      judgeVerdict: judgment.judgeVerdict,
      assessment: stale ? null : judgment.assessment ?? null,
      ...estimate,
      mde: typeof r.mde === 'number' ? r.mde : null,
      verdict,
      polarity,
      claimStatus: unverified && status === 'structured' ? 'unverified' : status,
      memoryStatus: String(r.memory_status ?? ''),
      lifecycle: String(r.lifecycle ?? ''),
      deployment: String(r.deployment ?? 'none'),
      interventionId: String(r.intervention_id ?? ''),
      daqEvidenceId: String(r.resolved_daq_evidence_id || ''),
      runId: String(r.run_id ?? ''),
      observedAt: String(r.observed_at ?? ''),
      daq: r.resolved_daq_evidence_id
        ? {
            windowSeconds: (Number(r.pre_to_ms) - Number(r.pre_from_ms)) / 1000,
            preMean: typeof pre.mean === 'number' ? pre.mean : null,
            postMean: typeof post.mean === 'number' ? post.mean : null,
            sampleCount: Number(r.sample_count ?? 0),
            rawAvailable: Number(r.raw_available ?? 0) === 1,
            joinQuality: String(r.join_quality ?? 'none'),
          }
        : null,
    }
  })
}

/** One count per intervention within one exact action, product, recipe revision and objective. */
export function groupParameterEvidence(items: ParameterExperienceItem[], environmentFor: (lineId: string) => ParameterEnvironment) {
  const groups = new Map<string, ParameterExperienceItem[]>()
  for (const item of items) {
    const key = JSON.stringify([
      item.lineId, item.environment, item.productId, item.recipeId, item.recipeRevision,
      item.nodeId, item.variable, item.unit, item.fromValue, item.toValue, item.targetNodeId,
      item.targetMetric, item.targetDirection, item.targetValue, item.tolerance,
    ])
    const list = groups.get(key) ?? []
    list.push(item)
    groups.set(key, list)
  }
  const environments = new Map<string, ParameterEnvironment>()
  return [...groups.values()].map((group) => {
    const first = group[0]!
    if (!environments.has(first.lineId)) environments.set(first.lineId, environmentFor(first.lineId))
    const current = first.environment !== 'unknown' && first.environment === environments.get(first.lineId)
    const sources = new Set(group.map(i => i.interventionId).filter(Boolean))
    const negative = new Set(group.filter(i => i.polarity === 'refute' || i.judgeVerdict === 'rollback').map(i => i.interventionId))
    const support = group.filter(i => i.interventionId && i.claimStatus === 'structured' && i.polarity === 'support'
      && i.verdict === 'identifiable_effect' && i.judgeVerdict === 'keep' && i.memoryStatus === 'validated'
      && i.lifecycle === 'validated' && ['active', 'canary'].includes(i.deployment) && !negative.has(i.interventionId))
    const positive = new Set(support.map(i => i.interventionId))
    let reason = ''
    if (!current) reason = '环境不符，仅审计'
    else if (negative.size) reason = '有回退或反例，禁止直接复用'
    else if (!first.recipeId || !first.recipeRevision || !first.productId) reason = '缺少配方修订或产品，仅供参考'
    else if (positive.size < 2 || positive.size !== sources.size) reason = '缺少一致的独立已部署支持，须复核'
    return { first, structured: group.some(i => i.claimStatus === 'structured'), sources, negative, positive, decision: reason || '同条件重复支持，可复核', best: reason ? undefined : support[0] }
  })
}

/**
 * 参数手册（确定性模板；Curator 的领域模板）。
 * 只汇总结构化主张；candidate 单独列为「待验证线索」，不可注入。
 */
export function buildParameterHandbook(db: DatabaseSync, filter: ParameterExperienceFilter = {}): { markdown: string, claimCount: number, sourceCount: number } {
  const items = queryParameterExperience(db, { ...filter, limit: filter.limit ?? 200 })
  const structured = items.filter(i => i.claimStatus === 'structured')
  const eligible = (item: ParameterExperienceItem) => item.environment !== 'unknown'
    && item.environment === currentParameterEnvironment(db, item.lineId)
  // A downgraded assessment can still carry a veto. Never discard it before grouping.
  const groups = groupParameterEvidence(items, lineId => currentParameterEnvironment(db, lineId))
    .filter(group => group.structured || group.negative.size)
  const lines: string[] = ['# 参数经验手册', '', `生成时间：${new Date().toISOString()}`, `主张 ${structured.length} 条 / 来源 ${new Set(structured.map(i => i.interventionId)).size} 个`, '']
  lines.push('## 1. 当前推荐')
  if (!groups.length) lines.push('暂无可验证的结构化参数主张。')
  lines.push('按筛选结果及返回上限汇总，须复核当前目标、工况和未筛选反例，不能直接下发。')
  for (const { first: i, best, decision, positive, negative } of groups) {
    const label = `${i.lineId || '?'} / ${i.environment} / ${i.productId || '?'} / ${i.recipeId || '?'}@v${i.recipeRevision || '?'} / ${i.nodeName || i.nodeId} ${i.fromValue ?? '?'}→${i.toValue ?? '?'} / ${i.targetMetric || i.targetNodeId}`
    const advice = best ? `可复核历史干预 ${best.interventionId}，未判断调整方向` : '暂无正效应证据可推荐'
    lines.push(`- **${label}**：${advice}；${decision}；已部署支持 ${positive.size} / 否证 ${negative.size}`)
  }
  lines.push('', '## 2. 有效区间与禁忌')
  const refuted = items.filter(i => eligible(i) && (i.polarity === 'refute' || i.judgeVerdict === 'rollback'))
  if (refuted.length === 0) lines.push('暂无可分辨的负结论。')
  for (const item of refuted.slice(0, 20)) lines.push(`- 禁忌方向：${item.nodeName || item.nodeId} ${item.direction}（${item.fromValue ?? '?'}→${item.toValue}），${item.verdict === 'no_resolvable_effect' ? '该步幅下无可分辨效应' : '回退或偏离目标，不重复该调整'}`)
  lines.push('', '## 3. 配方修订历史')
  const byRev = new Map<string, number>()
  for (const item of structured) byRev.set(item.recipeRevision || '(未限定)', (byRev.get(item.recipeRevision || '(未限定)') ?? 0) + 1)
  for (const [rev, n] of byRev) lines.push(`- 修订 ${rev}：${n} 条主张`)
  lines.push('', '## 4. 适用条件')
  for (const item of structured.slice(0, 20)) lines.push(`- ${item.lineId || '?'} / 产品 ${item.productId || '(通用)'} / ${item.nodeName || item.nodeId} / 判定 ${item.verdict}`)
  lines.push('', '## 5. 争议与未决')
  const under = structured.filter(i => i.verdict === 'underpowered' || i.verdict === 'confounded')
  if (under.length === 0) lines.push('无欠功效/混杂主张。')
  for (const item of under.slice(0, 20)) lines.push(`- ${item.nodeName || item.nodeId}：${item.verdict}（需更多数据，不参与推荐）`)
  lines.push('', '## 6. 来源')
  for (const item of structured.slice(0, 50)) lines.push(`- ${item.observedAt} ${item.nodeName || item.nodeId} intervention=${item.interventionId} daq=${item.daqEvidenceId || '—'} run=${item.runId || '—'}`)
  return {
    markdown: lines.join('\n'),
    claimCount: structured.length,
    sourceCount: new Set(structured.map(i => i.interventionId)).size,
  }
}

/**
 * 台账 verdict/estimate 变更后,同源重算该干预在库未收口的既有 claim(§5.2)。
 * 仅做防御降级:台账行无统计估计量却标 identifiable_effect 的,关联 claim 降为
 * unverified/unknown;不重写有估计量的合法行。返回被降级的 claim 行数。
 */
export function resyncClaimsForIntervention(db: DatabaseSync, interventionId: string): number {
  const evt = db.prepare(
    'SELECT verdict, effect, ci_low, ci_high FROM intervention_events WHERE id = ?',
  ).get(interventionId) as { verdict: string, effect: number | null, ci_low: number | null, ci_high: number | null } | undefined
  if (!evt) return 0
  const estimatePresent = typeof evt.effect === 'number' && Number.isFinite(evt.effect)
    && typeof evt.ci_low === 'number' && Number.isFinite(evt.ci_low)
    && typeof evt.ci_high === 'number' && Number.isFinite(evt.ci_high)
  if (!(evt.verdict === 'identifiable_effect' && !estimatePresent)) return 0
  const result = db.prepare(
    `UPDATE experience_claims SET claim_status = 'unverified', polarity = 'unknown', updated_at = ?
     WHERE intervention_id = ? AND valid_to IS NULL`,
  ).run(new Date().toISOString(), interventionId)
  return Number(result.changes ?? 0)
}
