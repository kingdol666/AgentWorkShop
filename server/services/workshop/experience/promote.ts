/**
 * 晋升/回滚执行面（WP-B3/B4）—— 门判定 + 状态迁移 + 审计。
 *
 * 调用方只有两类：
 *  - REST（channel owner/admin，即**人**在审批）—— 本文件不暴露给 Agent 工具面；
 *  - bench 晋升脚本（WP-B2，附配对结果）。
 * 因此「Agent 自己给自己晋级」在结构上不可达（不在 host-tools 白名单）。
 */
import type { DatabaseSync } from 'node:sqlite'
import { createMemoryRepo, type MemoryRepo } from '../db/memory.repo'
import { createImprovementActionRepo } from '../db/improvement-action.repo'
import { recordOps } from '../ops/ops'
import { createHarnessProfileRepo } from './harness-profile'
import { evaluateExperienceGate, evaluateExperienceTaskEvidence, evidenceOf, evaluateProfileGate, rollbackTarget, usableUnits, dedupeUnits, type PairedBenchResult } from './gates'
import { ensureLegacyVersion, setVersionState } from './versions'
import { withTransaction } from '../db/transaction'
import { resolveBenchRunForPromote } from './bench-run'
import { channelModeOf } from '../channel-mode'

function industrialExperience(scope: string | null | undefined): boolean {
  return scope === 'line' || scope === 'product' || scope === 'global'
}

const INDUSTRIAL_MODE_REQUIRED = 'industrial experience requires production_line_integrated mode'

export interface PromoteResult<S extends string> {
  ok: boolean
  next?: S
  reasons: string[]
}

interface PromoteExperienceDeps {
  memoryRepo?: Pick<MemoryRepo, 'getById' | 'markStatus'>
}

type HarnessProfileRepoLike = Pick<ReturnType<typeof createHarnessProfileRepo>, 'get' | 'markStatus' | 'activeOf' | 'listByChannel'>

interface PromoteProfileDeps {
  profileRepo?: HarnessProfileRepoLike
}

function stalePromotionFailure(next: 'validated' | 'retired'): PromoteResult<'validated' | 'retired'> {
  return { ok: false, reasons: [`PROMOTION_CAS_FAILED: 经验状态迁移未命中（目标 ${next}，条目已被并发更新）`] }
}

function validateTaskEvidence(db: DatabaseSync, channelId: string, taskIds: string[], opts: { required?: boolean } = {}): string[] {
  const ids = [...new Set(taskIds.filter(id => typeof id === 'string' && id.length > 0))]
  // 干预类经验没有任务锚点：只在"存在任务单元"时校验任务存在性/归属/完成态
  if (ids.length === 0) return opts.required === false ? [] : ['经验必须包含至少一个任务证据']
  const placeholders = ids.map(() => '?').join(', ')
  const rows = db.prepare(
    `SELECT id, channel_id AS channelId, project_id AS projectId, state FROM tasks WHERE id IN (${placeholders})`,
  ).all(...ids) as Array<{ id: string, channelId: string, projectId: string | null, state: string }>
  return evaluateExperienceTaskEvidence(ids, rows, { channelId }).reasons
}

/**
 * 经验合并(2026-11-10 审计):把同一结论的多条候选经验合并成一条证据并集。
 *
 * 为什么需要它:反射器"一任务一条经验"(evidence.taskIds 单元素),而晋升门要求
 * ≥2 个独立任务样本 —— 没有合并端点时,自动产物永远停在 candidate("先验证再晋级"
 * 退化为"永不晋级")。现场此前只能靠裸 SQL 手工合并,而这恰好绕过了
 * upsert 的状态单调性(把 validated 打回 candidate)。
 *
 * 语义:取第一条为基行,evidence.taskIds 取并集;不自动晋级 —— 晋升仍走
 * promoteExperience(门判定 + 人审批)。
 */
