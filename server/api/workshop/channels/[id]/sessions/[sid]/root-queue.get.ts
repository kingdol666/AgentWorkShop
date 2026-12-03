/**
 * GET /api/workshop/channels/:id/sessions/:sid/root-queue
 * 会话 root 队列权威投影：active/queued/completed + Channel 级阻塞来源。
 * 前端 session 视图不得再读 Channel rootQueue 推断本会话排队。
 */
import { getRouterParam } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { defineApiHandler } from '@/server/utils/response'
import { getWorkshopManager } from '@/server/plugins/workshop'

export default defineApiHandler(async (event) => {
  const channelId = getRouterParam(event, 'id')!
  const sessionId = getRouterParam(event, 'sid')!
  const user = resolveUser(event)
  return getWorkshopManager().sessionRootQueue(channelId, sessionId, { id: user.id, role: user.role })
})
