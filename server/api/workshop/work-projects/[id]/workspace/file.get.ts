import { getQuery, getRouterParam } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { getWorkshopManager } from '@/server/plugins/workshop'
import { readSessionWorkspaceFile } from '@/server/services/workshop/sessions/work-directory'
import { defineApiHandler } from '@/server/utils/response'

export default defineApiHandler((event) => {
  const user = resolveUser(event)
  const id = getRouterParam(event, 'id')!
  const { root, canEdit } = getWorkshopManager().workProjectWorkspaceAccess(user, id)
  return readSessionWorkspaceFile(root, getQuery(event).path, canEdit)
})
