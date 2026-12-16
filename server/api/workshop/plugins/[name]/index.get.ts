/**
 * GET /api/workshop/plugins/:name —— 单插件详情(鉴权)。
 */
import { resolveUser } from '@/server/api/workshop/caller'
import { AppError } from '@/server/utils/errors'
import { defineApiHandler } from '@/server/utils/response'
import { pluginManifest } from '@/server/services/workshop/plugins/host.mjs'

export default defineApiHandler((event) => {
  resolveUser(event)
  const name = String(event.context.params?.name ?? '')
  const p = pluginManifest().find(x => x.name === name)
  if (!p) throw new AppError(404, 'NOT_FOUND', `plugin not found: ${name}`)
  return p
})
