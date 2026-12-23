import { getQuery, getRouterParam } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { getWorkshopManager } from '@/server/plugins/workshop'
import { listSessionWorkspaceEntries, listSessionWorkspaceEntriesRecursive } from '@/server/services/workshop/sessions/work-directory'
import { defineApiHandler } from '@/server/utils/response'

export default defineApiHandler((event) => {
  const user = resolveUser(event)
  const channelId = getRouterParam(event, 'id')!
  const sessionId = getRouterParam(event, 'sid')!
  const { root, canEdit } = getWorkshopManager().sessionWorkspaceAccess(channelId, sessionId, user)
  const registered = getWorkshopManager().sessionWorkspaceRegisteredArtifacts(channelId, sessionId)
  const query = getQuery(event)
  return query.recursive === '1'
    ? listSessionWorkspaceEntriesRecursive(root, canEdit, registered)
    : listSessionWorkspaceEntries(root, query.path ?? '', canEdit, registered)
})
