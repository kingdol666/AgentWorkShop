/**
 * DAQ driverConfig 已知键白名单（P2-12 剩余）。
 *
 * 背景：driverConfig 是自由 Record，未知键此前被静默接受 —— 拼错 `hoost` 的节点
 * 可以正常保存，采样时才发现缺 host。这里在**配置写入**时严格拒绝未知键。
 *
 * 兼容策略（不破坏存量配置）：
 *  - 创建：未知键一律 400；
 *  - PATCH：只拒绝“新增的未知键”；节点上已存在的历史未知键允许继续携带/更新，
 *    避免升级后旧配置无法保存（迁移由运维按告警清单逐步清理）；
 *  - 插件驱动 / 未知驱动：没有平台白名单，跳过（插件自定义键由插件负责）。
 */

/** 平台层通用键（解码器/sink/字段组/推送节流；各驱动共享）。 */
const COMMON_KEYS = [
  'decoder',
  'fieldGroup',
  'fieldLabel',
  'fields',
  'fieldsBase',
  'sinkOverrides',
  'resamplePoints',
  'staleMs',
  'timeoutMs',
  // 声明式解码器（mqtt/http/插件载荷共用）
  'jsonPath',
  'valuePath',
  'pointsPath',
  'metricsPath',
  'imagePath',
  'imageMime',
  'mimePath',
  'imageWidthPath',
  'imageHeightPath',
  'imageMaxBytes',
  'width',
  'height',
  // 图像载荷格式(mqtt 图像模板的目录默认值 imageFormat='json';payloadFormat/mime 为
  // mqtt-decode 的兼容别名 —— 2026-11-30 评审:漏掉会让界面建 MQTT 节点必 400)
  'imageFormat',
  'payloadFormat',
  'mime',
] as const

const MODBUS_KEYS = ['host', 'port', 'unitId', 'register', 'registerType', 'dataType', 'byteOrder', 'scale'] as const
const MQTT_KEYS = ['host', 'port', 'topic', 'qos', 'username', 'password', 'secure', 'tls', 'caFile', 'rejectUnauthorized'] as const
const OPCUA_KEYS = ['endpoint', 'nodeId', 'username', 'password', 'securityMode', 'certificateFile', 'privateKeyFile'] as const
const HTTP_KEYS = ['url', 'method', 'headersJSON', 'bodyTemplate', 'timeoutMs', 'allowPrivateHost', 'authType', 'authHeaderName', 'secretRef'] as const
const MOCK_KEYS = ['key', 'base', 'amp', 'min', 'max'] as const

const DRIVER_KEYS: Record<string, readonly string[]> = {
  'modbus-tcp': [...COMMON_KEYS, ...MODBUS_KEYS],
  'modbus-rtu': [...COMMON_KEYS, ...MODBUS_KEYS],
  'mqtt': [...COMMON_KEYS, ...MQTT_KEYS],
  'opcua': [...COMMON_KEYS, ...OPCUA_KEYS],
  'http': [...COMMON_KEYS, ...HTTP_KEYS],
  'mock': [...COMMON_KEYS, ...MOCK_KEYS],
}

/** 该驱动的允许键（未知驱动/插件驱动返回 null = 不做白名单）。 */
export function allowedDriverConfigKeys(driver: string | undefined | null): readonly string[] | null {
  const kind = String(driver ?? '').trim().toLowerCase()
  return DRIVER_KEYS[kind] ?? null
}

/**
 * 返回 driverConfig 中不在白名单的键；未知驱动返回空数组（不拦）。
 * `existingKeys` 用于 PATCH 兼容：已存在的历史未知键不在此列。
 */
export function unknownDriverConfigKeys(
  driver: string | undefined | null,
  config: Record<string, unknown> | undefined | null,
  existingKeys: readonly string[] = [],
): string[] {
  const allowed = allowedDriverConfigKeys(driver)
  if (!allowed || !config) return []
  const known = new Set([...allowed, ...existingKeys])
  return Object.keys(config).filter(key => !known.has(key)).sort()
}

/** 400 文案：列出未知键与该驱动允许键（便于现场一次改对）。 */
export function driverConfigKeyError(driver: string, unknown: readonly string[]): string {
  const allowed = allowedDriverConfigKeys(driver) ?? []
  return `driverConfig 含未知键: ${unknown.join(', ')}（驱动 ${driver} 允许: ${allowed.join(', ')}）。`
    + '新增键会被拒绝；历史配置中的未知键可继续保存，请按此清单清理。'
}
