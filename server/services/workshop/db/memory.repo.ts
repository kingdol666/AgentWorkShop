/**
 * Memory 仓储:agent_memories(持久记忆)+ FTS5 全文索引。
 * upsert 经 (agent_id, dedup_key) 去重(AFTER UPDATE 触发器同步 FTS);
 * search 的 bm25 检索恒含团队共享行(agent_id='__team__');list* 严格本人。
 * 向量方法(vec*)在 P1 扩展;本文件保持纯 node:sqlite 同步。
 */
import { randomUUID } from 'node:crypto'
import type { DatabaseSync, StatementSync } from 'node:sqlite'
import { AppError } from '../../../utils/errors'
import type { MemoryKind, MemoryOutcome, MemoryRow, MemoryScopeKind, MemoryStatus } from './database'
import { recordMemoryInjection, type InjectionTraceInput } from '../memory/effect'
import { listBlocks, type MemoryBlock } from '../memory/blocks'
import { documentIndex } from '../memory/documents'
import { loadWorkingMemory, upsertWorkingMemory, type WorkingMemoryRow } from '../memory/working'
import { createMemoryGraphRepo } from '../memory/graph/repo'
import { workspaceMemoryScopeOf, type WorkspaceMemoryScope } from './workspace-settings.repo'

/** 团队共享记忆域 sentinel(单 channel 内全员可读) */
export const TEAM_AGENT_ID = '__team__'

/** '2026-09' → '2026-10'(跨年安全);用于半开区间 [本月1日, 下月1日) 查询 */
function nextMonth(month: string): string {
  const [y, m] = month.split('-').map(Number)
  return m === 12 ? `${(y ?? 0) + 1}-01` : `${y}-${String((m ?? 0) + 1).padStart(2, '0')}`
}

export interface MemoryUpsertInput {
  channelId: string
  agentId: string
  /** 语义见 database.ts MemoryKind(harvest 族参与维护;semantic 知识;策展层双免) */
  kind: MemoryKind
  title: string
  /** title 的 CJK 切分副本(FTS 索引用;调用方经 AgentMemory.segmentCJK 处理,V8) */
  titleFts: string
  /** 已 CJK 单字切分的存储文本(AgentMemory.segmentCJK 处理) */
  content: string
  importance: number
  taskId?: string | null
  /** 诞生时的 session 作用域(''=channel 级;recall 的 session 档按此过滤) */
  sessionId?: string | null
  dedupKey: string
  /**
   * 归属用户(NULL=遗留公共)。共享区/产线/产品档的可见性以 owner 为界:
   * strict owner 下不落库 = 写入后永久查不到,所以所有生产写入点都必须传。
   */
  ownerUserId?: string | null
  /** 来源深链(task/run/intervention/ontology 的 JSON 引用) */
  originRef?: string
}

/** 写入者身份:human 可覆盖人工行/已验证行(并留版本);agent/system 遇到受保护行返回 protected */
export interface MemoryActor {
  kind: 'human' | 'agent' | 'system'
  id: string
}

export type MemoryWriteOutcome = 'inserted' | 'updated' | 'protected' | 'revived'

export type MemoryRepo = ReturnType<typeof createMemoryRepo>
type MemoryAccessMode = 'inherit' | 'isolated' | 'disabled' | 'readonly'

function storedAccessMode(row: Record<string, unknown> | undefined): MemoryAccessMode {
  if (!row) return 'inherit'
  const { mode } = row
  if (mode === 'inherit' || mode === 'isolated' || mode === 'disabled' || mode === 'readonly') return mode
  throw new Error('Invalid stored memory access mode')
}

interface MemoryAccessPolicy {
  accessMode: MemoryAccessMode
  workspaceScope: WorkspaceMemoryScope | null
}

/**
 * 经验证据链契约(WP-A1;序列化进 evidence_json)。
 * 至少一个锚点必填 —— 无锚点的因果断言只允许以 anecdotal/unknown 形式进入(调用方决定)。
 * 解析失败/空对象的事件由 upsertExperience 直接拒绝(fail-closed)。
 */
/**
 * 独立观测单元（2026-11-26）：一次观测 = 一个单元。
 * `id` 取最强锚：run（recipeRunId）> task > event > review —— 同一任务同时带
 * interventionEventId 时仍只算 1 个单元（旧实现按 taskIds ∪ eventId 计数会在单观测上自证过门）。
 * `verdict` 来自可辨识性判定；underpowered/confounded 不计入可用证据。
 */
export interface SupportUnit {
  id: string
  kind: 'run' | 'task' | 'event' | 'review'
  verdict?: string
}

export interface ExperienceEvidence {
  /** 任务锚点(任务终态触发) */
  taskIds?: string[]
  traceId?: string
  /** 配方试验批次(recipe_trial 回执 runId) */
  runId?: string
  recipeRunId?: string
  /** 干预台账行(verdict 来源) */
  interventionEventId?: string
  /** 项目成果(评审终态触发) */
  resultId?: string
  /** 可观测指标快照(如 { iae: 12.3, pv: 220.5 }) */
  metrics?: Record<string, number>
  /** 机器可读判据(metric/op/threshold/mde) */
  criterion?: Record<string, unknown>
  /** 独立观测单元（晋升门按它计数；缺省时由 gates 从上面的锚点派生） */
  supportUnits?: SupportUnit[]
  /** 通过经验合并纳入本基行的兄弟记忆 id（已部署基行的参数建议需计入其结构化主张） */
  mergedMemoryIds?: string[]
}

/** 经验条目写入入参(区别于普通 upsert:强制证据校验与生命周期字段) */
export interface ExperienceUpsertInput extends MemoryUpsertInput {
  outcome?: MemoryOutcome
  /** 结构化的证据对象(序列化后落库;同时接受已序列化字符串供重放) */
  evidence?: ExperienceEvidence | string
  scopeKind?: MemoryScopeKind
  scopeKey?: string
  status?: MemoryStatus
  expiresAt?: string | null
}

/** 证据对象里"至少一个"的锚点键(空值不计) */
const EVIDENCE_ANCHOR_KEYS = ['taskIds', 'traceId', 'runId', 'recipeRunId', 'interventionEventId', 'resultId', 'supportUnits'] as const

/**
 * 规范化并校验证据 JSON:非法 JSON / 非对象 / 无任何锚点 → 抛错(fail-closed)。
 * 返回可直接落库的紧凑 JSON 字符串。
 */
export function normalizeExperienceEvidence(evidence: ExperienceEvidence | string | undefined): string {
  if (evidence === undefined || evidence === '') {
    throw new Error('experience evidence required: at least one anchor (taskIds/traceId/runId/recipeRunId/interventionEventId/resultId)')
  }
  let parsed: unknown = evidence
  if (typeof evidence === 'string') {
    try {
      parsed = JSON.parse(evidence)
    }
    catch {
      throw new Error('invalid experience evidence: not valid JSON')
    }
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('invalid experience evidence: expected object')
  }
  const obj = parsed as Record<string, unknown>
  const hasAnchor = EVIDENCE_ANCHOR_KEYS.some((k) => {
    const v = obj[k]
    if (Array.isArray(v)) return v.some(x => typeof x === 'string' && x.length > 0)
    return typeof v === 'string' && v.length > 0
  })
  if (!hasAnchor) {
    throw new Error('invalid experience evidence: no anchor provided')
  }
  return JSON.stringify(obj)
}

