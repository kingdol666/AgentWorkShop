/**
 * POST /api/workshop/device-twins/:id/telemetry —— 数字孪生数据采集(采集器/Agent 推送)。
 * - Bearer 用户 token;body: { telemetry: Record<string, number|string|boolean> }
 * - 也可由外部采集器接入(真实设备 OPC-UA/MQTT 采集器把数据推到这里)
 * - 返回 { twin, derived: { state } }
 */
import { getRouterParam, readBody } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { AppError } from '@/server/utils/errors'
import { assertAssetManager, assertTwinWorkspaceAccess } from '@/server/utils/asset-auth'
import { defineApiHandler } from '@/server/utils/response'
import { getDeviceTwinRepo } from '@/server/services/workshop/assets/device-twin.repo'
import { parseTelemetryObject } from '@/server/services/workshop/assets/device-twin-validation'

export default defineApiHandler(async (event) => {
  const user = resolveUser(event)
  assertAssetManager(user, '更新设备孪生遥测')
  const id = getRouterParam(event, 'id')!
  const repo = getDeviceTwinRepo()
  const existing = repo.findById(id)
  if (!existing) throw new AppError(404, 'NOT_FOUND', `设备不存在: ${id}`)
  assertTwinWorkspaceAccess(user, existing.workspaceId)
  const body = await readBody<{ telemetry?: Record<string, unknown> }>(event)
  const twin = repo.applyTelemetry(id, parseTelemetryObject(body?.telemetry))
  if (!twin) throw new AppError(404, 'NOT_FOUND', `设备不存在: ${id}`)
  return { twin, derived: { state: twin.state } }
})
