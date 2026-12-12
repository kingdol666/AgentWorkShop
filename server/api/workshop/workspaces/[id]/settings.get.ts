import { getRouterParam, setResponseHeader } from 'h3'
import { resolveUser } from '../../caller'
import { getWorkshopManager } from '../../../../plugins/workshop'
import { createWorkspaceDisplaySettingsRepo } from '../../../../services/workshop/db/workspace-display-settings.repo'
import { AppError } from '../../../../utils/errors'
import { defineApiHandler } from '../../../../utils/response'

export default defineApiHandler((event) => {
  setResponseHeader(event, 'Cache-Control', 'private, no-store')
  const user = resolveUser(event)
  const workspaceId = getRouterParam(event, 'id') ?? ''
  const settings = createWorkspaceDisplaySettingsRepo(getWorkshopManager().deps.db).getOwned(workspaceId, user.id)
  if (!settings) throw new AppError(404, 'NOT_FOUND', 'Workspace 不存在')
  return settings
})