const COLS = `m.id, m.channel_id AS channelId, m.agent_id AS agentId, m.kind, m.title, m.content, m.dedup_key AS dedupKey, m.title_fts AS titleFts,
  m.importance, m.task_id AS taskId, m.session_id AS sessionId, m.access_count AS accessCount,
  m.last_accessed_at AS lastAccessedAt, m.created_at AS createdAt,
  m.outcome, m.evidence_json AS evidenceJson, m.scope_kind AS scopeKind, m.scope_key AS scopeKey,
  m.status, m.expires_at AS expiresAt,
  m.owner_user_id AS ownerUserId, m.author_kind AS authorKind, m.author_id AS authorId,
  m.revision, m.pinned, m.updated_at AS updatedAt,
  m.deleted_at AS deletedAt, m.deleted_by AS deletedBy, m.delete_reason AS deleteReason,
  m.origin_ref AS originRef, m.valid_from AS validFrom, m.valid_to AS validTo,
  m.recorded_at AS recordedAt, m.superseded_by AS supersededBy`

export function createMemoryRepo(db: DatabaseSync) {
  const upsertStmt = db.prepare(
    `INSERT INTO agent_memories
       (id, channel_id, agent_id, kind, title, title_fts, content, importance, task_id, session_id, dedup_key,
        access_count, last_accessed_at, created_at, owner_user_id, author_kind, author_id, revision, pinned, updated_at, origin_ref)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?, ?, ?, ?, 0, ?, ?)
    ON CONFLICT(agent_id, dedup_key, channel_id) DO UPDATE SET
      channel_id = excluded.channel_id, kind = excluded.kind, title = excluded.title, title_fts = excluded.title_fts,
      content = excluded.content, importance = excluded.importance, created_at = excluded.created_at,
      owner_user_id = COALESCE(excluded.owner_user_id, agent_memories.owner_user_id),
      author_kind = excluded.author_kind, author_id = excluded.author_id,
      revision = agent_memories.revision + 1, updated_at = excluded.updated_at,
      origin_ref = CASE WHEN excluded.origin_ref != '' THEN excluded.origin_ref ELSE agent_memories.origin_ref END,
      deleted_at = NULL, deleted_by = NULL, delete_reason = NULL`,
  )
  // 冲突前置读:判别 protected/revived/updated 与作者、版本。findByDedup/kindByKey 故意不过滤 tombstone
  // ——否则软删后用同键重写会被唯一键静默吞掉(plan G10)。
  const stateByKeyStmt = db.prepare(
    `SELECT id, kind, status, author_kind AS authorKind, author_id AS authorId, revision,
            deleted_at AS deletedAt
       FROM agent_memories WHERE agent_id = ? AND dedup_key = ? AND channel_id = ?`,
  )
  const searchStmt = db.prepare(
    `SELECT ${COLS}, f.rank AS bm25
     FROM agent_memories_fts f
     JOIN agent_memories m ON m.rowid = f.memory_rowid
     WHERE agent_memories_fts MATCH ? AND m.deleted_at IS NULL AND m.agent_id IN (?, ?)
     ORDER BY f.rank LIMIT ?`,
  )
  const searchInSessionStmt = db.prepare(
    `SELECT ${COLS}, f.rank AS bm25
     FROM agent_memories_fts f
     JOIN agent_memories m ON m.rowid = f.memory_rowid
     WHERE agent_memories_fts MATCH ? AND m.deleted_at IS NULL AND m.agent_id IN (?, ?) AND m.session_id = ?
     ORDER BY f.rank LIMIT ?`,
  )
  const searchInChannelStmt = db.prepare(
    `SELECT ${COLS}, f.rank AS bm25
     FROM agent_memories_fts f
     JOIN agent_memories m ON m.rowid = f.memory_rowid
     WHERE agent_memories_fts MATCH ? AND m.deleted_at IS NULL AND m.agent_id IN (?, ?) AND m.channel_id = ?
     ORDER BY f.rank LIMIT ?`,
  )
  const searchInSessionChannelStmt = db.prepare(
    `SELECT ${COLS}, f.rank AS bm25
     FROM agent_memories_fts f
     JOIN agent_memories m ON m.rowid = f.memory_rowid
     WHERE agent_memories_fts MATCH ? AND m.deleted_at IS NULL AND m.agent_id IN (?, ?) AND m.session_id = ? AND m.channel_id = ?
     ORDER BY f.rank LIMIT ?`,
  )
  const listRecentStmt = db.prepare(
    `SELECT ${COLS} FROM agent_memories m WHERE m.agent_id = ? AND m.deleted_at IS NULL ORDER BY m.created_at DESC LIMIT ?`,
  )
  const listRecentInChannelStmt = db.prepare(
    `SELECT ${COLS} FROM agent_memories m WHERE m.agent_id = ? AND m.channel_id = ? AND m.deleted_at IS NULL ORDER BY m.created_at DESC LIMIT ?`,
  )
  const findByDedupStmt = db.prepare(
    `SELECT id, rowid FROM agent_memories WHERE channel_id = ? AND agent_id = ? AND dedup_key = ?`,
  )
  const listByAgentChannelStmt = db.prepare(
    `SELECT ${COLS} FROM agent_memories m WHERE m.channel_id = ? AND m.agent_id = ? AND m.deleted_at IS NULL ORDER BY m.created_at DESC LIMIT ?`,
  )
  const listByAgentRowidStmt = db.prepare(
    `SELECT m.rowid, ${COLS} FROM agent_memories m WHERE m.agent_id = ? AND m.deleted_at IS NULL ORDER BY m.created_at DESC LIMIT ?`,
  )
  const touchStmt = db.prepare(
    `UPDATE agent_memories SET access_count = access_count + 1, last_accessed_at = ? WHERE id = ? AND deleted_at IS NULL`,
  )
  const deleteStmt = db.prepare(`DELETE FROM agent_memories WHERE id = ?`)
  const agentIdsStmt = db.prepare(
    `SELECT DISTINCT agent_id FROM agent_memories WHERE agent_id != ? AND deleted_at IS NULL`,
  )
  const channelIdsStmt = db.prepare(
    `SELECT DISTINCT channel_id AS channelId FROM agent_memories WHERE deleted_at IS NULL`,
  )
  const getByIdStmt = db.prepare(
    `SELECT ${COLS} FROM agent_memories m WHERE m.id = ? AND m.deleted_at IS NULL`,
  )
  const deploymentOfStmt = db.prepare(
    `SELECT v.deployment AS deployment
       FROM experience_heads h JOIN experience_versions v ON v.version_id = h.version_id
      WHERE h.experience_id = ?`,
  )
  // 经验条目写入(WP-A1):kind 恒 'experience';conflict 时刷新证据/作用域/生命周期(access_count 保留)。
  // **状态单调性**(2026-11-10 审计):validated/retired 是人类策展结果,重放/重存不得把它
  // 打回 candidate,也不得覆盖其证据(旧实现无条件写 status/evidence_json ——
  // 任何一次反射器重放都会抹掉人工合并的成果)。
  // **正文不漂移**(2026-11-23 发版审查):dedup_key 是 `exp:task:<id>` 这类来源键、不含内容哈希,
  // 同一任务重跑会产出新正文;受保护行的正文/标题/结论/范围/权重一并不许被重放覆盖,
  // 否则「已验证」名下会出现未经人工策展的新文本。
  const protectedRow = `(agent_memories.status IN ('validated', 'retired') OR agent_memories.author_kind = 'human')`
  const upsertExperienceStmt = db.prepare(
    `INSERT INTO agent_memories
       (id, channel_id, agent_id, kind, title, title_fts, content, importance, task_id, session_id, dedup_key,
        access_count, last_accessed_at, created_at, outcome, evidence_json, scope_kind, scope_key, status, expires_at,
        owner_user_id, author_kind, author_id, revision, pinned, updated_at, origin_ref)
     VALUES (?, ?, ?, 'experience', ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
    ON CONFLICT(agent_id, dedup_key, channel_id) DO UPDATE SET
      channel_id = excluded.channel_id, kind = 'experience',
      title = CASE WHEN ${protectedRow} THEN agent_memories.title ELSE excluded.title END,
      title_fts = CASE WHEN ${protectedRow} THEN agent_memories.title_fts ELSE excluded.title_fts END,
      content = CASE WHEN ${protectedRow} THEN agent_memories.content ELSE excluded.content END,
      importance = CASE WHEN ${protectedRow} THEN agent_memories.importance ELSE excluded.importance END,
      task_id = excluded.task_id,
      session_id = excluded.session_id,
      outcome = CASE WHEN ${protectedRow} THEN agent_memories.outcome ELSE excluded.outcome END,
      evidence_json = CASE WHEN ${protectedRow} THEN agent_memories.evidence_json ELSE excluded.evidence_json END,
      scope_kind = CASE WHEN ${protectedRow} THEN agent_memories.scope_kind ELSE excluded.scope_kind END,
      scope_key = CASE WHEN ${protectedRow} THEN agent_memories.scope_key ELSE excluded.scope_key END,
      status = CASE WHEN ${protectedRow} THEN agent_memories.status ELSE excluded.status END,
      expires_at = excluded.expires_at, created_at = excluded.created_at,
      owner_user_id = COALESCE(excluded.owner_user_id, agent_memories.owner_user_id),
      author_kind = CASE WHEN ${protectedRow} THEN agent_memories.author_kind ELSE excluded.author_kind END,
      author_id = CASE WHEN ${protectedRow} THEN agent_memories.author_id ELSE excluded.author_id END,
      revision = CASE WHEN ${protectedRow} THEN agent_memories.revision ELSE excluded.revision END,
      updated_at = CASE WHEN ${protectedRow} THEN agent_memories.updated_at ELSE excluded.updated_at END,
      origin_ref = CASE WHEN ${protectedRow} THEN agent_memories.origin_ref ELSE excluded.origin_ref END,
      deleted_at = NULL, deleted_by = NULL, delete_reason = NULL`,
  )
  const markStatusStmt = db.prepare(`UPDATE agent_memories SET status = ? WHERE id = ? AND status = ?`)
  const expireSweepStmt = db.prepare(
    `UPDATE agent_memories SET status = 'retired'
      WHERE expires_at IS NOT NULL AND expires_at != '' AND expires_at <= ? AND status != 'retired'`,
  )
  // ===== HITL 管理面(2026-11-26):软删/恢复/硬删/版本/批注/证据合并 =====
  const softDeleteStmt = db.prepare(
    `UPDATE agent_memories SET deleted_at = ?, deleted_by = ?, delete_reason = ?, updated_at = ?
      WHERE id = ? AND deleted_at IS NULL`,
  )
  const restoreStmt = db.prepare(
    `UPDATE agent_memories SET deleted_at = NULL, deleted_by = NULL, delete_reason = NULL, updated_at = ?
      WHERE id = ? AND deleted_at IS NOT NULL`,
  )
  const rowidByIdStmt = db.prepare(`SELECT rowid FROM agent_memories WHERE id = ?`)
  const updateEvidenceStmt = db.prepare(
    `UPDATE agent_memories SET evidence_json = ?, updated_at = ?, revision = revision + 1 WHERE id = ?`,
  )
  const insertRevisionStmt = db.prepare(
    `INSERT OR IGNORE INTO memory_revisions
       (id, memory_id, revision, title, content, evidence_json, author_kind, author_id, reason, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
  const listRevisionsStmt = db.prepare(
    `SELECT id, memory_id AS memoryId, revision, title, content, evidence_json AS evidenceJson,
            author_kind AS authorKind, author_id AS authorId, reason, created_at AS createdAt
       FROM memory_revisions WHERE memory_id = ? ORDER BY revision DESC`,
  )
  const getRevisionStmt = db.prepare(
    `SELECT id, memory_id AS memoryId, revision, title, content, evidence_json AS evidenceJson,
            author_kind AS authorKind, author_id AS authorId, reason, created_at AS createdAt
       FROM memory_revisions WHERE memory_id = ? AND revision = ?`,
  )
  const insertAnnotationStmt = db.prepare(
    `INSERT INTO memory_annotations(id, memory_id, body, author_id, created_at, updated_at, status)
     VALUES (?, ?, ?, ?, ?, ?, 'active')`,
  )
  const listAnnotationsStmt = db.prepare(
    `SELECT id, memory_id AS memoryId, body, author_id AS authorId, created_at AS createdAt,
            updated_at AS updatedAt, status
       FROM memory_annotations WHERE memory_id = ? AND status = 'active' ORDER BY created_at ASC`,
  )
  const deleteAnnotationStmt = db.prepare(
    `UPDATE memory_annotations SET status = 'deleted', updated_at = ? WHERE id = ? AND memory_id = ?`,
  )
  const dueForPurgeStmt = db.prepare(
    `SELECT id, rowid FROM agent_memories
      WHERE deleted_at IS NOT NULL AND deleted_at <= ? ORDER BY deleted_at ASC LIMIT ?`,
  )
  const stateByIdStmt = db.prepare(
    `SELECT id, channel_id AS channelId, agent_id AS agentId, kind, status, author_kind AS authorKind,
            author_id AS authorId, revision, pinned, owner_user_id AS ownerUserId,
            deleted_at AS deletedAt, updated_at AS updatedAt
       FROM agent_memories WHERE id = ?`,
  )
  const channelOwnerStmt = db.prepare(`SELECT owner_user_id AS owner FROM channels WHERE id = ?`)
  /**
   * 归属解析：显式入参优先；缺省时从所属 channel 解析。
   * strict owner 下 owner 为 NULL 的行不会进入 workspace/line/product —— 写入侧必须尽量落值，
   * 否则"共享区写进去永远查不到"。解析失败（旧库/跨库测试）返回 null，不阻断写入。
   */
  function ownerFor(channelId: string, explicit?: string | null): string | null {
    if (explicit !== undefined) return explicit
    try {
      return (channelOwnerStmt.get(channelId) as { owner?: string | null } | undefined)?.owner ?? null
    }
    catch {
      return null
    }
  }
  // ===== 向量方法(P1;vec0 分区表 + mem_rowid 辅助列映射)=====
  // 已实测事实:
  // - vec0 分区表不支持显式 rowid 插入 → 以 +mem_rowid 辅助列映射 agent_memories.rowid
  // - node:sqlite 把 number 绑定为 REAL → 一切整数绑定(vec 辅助列/rowid/k)必须 BigInt(n),
  //   否则 "Auxiliary column type mismatch"
  // - 刷新语义 = SELECT rowid WHERE mem_rowid → DELETE → 重插(分区表 rowid 不可控)
  // - 语句在建表成功后才 prepare(vec0 DDL 不进 SCHEMA_SQL:维度运行时才知)
  let vecDims: number | null = null
  let vecFindRowStmt: StatementSync | null = null
  let vecDeleteRowStmt: StatementSync | null = null
  let vecInsertStmt: StatementSync | null = null
  let vecSearchStmt: StatementSync | null = null

  function vecEnsureTable(dims: number): boolean {
    try {
      db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS agent_memories_vec USING vec0(
        embedding float[${dims}], agent_id TEXT partition key, +mem_rowid INTEGER)`)
      // 维度校验探针:已存表若维度不同,试插会炸 → 返回 false(不破坏已有数据)
      // ('__probe__' 分区即刻删除,无害)
      vecInsertStmt = db.prepare(`INSERT INTO agent_memories_vec(embedding, agent_id, mem_rowid) VALUES (?, ?, ?)`)
      vecInsertStmt.run(new Float32Array(dims), '__probe__', BigInt(-1))
      db.prepare(`DELETE FROM agent_memories_vec WHERE mem_rowid = ?`).run(BigInt(-1))
      vecFindRowStmt = db.prepare(`SELECT rowid FROM agent_memories_vec WHERE mem_rowid = ?`)
      vecDeleteRowStmt = db.prepare(`DELETE FROM agent_memories_vec WHERE rowid = ?`)
      vecSearchStmt = db.prepare(
        `SELECT mem_rowid, distance FROM agent_memories_vec WHERE agent_id = ? AND embedding MATCH ? AND k = ?`)
      return true
    }
    catch {
      vecFindRowStmt = vecDeleteRowStmt = vecInsertStmt = vecSearchStmt = null
      return false
    }
  }

  // 会话覆盖频道；工作区 disabled 再收紧。读取成功但没有绑定才保留 legacy 口径。
  function resolveMemoryPolicy(channelId: string, sessionId?: string | null): MemoryAccessPolicy {
    try {
      const sessionMode = sessionId
        ? storedAccessMode(db.prepare('SELECT memory_access_mode AS mode FROM channel_sessions WHERE id = ?').get(sessionId))
        : 'inherit'
      const channelMode = storedAccessMode(db.prepare('SELECT memory_access_mode AS mode FROM channels WHERE id = ?').get(channelId))
      const accessMode = sessionMode === 'inherit' ? channelMode : sessionMode
      if (accessMode === 'disabled') return { accessMode, workspaceScope: null }
      const workspaceScope = workspaceMemoryScopeOf(db, sessionId)
      return { accessMode: workspaceScope?.mode === 'disabled' ? 'disabled' : accessMode, workspaceScope }
    }
    catch {
      return { accessMode: 'disabled', workspaceScope: null }
    }
  }

  return {
    graph: createMemoryGraphRepo(db),
    upsert(input: MemoryUpsertInput, actor?: MemoryActor): { outcome: MemoryWriteOutcome, id: string } {
      const existing = stateByKeyStmt.get(input.agentId, input.dedupKey, input.channelId) as {
        id: string
        kind?: string
        status?: string
        authorKind?: string
        authorId?: string
        revision?: number
        deletedAt?: string | null
      } | undefined
      if (existing?.kind === 'experience' && input.kind !== 'experience') {
        throw new AppError(409, 'EXPERIENCE_KEY_CONFLICT', '同键经验条目不可被普通记忆覆盖(请换 dedupKey)')
      }
      const humanActor = actor?.kind === 'human'
      // protected 优先于 tombstone 复活：人工行/已验证行不会被 agent 的重放"顺手复活并覆写"。
      // 人类 actor 可写（覆写走 memory-admin 的版本快照路径）。
      if (existing && !humanActor
        && (existing.authorKind === 'human' || existing.status === 'validated' || existing.status === 'retired')) {
        return { outcome: 'protected', id: existing.id }
      }
      const now = new Date().toISOString()
      upsertStmt.run(
        randomUUID(), input.channelId, input.agentId, input.kind,
        input.title, input.titleFts, input.content, input.importance,
        input.taskId ?? null, input.sessionId ?? '', input.dedupKey, now,
        ownerFor(input.channelId, input.ownerUserId),
        humanActor ? 'human' : (existing?.authorKind ?? 'agent'),
        humanActor ? (actor?.id ?? '') : (existing?.authorId ?? ''),
        (existing?.revision ?? 0) + 1, now, input.originRef ?? '',
      )
      const at = findByDedupStmt.get(input.channelId, input.agentId, input.dedupKey) as { id: string } | undefined
      return {
        outcome: existing ? (existing.deletedAt ? 'revived' : 'updated') : 'inserted',
        id: at?.id ?? '',
      }
    },

    /**
     * 经验条目写入(WP-A1;RSI 证据链唯一写入口)。
     * 强制证据锚点校验:非法 JSON / 无锚点 → 抛错且不落行(fail-closed,绝不产生无证据经验)。
     * conflict 语义:同 (agent, dedup, channel) 刷新证据与生命周期,access_count 保留。
     * 受保护行(validated/retired/human)对 agent/system 返回 `protected`，调用方必须据此跳过
     * 向量化与"写入成功"文案（G9：旧实现丢正文却上报成功）。
     */
    upsertExperience(input: ExperienceUpsertInput, actor?: MemoryActor): { id: string, outcome: MemoryWriteOutcome } {
      const evidenceJson = normalizeExperienceEvidence(input.evidence)
      const existing = stateByKeyStmt.get(input.agentId, input.dedupKey, input.channelId) as {
        id: string
        kind?: string
        status?: string
        authorKind?: string
        authorId?: string
        revision?: number
        deletedAt?: string | null
      } | undefined
      if (existing?.kind && existing.kind !== 'experience') {
        throw new AppError(409, 'EXPERIENCE_KEY_CONFLICT', '同键普通记忆不可被经验覆盖(请换 dedupKey)')
      }
      const humanActor = actor?.kind === 'human'
      if (existing && !humanActor
        && (existing.authorKind === 'human' || existing.status === 'validated' || existing.status === 'retired')) {
        return { id: existing.id, outcome: 'protected' }
      }
      const now = new Date().toISOString()
      upsertExperienceStmt.run(
        randomUUID(), input.channelId, input.agentId,
        input.title, input.titleFts, input.content, input.importance,
        input.taskId ?? null, input.sessionId ?? '', input.dedupKey, now,
        input.outcome ?? 'neutral', evidenceJson,
        input.scopeKind ?? 'session', input.scopeKey ?? '',
        // 默认 candidate：channel 档此前默认 active 会造出"既不可晋升也不可注入"的死行（G1）
        input.status ?? 'candidate', input.expiresAt ?? null,
        ownerFor(input.channelId, input.ownerUserId),
        humanActor ? 'human' : (existing?.authorKind ?? 'agent'),
        humanActor ? (actor?.id ?? '') : (existing?.authorId ?? ''),
        (existing?.revision ?? 0) + 1, now, input.originRef ?? '',
      )
      const at = findByDedupStmt.get(input.channelId, input.agentId, input.dedupKey) as { id: string } | undefined
      return {
        id: at?.id ?? '',
        outcome: existing ? (existing.deletedAt ? 'revived' : 'updated') : 'inserted',
      }
    },

    /** 单行治理态(含软删/版本/作者；管理面无 COLS 投影时用它判权限与 CAS) */
    stateById(id: string): {
      id: string
      channelId: string
      agentId: string
      kind: string
      status?: string
      authorKind?: string
      authorId?: string
      revision?: number
      pinned?: number
      ownerUserId?: string | null
      deletedAt?: string | null
      updatedAt?: string
    } | null {
      return (stateByIdStmt.get(id) as never) ?? null
    },

    /** 只改证据（merge 到受保护基行时用：不再静默丢证据、也不改正文/状态/时间线） */
    updateEvidence(id: string, evidence: ExperienceEvidence | string): boolean {
      const json = normalizeExperienceEvidence(evidence)
      return Number(updateEvidenceStmt.run(json, new Date().toISOString(), id).changes ?? 0) > 0
    },

    /** 覆盖前快照(幂等:同 revision 只写一次) */
    snapshotRevision(input: {
      memoryId: string
      revision: number
      title: string
      content: string
      evidenceJson?: string
      authorKind?: string
      authorId?: string
      reason?: string
    }): void {
      insertRevisionStmt.run(
        randomUUID(), input.memoryId, input.revision, input.title,
        input.content, input.evidenceJson ?? '', input.authorKind ?? 'human',
        input.authorId ?? '', input.reason ?? '', new Date().toISOString(),
      )
    },

    listRevisions(memoryId: string): Array<Record<string, unknown>> {
      return listRevisionsStmt.all(memoryId) as Array<Record<string, unknown>>
    },

    getRevision(memoryId: string, revision: number): Record<string, unknown> | null {
      return (getRevisionStmt.get(memoryId, revision) as Record<string, unknown> | undefined) ?? null
    },

    annotate(memoryId: string, body: string, authorId: string): string {
      const id = `anno-${randomUUID()}`
      const now = new Date().toISOString()
      insertAnnotationStmt.run(id, memoryId, body, authorId, now, now)
      return id
    },

    listAnnotations(memoryId: string): Array<Record<string, unknown>> {
      return listAnnotationsStmt.all(memoryId) as Array<Record<string, unknown>>
    },

    deleteAnnotation(memoryId: string, annotationId: string): boolean {
      return Number(deleteAnnotationStmt.run(new Date().toISOString(), annotationId, memoryId).changes ?? 0) > 0
    },

    softDelete(id: string, actorId: string, reason: string): boolean {
      const now = new Date().toISOString()
      return Number(softDeleteStmt.run(now, actorId, reason, now, id).changes ?? 0) > 0
    },

    restore(id: string): boolean {
      return Number(restoreStmt.run(new Date().toISOString(), id).changes ?? 0) > 0
    },

    /** 硬删(物理):返回 rowid 供调用方 vecDelete；FTS 由 DELETE 触发器清理 */
    purge(id: string): { ok: boolean, rowid: number | null } {
      const row = rowidByIdStmt.get(id) as { rowid?: number | bigint } | undefined
      const ok = Number(deleteStmt.run(id).changes ?? 0) > 0
      return { ok, rowid: row?.rowid === undefined ? null : Number(row.rowid) }
    },

    /** 30 天到期清理的候选（维护定时器用） */
    dueForPurge(beforeIso: string, limit = 200): Array<{ id: string, rowid: number }> {
      return (dueForPurgeStmt.all(beforeIso, limit) as Array<{ id: string, rowid: number | bigint }>)
        .map(r => ({ id: r.id, rowid: Number(r.rowid) }))
    },

    setPinned(id: string, pinned: boolean): boolean {
      return Number(
        db.prepare('UPDATE agent_memories SET pinned = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL')
          .run(pinned ? 1 : 0, new Date().toISOString(), id).changes ?? 0,
      ) > 0
    },

    /** 设置过期时间（对话摘要 = 30 天；维护任务 expireSweep 到期转 retired，不硬删） */
    setExpiresAt(id: string, expiresAt: string | null): boolean {
      return Number(
        db.prepare('UPDATE agent_memories SET expires_at = ?, updated_at = ? WHERE id = ?')
          .run(expiresAt, new Date().toISOString(), id).changes ?? 0,
      ) > 0
    },

    /**
     * 写入路径补作用域（repo.upsert 不负责 scope 列；session/channel 必须显式落库）。
     * session 档同步 session_id：检索会话过滤与图谱 session 分区的来源 SQL 都读该列，
     * 只写 scope_key 会让 session 记忆在检索/整理两侧都不可见。
     */
    setScope(id: string, scopeKind: MemoryScopeKind, scopeKey = ''): boolean {
      return Number(
        db.prepare(`UPDATE agent_memories SET scope_kind = ?, scope_key = ?,
            session_id = CASE WHEN ? = 'session' THEN ? ELSE session_id END, updated_at = ? WHERE id = ?`)
          .run(scopeKind, scopeKey, scopeKind, scopeKey, new Date().toISOString(), id).changes ?? 0,
      ) > 0
    },

    /**
     * 按作用域取**经验行**（跨 Channel 共享检索 / 晋升门 / 看板的数据面）。
     * 恒过滤 kind='experience' —— 普通记忆（episodic/semantic）也有 scope_kind 默认值，
     * 不过滤会把它们计入经验看板/共享域（实测 live 看板 29 条 vs 真实 4 条）。
     * channelIds 缺省不限制 channel；statuses 缺省排除 retired（退休经验不再参与注入）。
     */
    listByScope(opts: {
      scopeKind: MemoryScopeKind
      scopeKey?: string
      channelIds?: string[]
      statuses?: MemoryStatus[]
      limit?: number
    }): Array<MemoryRow & { rowid: number }> {
      const where: string[] = [`m.kind = 'experience'`, 'm.scope_kind = ?', 'm.deleted_at IS NULL']
      const args: Array<string | number> = [opts.scopeKind]
      if (opts.scopeKey !== undefined) {
        where.push('m.scope_key = ?')
        args.push(opts.scopeKey)
      }
      const statuses = opts.statuses ?? ['active', 'candidate', 'validated', 'contested']
      where.push(`m.status IN (${statuses.map(() => '?').join(', ')})`)
      args.push(...statuses)
      if (opts.channelIds !== undefined) {
        if (opts.channelIds.length === 0) return []
        where.push(`m.channel_id IN (${opts.channelIds.map(() => '?').join(', ')})`)
        args.push(...opts.channelIds)
      }
      args.push(Math.min(Math.max(opts.limit ?? 50, 1), 500))
      return db.prepare(
        `SELECT m.rowid, ${COLS} FROM agent_memories m
          WHERE ${where.join(' AND ')}
          ORDER BY m.created_at DESC LIMIT ?`,
      ).all(...args) as unknown as Array<MemoryRow & { rowid: number }>
    },

    /** 生命周期迁移：调用方必须声明 expected-state；条件 UPDATE 防止旧读覆盖并发新状态 */
    markStatus(id: string, status: MemoryStatus, expectedStatus: MemoryStatus): boolean {
      if (status === 'validated' && expectedStatus !== 'candidate') return false
      if (expectedStatus === 'validated' && status !== 'retired') return false
      if (expectedStatus === 'retired' && status !== 'retired') return false
      return Number(markStatusStmt.run(status, id, expectedStatus).changes ?? 0) > 0
    },

    /** 过期扫描:expires_at <= now 且未退休 → status='retired';返回迁移行数(维护定时器调用) */
    expireSweep(nowIso = new Date().toISOString()): number {
      return Number(expireSweepStmt.run(nowIso).changes ?? 0)
    },

    /** 经验状态分布(看板/门统计;可按作用域收窄) */
    experienceStats(opts: { scopeKind?: MemoryScopeKind } = {}): Array<{ status: string, n: number }> {
      const rows = opts.scopeKind
        ? db.prepare(`SELECT status, COUNT(*) AS n FROM agent_memories WHERE kind = 'experience' AND deleted_at IS NULL AND scope_kind = ? GROUP BY status`)
            .all(opts.scopeKind)
        : db.prepare(`SELECT status, COUNT(*) AS n FROM agent_memories WHERE kind = 'experience' AND deleted_at IS NULL GROUP BY status`).all()
      return (rows as Array<{ status: string, n: number }>).map(r => ({ status: r.status, n: Number(r.n) }))
    },

    /**
     * 频道的作用域上下文(WP-A3):line 绑定来自 channels.line_id,单一 product 绑定来自 channel_product_bindings。
     * 多产品或无产品绑定 → productId 为 null,由调用方显式传 scopeContext.productId 覆盖显式检索。
     * 查询失败(极端旧库)返回空对象,不阻断召回。
     */
    channelScope(channelId: string): { lineId: string | null, productId: string | null } {
      try {
        const row = db.prepare(`
          SELECT c.line_id AS lineId,
            (SELECT CASE WHEN COUNT(*) = 1 THEN MIN(cp.product_id) END FROM channel_product_bindings cp
             WHERE cp.channel_id = c.id AND cp.product_id IS NOT NULL) AS productId
          FROM channels c WHERE c.id = ?
        `).get(channelId) as { lineId?: string, productId?: string } | undefined
        return { lineId: row?.lineId || null, productId: row?.productId || null }
      }
      catch {
        try {
          const row = db.prepare('SELECT line_id AS lineId FROM channels WHERE id = ?').get(channelId) as { lineId?: string } | undefined
          return { lineId: row?.lineId || null, productId: null }
        }
        catch {
          return { lineId: null, productId: null }
        }
      }
    },

    /**
     * 分区上下文原料：owner + 绑线 + 产品集（频道路由的权威来源）。
     * 解析失败（旧库/极端半初始化）返回空集，不阻断召回。
     */
    contextFor(channelId: string): { ownerUserId: string | null, lineIds: string[], productIds: string[] } {
      const empty = { ownerUserId: null as string | null, lineIds: [] as string[], productIds: [] as string[] }
      try {
        const ch = db.prepare(`SELECT owner_user_id AS ownerUserId, line_id AS lineId FROM channels WHERE id = ?`)
          .get(channelId) as { ownerUserId?: string | null, lineId?: string | null } | undefined
        const lineIds = ch?.lineId ? [ch.lineId] : []
        let productIds: string[] = []
        try {
          productIds = (db.prepare(`SELECT product_id AS productId FROM channel_product_bindings
                                      WHERE channel_id = ? AND product_id IS NOT NULL`)
            .all(channelId) as Array<{ productId: string }>).map(r => r.productId)
        }
        catch { productIds = [] }
        return { ownerUserId: ch?.ownerUserId ?? null, lineIds, productIds }
      }
      catch {
        return empty
      }
    },

    /**
     * 共享区（owner 级）检索：`scope_kind='global'` + 严格 owner，跨 Channel。
     * 注入门槛：人工行恒可见；经验需 validated + 已部署（无版本头 = none，fail-closed）；
     * 普通语义行按 active/validated 放行。排序：pin 优先 → bm25。
     * R33 工作区作用域：channelIds 给定时额外按 `m.channel_id IN (...)` 过滤
     * （workspace 模式下共享区读取只限挂载频道集合；空数组直接空集）。
     */
    searchWorkspaceShared(matchQuery: string, ownerUserId: string, limit: number, at?: string | null, channelIds?: string[]): Array<MemoryRow & { bm25: number }> {
      if (!ownerUserId) return []
      // 生命周期窗口（2026-11-28 审核轮）：L2 直接拼进提示，之前不过 valid_from/valid_to，
      // 已失效的 global 经验仍会被自动注入。asOf 缺省取当前时刻，与 inScope 同口径。
      const asOf = at ?? new Date().toISOString()
      // R33:挂载集合为空 → 无命中(IN () 非法 SQL,必须前置短路)
      const ids = channelIds && channelIds.length > 0 ? channelIds : null
      if (channelIds && !ids) return []
      const channelFilter = ids ? `AND m.channel_id IN (${ids.map(() => '?').join(', ')})` : ''
      const args: Array<string | number> = ids
        ? [matchQuery, ownerUserId, ...ids, asOf, asOf, limit]
        : [matchQuery, ownerUserId, asOf, asOf, limit]
      return db.prepare(
        `SELECT ${COLS}, f.rank AS bm25
           FROM agent_memories_fts f
           JOIN agent_memories m ON m.rowid = f.memory_rowid
          WHERE agent_memories_fts MATCH ?
            AND m.scope_kind = 'global'
            AND m.owner_user_id = ?
            ${channelFilter}
            AND m.deleted_at IS NULL
            AND m.status != 'retired'
            AND (m.valid_from IS NULL OR m.valid_from = '' OR m.valid_from <= ?)
            AND (m.valid_to IS NULL OR m.valid_to = '' OR m.valid_to > ?)
            AND (
              m.author_kind = 'human'
              OR (m.kind = 'experience' AND m.status = 'validated' AND COALESCE((
                    SELECT v.deployment FROM experience_heads h JOIN experience_versions v ON v.version_id = h.version_id
                     WHERE h.experience_id = m.id), 'none') IN ('active', 'canary'))
              OR (m.kind != 'experience' AND m.status IN ('active', 'validated'))
            )
          ORDER BY m.pinned DESC, f.rank LIMIT ?`,
      ).all(...args) as unknown as Array<MemoryRow & { bm25: number }>
    },

    /** bm25 检索(恒含 team 共享行;matchQuery 为 OR 连接切分词;sessionId 给定→仅该 session 作用域行) */
    search(agentId: string, matchQuery: string, limit: number, opts: { sessionId?: string, channelId?: string } = {}): Array<MemoryRow & { bm25: number }> {
      if (opts.sessionId && opts.channelId) {
        return searchInSessionChannelStmt.all(matchQuery, agentId, TEAM_AGENT_ID, opts.sessionId, opts.channelId, limit) as unknown as Array<MemoryRow & { bm25: number }>
      }
      if (opts.sessionId) {
        return searchInSessionStmt.all(matchQuery, agentId, TEAM_AGENT_ID, opts.sessionId, limit) as unknown as Array<MemoryRow & { bm25: number }>
      }
      if (opts.channelId) {
        return searchInChannelStmt.all(matchQuery, agentId, TEAM_AGENT_ID, opts.channelId, limit) as unknown as Array<MemoryRow & { bm25: number }>
      }
      return searchStmt.all(matchQuery, agentId, TEAM_AGENT_ID, limit) as unknown as Array<MemoryRow & { bm25: number }>
    },

    /**
     * 跨团队共享域检索(hardening 后的协作扩展;只读):仅 __team__ 行,
     * 限定目标 channel 集合(调用方保证同主/启用),按 bm25 排序。
     * matchQuery 为 OR 连接的切分词(与 search 同规约)。
     * ownerUserId（2026-11-28 审核轮）：行级 owner 严格匹配 —— 频道所有权转移后，
     * 老行仍挂着前任 owner，只靠频道列表会把前任 owner 的共享行读给新 owner。
     * 不传 owner 一律空集（fail-closed）。
     */
    searchTeamSharedAcross(matchQuery: string, channelIds: string[], limit: number, ownerUserId?: string): Array<MemoryRow & { bm25: number }> {
      if (channelIds.length === 0 || !ownerUserId) return []
      const placeholders = channelIds.map(() => '?').join(', ')
      const stmt = db.prepare(
        `SELECT ${COLS}, f.rank AS bm25
         FROM agent_memories_fts f
         JOIN agent_memories m ON m.rowid = f.memory_rowid
         WHERE agent_memories_fts MATCH ? AND m.agent_id = ? AND m.channel_id IN (${placeholders})
           AND m.deleted_at IS NULL
           AND m.status != 'retired'
           AND m.owner_user_id = ?
         ORDER BY f.rank LIMIT ?`,
      )
      return stmt.all(matchQuery, TEAM_AGENT_ID, ...channelIds, ownerUserId, limit) as unknown as Array<MemoryRow & { bm25: number }>
    },

    /** 某 channel 团队共享域的行数(跨团队概览的"知识量"指标) */
    countTeamShared(channelId: string): number {
      return Number(
        db.prepare(`SELECT COUNT(*) AS c FROM agent_memories WHERE channel_id = ? AND agent_id = ? AND deleted_at IS NULL`)
          .get(channelId, TEAM_AGENT_ID)?.c ?? 0,
      )
    },

    /**
     * 跨 Channel 经验检索(WP-A4;只读)。
     * 与 searchTeamSharedAcross 的差别:读 **experience 行**(不限 agent_id/__team__),
     * 但强制 scope_kind 白名单 + status ∈ {active, validated}(candidate/retired 不外泄),
     * channel 集合由调用方(manager)按同 owner 授权给出。
     * line/product 档必须给 scopeKey(产线/产品锚点),否则返回空集(不做无边界的"全产线"泄露)。
     */
    searchExperienceAcross(
      matchQuery: string,
      channelIds: string[],
      opts: { scopeKinds: MemoryScopeKind[], scopeKey?: string, limit?: number, ownerUserId?: string },
    ): Array<MemoryRow & { bm25: number }> {
      if (channelIds.length === 0 || opts.scopeKinds.length === 0) return []
      // owner 严格匹配（2026-11-28 审核轮）：频道列表由调用方按「同 owner」给出，但行的
      // owner 在频道所有权转移后会与频道当前 owner 不一致 —— 只靠频道列表，新 owner 能
      // 读到前任 owner 的 global/line 经验正文。缺 owner 一律空集（fail-closed）。
      if (!opts.ownerUserId) return []
      const where: string[] = [
        `agent_memories_fts MATCH ?`,
        `m.kind = 'experience'`,
        `m.status IN ('active', 'validated')`,
        `m.deleted_at IS NULL`,
        `m.owner_user_id = ?`,
        `m.scope_kind IN (${opts.scopeKinds.map(() => '?').join(', ')})`,
        `m.channel_id IN (${channelIds.map(() => '?').join(', ')})`,
      ]
      const args: Array<string | number> = [matchQuery, opts.ownerUserId, ...opts.scopeKinds, ...channelIds]
      // line/product 是带锚点的作用域:无锚点即无命中(global 不需要 key)
      const keyedScopes = opts.scopeKinds.filter(s => s === 'line' || s === 'product')
      if (keyedScopes.length > 0) {
        if (!opts.scopeKey) return []
        where.push(`(m.scope_kind NOT IN ('line', 'product') OR m.scope_key = ?)`)
        args.push(opts.scopeKey)
      }
      args.push(Math.min(Math.max(opts.limit ?? 5, 1), 20))
      return db.prepare(
        `SELECT ${COLS}, f.rank AS bm25
         FROM agent_memories_fts f
         JOIN agent_memories m ON m.rowid = f.memory_rowid
         WHERE ${where.join(' AND ')}
         ORDER BY f.rank LIMIT ?`,
      ).all(...args) as unknown as Array<MemoryRow & { bm25: number }>
    },

    /**
     * 会话的记忆写入策略(channel_sessions.memory_policy;缺省 session)。
     * 未找到会话/旧库 → 'session'(最保守),失败不抛出。
     */
    sessionMemoryPolicy(sessionId: string): 'session' | 'channel' | 'shared' {
      if (!sessionId) return 'session'
      try {
        const row = db.prepare(`SELECT memory_policy AS policy FROM channel_sessions WHERE id = ?`)
          .get(sessionId) as { policy?: string } | undefined
        const p = row?.policy
        return p === 'shared' || p === 'channel' ? p : 'session'
      }
      catch {
        return 'session'
      }
    },

    listRecent(agentId: string, limit: number, opts: { channelId?: string } = {}): MemoryRow[] {
      return (opts.channelId
        ? listRecentInChannelStmt.all(agentId, opts.channelId, limit)
        : listRecentStmt.all(agentId, limit)) as unknown as MemoryRow[]
    },

    resolveMemoryPolicy,

    /** 只需要读写档位的调用方也使用同一套 fail-closed 策略。 */
    memoryAccessMode(channelId: string, sessionId?: string | null): MemoryAccessMode {
      return resolveMemoryPolicy(channelId, sessionId).accessMode
    },

    /** 批次 J：核心块 / 文件索引 / 工作记忆（Fabric 注入面） */
    listMemoryBlocks(scopeIds: string[]): MemoryBlock[] {
      return listBlocks(db, scopeIds)
    },
    documentIndex(scopeIds: string[], limit = 20): Array<{ path: string, size: number, revision: number }> {
      return documentIndex(db, scopeIds, limit)
    },
    loadWorkingMemory(runtimeId: string, sessionId?: string | null, taskId?: string | null): WorkingMemoryRow[] {
      return loadWorkingMemory(db, runtimeId, sessionId, taskId)
    },
    writeWorkingMemory(input: Parameters<typeof upsertWorkingMemory>[1]): void {
      upsertWorkingMemory(db, input)
    },

    /** 批次 H：注入留痕（refs 只记 id/kind/source；正文不入日志） */
    logInjection(input: InjectionTraceInput): string | null {
      return recordMemoryInjection(db, input)
    },

    /** Curator 文档注入面（L0.5）：本频道 + 本产线/产品作用域，pin/新近优先 */
    listCuratedForInjection(
      channelId: string,
      opts: { lineId?: string | null, productId?: string | null, limit?: number } = {},
    ): MemoryRow[] {
      const where = [
        `m.channel_id = ?`,
        `m.kind = 'curated'`,
        `m.deleted_at IS NULL`,
        `m.status NOT IN ('retired')`,
      ]
      const args: Array<string | number> = [channelId]
      const scopes: string[] = [`(m.scope_kind = 'channel')`]
      if (opts.lineId) {
        scopes.push(`(m.scope_kind = 'line' AND m.scope_key = ?)`)
        args.push(opts.lineId)
      }
      if (opts.productId) {
        scopes.push(`(m.scope_kind = 'product' AND m.scope_key = ?)`)
        args.push(opts.productId)
      }
      where.push(`(${scopes.join(' OR ')})`)
      const limit = Math.min(Math.max(opts.limit ?? 2, 1), 5)
      return db.prepare(
        `SELECT ${COLS} FROM agent_memories m WHERE ${where.join(' AND ')}
          ORDER BY m.pinned DESC, m.updated_at DESC LIMIT ?`,
      ).all(...args, limit) as unknown as MemoryRow[]
    },

    listByAgent(agentId: string, limit: number): MemoryRow[] {
      return listRecentStmt.all(agentId, limit) as unknown as MemoryRow[]
    },

    /** 按 rowid 批量取主表行(向量 kNN 命中 → 主表;空数组返回 []) */
    listByRowids(rowids: number[]): Array<MemoryRow & { rowid: number }> {
      if (rowids.length === 0) return []
      const placeholders = rowids.map(() => '?').join(', ')
      return db.prepare(
        `SELECT m.rowid, ${COLS} FROM agent_memories m WHERE m.rowid IN (${placeholders}) AND m.deleted_at IS NULL`,
      ).all(...rowids.map(BigInt)) as unknown as Array<MemoryRow & { rowid: number }>
    },

    /** upsert 后取定位置(供向量写回 rowid;按 channel 作用域——team 哨兵行跨 channel 各自独立) */
    findByAgentDedup(channelId: string, agentId: string, dedupKey: string): { id: string, rowid: number } | null {
      return (findByDedupStmt.get(channelId, agentId, dedupKey) as { id: string, rowid: number } | undefined) ?? null
    },

    /** channel × agent 双键列表(team 行按 channel 隔离的正确口径;listByAgent 为全局 agent 域) */
    listByAgentChannel(channelId: string, agentId: string, limit: number): MemoryRow[] {
      return listByAgentChannelStmt.all(channelId, agentId, limit) as unknown as MemoryRow[]
    },

    /** listByAgent + rowid(维护专用:过期/淘汰删除需联动 vec 行) */
    listByAgentWithRowid(agentId: string, limit: number): Array<MemoryRow & { rowid: number }> {
      return listByAgentRowidStmt.all(agentId, limit) as unknown as Array<MemoryRow & { rowid: number }>
    },

    /**
     * 按 (agent, kind, 年月) 精确取行 —— 供空闲反思使用。
     * 替代原先「limit=1_000_000 拉全量再由 JS filter」的退化作法:
     * 过滤条件下推到 SQL(走 agent_id+kind 前缀),返回量与实际增量同阶,
     * 不再随记忆总量线性放大内存与 CPU。
     * month 形如 '2026-09'(与 createdAt 的 ISO 前 7 位一致)。
     */
    listByAgentKindMonth(agentId: string, kind: MemoryKind, month: string): MemoryRow[] {
      return db.prepare(
        `SELECT ${COLS} FROM agent_memories m
          WHERE m.agent_id = ? AND m.kind = ? AND m.deleted_at IS NULL
            AND m.created_at >= ? AND m.created_at < ?
          ORDER BY m.created_at ASC`,
      ).all(agentId, kind, `${month}-01`, `${nextMonth(month)}-01`) as unknown as MemoryRow[]
    },

    /** 当月某 kind 的计数(反思触发阈值判断用;不取行体,零拷贝) */
    countByAgentKindMonth(agentId: string, kind: MemoryKind, month: string): number {
      const row = db.prepare(
        `SELECT COUNT(*) AS c FROM agent_memories
          WHERE agent_id = ? AND kind = ? AND deleted_at IS NULL AND created_at >= ? AND created_at < ?`,
      ).get(agentId, kind, `${month}-01`, `${nextMonth(month)}-01`) as { c: number } | undefined
      return Number(row?.c ?? 0)
    },

    touch(id: string): void {
      touchStmt.run(new Date().toISOString(), id)
    },

    /** 删除(FTS 触发器自动清理;向量行由上层先 vecDelete);返回是否删除 */
    delete(id: string): boolean {
      return deleteStmt.run(id).changes > 0
    },

    /** 删除某 channel 全部记忆(channel 级联删除:成员私有行 + team 公共行;vec 残留由维护任务清理);返回删除数 */
    deleteByChannel(channelId: string): number {
      const rows = db.prepare(
        `SELECT rowid FROM agent_memories WHERE channel_id = ?`,
      ).all(channelId) as Array<{ rowid: number | bigint }>
      for (const r of rows) {
        try {
          // 与 vecDelete 同语义:按 mem_rowid 反查 vec 行后删(分区表 rowid 不可控)
          const old = vecFindRowStmt?.get(BigInt(r.rowid)) as { rowid: number | bigint } | undefined
          if (old) vecDeleteRowStmt?.run(BigInt(old.rowid))
        }
        catch { /* vec 未启用 */ }
      }
      return Number(db.prepare(`DELETE FROM agent_memories WHERE channel_id = ?`).run(channelId).changes)
    },

    /** 有记忆的 agent 清单(维护任务迭代;排除 team) */
    listMemoryAgentIds(): string[] {
      return (agentIdsStmt.all(TEAM_AGENT_ID) as Array<{ agent_id: string }>).map(r => r.agent_id)
    },

    /** 有记忆的 channel 清单(team 域行按 channel 迭代维护用) */
    listChannelIds(): string[] {
      return (channelIdsStmt.all() as Array<{ channelId: string }>).map(r => r.channelId)
    },

    /** 按 id 取单行(brief 置顶注入等直取场景;不存在返回 null) */
    getById(id: string): MemoryRow | null {
      return (getByIdStmt.get(id) as unknown as MemoryRow | undefined) ?? null
    },

    /**
     * 经验行的部署状态(自动注入只认 validated + canary/active)。
     *  - 有版本指针:以版本 deployment 为准;
     *  - **无版本指针:fail-closed 'none'**（2026-11-26）。
     *    旧实现回落 'active'，而启动回填 `migrateExperienceVersionStore` 会给所有无头行补
     *    `legacy-unverified/none` —— 于是"新建到重启前"与"重启后"的注入状态会翻转。
     *    统一为 none 后注入命运由显式部署决定（晋升 → 部署两步），不再随重启变化。
     */
    experienceDeployment(id: string): 'none' | 'shadow' | 'canary' | 'active' | 'withdrawn' {
      const row = deploymentOfStmt.get(id) as { deployment?: string } | undefined
      if (!row) return 'none'
      const value = row.deployment ?? 'none'
      return value === 'shadow' || value === 'canary' || value === 'active' || value === 'withdrawn'
        ? value
        : 'none'
    },

    // ===== vec:延迟建表(vecInit)/ 刷新写入(vecSet)/ 删除(vecDelete)/ 分区 kNN(vecSearch)=====

    /**
     * 首次调用按 dims 建表;同 dims 幂等 true;不同 dims 拒绝 false(禁用向量,绝不重建)。
     *
     * 自愈(2026-11-28 实机验收补正):回填/换模型由**另一个 repo 实例**执行 vecReset
     * (backfill 自己 createMemoryRepo),宿主实例(manager 常驻)缓存的 vecDims 会与真实表
     * 脱节:此后 vecInit(新维度) 一律 false → vectorizeMemory 静默跳过,新记忆永远没有向量
     * 直到进程重启。现在先用一条试写探测真实表:能按目标维度写入说明表已被外部重建,
     * 再走建表路径重新 prepare 并放行;装不下才 false(不在此处静默重建/不丢旧向量)。
     */
    vecInit(dims: number): boolean {
      if (vecDims === dims) return true
      if (vecDims !== null) {
        // 只探测、不改语句:失败时既有(旧维度)语句仍然可用,旧向量检索不因此失效
        try {
          const probe = db.prepare(`INSERT INTO agent_memories_vec(embedding, agent_id, mem_rowid) VALUES (?, ?, ?)`)
          probe.run(new Float32Array(dims), '__probe__', BigInt(-1))
          db.prepare(`DELETE FROM agent_memories_vec WHERE mem_rowid = ?`).run(BigInt(-1))
        }
        catch { return false }
        if (!vecEnsureTable(dims)) return false
        vecDims = dims
        return true
      }
      if (!vecEnsureTable(dims)) return false
      vecDims = dims
      return true
    },

    /**
     * 换模型重建向量层(2026-11-28):维度不符时丢弃旧表按新维度重建。
     * 语义边界:向量是派生索引(事实源是 agent_memories 正文),切换 embedding 模型
     * 后旧向量与新空间不可比 —— 只能全量重算,不能混用。调用方负责随后回填。
     */
    vecReset(dims: number): boolean {
      if (vecDims === dims) return true
      try {
        db.exec('DROP TABLE IF EXISTS agent_memories_vec')
      }
      catch { /* 表不存在/被占用:下面 vecEnsureTable 会再试一次 */ }
      vecFindRowStmt = vecDeleteRowStmt = vecInsertStmt = vecSearchStmt = null
      vecDims = null
      if (!vecEnsureTable(dims)) return false
      vecDims = dims
      return true
    },

    /** 当前向量维度(未建表 → null) */
    get vecDims(): number | null {
      return vecDims
    },

    /** 向量层是否可用(建表成功即 true) */
    get vecReady(): boolean {
      return vecDims !== null
    },

    /** 写/覆盖某记忆行的向量(按 mem_rowid 刷新:删旧插新;失败静默不阻塞主流程) */
    vecSet(memRowid: number, agentId: string, vec: Float32Array): void {
      if (vecFindRowStmt === null || vecDeleteRowStmt === null || vecInsertStmt === null) return
      try {
        const old = vecFindRowStmt.get(BigInt(memRowid)) as { rowid: number | bigint } | undefined
        if (old) vecDeleteRowStmt.run(BigInt(old.rowid))
        vecInsertStmt.run(vec, agentId, BigInt(memRowid))
      }
      catch { /* 向量写失败不阻塞主流程 */ }
    },

    /** 删除某记忆行的向量(删除记忆联动;不存在/失败均静默) */
    vecDelete(memRowid: number): void {
      if (vecFindRowStmt === null || vecDeleteRowStmt === null) return
      try {
        const old = vecFindRowStmt.get(BigInt(memRowid)) as { rowid: number | bigint } | undefined
        if (old) vecDeleteRowStmt.run(BigInt(old.rowid))
      }
      catch { /* 同上 */ }
    },

    /** agent 域内 kNN(分区键隔离;禁用时返回空) */
    vecSearch(agentId: string, vec: Float32Array, k: number): Array<{ memRowid: number, distance: number }> {
      if (vecSearchStmt === null) return []
      try {
        const rows = vecSearchStmt.all(agentId, vec, BigInt(k)) as Array<{ mem_rowid: number | bigint, distance: number }>
        return rows.map(r => ({ memRowid: Number(r.mem_rowid), distance: r.distance }))
      }
      catch { return [] }
    },

    /** 清孤儿 vec 行(mem_rowid 已不在主表;维护任务统一收口;vec 未启用/失败 → 0) */
    vecCleanOrphans(): number {
      if (vecDims === null) return 0
      try {
        return Number(db.prepare(
          `DELETE FROM agent_memories_vec WHERE mem_rowid NOT IN (SELECT rowid FROM agent_memories)`,
        ).run().changes)
      }
      catch { return 0 }
    },
  }
}
