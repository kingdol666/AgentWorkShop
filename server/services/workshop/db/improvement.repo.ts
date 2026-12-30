/**
 * 改进提案仓储（WP-D2）—— 反射器产出的「带证据候选」。
 *
 * 与写治理的分工：本表**只描述**建议（改哪个配方/入哪条知识/补哪段 runbook），
 * 执行永远走既有 HITL 工具（recipe_update / kb_agent ingest）。status 只反映
 * 提案自身的处理结果（pending→accepted/rejected/expired），不代表产线已改变。
 */
import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { ExperienceEvidence } from './memory.repo'
import { canProposeRecipe } from '../experience/parameter-effect'
import { currentParameterEnvironment, interventionEnvironment } from '../experience/parameter-environment'
import { getDcwRecipeRepo, verifiedRunFacts } from '../dcw/dcw-recipe.repo'
import { collectInterventionFact } from '../runtime/memory/reflect-collector'
import type { InterventionFact } from '../runtime/memory/reflector'

export type ImprovementKind = 'recipe_update' | 'kb_ingest' | 'runbook'
export type ImprovementStatus = 'pending' | 'accepted' | 'rejected' | 'expired'

export interface ImprovementProposalRow {
  id: string
  kind: ImprovementKind
  channelId: string
  lineId: string
  recipeId: string
  sourceKind: string
  sourceId: string
  dedupKey: string
  title: string
  detail: string
  evidenceJson: string
  status: ImprovementStatus
  decidedBy: string
  decidedAt: string | null
  createdAt: string
  updatedAt: string
}

export interface ImprovementCreateInput {
  kind: ImprovementKind
  channelId: string
  lineId?: string
  recipeId?: string
  sourceKind: string
  sourceId: string
  title: string
  detail?: string
  evidence: ExperienceEvidence | string
}

const COLS = `id, kind, channel_id AS channelId, line_id AS lineId, recipe_id AS recipeId,
  source_kind AS sourceKind, source_id AS sourceId, dedup_key AS dedupKey, title, detail,
  evidence_json AS evidenceJson, status, decided_by AS decidedBy, decided_at AS decidedAt,
  created_at AS createdAt, updated_at AS updatedAt`

export type ImprovementRepo = ReturnType<typeof createImprovementRepo>

/** 候选按 run 去重，资格也按整批复核。未改动且回读一致的参数没有试调效应可判。 */
export function canProposeRecipeRun(db: DatabaseSync, fact: InterventionFact): boolean {
  if (!canProposeRecipe(fact)) return false
  if (!fact.lineId) return false
  const env = currentParameterEnvironment(db, fact.lineId)
  if (env === 'unknown' || interventionEnvironment(db, fact.eventId, fact.lineId) !== env) return false
  if (!fact.recipeRunId) return true
  const run = getDcwRecipeRepo().runById(fact.recipeRunId)
  const peers = run && verifiedRunFacts(db, run)
  if (!peers || peers.get(fact.nodeId ?? '')?.eventId !== fact.eventId) return false
  return [...peers.values()].every((peer) => {
    if (!peer || peer.channelId !== fact.channelId || peer.lineId !== fact.lineId || peer.recipeId !== fact.recipeId) return false
    if (peer.judgeVerdict === 'rollback' || peer.judgeVerdict === 'uncertain' || peer.invalidAssessment) return false
    if (peer.fromValue != null && Number.isFinite(peer.fromValue) && peer.fromValue === peer.toValue
      && peer.ack === 'readback-verified' && peer.actualValue === peer.toValue) return true
    return canProposeRecipe(peer)
  })
}

