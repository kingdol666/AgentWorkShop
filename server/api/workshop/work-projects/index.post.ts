/**
 * POST /api/workshop/work-projects —— 登记一个本机工作目录。
 * body: { name?, path }；path 必须是绝对目录，服务端 canonicalize 后按 owner+root 唯一。
 */
import { z } from 'zod'
import { readValidatedBody } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { assertNotMojibakeFields } from '@/server/utils/mojibake-guard'
import { zValidator } from '@/server/utils/validate'
import { defineApiHandler } from '@/server/utils/response'
import { getWorkshopManager } from '@/server/plugins/workshop'

const schema = z.object({
  name: z.string().trim().max(60).optional(),
  path: z.string().trim().min(1).max(1024),
})

export default defineApiHandler(async (event) => {
  const user = resolveUser(event)
  const body = await readValidatedBody(event, zValidator(schema))
  assertNotMojibakeFields({ name: body.name }, { sourcePrefix: '工作目录' })
  return getWorkshopManager().createSessionWorkProject({ id: user.id }, { name: body.name, path: body.path })
})
