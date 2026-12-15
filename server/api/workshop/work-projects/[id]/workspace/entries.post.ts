import { getRouterParam, setResponseStatus } from 'h3'
import { z } from 'zod'
import { resolveUser } from '@/server/api/workshop/caller'
import { getWorkshopManager } from '@/server/plugins/workshop'
import { recordOps } from '@/server/services/workshop/ops/ops'
import { createSessionWorkspaceEntry } from '@/server/services/workshop/sessions/work-directory'
import { readWorkspaceJson } from '@/server/services/workshop/sessions/workspace-json'
import { AppError } from '@/server/utils/errors'
import { defineApiHandler } from '@/server/utils/response'

const MAX_BODY_BYTES = 8192
const createEntrySchema = z.object({ path: z.string(), kind: z.enum(['file', 'directory']) }).strict()

export default defineApiHandler(async (event) => {
  const user = resolveUser(event)
  const id = getRouterParam(event, 'id')!
  const manager = getWorkshopManager()
  manager.workProjectWorkspaceAccess(user, id)
  const body = createEntrySchema.safeParse(await readWorkspaceJson(event, MAX_BODY_BYTES, 'create'))
  if (!body.success) {
    throw new AppError(400, 'SESSION_WORKSPACE_INVALID_CREATE', 'Expected a workspace path and an entry kind of file or directory')
  }
  const { root } = manager.workProjectWorkspaceAccess(user, id)
  const entry = createSessionWorkspaceEntry(root, body.data)
  recordOps({
    actor: user.id,
    actorName: user.name,
    actorKind: 'user',
    action: 'workproject.workspace.create',
    kind: 'system',
    targetKind: 'workProject',
    targetId: id,
    detail: { workProjectId: id, path: entry.path, kind: entry.kind },
  })
  setResponseStatus(event, 201)
  return entry
})