/** 旧版曾将 rollback 等同于支持。保留历史正文和已决状态，只作废失去依据的待处理项。 */
export function expireUnsupportedRecipeProposals(db: DatabaseSync, filter: { recipeId?: string, sourceId?: string } = {}): number {
  const pending = db.prepare(
    `SELECT id, channel_id, line_id, recipe_id, source_id, evidence_json FROM improvement_proposals
      WHERE status = 'pending' AND kind = 'recipe_update' AND source_kind = 'intervention'
        AND (? IS NULL OR recipe_id = ?) AND (? IS NULL OR source_id = ?)`,
  ).all(filter.recipeId ?? null, filter.recipeId ?? null, filter.sourceId ?? null, filter.sourceId ?? null)
  if (!pending.length) return 0
  const expire = db.prepare(
    `UPDATE improvement_proposals SET status = 'expired', decided_by = 'system:rsi', decided_at = ?, updated_at = ?
      WHERE id = ? AND status = 'pending'`,
  )
  const now = new Date().toISOString()
  let count = 0
  for (const row of pending) {
    let eventId: unknown
    try {
      eventId = JSON.parse(String(row.evidence_json))?.interventionEventId
    }
    catch { /* 失去证据的自动候选不可采纳 */ }
    const fact = typeof eventId === 'string' ? collectInterventionFact(db, eventId) : null
    if (fact && fact.channelId === row.channel_id && (fact.lineId ?? '') === row.line_id
      && (fact.eventId === row.source_id || (fact.recipeRunId && `run:${fact.recipeRunId}` === row.source_id))
      && (!fact.recipeId || fact.recipeId === row.recipe_id) && canProposeRecipeRun(db, fact)) continue
    count += Number(expire.run(now, now, String(row.id)).changes)
  }
  return count
}

/**
 * 配方固化成功后收口该配方的 pending 提案（WP-D2）。
 * 独立函数：调用点在工业工具层（只拿到 db 单例），不需要构造整个仓储对象。
 */
export function markRecipeProposalsAccepted(db: DatabaseSync, recipeId: string, decidedBy: string, applied?: ReadonlyMap<string, number>): number {
  if (!recipeId) return 0
  expireUnsupportedRecipeProposals(db, { recipeId })
  const now = new Date().toISOString()
  // Agent 保存参数时，只结清实际采用的动作。同配方的另一个实验仍可独立复核。
  if (applied) {
    const pending = db.prepare(`SELECT id, evidence_json FROM improvement_proposals
      WHERE recipe_id = ? AND status = 'pending' AND kind = 'recipe_update' AND source_kind = 'intervention'`).all(recipeId)
    const accept = db.prepare(`UPDATE improvement_proposals SET status = 'accepted', decided_by = ?, decided_at = ?, updated_at = ?
      WHERE id = ? AND status = 'pending'`)
    let count = 0
    for (const row of pending) {
      const id = JSON.parse(String(row.evidence_json))?.interventionEventId
      const fact = typeof id === 'string' ? collectInterventionFact(db, id) : null
      if (!fact) continue
      const run = fact.recipeRunId ? getDcwRecipeRepo().runById(fact.recipeRunId) : undefined
      const steps = run ? [...(verifiedRunFacts(db, run)?.values() ?? [])] : [fact]
      const changes = steps.filter(x => x.fromValue !== x.toValue)
      if (!changes.length || !changes.every(x => x.nodeId && x.toValue != null && applied.get(x.nodeId) === x.toValue)) continue
      count += Number(accept.run(decidedBy, now, now, String(row.id)).changes)
    }
    return count
  }
  // 按源收口(2026-11-10 审计):旧实现把该配方**所有** pending 一把收 accepted ——
  // 内容毫不相干的 kb_ingest/runbook 提案也被记成"已采纳",污染 C3 元层成功率。
  // 只有 recipe_update 类提案能由"配方版本固化成功"这件事收口。
  return Number(db.prepare(
    `UPDATE improvement_proposals SET status = 'accepted', decided_by = ?, decided_at = ?, updated_at = ?
      WHERE recipe_id = ? AND status = 'pending' AND kind = 'recipe_update'`,
  ).run(decidedBy, now, now, recipeId).changes ?? 0)
}

/**
 * 过期清理(2026-11-10 审计):`expired` 状态此前全库无写者,提案只进不退。
 * 超过保留期的 pending 提案转 expired(保守:只动 pending,终态不动)。
 */
export function expireStaleProposals(db: DatabaseSync, olderThanDays = 30): number {
  const days = Number.isFinite(olderThanDays) && olderThanDays > 0 ? olderThanDays : 30
  const cutoff = new Date(Date.now() - days * 86_400_000).toISOString()
  return Number(db.prepare(
    `UPDATE improvement_proposals SET status = 'expired', updated_at = ?
      WHERE status = 'pending' AND created_at <= ?`,
  ).run(new Date().toISOString(), cutoff).changes ?? 0)
}

