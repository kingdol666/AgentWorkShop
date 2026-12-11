/**
 * GET /api/workshop/channels/:id/tasks —— 任务列表(含进度)(设计文档 §6.2)。
 * manager 未公开 channel 级任务查询,经内部 TaskEngine 只读获取(与运行时同一实例)。
 * channel 不存在 → 404 NOT_FOUND。
 */
import { getRouterParam, getQuery } from 'h3'
import { z } from 'zod'
import { resolveUser } from '../../../caller'
import { defineApiHandler } from '../../../../../utils/response'
import { zValidator } from '../../../../../utils/validate'
import { getWorkshopManager } from '../../../../../plugins/workshop'
import type { AgentChannelManager } from '../../../../../services/workshop/runtime/manager'
import type { TaskEngine } from '../../../../../services/workshop/runtime/agent-runtime'

/** manager 未公开 TaskEngine 访问;经内部方法只读获取(类型收窄) */
function taskEngineOf(manager: AgentChannelManager): TaskEngine {
  return (manager as unknown as { getTaskEngine(): TaskEngine }).getTaskEngine()
}

const querySchema = z.object({
  sessionId: z.string().min(1).optional(),
})

export default defineApiHandler(async (event) => {
  const channelId = getRouterParam(event, 'id')!
  const manager = getWorkshopManager()
  const user = resolveUser(event)
  const q = await zValidator(querySchema)(getQuery(event))
  if (q.sessionId) manager.requireSessionRead(channelId, q.sessionId, user)
  // 无 session 的任务全量只给 owner/admin；普通成员/受邀者必须按 session 查询。
  else manager.getChannelForUser(channelId, user.id)
  if (q.sessionId) return manager.listSessionTasks(channelId, q.sessionId)
  return taskEngineOf(manager).list(channelId)
    .filter(task => manager.canReadWorkProjectSession(channelId, task.sessionId, user)
      && manager.canReadWorkProjectAgent(channelId, task.assigneeId, user))
})
