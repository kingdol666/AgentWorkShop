/**
 * POST /api/workshop/channels/:id/sessions/:sid/tasks/:tid/pause
 * 人工暂停会话任务（可恢复叠加层，不改变 TaskState）：abort 当前回合 + HITL 失效。
 * 权限：session owner / channel owner / admin。
 */
import { z } from 'zod'
import { getRouterParam, readValidatedBody } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { defineApiHandler } from '@/server/utils/response'
import { zValidator } from '@/server/utils/validate'
import { getWorkshopManager } from '@/server/plugins/workshop'

const schema = z.object({
  note: z.string().trim().max(2000).optional(),
})

export default defineApiHandler(async (event) => {
  const channelId = getRouterParam(event, 'id')!
  const sessionId = getRouterParam(event, 'sid')!
  const taskId = getRouterParam(event, 'tid')!
  const user = resolveUser(event)
  const body = await readValidatedBody(event, zValidator(schema))
  return getWorkshopManager().pauseSessionTask(channelId, sessionId, taskId, body, user)
})
