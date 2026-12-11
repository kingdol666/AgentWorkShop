import { getRouterParam } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { getWorkshopManager } from '@/server/plugins/workshop'
import { readSessionAttachmentFile, storeSessionAttachment } from '@/server/services/workshop/sessions/chat-attachments'
import { defineApiHandler } from '@/server/utils/response'

export default defineApiHandler(async (event) => {
  const user = resolveUser(event)
  const channelId = getRouterParam(event, 'id')!
  const sessionId = getRouterParam(event, 'sid')!
  const manager = getWorkshopManager()
  manager.requireSessionPost(channelId, sessionId, user)
  const file = await readSessionAttachmentFile(event)
  // Membership or session status may have changed while receiving the body.
  manager.requireSessionPost(channelId, sessionId, user)
  return storeSessionAttachment({ channelId, sessionId, userId: user.id }, file)
})
