/**
 * POST /api/workshop/channels/:id/sessions/:sid/interrupt
 * 人工中断当前回合并保留部分输出（plan §7.1）：不停 runtime；任务回合转暂停。
 */
import { z } from 'zod'
import { getRouterParam, readValidatedBody } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { defineApiHandler } from '@/server/utils/response'
import { zValidator } from '@/server/utils/validate'
import { getWorkshopManager } from '@/server/plugins/workshop'

const schema = z.object({
  agentId: z.string().trim().min(1).optional(),
  reason: z.string().trim().max(500).optional(),
})

export default defineApiHandler(async (event) => {
  const channelId = getRouterParam(event, 'id')!
  const sessionId = getRouterParam(event, 'sid')!
  const user = resolveUser(event)
  const body = await readValidatedBody(event, zValidator(schema))
  return getWorkshopManager().interruptSessionTurn(channelId, sessionId, body, user)
})
