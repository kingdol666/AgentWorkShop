import { AppError } from '@/server/utils/errors'

/** 遥测补丁校验:仅允许扁平 number(有限)/string(≤512)/boolean,字段数与键长有界。 */
export function parseTelemetryObject(raw: unknown): Record<string, number | string | boolean> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppError(400, 'BAD_REQUEST', 'telemetry 必填(object)')
  }
  const entries = Object.entries(raw as Record<string, unknown>)
  if (entries.length > 64) throw new AppError(400, 'BAD_REQUEST', 'telemetry 字段过多(上限 64)')
  const clean: Record<string, number | string | boolean> = {}
  for (const [key, value] of entries) {
    if (!key || key.length > 64) throw new AppError(400, 'BAD_REQUEST', 'telemetry 字段名无效或过长(上限 64)')
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) throw new AppError(400, 'BAD_REQUEST', `telemetry.${key} 必须是有限数值`)
      clean[key] = value
    }
    else if (typeof value === 'string') {
      if (value.length > 512) throw new AppError(400, 'BAD_REQUEST', `telemetry.${key} 文本过长(上限 512)`)
      clean[key] = value
    }
    else if (typeof value === 'boolean') {
      clean[key] = value
    }
    else {
      throw new AppError(400, 'BAD_REQUEST', `telemetry.${key} 仅支持 number/string/boolean`)
    }
  }
  return clean
}
