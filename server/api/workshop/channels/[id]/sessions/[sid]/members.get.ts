/**
 * GET /api/workshop/channels/:id/sessions/:sid/members —— 会话成员（人工 + clone）。
 * 读权限与会话消息一致：成员/创建者/owner-admin 或公开会话的频道成员。
 */
import { getRouterParam } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { defineApiHandler } from '@/server/utils/response'
import { getWorkshopManager } from '@/server/plugins/workshop'

export default defineApiHandler(async (event) => {
  const user = resolveUser(event)
  const channelId = getRouterParam(event, 'id')!
  const sessionId = getRouterParam(event, 'sid')!
  const manager = getWorkshopManager()
  const data = manager.listSessionMembers(channelId, sessionId, user)
  const access = data.access
  return {
    sessionId,
    visibility: access.session.visibility ?? 'private',
    role: access.role,
    isMember: access.isMember,
    canRead: access.canRead,
    canPost: access.canPost,
    canManage: access.canManage,
    canJoin: access.canJoin,
    invited: access.invited,
    humans: data.humans,
    agents: data.agents,
  }
})
