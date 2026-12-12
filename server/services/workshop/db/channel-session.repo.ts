/**
 * ChannelSessionRepo —— Channel 会话持久化（channel_sessions 表）。
 *
 * P2 多会话（plan 2026-11-06-channel-multi-session-runtime-plan.md S1）：
 *   一个 session = 从频道基础成员克隆出的独立 agent 实例组（member_map_json:
 *   baseMemberId → cloneInstanceId），拥有独立 AgentRuntime/mailbox/omp 进程与
 *   session 域记忆。同 member 的会话间并行、会话内串行（既有 execLock 语义按
 *   runtime 成立，runtime=每 clone 一个）。
 *
 * 2026-11-07 项目任务实例（plan 2026-11-07-project-task-session-plan.md）：
 *   instance_kind='task' 的会话行代表「项目任务专属 Channel 的实例上下文」——
 *   member_map_json 记录 templateMemberId → taskChannelMemberId（真实映射，非恒等），
 *   project_id / project_work_item_id 提供任务溯源，供项目观测与前端展示使用。
 */
import { randomUUID } from 'node:crypto'
import type { DatabaseSync, SQLInputValue } from 'node:sqlite'
import type { ChannelMode } from './database/rows'

export type SessionWorkDirectoryMode = 'legacy' | 'managed'

export interface ChannelSessionRow {
  id: string
  channelId: string
  title: string
  /** active=可寻址;closing=关闭级联进行中/中断待对账;closed=终态 */
  status: 'active' | 'closing' | 'closed'
  memoryPolicy: string
  memberMapJson: string
  createdBy: string | null
  createdAt: string
  closedAt: string | null
  /** 项目任务实例溯源（instance_kind='task' 时有值） */
  projectId: string | null
  projectWorkItemId: string | null
  createdByKind: 'user' | 'project'
  instanceKind: 'manual' | 'task' | 'project' | 'auto'
  /** Session Context：确定性摘要 / brief 缓存 / 最近活动 / 纪元 */
  summary: string
  briefJson: string
  lastActiveAt: string | null
  generation: number
  channelMode: ChannelMode
  productId: string | null
  lineId: string | null
  bindingSnapshotJson: string
  bindingSnapshotHash: string
  bindingSnapshotRevision: number
  /** AgentPrefab 绑定快照（Session 创建时固定 revision/slot/hash） */
  prefabSnapshotJson: string
  prefabSnapshotHash: string
  /** 归档时间（非空 = 从会话清单隐藏，仅在设置页归档对话中可见） */
  archivedAt: string | null
  /** 会话共享可见性（2026-12-02）：private=仅成员/创建者/owner-admin；channel=频道公开 */
  visibility: 'private' | 'channel'
  workDirectoryMode: SessionWorkDirectoryMode
  /** 用户选择的工作目录（session_work_projects.id）；非空时该根优先于 managed/legacy */
  workProjectId?: string | null
  /** R33 工作区绑定（单向；NULL = 未绑定，legacy 口径）。绑定由服务端校验后写入，永不来自工具参数。 */
  workspaceId?: string | null
}

// A bound session is visible only when its creator still owns the registered project.
const WORK_PROJECT_VISIBILITY = `AND (work_project_id IS NULL OR (created_by = ? AND EXISTS (
  SELECT 1 FROM session_work_projects wp
  WHERE wp.id = channel_sessions.work_project_id AND wp.owner_id = channel_sessions.created_by
)))`

const SESSION_COLS = 'id, channel_id AS channelId, title, status, memory_policy AS memoryPolicy, member_map_json AS memberMapJson, created_by AS createdBy, created_at AS createdAt, closed_at AS closedAt, project_id AS projectId, project_work_item_id AS projectWorkItemId, created_by_kind AS createdByKind, instance_kind AS instanceKind, summary, brief_json AS briefJson, last_active_at AS lastActiveAt, generation, channel_mode AS channelMode, product_id AS productId, line_id AS lineId, binding_snapshot_json AS bindingSnapshotJson, binding_snapshot_hash AS bindingSnapshotHash, binding_snapshot_revision AS bindingSnapshotRevision, prefab_snapshot_json AS prefabSnapshotJson, prefab_snapshot_hash AS prefabSnapshotHash, archived_at AS archivedAt, visibility, work_directory_mode AS workDirectoryMode, work_project_id AS workProjectId, workspace_id AS workspaceId'

