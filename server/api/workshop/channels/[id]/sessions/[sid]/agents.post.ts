/**
 * POST /api/workshop/channels/:id/sessions/:sid/agents —— 向活动手工会话追加 worker。
 *
 * body: { baseAgentId } —— 频道基础成员 id（不是模板 id，也不是既有 session clone）。
 * 服务端原子地：创建 clone → 写入 session.memberMap → 复制同线绑定 → 发成员事件。
 * 返回新 clone 与其 session runtime 元数据；首条消息到达时按 clone 懒装配 AgentRuntime。
 */
import { getRouterParam, readValidatedBody } from 'h3'
import { z } from 'zod'
import { resolveUser } from '@/server/api/workshop/caller'
import { zValidator } from '@/server/utils/validate'
import { defineApiHandler } from '@/server/utils/response'
import { getWorkshopManager } from '@/server/plugins/workshop'

const schema = z.object({
  baseAgentId: z.string().trim().min(1).max(200),
}).strict()

export default defineApiHandler(async (event) => {
  const user = resolveUser(event)
  const channelId = getRouterParam(event, 'id')!
  const sessionId = getRouterParam(event, 'sid')!
  const body = await readValidatedBody(event, zValidator(schema))
  return getWorkshopManager().addSessionAgent(channelId, sessionId, body, {
    id: user.id,
    role: user.role,
    name: user.name,
  })
})