export function mergeExperiences(
  db: DatabaseSync,
  input: { channelId: string, memoryIds: string[], actor: string, actorName?: string },
): { ok: boolean, memoryId?: string, taskIds?: string[], reasons: string[] } {
  const ids = [...new Set((input.memoryIds ?? []).map(String).filter(Boolean))]
  if (ids.length < 2) return { ok: false, reasons: ['至少选择 2 条经验才能合并'] }
  const repo = createMemoryRepo(db)
  const rows = ids.map(id => repo.getById(id))
  const invalid = rows.find(r => !r || r.channelId !== input.channelId || r.kind !== 'experience')
  if (invalid !== undefined) return { ok: false, reasons: ['存在不属于该频道的经验条目'] }
  if (channelModeOf(input.channelId) !== 'production_line_integrated' && rows.some(r => industrialExperience(r?.scopeKind))) {
    return { ok: false, reasons: [INDUSTRIAL_MODE_REQUIRED] }
  }
  const base = rows[0]!
  const perRow = rows.map(r => evidenceOf(r!))
  const taskIds = [...new Set(perRow.flatMap(ev => ev.taskIds))]
  // 证据并集：以独立观测单元为准（任务事实/干预台账各算一次；同 run 去重）
  const supportUnits = dedupeUnits(perRow.flatMap(ev => ev.supportUnits))
  const usable = usableUnits(supportUnits)
  const evidenceReasons = validateTaskEvidence(db, input.channelId, taskIds, { required: false })
  if (evidenceReasons.length > 0) return { ok: false, reasons: evidenceReasons }
  if (usable.length < 2) return { ok: false, reasons: [`合并后独立观测证据仍不足（${usable.length} < 2）`] }

  const baseEvidence = JSON.parse(String(base.evidenceJson || '{}')) as Record<string, unknown>
  // 合并组成员持久化：参数建议只消费「validated+deployed」记忆下的 claims，而被合并的
  // 兄弟经验仍是 candidate；不记录成员映射会让合并后的独立证据在提议引擎里退化成 1 条
  // （2026-12-17 R57 实机复现：两步可辨识效应经验合并晋升部署后仍 cold_start）。
  const priorMerged = rows.flatMap((r) => {
    try {
      const ev = JSON.parse(String(r?.evidenceJson || '{}')) as Record<string, unknown>
      return Array.isArray(ev.mergedMemoryIds)
        ? ev.mergedMemoryIds.filter((x): x is string => typeof x === 'string' && x.length > 0)
        : []
    }
    catch {
      return []
    }
  })
  const mergedMemoryIds = [...new Set([...priorMerged, ...ids.filter(id => id !== base.id)])].filter(id => id !== base.id)
  // 只写证据、不动正文/状态/时间线：旧实现走 upsertExperience，遇到 validated 基行会被
  // protected 分支静默丢弃，却仍然上报"已合并"（G9）
  const merged = repo.updateEvidence(base.id, { ...baseEvidence, taskIds, supportUnits, mergedMemoryIds })
  if (!merged) return { ok: false, reasons: ['证据合并未落库(条目已不存在)'] }
  try {
    recordOps({
      actor: input.actor, actorName: input.actorName ?? input.actor, actorKind: 'agent',
      action: 'experience.merge',
      kind: 'system', targetKind: 'memory', targetId: base.id,
      summary: `经验合并 ${ids.length} 条 → ${base.id.slice(0, 8)}（独立任务样本 ${taskIds.length}）`,
    })
  }
  catch { /* 审计失败不影响合并 */ }
  return { ok: true, memoryId: base.id, taskIds, reasons: [`已合并 ${ids.length} 条经验的证据锚点`] }
}

