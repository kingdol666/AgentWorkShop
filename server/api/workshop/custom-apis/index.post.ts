import { readBody } from 'h3'
import { requireRole } from '@/server/api/workshop/caller'
import { defineApiHandler } from '@/server/utils/response'
import { getCustomApiRepo } from '@/server/services/workshop/data-api/custom-api.repo'

export default defineApiHandler(async (event) => {
  requireRole(event, ['admin'])
  const body = (await readBody(event) ?? {}) as Record<string, unknown>
  const api = getCustomApiRepo().create(body)
  return { api }
})
