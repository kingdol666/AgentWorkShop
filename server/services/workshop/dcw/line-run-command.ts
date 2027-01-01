import { readFileSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { AppError, ErrorCodes } from '../../../utils/errors'
import type { DcwNode } from './dcw-node'
import { getDcwNodeRepo } from './dcw-node.repo'
import { registerOffset } from '../daq/drivers/modbus-tcp'

/** 仅信任管理员部署配置。拒绝 JSON 重复键及多线共用同一命令点。 */
export function lineRunCommands(): Map<string, string> {
  let raw = process.env.AW_LINE_RUN_COMMANDS
  const file = process.env.AW_LINE_RUN_COMMANDS_FILE
  const invalid = new AppError(409, ErrorCodes.CONFLICT, 'AW_LINE_RUN_COMMANDS 必须是产线 ID 到唯一运行命令节点 ID 的 JSON 映射')
  if (file !== undefined) {
    if (!isAbsolute(file) || raw !== undefined)
      throw new AppError(409, ErrorCodes.CONFLICT, 'AW_LINE_RUN_COMMANDS_FILE 需要绝对路径且不能与 AW_LINE_RUN_COMMANDS 同时配置')
    try {
      raw = readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
    }
    catch { throw new AppError(409, ErrorCodes.CONFLICT, 'AW_LINE_RUN_COMMANDS_FILE 无法读取，已拒绝写入') }
  }
  if (raw === undefined) return new Map()
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  }
  catch { throw invalid }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw invalid
  const commands = new Map<string, string>()
  const seen = new Set<string>()
  for (const [lineId, nodeId] of Object.entries(parsed)) {
    if (!/^[\w-]+$/.test(lineId) || typeof nodeId !== 'string' || !/^[\w-]+$/.test(nodeId) || seen.has(nodeId)) throw invalid
    commands.set(lineId, nodeId)
    seen.add(nodeId)
  }
  // 合法 ID 不含引号或冒号。JSON.parse 会静默覆盖重复的键，须与原始键数比对。
  if ((raw.match(/"\s*:/g)?.length ?? 0) !== commands.size) throw invalid
  return commands
}

/** 配置损坏时也不允许把历史设定作为普通保写命令重放。 */
export function canHoldNode(node: DcwNode): boolean {
  try {
    return !isRunCommandTarget(node)
  }
  catch { return false }
}

// Modbus 保持寄存器的 4x 地址与零偏移地址可指向同一个字，普通双字写也可能跨入命令点。
export function overlapsRunCommand(node: DcwNode, command: DcwNode): boolean {
  if (node.id === command.id) return true
  if (node.driver !== command.driver) return false
  const config = node.driverConfig
  const bound = command.driverConfig
  if (node.driver === 'mock') return String(config.key ?? 'default') === String(bound.key ?? 'default')
  if (node.driver !== 'modbus-tcp') return false
  const host = (value: unknown) => String(value).trim().toLowerCase().replace(/\.$/, '').replace(/^(localhost|::1|\[::1\])$/, '127.0.0.1')
  if (host(config.host) !== host(bound.host)
    || Number(config.port ?? 502) !== Number(bound.port ?? 502)
    || Number(config.unitId ?? 1) !== Number(bound.unitId ?? 1)) return false
  const offset = registerOffset(Number(config.register), 'holding')
  const address = registerOffset(Number(bound.register), 'holding')
  const words = config.dataType === 'uint16' || config.dataType === 'int16' ? 1 : 2
  return offset <= address && offset + words > address
}

export function isRunCommandTarget(node: DcwNode): boolean {
  for (const [lineId, id] of lineRunCommands()) {
    if (id === node.id) return true
    const command = getDcwNodeRepo().byId(id)
    if (!command || command.lineId !== lineId)
      throw new AppError(409, ErrorCodes.CONFLICT, '管理员配置的运行命令点不存在或归属不符，拒绝写入')
    if (overlapsRunCommand(node, command)) return true
  }
  return false
}
