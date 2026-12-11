import { getRouterParam } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { getWorkshopManager } from '@/server/plugins/workshop'
import { recordOps } from '@/server/services/workshop/ops/ops'
import { MAX_WORKSPACE_FILE_BYTES, saveSessionWorkspaceFile } from '@/server/services/workshop/sessions/work-directory'
import { readWorkspaceJson } from '@/server/services/workshop/sessions/workspace-json'
import { AppError } from '@/server/utils/errors'
import { defineApiHandler } from '@/server/utils/response'

// JSON escaping can expand the wire body beyond the decoded file limit.
const MAX_BODY_BYTES = MAX_WORKSPACE_FILE_BYTES * 6 + 8192

export default defineApiHandler(async (event) => {
  const user = resolveUser(event)
  const channelId = getRouterParam(event, 'id')!
  const sessionId = getRouterParam(event, 'sid')!
  const manager = getWorkshopManager()
  manager.sessionWorkspaceAccess(channelId, sessionId, user, true)
  const body = await readWorkspaceJson(event, MAX_BODY_BYTES, 'save')
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError(400, 'SESSION_WORKSPACE_INVALID_SAVE', 'Expected a workspace save object')
  }
  const { root } = manager.sessionWorkspaceAccess(channelId, sessionId, user, true)
  const saved = saveSessionWorkspaceFile(root, body)
  recordOps({
    actor: user.id,
    actorName: user.name,
    actorKind: 'user',
    action: 'channel.session.workspace.save',
    kind: 'system',
    targetKind: 'session',
    targetId: sessionId,
    detail: { channelId, sessionId, path: saved.path, revision: saved.revision },
  })
  return saved
})