export function createImprovementRepo(db: DatabaseSync) {
  const insertStmt = db.prepare(
    `INSERT OR IGNORE INTO improvement_proposals
       (id, kind, channel_id, line_id, recipe_id, source_kind, source_id, dedup_key, title, detail,
        evidence_json, status, decided_by, decided_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', '', NULL, ?, ?)`,
  )
  const listStmt = db.prepare(
    `SELECT ${COLS} FROM improvement_proposals WHERE channel_id = ? ORDER BY created_at DESC LIMIT ?`,
  )
  const listByStatusStmt = db.prepare(
    `SELECT ${COLS} FROM improvement_proposals WHERE channel_id = ? AND status = ? ORDER BY created_at DESC LIMIT ?`,
  )
  const listPendingAllStmt = db.prepare(
    `SELECT ${COLS} FROM improvement_proposals WHERE status = 'pending' ORDER BY created_at DESC LIMIT ?`,
  )
  const getStmt = db.prepare(`SELECT ${COLS} FROM improvement_proposals WHERE id = ?`)
  const findByDedupStmt = db.prepare(`SELECT ${COLS} FROM improvement_proposals WHERE dedup_key = ?`)
  const markStmt = db.prepare(
    `UPDATE improvement_proposals SET status = ?, decided_by = ?, decided_at = ?, updated_at = ? WHERE id = ?`,
  )
  const countStmt = db.prepare(
    `SELECT status, COUNT(*) AS n FROM improvement_proposals WHERE channel_id = ? GROUP BY status`,
  )

  return {
    /** 建提案（dedup_key 幂等：重复事件不新增）；返回是否新建 */
    create(input: ImprovementCreateInput): { id: string, created: boolean } {
      const id = `ip-${randomUUID().replace(/-/g, '').slice(0, 12)}`
      const now = new Date().toISOString()
      const dedupKey = `prop:${input.sourceKind}:${input.sourceId}`
      const evidenceJson = typeof input.evidence === 'string' ? input.evidence : JSON.stringify(input.evidence)
      const res = insertStmt.run(
        id, input.kind, input.channelId, input.lineId ?? '', input.recipeId ?? '',
        input.sourceKind, input.sourceId, dedupKey, input.title, input.detail ?? '',
        evidenceJson, now, now,
      )
      if (Number(res.changes ?? 0) > 0) return { id, created: true }
      const existing = findByDedupStmt.get(dedupKey) as ImprovementProposalRow | undefined
      return { id: existing?.id ?? id, created: false }
    },

    /** 频道维度列出（可按状态过滤） */
    listByChannel(channelId: string, opts: { status?: ImprovementStatus, limit?: number } = {}): ImprovementProposalRow[] {
      const limit = Math.min(Math.max(opts.limit ?? 20, 1), 100)
      return (opts.status
        ? listByStatusStmt.all(channelId, opts.status, limit)
        : listStmt.all(channelId, limit)) as unknown as ImprovementProposalRow[]
    },

    listPending(limit = 50): ImprovementProposalRow[] {
      return listPendingAllStmt.all(Math.min(Math.max(limit, 1), 200)) as unknown as ImprovementProposalRow[]
    },

    get(id: string): ImprovementProposalRow | null {
      return (getStmt.get(id) as ImprovementProposalRow | undefined) ?? null
    },

    findByDedup(dedupKey: string): ImprovementProposalRow | null {
      return (findByDedupStmt.get(dedupKey) as ImprovementProposalRow | undefined) ?? null
    },

    /** 状态迁移（HITL 执行成功后回写 accepted；人工驳回 rejected） */
    markStatus(id: string, status: ImprovementStatus, decidedBy = ''): boolean {
      if (status === 'accepted') {
        const row = getStmt.get(id) as ImprovementProposalRow | undefined
        if (!row || row.status !== 'pending') return false
        if (row.kind === 'recipe_update' && row.sourceKind === 'intervention'
          && expireUnsupportedRecipeProposals(db, { sourceId: row.sourceId }) > 0) return false
      }
      return Number(markStmt.run(status, decidedBy, new Date().toISOString(), new Date().toISOString(), id).changes ?? 0) > 0
    },

    countsByStatus(channelId: string): Record<string, number> {
      const out: Record<string, number> = {}
      for (const r of countStmt.all(channelId) as Array<{ status: string, n: number }>) out[r.status] = Number(r.n)
      return out
    },
  }
}
