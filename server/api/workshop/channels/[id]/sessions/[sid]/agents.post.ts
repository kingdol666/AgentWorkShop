/** POST /api/workshop/channels/:id/sessions/:sid/agents: import or create a session worker. */
import { getRouterParam, readValidatedBody } from 'h3'
import { addSessionAgentSchema } from '@/shared/session-worker'
import { resolveUser } from '@/server/api/workshop/caller'
import { zValidator } from '@/server/utils/validate'
import { defineApiHandler } from '@/server/utils/response'
import { getWorkshopManager } from '@/server/plugins/workshop'

export default defineApiHandler(async (event) => {
  const user = resolveUser(event)
  const channelId = getRouterParam(event, 'id')!
  const sessionId = getRouterParam(event, 'sid')!
  const body = await readValidatedBody(event, zValidator(addSessionAgentSchema))
  return getWorkshopManager().addSessionAgent(channelId, sessionId, body, {
    id: user.id,
    role: user.role,
    name: user.name,
  })
})
