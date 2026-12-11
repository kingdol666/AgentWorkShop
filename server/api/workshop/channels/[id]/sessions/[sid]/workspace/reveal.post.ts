/**
 * POST /api/workshop/channels/:id/sessions/:sid/workspace/reveal
 * 返回一次性 token；桌面桥读取后打开已授权的会话根目录。
 * Web 端没有桌面桥，不消费该 token（60s 自动失效）。
 */
import { getRouterParam } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { defineApiHandler } from '@/server/utils/response'
import { getWorkshopManager } from '@/server/plugins/workshop'

export default defineApiHandler((event) => {
  const user = resolveUser(event)
  const channelId = getRouterParam(event, 'id')!
  const sessionId = getRouterParam(event, 'sid')!
  return getWorkshopManager().issueWorkspaceRevealToken(channelId, sessionId, user)
})