export function createChannelSessionRepo(db: DatabaseSync) {
  const insertStmt = db.prepare(
    `INSERT INTO channel_sessions (id, channel_id, title, status, memory_policy, member_map_json, created_by, created_at, project_id, project_work_item_id, created_by_kind, instance_kind, summary, brief_json, last_active_at, generation, channel_mode, product_id, line_id, binding_snapshot_json, binding_snapshot_hash, binding_snapshot_revision, prefab_snapshot_json, prefab_snapshot_hash, visibility, work_directory_mode, work_project_id, workspace_id)
     VALUES (?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, '', '{}', ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
  const byIdStmt = db.prepare(`SELECT ${SESSION_COLS} FROM channel_sessions WHERE id = ?`)
  // 归档会话从常规清单隐藏(历史仍可读:findById / listArchivedByChannel)。
  const byChannelStmt = db.prepare(`SELECT ${SESSION_COLS} FROM channel_sessions WHERE channel_id = ? AND archived_at IS NULL ORDER BY created_at DESC`)
  const archivedByChannelStmt = db.prepare(`SELECT ${SESSION_COLS} FROM channel_sessions WHERE channel_id = ? AND archived_at IS NOT NULL ORDER BY archived_at DESC`)
  const byWorkItemStmt = db.prepare(`SELECT ${SESSION_COLS} FROM channel_sessions WHERE project_work_item_id = ? ORDER BY created_at DESC`)
  const byProjectStmt = db.prepare(`SELECT ${SESSION_COLS} FROM channel_sessions WHERE project_id = ? ORDER BY created_at DESC`)
  const closeStmt = db.prepare(`UPDATE channel_sessions SET status = 'closed', closed_at = ? WHERE id = ? AND status IN ('active', 'closing')`)
  const reopenStmt = db.prepare(`UPDATE channel_sessions SET status = 'active', closed_at = NULL WHERE id = ? AND status = 'closed'`)
  const beginClosingStmt = db.prepare(`UPDATE channel_sessions SET status = 'closing' WHERE id = ? AND status IN ('active', 'closing')`)
  const byStatusStmt = db.prepare(`SELECT ${SESSION_COLS} FROM channel_sessions WHERE status = ? ORDER BY created_at ASC`)
  const renameStmt = db.prepare(`UPDATE channel_sessions SET title = ? WHERE id = ?`)
  const setMemberMapStmt = db.prepare(`UPDATE channel_sessions SET member_map_json = ? WHERE id = ?`)
  const setVisibilityStmt = db.prepare(`UPDATE channel_sessions SET visibility = ? WHERE id = ? AND (work_project_id IS NULL OR ? = 'private')`)
  const setArchivedStmt = db.prepare(`UPDATE channel_sessions SET archived_at = ? WHERE id = ?`)
  const removeStmt = db.prepare(`DELETE FROM channel_sessions WHERE id = ?`)

  return {
    create(input: {
      /** 可选：调用方预生成 id（session-clone 需在 clone 落库前知道 sessionId） */
      id?: string
      channelId: string
      title?: string
      memoryPolicy?: string
      memberMap: Record<string, string>
      createdBy?: string
      projectId?: string | null
      projectWorkItemId?: string | null
      createdByKind?: 'user' | 'project'
      instanceKind?: 'manual' | 'task' | 'project' | 'auto'
      channelMode?: ChannelMode
      productId?: string | null
      lineId?: string | null
      bindingSnapshotJson?: string
      bindingSnapshotHash?: string
      bindingSnapshotRevision?: number
      prefabSnapshotJson?: string
      prefabSnapshotHash?: string
      visibility?: 'private' | 'channel'
      workDirectoryMode?: SessionWorkDirectoryMode
      /** 绑定用户选择的工作目录（与 managed/legacy 互斥；非空时不再派发受管目录） */
      workProjectId?: string | null
      /** R33 工作区绑定（调用方必须先完成服务端校验：workspace 存在/owner 匹配/频道已挂载） */
      workspaceId?: string | null
    }): ChannelSessionRow {
      const id = input.id ?? `cs-${randomUUID().slice(0, 8)}`
      const now = new Date().toISOString()
      insertStmt.run(
        id,
        input.channelId,
        input.title ?? '',
        input.memoryPolicy ?? 'session',
        JSON.stringify(input.memberMap ?? {}),
        input.createdBy ?? null,
        now,
        input.projectId ?? null,
        input.projectWorkItemId ?? null,
        input.createdByKind ?? 'user',
        input.instanceKind ?? 'manual',
        now,
        input.channelMode ?? ((db.prepare('SELECT channel_mode AS mode FROM channels WHERE id = ?').get(input.channelId) as { mode: ChannelMode } | undefined)?.mode ?? 'generic'),
        input.productId ?? null,
        input.lineId ?? null,
        input.bindingSnapshotJson ?? '',
        input.bindingSnapshotHash ?? '',
        input.bindingSnapshotRevision ?? 0,
        input.prefabSnapshotJson ?? '',
        input.prefabSnapshotHash ?? '',
        input.workProjectId != null ? 'private' : (input.visibility ?? 'private'),
        input.workDirectoryMode ?? 'legacy',
        input.workProjectId ?? null,
        input.workspaceId ?? null,
      )
      return this.findById(id)!
    },

    findById(id: string): ChannelSessionRow | undefined {
      return byIdStmt.get(id) as unknown as ChannelSessionRow | undefined
    },

    listByChannel(channelId: string): ChannelSessionRow[] {
      return byChannelStmt.all(channelId) as unknown as ChannelSessionRow[]
    },

    /**
     * 频道内可见会话分页（created_at DESC, id DESC 游标）。
     * - seeAll=true：admin/频道 owner，不做 session 成员过滤；
     * - 普通成员：visibility=channel 或本人创建或 session_members active。
     * status=active 视为 active+closing（closing 仍在收口，不应从列表消失）。
     */
    listVisiblePaged(channelId: string, input: {
      userId: string
      seeAll: boolean
      limit: number
      status?: 'active' | 'closed' | 'all'
      before?: { createdAt: string, id: string } | null
    }): ChannelSessionRow[] {
      const params: SQLInputValue[] = [channelId, input.userId]
      let sql = `SELECT ${SESSION_COLS} FROM channel_sessions WHERE channel_id = ? AND archived_at IS NULL ${WORK_PROJECT_VISIBILITY}`
      if (input.status === 'active') sql += ` AND status IN ('active','closing')`
      else if (input.status === 'closed') sql += ` AND status = 'closed'`
      if (!input.seeAll) {
        sql += ` AND (visibility = 'channel' OR created_by = ? OR EXISTS (
          SELECT 1 FROM session_members sm
          WHERE sm.session_id = channel_sessions.id AND sm.user_id = ? AND sm.status = 'active'
        ))`
        params.push(input.userId, input.userId)
      }
      if (input.before) {
        sql += ` AND (created_at < ? OR (created_at = ? AND id < ?))`
        params.push(input.before.createdAt, input.before.createdAt, input.before.id)
      }
      sql += ' ORDER BY created_at DESC, id DESC LIMIT ?'
      params.push(Math.max(1, Math.min(200, input.limit)))
      return db.prepare(sql).all(...params) as unknown as ChannelSessionRow[]
    },

    /** 与 listVisiblePaged 同谓词的计数（total/active/closed 一次查回）。 */
    countVisible(channelId: string, input: { userId: string, seeAll: boolean }): { total: number, active: number, closed: number } {
      const params: SQLInputValue[] = [channelId, input.userId]
      let sql = `SELECT COUNT(*) AS total,
        SUM(CASE WHEN status IN ('active','closing') THEN 1 ELSE 0 END) AS active,
        SUM(CASE WHEN status = 'closed' THEN 1 ELSE 0 END) AS closed
        FROM channel_sessions WHERE channel_id = ? AND archived_at IS NULL ${WORK_PROJECT_VISIBILITY}`
      if (!input.seeAll) {
        sql += ` AND (visibility = 'channel' OR created_by = ? OR EXISTS (
          SELECT 1 FROM session_members sm
          WHERE sm.session_id = channel_sessions.id AND sm.user_id = ? AND sm.status = 'active'
        ))`
        params.push(input.userId, input.userId)
      }
      const row = db.prepare(sql).get(...params) as { total: number | null, active: number | null, closed: number | null } | undefined
      return { total: Number(row?.total ?? 0), active: Number(row?.active ?? 0), closed: Number(row?.closed ?? 0) }
    },

    /** 已归档会话（仅归档对话管理面使用；常规清单不含）。 */
    listArchivedByChannel(channelId: string): ChannelSessionRow[] {
      return archivedByChannelStmt.all(channelId) as unknown as ChannelSessionRow[]
    },

    /** 改名（仅改展示标题；返回是否命中会话行）。 */
    rename(id: string, title: string): boolean {
      return Number(renameStmt.run(title, id).changes ?? 0) > 0
    },

    /**
     * 运行期成员映射（baseMemberId → cloneId）。只允许会话生命周期内增删 clone；
     * 调用方负责 clone 行/运行时/绑定的原子性与补偿。
     */
    setMemberMap(id: string, memberMap: Record<string, string>): boolean {
      return Number(setMemberMapStmt.run(JSON.stringify(memberMap), id).changes ?? 0) > 0
    },

    /** 会话可见性（private|channel）；返回是否命中会话行。 */
    setVisibility(id: string, visibility: 'private' | 'channel'): boolean {
      return Number(setVisibilityStmt.run(visibility, id, visibility).changes ?? 0) > 0
    },

    /**
     * R33 工作区单向绑定（CAS：仅 NULL → 值）。返回是否本次写入生效；
     * 已绑定的会话调用恒为 false —— 绑定不可改绑/解绑（改绑语义由调用方拒绝）。
     */
    bindWorkspaceOnce(id: string, workspaceId: string): boolean {
      return Number(db.prepare('UPDATE channel_sessions SET workspace_id = ? WHERE id = ? AND workspace_id IS NULL')
        .run(workspaceId, id).changes ?? 0) > 0
    },

    /** 归档（at=ISO 时间）或恢复（at=null）；返回是否命中会话行。 */
    setArchived(id: string, at: string | null): boolean {
      return Number(setArchivedStmt.run(at, id).changes ?? 0) > 0
    },

    /** 永久删除会话行（调用方必须先完成持久层级联清理）。 */
    remove(id: string): boolean {
      return Number(removeStmt.run(id).changes ?? 0) > 0
    },

    /** 某工作项名下的会话（任务实例；重试复用 active 行） */
    listByWorkItem(projectWorkItemId: string): ChannelSessionRow[] {
      return byWorkItemStmt.all(projectWorkItemId) as unknown as ChannelSessionRow[]
    },

    listByProject(projectId: string): ChannelSessionRow[] {
      return byProjectStmt.all(projectId) as unknown as ChannelSessionRow[]
    },

    /** 按状态枚举（启动对账取 'closing'；active/closed 也可用于运维查询） */
    listByStatus(status: ChannelSessionRow['status']): ChannelSessionRow[] {
      return byStatusStmt.all(status) as unknown as ChannelSessionRow[]
    },

    listActive(channelId: string): ChannelSessionRow[] {
      return this.listByChannel(channelId).filter(s => s.status === 'active')
    },

    /** 刷新 brief/summary（Session Context 幂等写）。 */
    updateBrief(id: string, input: { summary?: string, briefJson?: string, lastActiveAt?: string | null }): boolean {
      const current = this.findById(id)
      if (!current) return false
      const result = db.prepare('UPDATE channel_sessions SET summary = ?, brief_json = ?, last_active_at = ? WHERE id = ?')
        .run(
          input.summary ?? current.summary,
          input.briefJson ?? current.briefJson,
          input.lastActiveAt !== undefined ? input.lastActiveAt : current.lastActiveAt,
          id,
        )
      return Number(result.changes ?? 0) > 0
    },

    /** 触碰活跃时间（消息/任务事件）。 */
    touch(id: string, at = new Date().toISOString()): void {
      db.prepare('UPDATE channel_sessions SET last_active_at = ? WHERE id = ?').run(at, id)
    },

    /** 会话纪元 +1（关闭重开/恢复；旧代次事件由上层栅栏丢弃）。 */
    bumpGeneration(id: string): number {
      db.prepare('UPDATE channel_sessions SET generation = generation + 1 WHERE id = ?').run(id)
      return this.findById(id)?.generation ?? 0
    },

    /**
     * 持久化关闭意图（active|closing → closing）。级联完成前进程退出时，
     * 会话行保持 closing，重启对账据此补齐关闭，而不是留下"active 但不可用"。
     * 幂等：已 closing 也返回 true（重试可重新跑级联）。
     */
    beginClosing(id: string): boolean {
      const result = beginClosingStmt.run(id)
      return Number(result.changes ?? 0) > 0
    },

    /** 关闭会话（幂等：已 closed 返回 false）。 */
    close(id: string): boolean {
      const result = closeStmt.run(new Date().toISOString(), id)
      return Number(result.changes ?? 0) > 0
    },
    /** 恢复已关闭会话为 active（仅归档恢复流程调用；clone 由调用方重新启用）。 */
    reopen(id: string): boolean {
      const result = reopenStmt.run(id)
      return Number(result.changes ?? 0) > 0
    },
  }
}

export type ChannelSessionRepo = ReturnType<typeof createChannelSessionRepo>
