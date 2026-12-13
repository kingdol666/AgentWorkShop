/** POST /api/workshop/spaces —— 新建资料空间（工作区必须属于当前用户）。 */
import { readBody } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { getWorkshopManager } from '@/server/plugins/workshop'
import { createSpacesRepo } from '@/server/services/workshop/spaces/repo'
import { createSpaceForUser } from '@/server/services/workshop/spaces/service'
import { defineApiHandler } from '@/server/utils/response'

export default defineApiHandler(async (event) => {
  const user = resolveUser(event)
  const body = await readBody(event) as Record<string, unknown> | null
  const db = getWorkshopManager().deps.db
  return createSpaceForUser(db, createSpacesRepo(db), user.id, body ?? {})
})
