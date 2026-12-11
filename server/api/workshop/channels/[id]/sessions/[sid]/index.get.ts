/**
 * GET /api/workshop/channels/:id/sessions/:sid —— 单会话详情（memberMap 已解析）。
 * 只读面：可见性同会话清单；sid 不存在或不属于该频道 → 404 NOT_FOUND。
 */
import { getRouterParam } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { defineApiHandler } from '@/server/utils/response'
import { getWorkshopManager } from '@/server/plugins/workshop'

/** memberMapJson → { baseId: cloneId }（容错：坏 JSON 视为空映射） */
function parseMemberMap(raw: string | undefined): Record<string, string> {
  try {
    return JSON.parse(raw ?? '{}')
  }
  catch {
    return {}
  }
}

export default defineApiHandler(async (event) => {
  const user = resolveUser(event)
  const channelId = getRouterParam(event, 'id')!
  const sessionId = getRouterParam(event, 'sid')!
  const manager = getWorkshopManager()
  const access = manager.requireSessionRead(channelId, sessionId, user)
  const s = access.session
  return {
    id: s.id,
    channelId: s.channelId,
    title: s.title,
    status: s.status,
    memberMap: parseMemberMap(s.memberMapJson),
    visibility: s.visibility ?? 'private',
    myRole: access.role,
    isMember: access.isMember,
    invited: access.invited,
    canRead: access.canRead,
    canPost: access.canPost,
    canManage: access.canManage,
    canJoin: access.canJoin,
    createdBy: s.createdBy,
    createdAt: s.createdAt,
    archivedAt: s.archivedAt,
    closedAt: s.closedAt,
    projectId: s.projectId,
    projectWorkItemId: s.projectWorkItemId,
    workDirectoryMode: access.isMember ? s.workDirectoryMode : undefined,
    workProjectId: s.workProjectId ?? null,
    workProjectName: manager.sessionWorkProjectNameOf(s.workProjectId),
    createdByKind: s.createdByKind,
    instanceKind: s.instanceKind,
    summary: s.summary,
    lastActiveAt: s.lastActiveAt,
    generation: s.generation,
    channelMode: s.channelMode,
    productId: s.productId,
    lineId: s.lineId,
    bindingSnapshotHash: s.bindingSnapshotHash,
    bindingSnapshotRevision: s.bindingSnapshotRevision,
    brief: manager.getSessionBrief(sessionId),
  }
})
