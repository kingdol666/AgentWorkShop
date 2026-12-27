import { requireAdmin } from '@/server/api/workshop/caller'
import { defineApiHandler } from '@/server/utils/response'
import { storageUsage } from '@/server/services/workshop/storage/maintenance'

export default defineApiHandler(async (event) => {
  requireAdmin(event)
  return storageUsage()
})