/** 经验条目晋升（candidate→validated）或退休（→retired） */
export function promoteExperience(db: DatabaseSync,
  input: { memoryId: string, channelId: string, to: 'validated' | 'retired', actor: string, actorName?: string },
  deps: PromoteExperienceDeps = {},
): PromoteResult<'validated' | 'retired'> {
  const repo = deps.memoryRepo ?? createMemoryRepo(db)
  const row = repo.getById(input.memoryId)
  if (!row || row.channelId !== input.channelId || row.kind !== 'experience') {
    return { ok: false, reasons: ['经验条目不存在或不属于该频道'] }
  }
  if (input.to === 'validated' && industrialExperience(row.scopeKind) && channelModeOf(input.channelId) !== 'production_line_integrated') {
    return { ok: false, reasons: [INDUSTRIAL_MODE_REQUIRED] }
  }
  if (input.to === 'validated') {
    const ev = evidenceOf(row)
    // 干预类经验没有任务锚点：只在存在任务单元时校验任务存在性（required=false）
    const evidenceReasons = validateTaskEvidence(db, input.channelId, ev.taskIds, { required: false })
    if (evidenceReasons.length > 0) return { ok: false, reasons: evidenceReasons }
  }
  const decision = evaluateExperienceGate(row, input.to)
  if (!decision.allowed || !decision.next) return { ok: false, reasons: decision.reasons }
  const next = decision.next
  const expectedStatus = row.status ?? 'active'
  if (input.to === 'validated' && expectedStatus !== 'candidate') {
    return { ok: false, reasons: [`仅 candidate 可晋级 validated（当前 ${expectedStatus}）`] }
  }
  // 晋升 = 版本头(deployment=none) + status 同一事务：先落版本再改状态，杜绝"未部署即注入"窗口；
  // markStatus 的 CAS 失败必须 throw 才能回滚已写入的版本状态。
  // 注：测试注入 `deps.memoryRepo` 时其 CAS 桩依赖"同连接立即可见"，不额外包事务。
  const apply = (): boolean => {
    if (next === 'validated') {
      const versionId = ensureLegacyVersion(db, input.memoryId)
      if (versionId) setVersionState(db, versionId, { lifecycle: 'validated', deployment: 'none' }, input.actor)
    }
    return repo.markStatus(input.memoryId, next, expectedStatus)
  }
  if (deps.memoryRepo) {
    if (!apply()) return stalePromotionFailure(next)
  }
  else {
    try {
      withTransaction(db, () => {
        if (!apply()) throw new Error(stalePromotionFailure(next).reasons.join('；'))
      })
    }
    catch (err) {
      return { ok: false, reasons: [err instanceof Error ? err.message : String(err)] }
    }
  }
  // WP-C3:元层成效入表(哪类改进动作有效,由事实计数回答)
  createImprovementActionRepo(db).record({
    actionKind: 'experience_promote',
    subjectKind: 'experience',
    subjectId: input.memoryId,
    channelId: input.channelId,
    decision: decision.next === 'validated' ? 'promoted' : 'rejected',
    decidedBy: input.actor,
    detail: { reasons: decision.reasons, to: decision.next },
  })
  try {
    recordOps({
      actor: input.actor, actorName: input.actorName ?? input.actor, actorKind: 'agent',
      action: `experience.promote.${decision.next}`,
      kind: 'system', targetKind: 'memory', targetId: input.memoryId,
      summary: `经验条目 ${input.memoryId.slice(0, 8)} → ${decision.next}（${decision.reasons.join('；')}）`,
    })
  }
  catch { /* 审计失败不影响晋升 */ }
  return { ok: true, next: decision.next, reasons: decision.reasons }
}

