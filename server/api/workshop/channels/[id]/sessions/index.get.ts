/**
 * GET /api/workshop/channels/:id/sessions —— 当前用户可见的会话清单。
 *
 * 2026-12-02 会话共享：频道成员可见「自己的会话」+「公开会话」；私有会话只有
 * 创建者/active 成员/频道 owner/admin 可见。每行附带访问能力（canRead/canPost/
 * canManage/canJoin）、可见性、人类成员数与 Agent clone 数，前端据此渲染
 * 「我的会话 / 公开会话 / 加入会话 / 邀请」而不再猜权限。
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
  const manager = getWorkshopManager()
  const rows = manager.listVisibleChannelSessions(channelId, user)
  return rows.map((access) => {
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
  })
})
