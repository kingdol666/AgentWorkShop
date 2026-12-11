import { getRouterParam } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { getWorkshopManager } from '@/server/plugins/workshop'
import { defineApiHandler } from '@/server/utils/response'

export default defineApiHandler((event) => {
  const user = resolveUser(event)
  return getWorkshopManager().compactSessionRuntimeContext(
    getRouterParam(event, 'id')!,
    getRouterParam(event, 'sid')!,
    getRouterParam(event, 'agentId')!,
    user,
  )
})
