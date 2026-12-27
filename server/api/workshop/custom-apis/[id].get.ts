import { getRouterParam } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { defineApiHandler } from '@/server/utils/response'
import { AppError, ErrorCodes } from '@/server/utils/errors'
import { getCustomApiRepo } from '@/server/services/workshop/data-api/custom-api.repo'

export default defineApiHandler(async (event) => {
  resolveUser(event)
  const id = getRouterParam(event, 'id') ?? ''
  const api = getCustomApiRepo().byId(id)
  if (!api) throw new AppError(404, ErrorCodes.NOT_FOUND, `自定义 API 不存在: ${id}`)
  return { api }
})
