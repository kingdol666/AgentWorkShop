/**
 * GET /api/workshop/spaces?workspaceId= —— 当前用户的资料空间（跨工作区）。
 * 首次访问（无任何空间）时懒创建「我的资料空间」，保证默认空间始终存在。
 */
import { getQuery } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { getWorkshopManager } from '@/server/plugins/workshop'
import { createSpacesRepo } from '@/server/services/workshop/spaces/repo'
import { listSpacesWithCounts } from '@/server/services/workshop/spaces/service'
import { createUserRepo } from '@/server/services/workshop/db/user.repo'
import { AppError } from '@/server/utils/errors'
import { defineApiHandler } from '@/server/utils/response'

export default defineApiHandler(async (event) => {
  const user = resolveUser(event)
  const db = getWorkshopManager().deps.db
  const repo = createSpacesRepo(db)
  const query = getQuery(event)
  const workspaceId = typeof query.workspaceId === 'string' && query.workspaceId.trim() ? query.workspaceId.trim() : null
  if (workspaceId) {
    const workspace = createUserRepo(db).getWorkspace(workspaceId)
    if (!workspace || workspace.ownerUserId !== user.id) {
      throw new AppError(404, 'NOT_FOUND', 'Workspace 不存在')
    }
  }
  let spaces = listSpacesWithCounts(db, repo, user.id, workspaceId)
  if (spaces.length === 0) {
    const workspaces = createUserRepo(db).listWorkspaces(user.id)
    const target = workspaceId ?? workspaces[0]?.id
    if (target) {
      repo.ensureDefaultSpace(user.id, target)
      spaces = listSpacesWithCounts(db, repo, user.id, workspaceId)
    }
  }
  return { spaces, defaultSpaceId: spaces.find(space => space.isDefault)?.id ?? null }
})
