import { getRouterParam, readBody, setResponseHeader } from 'h3'
import { z } from 'zod'
import { WORKSPACE_OVERVIEW_CHANNEL_ORDERS } from '@/shared/workspace-display-settings'
import { resolveUser } from '../../caller'
import { getWorkshopManager } from '../../../../plugins/workshop'
import { createWorkspaceDisplaySettingsRepo } from '../../../../services/workshop/db/workspace-display-settings.repo'
import { AppError } from '../../../../utils/errors'
import { defineApiHandler } from '../../../../utils/response'

const schema = z.object({ overviewChannelOrder: z.enum(WORKSPACE_OVERVIEW_CHANNEL_ORDERS) }).strict()

export default defineApiHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'private, no-store')
  const user = resolveUser(event)
  const workspaceId = getRouterParam(event, 'id') ?? ''
  const repo = createWorkspaceDisplaySettingsRepo(getWorkshopManager().deps.db)
  if (!repo.getOwned(workspaceId, user.id)) throw new AppError(404, 'NOT_FOUND', 'Workspace 不存在')
  const body = schema.safeParse(await readBody(event))
  if (!body.success) {
    throw new AppError(400, 'VALIDATION_ERROR', '仅可设置 overviewChannelOrder（mount 或 name）')
  }
  const settings = repo.updateOwned(workspaceId, user.id, body.data.overviewChannelOrder)
  if (!settings) throw new AppError(404, 'NOT_FOUND', 'Workspace 不存在')
  return settings
})