/** Harness Profile 晋升（→shadow / →active，active 需配对结果） */
export function promoteProfile(
  db: DatabaseSync,
  input: {
    profileId: string
    channelId: string
    to: 'shadow' | 'active'
    actor: string
    actorName?: string
    /**
     * 配对评测的**台账 id**（promote→active 唯一合法证据来源）。
     * 旧接口直接收 body.bench 三个数字 —— 与任何一次运行都没有绑定,
     * 同一份数字可喂给任意 profile 并双双过门(2026-11-10 审计)。
     */
    benchRunId?: string
    /** @deprecated 仅供测试/历史兼容;to='active' 时不再接受 */
    bench?: PairedBenchResult | null
  },
  deps: PromoteProfileDeps = {},
): PromoteResult<'shadow' | 'active' | 'superseded'> {
  const repo = deps.profileRepo ?? createHarnessProfileRepo(db)
  const row = repo.get(input.profileId)
  if (!row || row.channelId !== input.channelId) return { ok: false, reasons: ['profile 不存在或不属于该频道'] }

  let bench = input.bench ?? null
  let benchRunId: string | null = null
  if (input.to === 'active') {
    if (!input.benchRunId) {
      return { ok: false, reasons: ['BENCH_PROVENANCE_REQUIRED: 晋级 active 必须引用已落库的 benchRunId（不接受客户端自报数字）'] }
    }
    const resolved = resolveBenchRunForPromote(db, { channelId: input.channelId, profileId: input.profileId, benchRunId: input.benchRunId })
    if (!resolved.ok) return { ok: false, reasons: resolved.reasons }
    benchRunId = resolved.run.id
    bench = {
      pValue: resolved.run.pValue,
      primaryDelta: resolved.run.primaryDelta,
      costDelta: resolved.run.costDelta,
      // 只有 Task 5 的宿主评测(kind=host-evaluation)带宿主来源;其余为客户端台账
      hostProvenance: resolved.run.kind === 'host-evaluation' ? 'host' : 'client',
    }
  }

  const decision = evaluateProfileGate(row, input.to, bench)
  if (!decision.allowed || !decision.next) return { ok: false, reasons: decision.reasons }
  if (!repo.markStatus(input.profileId, decision.next)) {
    return { ok: false, reasons: [`PROFILE_STATUS_CAS_FAILED: profile 状态迁移未命中（目标 ${decision.next}，条目已被并发更新）`] }
  }
  if (benchRunId) {
    // 采纳证据绑定到 profile:审计/复盘可追溯到具体一次配对评测
    db.prepare('UPDATE channel_harness_profiles SET bench_run_id = ?, promoted_at = ? WHERE id = ?')
      .run(benchRunId, new Date().toISOString(), input.profileId)
  }
  createImprovementActionRepo(db).record({
    actionKind: 'profile_promote',
    subjectKind: 'harness_profile',
    subjectId: input.profileId,
    channelId: input.channelId,
    decision: decision.next === 'active' ? 'promoted' : 'accepted',
    outcomeDelta: bench?.primaryDelta ?? null,
    decidedBy: input.actor,
    detail: { reasons: decision.reasons, to: decision.next, bench: bench ?? null, benchRunId },
  })
  try {
    recordOps({
      actor: input.actor, actorName: input.actorName ?? input.actor, actorKind: 'agent',
      action: `harness.profile.${decision.next}`,
      kind: 'system', targetKind: 'harness_profile', targetId: input.profileId,
      summary: `Harness Profile v${row.version} → ${decision.next}（${decision.reasons.join('；')}）`,
    })
  }
  catch { /* 审计失败不影响晋升 */ }
  return { ok: true, next: decision.next, reasons: decision.reasons }
}

/**
 * Profile 自动回滚（WP-B4）：把当前 active 的上一版本重新激活。
 * 触发面：REST 手动 / 劣化告警脚本；不自动静默执行（写面永远过人）。
 */
export function rollbackProfile(
  db: DatabaseSync,
  input: { channelId: string, actor: string, actorName?: string },
  deps: PromoteProfileDeps = {},
): PromoteResult<'active'> & { targetId?: string } {
  const repo = deps.profileRepo ?? createHarnessProfileRepo(db)
  const active = repo.activeOf(input.channelId)
  if (!active) return { ok: false, reasons: ['当前没有 active profile，无需回滚'] }
  const targetId = rollbackTarget(repo.listByChannel(input.channelId, 50), active.id)
  if (!targetId) return { ok: false, reasons: ['没有更早版本可回滚（唯一版本）'] }
  if (!repo.markStatus(targetId, 'active')) {
    return { ok: false, reasons: ['PROFILE_STATUS_CAS_FAILED: 回滚目标状态迁移未命中（条目已被并发更新）'] }
  }
  createImprovementActionRepo(db).record({
    actionKind: 'profile_rollback',
    subjectKind: 'harness_profile',
    subjectId: targetId,
    channelId: input.channelId,
    decision: 'rolled_back',
    decidedBy: input.actor,
    detail: { from: active.id, to: targetId, fromVersion: active.version },
  })
  try {
    recordOps({
      actor: input.actor, actorName: input.actorName ?? input.actor, actorKind: 'agent',
      action: 'harness.profile.rollback',
      kind: 'system', targetKind: 'harness_profile', targetId,
      summary: `Harness Profile 回滚：v${active.version} → 上一版本（${targetId.slice(0, 10)}）`,
    })
  }
  catch { /* 审计失败不影响回滚 */ }
  return { ok: true, next: 'active', targetId, reasons: [`回滚到 ${targetId}`] }
}
