/**
 * GET /api/workshop/channels/:id/sessions —— 当前用户可见的会话清单。
 *
 * 2026-12-02 会话共享：频道成员可见「自己的会话」+「公开会话」；私有会话只有
 * 创建者/active 成员/频道 owner/admin 可见。每行附带访问能力（canRead/canPost/
 * canManage/canJoin）、可见性、人类成员数与 Agent clone 数，前端据此渲染
 * 「我的会话 / 公开会话 / 加入会话 / 邀请」而不再猜权限。
 */
import { getRouterParam, getQuery } from 'h3'
import { z } from 'zod'
import { resolveUser } from '@/server/api/workshop/caller'
import { defineApiHandler } from '@/server/utils/response'
import { zValidator } from '@/server/utils/validate'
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

const querySchema = z.object({
  /** paged=1：返回 {items,total,active,closed,nextCursor,hasMore}；旧客户端不传仍返回数组 */
  paged: z.enum(['0', '1']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  status: z.enum(['active', 'closed', 'all']).default('all'),
  cursor: z.string().min(1).optional(),
})

export default defineApiHandler(async (event) => {
  const user = resolveUser(event)
  const channelId = getRouterParam(event, 'id')!
  const manager = getWorkshopManager()
  const q = await zValidator(querySchema)(getQuery(event))

  const toDto = (access: ReturnType<typeof manager.listVisibleChannelSessions>[number]) => {
    const s = access.session
    const summary = manager.sessionSummaryOf(channelId, access)
    const brief = manager.getSessionBrief(s.id)
    return {
      id: s.id,
      title: s.title,
      status: s.status,
      memberMap: parseMemberMap(s.memberMapJson),
      createdAt: s.createdAt,
      closedAt: s.closedAt,
      archivedAt: s.archivedAt,
      workDirectoryMode: access.isMember ? s.workDirectoryMode : undefined,
      workProjectId: s.workProjectId ?? null,
      workProjectName: manager.sessionWorkProjectNameOf(s.workProjectId),
      channelMode: s.channelMode,
      productId: s.productId,
      lineId: s.lineId,
      bindingSnapshotHash: s.bindingSnapshotHash,
      bindingSnapshotRevision: s.bindingSnapshotRevision,
      projectId: s.projectId,
      projectWorkItemId: s.projectWorkItemId,
      createdByKind: s.createdByKind,
      instanceKind: s.instanceKind,
      summary: s.summary,
      lastActiveAt: s.lastActiveAt,
      kind: brief?.kind ?? (s.instanceKind === 'task' ? 'task' : s.instanceKind === 'project' ? 'project' : 'manual'),
      // ===== 会话共享（2026-12-02）=====
      visibility: s.visibility ?? 'private',
      ownerUserId: summary.ownerUserId,
      ownerName: summary.ownerName,
      humanMemberCount: summary.humanMemberCount,
      agentCount: summary.agentCount,
      myRole: access.role,
      isMember: access.isMember,
      invited: access.invited,
      canRead: access.canRead,
      canPost: access.canPost,
      canManage: access.canManage,
      canJoin: access.canJoin,
      brief: brief
        ? {
            currentTask: brief.currentTask,
            nextStep: brief.nextStep,
            openQuestions: brief.openQuestions,
            deliverables: brief.deliverables,
          }
        : null,
    }
  }

  if (q.paged !== '1') {
    return manager.listVisibleChannelSessions(channelId, user).map(toDto)
  }

  let before: { createdAt: string, id: string } | null = null
  if (q.cursor) {
    const [createdAt, id] = q.cursor.split('|')
    if (createdAt && id) before = { createdAt, id }
  }
  const page = manager.listVisibleChannelSessionsPaged(channelId, user, {
    limit: q.limit,
    status: q.status,
    before,
  })
  const items = page.items.map(toDto)
  const last = items[items.length - 1]
  return {
    items,
    total: page.total,
    active: page.active,
    closed: page.closed,
    hasMore: page.hasMore,
    nextCursor: page.hasMore && last ? `${last.createdAt}|${last.id}` : null,
  }
})
