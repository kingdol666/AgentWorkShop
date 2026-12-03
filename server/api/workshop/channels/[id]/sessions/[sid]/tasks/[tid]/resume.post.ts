/**
 * POST /api/workshop/channels/:id/sessions/:sid/tasks/:tid/resume
 * 人工恢复已暂停任务：换 generation/lease + 重投 assign（带 resume brief）。
 * 超过恢复上限或硬上限已过时 409，只允许完成/终止/新建。
 */
import { getRouterParam } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { defineApiHandler } from '@/server/utils/response'
import { getWorkshopManager } from '@/server/plugins/workshop'

export default defineApiHandler(async (event) => {
  const channelId = getRouterParam(event, 'id')!
  const sessionId = getRouterParam(event, 'sid')!
  const taskId = getRouterParam(event, 'tid')!
  const user = resolveUser(event)
  return getWorkshopManager().resumeSessionTask(channelId, sessionId, taskId, user)
})
