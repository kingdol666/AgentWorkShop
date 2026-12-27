import { getRouterParam } from 'h3'
import { requireRole } from '@/server/api/workshop/caller'
import { defineApiHandler } from '@/server/utils/response'
import { AppError, ErrorCodes } from '@/server/utils/errors'
import { getCustomApiRepo } from '@/server/services/workshop/data-api/custom-api.repo'
import { getAgentNodeBindingRepo } from '@/server/services/workshop/agents/node-bindings.repo'

export default defineApiHandler(async (event) => {
  requireRole(event, ['admin'])
  const id = getRouterParam(event, 'id') ?? ''
  if (!getCustomApiRepo().remove(id)) throw new AppError(404, ErrorCodes.NOT_FOUND, `自定义 API 不存在: ${id}`)
  getAgentNodeBindingRepo().removeNode(id)
  return { removed: id }
})
