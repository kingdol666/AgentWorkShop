/**
 * POST /api/workshop/channels/:id/tasks —— 向 channel 发任务 → 自动路由 lead(设计文档 §6.2)。
 * - channel 不存在 → 404 NOT_FOUND
 * - channel 无 lead → 400 NO_LEAD_AGENT(manager 校验)
 * 支持 mode 参数:goal / loop / pipeline
 */
import { z } from 'zod'
import { resolveUser } from '../../../caller'
import { getRouterParam, readValidatedBody } from 'h3'
import { zValidator } from '../../../../../utils/validate'
import { defineApiHandler } from '../../../../../utils/response'
import { assertNotMojibake } from '../../../../../utils/mojibake-guard'
import { submitTaskSchema } from '../../../../../utils/task-submit-schema'
import { getWorkshopManager } from '../../../../../plugins/workshop'

const channelTaskSchema = submitTaskSchema.extend({
  sessionId: z.string().min(1).optional(),
  productId: z.string().min(1).optional(),
})

export default defineApiHandler(async (event) => {
  const channelId = getRouterParam(event, 'id')!
  const user = resolveUser(event)
  const body = await readValidatedBody(event, zValidator(channelTaskSchema))
  // 乱码护栏:任务标题/描述/正文直接进入 lead 与 worker 的模型上下文
  assertNotMojibake(body.title, { source: '任务标题' })
  if (body.description) assertNotMojibake(body.description, { source: '任务描述' })
  for (const p of body.parts ?? []) {
    // Part 是联合类型(文本 | 二进制);仅文本片段需要乱码护栏
    if ('text' in p && typeof p.text === 'string') assertNotMojibake(p.text, { source: '任务正文' })
  }
  const manager = getWorkshopManager()
  const channel = manager.getChannelForUser(channelId, user.id)
  manager.requireChannelWritableForUser(channel.id, user.id, 'channel')
  return manager.submitChannelConversationTask({
    channelId,
    actor: user,
    sessionId: body.sessionId,
    productId: body.productId,
    title: body.title,
    description: body.description,
    parts: body.parts,
    mode: body.mode,
    modeConfig: body.modeConfig,
    assigneeId: body.assigneeId,
    fromLabel: body.fromLabel ?? user.name,
    budgetMinutes: body.budget_minutes,
    clientTaskId: body.clientTaskId,
  })
})
