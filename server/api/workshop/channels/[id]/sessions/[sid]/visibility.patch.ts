/**
 * PATCH /api/workshop/channels/:id/sessions/:sid/visibility —— 切换公开/私有。
 * 仅会话创建者/会话 owner/频道 owner-admin。
 */
import { z } from 'zod'
import { getRouterParam, readValidatedBody } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { zValidator } from '@/server/utils/validate'
import { defineApiHandler } from '@/server/utils/response'
import { getWorkshopManager } from '@/server/plugins/workshop'

const schema = z.object({
  visibility: z.enum(['private', 'channel']),
})

export default defineApiHandler(async (event) => {
  const user = resolveUser(event)
  const channelId = getRouterParam(event, 'id')!
  const sessionId = getRouterParam(event, 'sid')!
  const body = await readValidatedBody(event, zValidator(schema))
  return getWorkshopManager().setSessionVisibility(channelId, sessionId, user, body.visibility)
})
