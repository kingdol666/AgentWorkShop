/**
 * 会话 → 资料空间作用域（服务端唯一来源，模型参数永不参与）。
 *
 * 规则（R34）：
 *  - 会话必须属于该频道；会话未绑定工作区 → unbound（资料空间不可用，不猜）。
 *  - 空间归属 = 工作区 owner 的命名空间：本工作区私有/工作区可见空间 +
 *    同一 owner 在其他工作区的私有空间（跨工作区可用）；别的工作区"工作区可见"空间不进入。
 *  - 生效集默认全开（自动集），会话覆盖只记 exclude（取消勾选）与 include（预留）；
 *    新建空间自动进入生效集，不需要回填。
 *  - 共享会话（≥2 活跃人类成员）：私有空间自动不生效（防泄漏），成员离开后自动回归。
 */
import type { DatabaseSync } from 'node:sqlite'
import { AppError } from '../../../utils/errors'
import type { OverrideState, SpaceRow, SpacesRepo } from './repo'

export interface SpaceScopeContext {
  sessionId: string
  channelId: string
  workspaceId: string | null
  ownerUserId: string | null
}

export interface ResolvedSpaceScope {
  sessionId: string
  channelId: string
  workspaceId: string
  ownerUserId: string
  /** 全部可选空间（已排除其他工作区的 workspace-visible） */
  eligible: SpaceRow[]
  /** 本会话实际生效空间（已应用 exclude 与共享会话私有裁剪） */
  effective: SpaceRow[]
  overrides: Map<string, OverrideState>
  /** ≥2 个活跃人类成员 */
  shared: boolean
  /** 因共享会话被自动裁掉的私有空间数 */
  droppedPrivate: number
}

export type SpaceScopeResolution
  = | { kind: 'ok', scope: ResolvedSpaceScope }
    | { kind: 'unbound', sessionId: string, channelId: string }
    | { kind: 'none', reason: 'session_not_found' | 'channel_mismatch' }

export function spaceScopeContext(db: DatabaseSync, channelId: string, sessionId: string): SpaceScopeContext | null {
  const row = db.prepare(
    `SELECT cs.channel_id AS channelId, cs.workspace_id AS workspaceId, w.owner_user_id AS ownerUserId
     FROM channel_sessions cs LEFT JOIN workspaces w ON w.id = cs.workspace_id
     WHERE cs.id = ?`,
  ).get(sessionId) as { channelId: string, workspaceId: string | null, ownerUserId: string | null } | undefined
  if (!row) return null
  return { sessionId, channelId: row.channelId, workspaceId: row.workspaceId ?? null, ownerUserId: row.ownerUserId ?? null }
}

function activeHumanCount(db: DatabaseSync, sessionId: string): number {
  try {
    const row = db.prepare(
      `SELECT COUNT(*) AS n FROM session_members WHERE session_id = ? AND status = 'active'`,
    ).get(sessionId) as { n: number } | undefined
    return Number(row?.n ?? 0)
  }
  catch {
    return 0
  }
}

export function resolveSpaceScope(
  db: DatabaseSync,
  repo: SpacesRepo,
  channelId: string,
  sessionId: string,
): SpaceScopeResolution {
  const context = spaceScopeContext(db, channelId, sessionId)
  if (!context) return { kind: 'none', reason: 'session_not_found' }
  if (context.channelId !== channelId) return { kind: 'none', reason: 'channel_mismatch' }
  if (!context.workspaceId || !context.ownerUserId) return { kind: 'unbound', sessionId, channelId }

  const all = repo.listSpaces(context.ownerUserId)
  const eligible = all.filter(space =>
    space.visibility === 'private' || space.workspaceId === context.workspaceId,
  )
  const overrides = new Map(repo.listOverrides(sessionId).map(row => [row.spaceId, row.state]))
  const shared = activeHumanCount(db, sessionId) > 1
  let droppedPrivate = 0
  const effective = eligible.filter((space) => {
    if (shared && space.visibility === 'private') {
      droppedPrivate++
      return false
    }
    const state = overrides.get(space.id)
    if (state === 'exclude') return false
    if (state === 'include') return true
    return true // 默认全开
  })
  return {
    kind: 'ok',
    scope: {
      sessionId,
      channelId,
      workspaceId: context.workspaceId,
      ownerUserId: context.ownerUserId,
      eligible,
      effective,
      overrides,
      shared,
      droppedPrivate,
    },
  }
}

/** 会话选择器保存：期望的"生效空间 id 集合"→ 覆盖项（默认全开，只落 exclude）。 */
export function overridesForDesiredSet(scope: ResolvedSpaceScope, desiredSpaceIds: string[]): Array<{ spaceId: string, state: OverrideState }> {
  const desired = new Set(desiredSpaceIds)
  const eligibleIds = new Set(scope.eligible.map(space => space.id))
  for (const id of desired) {
    if (!eligibleIds.has(id)) throw new AppError(400, 'SPACE_NOT_ELIGIBLE', '资料空间不属于本工作区会话的可用范围')
  }
  return scope.eligible
    .filter(space => !desired.has(space.id))
    .map(space => ({ spaceId: space.id, state: 'exclude' as const }))
}
