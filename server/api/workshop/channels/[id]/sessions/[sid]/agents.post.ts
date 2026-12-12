/** POST /api/workshop/channels/:id/sessions/:sid/agents: import or create a session worker. */
import { getRouterParam, readValidatedBody } from 'h3'
import { z } from 'zod'
import { resolveUser } from '@/server/api/workshop/caller'
import { zValidator } from '@/server/utils/validate'
import { defineApiHandler } from '@/server/utils/response'
import { getWorkshopManager } from '@/server/plugins/workshop'

const schema = z.union([
  z.object({ baseAgentId: z.string().trim().min(1).max(200) }).strict(),
  z.object({
    create: z.object({
      name: z.string().trim().min(1).max(100),
      harness: z.string().trim().min(1).max(50).optional(),
    }).strict(),
  }).strict(),
])

export default defineApiHandler(async (event) => {
  const user = resolveUser(event)
  const channelId = getRouterParam(event, 'id')!
  const sessionId = getRouterParam(event, 'sid')!
  const body = await readValidatedBody(event, zValidator(schema))
  return getWorkshopManager().addSessionAgent(channelId, sessionId, body, {
    id: user.id,
    role: user.role,
    name: user.name,
  })
})
