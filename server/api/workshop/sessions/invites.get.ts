/**
 * GET /api/workshop/sessions/invites —— 当前用户待接受的会话邀请（跨频道）。
 * 通知中心之外的第二入口：侧栏邀请收件箱可直接接受/拒绝。
 */
import { resolveUser } from '@/server/api/workshop/caller'
import { defineApiHandler } from '@/server/utils/response'
import { getWorkshopManager } from '@/server/plugins/workshop'

export default defineApiHandler(async (event) => {
  const user = resolveUser(event)
  return { invites: getWorkshopManager().listSessionInvites(user.id) }
})
