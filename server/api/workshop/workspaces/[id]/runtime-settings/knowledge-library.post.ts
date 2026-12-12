/**
 * POST /api/workshop/workspaces/:id/runtime-settings/knowledge-library —— 立即创建/收编工作区知识库(R33 B1/B5)。
 * Owner-only;实际建库经 rag-bridge 插件(adopt-or-create aw-ws-<workspaceId>),返回真实结果或真实错误。
 */
import { getRouterParam, setResponseHeader } from 'h3'
import { workspaceKnowledgeLibraryName } from '@/shared/workspace-settings'
import { resolveUser } from '../../../caller'
import { getWorkshopManager } from '../../../../../plugins/workshop'
import { createWorkspaceSettingsRepo } from '../../../../../services/workshop/db/workspace-settings.repo'
import { ensureWorkspaceKnowledgeLibrary } from '../../../../../services/workshop/plugins/workspace-knowledge-bridge'
import { AppError } from '../../../../../utils/errors'
import { defineApiHandler } from '../../../../../utils/response'

export default defineApiHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'private, no-store')
  const user = resolveUser(event)
  const workspaceId = getRouterParam(event, 'id') ?? ''
  if (!createWorkspaceSettingsRepo(getWorkshopManager().deps.db).getOwned(workspaceId, user.id)) {
    throw new AppError(404, 'NOT_FOUND', 'Workspace 不存在')
  }
  const name = workspaceKnowledgeLibraryName(workspaceId)
  const knowledgeLibrary = { name, ...(await ensureWorkspaceKnowledgeLibrary({ workspaceId, name })) }
  return { workspaceId, knowledgeLibrary }
})
