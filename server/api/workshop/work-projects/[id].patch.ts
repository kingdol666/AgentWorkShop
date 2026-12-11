/**
 * PATCH /api/workshop/work-projects/:id —— 重命名当前用户的工作目录。
 */
import { z } from 'zod'
import { getRouterParam, readValidatedBody } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { assertNotMojibakeFields } from '@/server/utils/mojibake-guard'
import { zValidator } from '@/server/utils/validate'
import { defineApiHandler } from '@/server/utils/response'
import { getWorkshopManager } from '@/server/plugins/workshop'

const schema = z.object({ name: z.string().trim().min(1).max(60) })

export default defineApiHandler(async (event) => {
  const user = resolveUser(event)
  const id = getRouterParam(event, 'id')!
  const body = await readValidatedBody(event, zValidator(schema))
  assertNotMojibakeFields({ name: body.name }, { sourcePrefix: '工作目录' })
  return getWorkshopManager().renameSessionWorkProject({ id: user.id }, id, body.name)
})
