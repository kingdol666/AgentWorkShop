import { getQuery, getRouterParam, setResponseHeader } from 'h3'
import { z } from 'zod'
import { resolveUser } from '@/server/api/workshop/caller'
import { getWorkshopManager } from '@/server/plugins/workshop'
import { defineApiHandler } from '@/server/utils/response'
import { zValidator } from '@/server/utils/validate'

const validateQuery = zValidator(z.object({ toAgentId: z.string().trim().min(1).optional() }))

export default defineApiHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'private, no-store')
  const actor = resolveUser(event)
  const channelId = getRouterParam(event, 'id')!
  const sessionId = getRouterParam(event, 'sid')!
  const { toAgentId } = validateQuery(getQuery(event))
  const skills = await getWorkshopManager().listSessionSkills({ channelId, sessionId, actor, toAgentId })
  return { skills }
})
