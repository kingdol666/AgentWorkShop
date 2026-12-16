/**
 * POST /api/workshop/channels/:id/messages —— 发送消息到 channel 内 agent。
 * 两种优先级:
 *  - immediate:目标 agent 忙碌时实时注入运行中的 omp 会话(steer)
 *  - task(默认):进入目标 agent 的 mailbox 队列,等当前任务结束消费
 * - 可带 fromAgentId(模拟某个 agent 发送);缺省为系统消息
 */
import { z } from 'zod'

import { resolveUser } from '../../../caller'
import { getRouterParam, readValidatedBody } from 'h3'
import { zValidator } from '../../../../../utils/validate'
import { defineApiHandler } from '../../../../../utils/response'
import { assertNotMojibake } from '../../../../../utils/mojibake-guard'

import { getWorkshopManager } from '../../../../../plugins/workshop'

const sendMessageSchema = z.object({
  toAgentId: z.string().min(1, 'toAgentId 必填').optional(),
  text: z.string().min(1, 'text 必填'),
  fromAgentId: z.string().optional(),
  /** 人类发送者显示名(时间线 a2a.message 的发送者归属 → x-aw-from-label) */
  fromLabel: z.string().max(120).optional(),
  priority: z.enum(['immediate', 'task']).default('task'),
  /** 触发器:要求接收方回执(执行结果 + 所需内容,in_reply_to 关联) */
  requireReply: z.boolean().optional(),
  /**
   * 跨 Channel 通信(仅 lead):指定目标 channel(id 或名字)→ 消息直投其 lead mailbox。
   * 与 toAgentId 二选一;fromAgentId 必填且必须是本 channel 的 lead(worker 拒绝)。
   */
  toChannelId: z.string().optional(),
  sessionId: z.string().min(1).optional(),
  productId: z.string().min(1).optional(),
})

export default defineApiHandler(async (event) => {
  const channelId = getRouterParam(event, 'id')!
  const user = resolveUser(event)
  const body = await readValidatedBody(event, zValidator(sendMessageSchema))
  // 乱码护栏:成片 U+FFFD 会诱导模型"字节考古"式空转(实测 25min+),入口即拒
  assertNotMojibake(body.text, { source: '消息文本' })
  const manager = getWorkshopManager()
  const channel = manager.getChannelForUser(channelId, user.id)
  manager.requireChannelWritableForUser(channel.id, user.id, 'channel')

  // 跨 Channel 分支:lead 专属;目标解析(id/名字)与投递在 manager 内完成
  if (body.toChannelId) {
    if (body.toAgentId) {
      throw new AppError(400, 'BAD_REQUEST', 'toChannelId 与 toAgentId 二选一,不可同时指定')
    }
    if (!body.fromAgentId) {
      throw new AppError(403, 'ROLE_FORBIDDEN', '跨 Channel 通信必须以本 channel Leader 身份发送(fromAgentId 必填)')
    }
    const fromAgentId = manager.resolveChannelMember(channelId, body.fromAgentId).id
    return manager.sendCrossChannelMessage(channelId, fromAgentId, {
      toChannelId: body.toChannelId,
      parts: [{ text: body.text }],
      requireReply: body.requireReply,
      targetSessionId: body.sessionId,
      productId: body.productId,
    })
  }

  return manager.sendChannelMessage({
    ...body,
    channelId,
    actor: user,
    fromLabel: body.fromLabel ?? user.name,
  })
})
