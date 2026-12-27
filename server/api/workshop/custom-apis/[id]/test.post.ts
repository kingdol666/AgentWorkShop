import { getRouterParam, readBody } from 'h3'
import { requireRole } from '@/server/api/workshop/caller'
import { defineApiHandler } from '@/server/utils/response'
import { AppError, ErrorCodes } from '@/server/utils/errors'
import { getCustomApiRepo } from '@/server/services/workshop/data-api/custom-api.repo'
import { testCustomApiNode } from '@/server/services/workshop/agents/industrial/custom-api-tools'

export default defineApiHandler(async (event) => {
  requireRole(event, ['admin'])
  const id = getRouterParam(event, 'id') ?? ''
  const node = getCustomApiRepo().byId(id)
  if (!node) throw new AppError(404, ErrorCodes.NOT_FOUND, `自定义 API 不存在: ${id}`)
  const body = (await readBody(event) ?? {}) as { params?: Record<string, unknown> }
  return await testCustomApiNode(node, body.params)
})
