/**
 * POST /api/workshop/channels/:id/sessions/:sid/tasks/:tid/resolve
 * 人类在会话内收口任务：complete（取消未终态子树后完成）或 terminate（取消整棵树）。
 * 权限：session owner / channel owner / admin；与 agent 的 complete/cancel 路径分离。
 */
import { z } from 'zod'
import { getRouterParam, readValidatedBody } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { defineApiHandler } from '@/server/utils/response'
import { zValidator } from '@/server/utils/validate'
import { getWorkshopManager } from '@/server/plugins/workshop'

const schema = z.object({
  action: z.enum(['complete', 'terminate']),
  note: z.string().trim().min(1).max(2000),
})

export default defineApiHandler(async (event) => {
  const channelId = getRouterParam(event, 'id')!
  const sessionId = getRouterParam(event, 'sid')!
  const taskId = getRouterParam(event, 'tid')!
  const user = resolveUser(event)
  const body = await readValidatedBody(event, zValidator(schema))
  return getWorkshopManager().resolveSessionTask(channelId, sessionId, taskId, body, user)
})
