/**
 * GET /api/workshop/channels/:id/sessions/:sid/recovery —— 会话恢复对账状态。
 *
 * 只读观察面：会话读权限（requireSessionRead）；返回周期对账的最近运行摘要、
 * 会话内非终态任务的自动恢复尝试次数与暂停原因。不触发任何恢复动作。
 */
import { getRouterParam } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { defineApiHandler } from '@/server/utils/response'
import { getWorkshopManager } from '@/server/plugins/workshop'

export default defineApiHandler(async (event) => {
  const user = resolveUser(event)
  const channelId = getRouterParam(event, 'id')!
  const sessionId = getRouterParam(event, 'sid')!
  const manager = getWorkshopManager()
  manager.requireSessionRead(channelId, sessionId, user)
  return manager.sessionRecoveryStatus(channelId, sessionId)
})
