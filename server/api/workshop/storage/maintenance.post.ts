import { readBody } from 'h3'
import { requireAdmin } from '@/server/api/workshop/caller'
import { defineApiHandler } from '@/server/utils/response'
import { runStorageMaintenance } from '@/server/services/workshop/storage/maintenance'

export default defineApiHandler(async (event) => {
  requireAdmin(event)
  const body = (await readBody(event) ?? {}) as { dryRun?: boolean, olderThanDays?: number, maxDays?: number }
  return runStorageMaintenance(body)
})
