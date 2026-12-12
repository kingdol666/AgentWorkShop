/**
 * GET /api/workshop/workspaces/:id/runtime-settings —— 工作区运行时设置(R33 B1)。
 * Owner-only(无 admin 旁路);knowledgeLibrary 来自 rag-bridge 插件,不可用时如实 ready=false。
 */
import { getRouterParam, setResponseHeader } from 'h3'
import { workspaceKnowledgeLibraryName } from '@/shared/workspace-settings'
import { resolveUser } from '../../caller'
import { getWorkshopManager } from '../../../../plugins/workshop'
import { createWorkspaceSettingsRepo } from '../../../../services/workshop/db/workspace-settings.repo'
import { workspaceKnowledgeLibraryStatus } from '../../../../services/workshop/plugins/workspace-knowledge-bridge'
import { AppError } from '../../../../utils/errors'
import { defineApiHandler } from '../../../../utils/response'

export default defineApiHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'private, no-store')
  const user = resolveUser(event)
  const workspaceId = getRouterParam(event, 'id') ?? ''
  const settings = createWorkspaceSettingsRepo(getWorkshopManager().deps.db).getOwned(workspaceId, user.id)
  if (!settings) throw new AppError(404, 'NOT_FOUND', 'Workspace 不存在')
  const name = workspaceKnowledgeLibraryName(workspaceId)
  return {
    workspaceId,
    settings,
    knowledgeLibrary: { name, ...(await workspaceKnowledgeLibraryStatus({ workspaceId, name })) },
  }
})
