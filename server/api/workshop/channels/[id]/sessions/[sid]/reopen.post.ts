/**
 * POST /api/workshop/channels/:id/sessions/:sid/reopen —— 恢复归档会话并继续使用。
 * 清除归档 + closed → active，重新启用 clone；运行时在下一回合按需装配。
 */
import { getRouterParam } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { defineApiHandler } from '@/server/utils/response'
import { getWorkshopManager } from '@/server/plugins/workshop'

export default defineApiHandler((event) => {
  const user = resolveUser(event)
  const channelId = getRouterParam(event, 'id')!
  const sessionId = getRouterParam(event, 'sid')!
  return getWorkshopManager().reopenChannelSession({ channelId, sessionId, actor: { id: user.id, role: user.role } })
})
