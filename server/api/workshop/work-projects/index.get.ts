/**
 * GET /api/workshop/work-projects —— 当前用户登记的工作目录列表（新会话选择器）。
 * 只返回 owner 自己的目录；绝对路径只在本接口（owner 可见）返回。
 */
import { resolveUser } from '@/server/api/workshop/caller'
import { defineApiHandler } from '@/server/utils/response'
import { getWorkshopManager } from '@/server/plugins/workshop'

export default defineApiHandler((event) => {
  const user = resolveUser(event)
  return { items: getWorkshopManager().listSessionWorkProjects({ id: user.id }) }
})
