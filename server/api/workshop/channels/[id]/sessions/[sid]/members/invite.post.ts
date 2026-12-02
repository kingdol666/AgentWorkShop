/**
 * POST /api/workshop/channels/:id/sessions/:sid/members/invite —— 邀请频道成员加入会话。
 * body: { userIds: string[] }；创建者/会话 owner/频道 owner-admin 可邀请。
 */
import { z } from 'zod'
import { getRouterParam, readValidatedBody } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { zValidator } from '@/server/utils/validate'
import { defineApiHandler } from '@/server/utils/response'
import { getWorkshopManager } from '@/server/plugins/workshop'

const schema = z.object({
  userIds: z.array(z.string().trim().min(1).max(64)).min(1).max(50),
})

export default defineApiHandler(async (event) => {
  const user = resolveUser(event)
  const channelId = getRouterParam(event, 'id')!
  const sessionId = getRouterParam(event, 'sid')!
  const body = await readValidatedBody(event, zValidator(schema))
  return getWorkshopManager().inviteSessionMembers({
    channelId,
    sessionId,
    actor: { id: user.id, role: user.role },
    userIds: body.userIds,
  })
})
