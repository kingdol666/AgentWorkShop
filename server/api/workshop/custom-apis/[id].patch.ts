import { getRouterParam, readBody } from 'h3'
import { requireRole } from '@/server/api/workshop/caller'
import { defineApiHandler } from '@/server/utils/response'
import { getCustomApiRepo } from '@/server/services/workshop/data-api/custom-api.repo'

export default defineApiHandler(async (event) => {
  requireRole(event, ['admin'])
  const id = getRouterParam(event, 'id') ?? ''
  const body = (await readBody(event) ?? {}) as Record<string, unknown>
  return { api: getCustomApiRepo().update(id, body) }
})
