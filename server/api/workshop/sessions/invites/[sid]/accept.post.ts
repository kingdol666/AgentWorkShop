/**
 * POST /api/workshop/sessions/invites/:sid/accept —— 接受会话邀请。
 * 接受后成为 active 成员，写入一条会话系统行并返回会话摘要。
 */
import { getRouterParam } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { defineApiHandler } from '@/server/utils/response'
import { getWorkshopManager } from '@/server/plugins/workshop'

export default defineApiHandler(async (event) => {
  const user = resolveUser(event)
  const sessionId = getRouterParam(event, 'sid')!
  const manager = getWorkshopManager()
  const summary = manager.acceptSessionInvite(sessionId, user)
  return {
    sessionId: summary.session.id,
    channelId: summary.session.channelId,
    workspaceId: summary.workspaceId ?? null,
    title: summary.session.title,
    visibility: summary.session.visibility ?? 'private',
    role: summary.role,
    isMember: summary.isMember,
    canPost: summary.canPost,
  }
})
