/**
 * DELETE /api/workshop/work-projects/:id —— 删除登记的工作目录。
 * 仍被会话引用时拒绝（409 WORK_PROJECT_IN_USE），必须先归档/删除相关会话。
 * 只删除登记记录，永远不删除磁盘目录。
 */
import { getRouterParam } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { defineApiHandler } from '@/server/utils/response'
import { getWorkshopManager } from '@/server/plugins/workshop'

export default defineApiHandler((event) => {
  const user = resolveUser(event)
  const id = getRouterParam(event, 'id')!
  return getWorkshopManager().deleteSessionWorkProject({ id: user.id }, id)
})
