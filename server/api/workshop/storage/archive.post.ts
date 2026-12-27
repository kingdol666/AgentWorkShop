import { readBody } from 'h3'
import { requireAdmin } from '@/server/api/workshop/caller'
import { defineApiHandler } from '@/server/utils/response'
import { archiveTsdb } from '@/server/services/workshop/storage/maintenance'

export default defineApiHandler(async (event) => {
  requireAdmin(event)
  const body = (await readBody(event) ?? {}) as { olderThanDays?: number, dryRun?: boolean, maxDays?: number, vacuum?: boolean }
  return archiveTsdb(body)
})
