import { resolveUser } from '@/server/api/workshop/caller'
import { defineApiHandler } from '@/server/utils/response'
import { getCustomApiRepo } from '@/server/services/workshop/data-api/custom-api.repo'

export default defineApiHandler(async (event) => {
  resolveUser(event)
  return { apis: getCustomApiRepo().all() }
})
