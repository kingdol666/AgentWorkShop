import { maskDriverConfigSecrets } from '../../../../shared/daq-protocol'
/**
 * DcwNode —— 数据写控制节点领域对象(与 DaqNode 对称)。
 *
 * 一个实例 = 一条工艺参数写通道:模板域(物理含义/单位/工艺安全量程)+ 驱动配置
 * (连接 + 工程量→原始值线性换算,系统封装)+ 绑定关系 + 写状态(value/lastAckAt/
 * writeState)。用户只操作工程量;PLC 原始值的换算/回读校验由运行时完成。
 * 序列化经 toRow/fromRow 对接持久化仓库(dcws.json)。
 */

import { dcwKeyFromRef, type DcwDriverKind, type DcwNodeState, type DcwNodeView, type DataTransform } from '../../../../shared/dcw-protocol'
import { findDcwTemplate } from './dcw-templates'

/**
 * transport-ack 节点的保写观测证实声明(与 V3 验收 ACK 口径同源):
 * 写被 broker 受理后,以独立 DAQ 观测节点跟随到目标值作为「设备侧生效」证据,
 * 证实通过才解除保写安全锁(holdBlocked)。无此声明的 transport-ack 节点保写
 * 保持挂起并显式提示 —— 链路受理本身不是设备生效证据。
 */
export interface DcwHoldObserve {
  /** 独立观测 DAQ 节点 id(物理量跟随证据源) */
  daqId: string
  /** 观测跟随容差(工程量;缺省 max(0.5, |目标|×2%),与 V3 观测口径一致) */
  tolerance?: number
  /** 观测证实超时 ms(缺省 45000;超时保写保持挂起并提示) */
  timeoutMs?: number
}

interface DcwNodeOptions {
  id: string
  templateRef: string
  name?: string
  driver?: DcwDriverKind
  enabled?: boolean
  /** 保写周期 ms(心跳重下发;null = 仅手动下发) */
  holdIntervalMs?: number | null
  /** transport-ack 写的观测证实声明(缺省 null = 链路受理不构成保写解除证据) */
  holdObserve?: DcwHoldObserve | null
  unit?: string
  decimals?: number
  min?: number
  max?: number
  absoluteMin?: number
  absoluteMax?: number
  deviceBindingId?: string | null
  /** 多对多绑定(权威):deviceIds 去重列表 */
  deviceIds?: string[]
  driverConfig?: Record<string, string | number | boolean>
  /** 数据语义标定钩子(encode:物理值 → PLC 设定值;回读经 decoder 校验) */
  transform?: DataTransform
  posX?: number
  posZ?: number
  /** 所属产线('' = 未分配) */
  lineId?: string
  /** 节点级工艺语义备注(覆盖模板 semantics;注入 Agent 上下文) */
  semantics?: string
  /** 周期读间隔 ms(null = 走网关默认;0 = 关闭周期读,仅手动读取) */
  readIntervalMs?: number | null
  /** 写入保持窗秒数(写成功后节点锁定该时长,防参数震荡;0 = 不锁;默认 60) */
  writeLockSeconds?: number
  /** 单次控制步长上限(工程量;undefined 采用量程 2% 默认值;null 显式关闭) */
  stepLimit?: number | null
  createdAt?: string
}

function normalizeStepLimit(value: number | null): number | null {
  if (value == null) return null
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return null
  return n
}

/** 快照恢复守卫:形态不合法的 holdObserve 一律按 null(未声明)处理,fail-safe。 */
function isDcwHoldObserve(value: unknown): value is DcwHoldObserve {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const o = value as Record<string, unknown>
  if (typeof o.daqId !== 'string' || !/^[A-Za-z0-9_-]+$/.test(o.daqId)) return false
  if (o.tolerance !== undefined && (!Number.isFinite(Number(o.tolerance)) || Number(o.tolerance) <= 0)) return false
  if (o.timeoutMs !== undefined && (!Number.isFinite(Number(o.timeoutMs)) || Number(o.timeoutMs) < 250 || Number(o.timeoutMs) > 600_000)) return false
  return true
}

export class DcwNode {
  readonly id: string
  templateRef: string
  name: string
  driver: DcwDriverKind
  enabled: boolean
  holdIntervalMs: number | null
  /** transport-ack 保写观测证实声明(null = 链路受理不构成保写解除证据) */
  holdObserve: DcwHoldObserve | null
  unit: string
  decimals: number
  min: number
  max: number
  /** R42 可选设备绝对上限（缺省回退 min/max；与节点量程取交集，例外不可突破） */
  absoluteMin?: number
  absoluteMax?: number
  deviceBindingId: string | null
  /** 多对多设备绑定(权威字段;去重有序) */
  deviceIds: string[]
  driverConfig: Record<string, string | number | boolean>
  transform?: DataTransform
  posX?: number
  posZ?: number
  /** 当前设定值(工程量;null = 从未下发) */
  value: number | null = null
  /** Hold is blocked until a later write is confirmed by physical readback. */
  holdBlocked = false
  /** PLC 当前读数(工程量物理值;null = 从未读到或驱动不支持读) */
  readValue: number | null = null
  lastReadAt: string | null = null
  lastReadError: string | null = null
  /** 周期读间隔 ms(null = 走网关默认;0 = 仅手动读取) */
  readIntervalMs: number | null = null
  /** 写入保持窗秒数(写成功后锁定;防参数频繁修改震荡;0 = 不锁) */
  writeLockSeconds = 30
  /** 单次控制步长上限(工程量);探索阶段必须有有限值 */
  stepLimit: number | null
  lastAckAt: string | null = null
  /** 最近一次**成功**下发(设备已证实/受理)的时刻;失败写不更新 */
  lastWriteAt: string | null = null
  /**
   * 最近一次**值发生变化**的成功下发时刻。
   * 60s 在线写间隔以此为准:保写心跳(holdIntervalMs)按周期重发同一设定值,
   * 若它刷新间隔基准,会让 Agent/试验计划的写入永远差 60s(实测活锁)。
   */
  lastChangeAt: string | null = null
  /** 最近一次写**尝试**的时刻(含失败);仅用于诊断/失败冷却,不参与 60s 成功间隔 */
  lastAttemptAt: string | null = null
  state: DcwNodeState = 'idle'
  /** 所属产线('' = 未分配;采集门控/写联锁/场景光晕按产线隔离) */
  lineId = ''
  /** 节点级工艺语义备注(覆盖模板 semantics) */
  semantics?: string
  lastError: string | null = null
  readonly createdAt: string

  constructor(o: DcwNodeOptions) {
    const tpl = findDcwTemplate(dcwKeyFromRef(o.templateRef))
    this.id = o.id
    this.templateRef = o.templateRef
    this.name = o.name ?? (tpl ? `${tpl.name}` : '控制节点')
    this.driver = o.driver ?? 'mock'
    this.enabled = o.enabled ?? true
    this.holdIntervalMs = o.holdIntervalMs ?? null
    this.holdObserve = o.holdObserve ?? null
    this.unit = o.unit ?? tpl?.unit ?? ''
    this.decimals = o.decimals ?? tpl?.decimals ?? 2
    this.min = o.min ?? tpl?.min ?? 0
    this.max = o.max ?? tpl?.max ?? 100
    if (Number.isFinite(Number(o.absoluteMin))) this.absoluteMin = Number(o.absoluteMin)
    if (Number.isFinite(Number(o.absoluteMax))) this.absoluteMax = Number(o.absoluteMax)
    const legacyD = o.deviceBindingId ?? null
    this.deviceIds = [...new Set([...(o.deviceIds ?? []), ...(legacyD ? [legacyD] : [])])].filter(Boolean)
    this.deviceBindingId = this.deviceIds[0] ?? legacyD ?? null
    this.driverConfig = o.driverConfig ?? {}
    if (o.transform) this.transform = o.transform
    if (o.posX !== undefined) this.posX = o.posX
    if (o.posZ !== undefined) this.posZ = o.posZ
    this.lineId = o.lineId ?? ''
    this.semantics = o.semantics
    this.readIntervalMs = o.readIntervalMs ?? null
    this.writeLockSeconds = Math.max(0, Math.min(3600, Math.round(o.writeLockSeconds ?? 60)))
    const fallbackStep = Math.max(10 ** -this.decimals, (this.max - this.min) * 0.02)
    this.stepLimit = o.stepLimit === undefined ? Number(fallbackStep.toFixed(this.decimals)) : normalizeStepLimit(o.stepLimit)
    this.createdAt = o.createdAt ?? new Date().toISOString()
  }

  get templateKey(): string {
    return dcwKeyFromRef(this.templateRef)
  }

  /** 写入值工艺安全校验(越界即拒绝;返回错误消息或 null) */
  validateEng(v: number): string | null {
    if (!Number.isFinite(v)) return '设定值需为数字'
    if (v < this.min || v > this.max) {
      return `设定值 ${v}${this.unit} 越出工艺安全量程 [${this.min}, ${this.max}] ${this.unit}`
    }
    return null
  }

  /** 记录一次写 ACK(成功)/失败。
   *  P0-1 失败写不占位:value 只承载「设备确认过的值」(成功取回读,缺失回退指令值)。
   *  此前失败写把从未被 PLC 接受的指令值占进 value —— 保写心跳按 value 周期重下发,
   *  会把幻影指令值反复写向设备(10-07 事故放大器);同时污染步长基准与回退账本 prevValue。 */
  applyWriteResult(eng: number, ok: boolean, message: string, at: string): void {
    // 尝试时间恒更新;成功时间只在设备证实/受理时更新 ——
    // 失败写不再占用 60s 成功间隔(现场瞬断恢复后可立即重试),失败冷却另由
    // write.ts 用 lastAttemptAt 做 5s 防轰炸。
    this.lastAttemptAt = at
    if (ok) {
      const prev = this.value
      this.lastWriteAt = at
      this.value = Number(eng.toFixed(this.decimals))
      // 只有真正改变设定值才推进 60s 间隔基准(同值保活写不算)
      if (prev == null || Math.abs(Number(prev) - this.value) > 1e-9) this.lastChangeAt = at
      this.lastAckAt = at
      this.state = 'ok'
      this.lastError = null
    }
    else {
      this.state = 'error'
      this.lastError = message
    }
  }

  /** 记录一次读数(成功回填物理值;失败仅记原因,旧读数保留供展示) */
  applyReadResult(eng: number | null, raw: number | null, ok: boolean, message: string, at: string): void {
    this.lastReadAt = at
    if (ok && eng != null) {
      this.readValue = Number(eng.toFixed(this.decimals))
      this.lastReadError = null
    }
    else {
      this.lastReadError = message
    }
  }

  toRow(): Record<string, unknown> {
    return {
      id: this.id,
      templateRef: this.templateRef,
      name: this.name,
      driver: this.driver,
      enabled: this.enabled,
      holdIntervalMs: this.holdIntervalMs,
      holdObserve: this.holdObserve,
      holdBlocked: this.holdBlocked,
      readIntervalMs: this.readIntervalMs,
      writeLockSeconds: this.writeLockSeconds,
      stepLimit: this.stepLimit,
      unit: this.unit,
      decimals: this.decimals,
      min: this.min,
      max: this.max,
      ...(this.absoluteMin != null ? { absoluteMin: this.absoluteMin } : {}),
      ...(this.absoluteMax != null ? { absoluteMax: this.absoluteMax } : {}),
      deviceBindingId: this.deviceBindingId,
      deviceIds: this.deviceIds,
      driverConfig: this.driverConfig,
      transform: this.transform,
      posX: this.posX,
      posZ: this.posZ,
      lineId: this.lineId,
      semantics: this.semantics,
      value: this.value,
      readValue: this.readValue,
      lastReadAt: this.lastReadAt,
      lastReadError: this.lastReadError,
      lastAckAt: this.lastAckAt,
      lastWriteAt: this.lastWriteAt,
      lastChangeAt: this.lastChangeAt,
      lastAttemptAt: this.lastAttemptAt,
      state: this.state,
      lastError: this.lastError,
      createdAt: this.createdAt,
    }
  }

  static fromRow(row: Record<string, unknown>): DcwNode {
    const node = new DcwNode({
      id: String(row.id),
      templateRef: String(row.templateRef ?? ''),
      name: row.name != null ? String(row.name) : undefined,
      driver: (row.driver as DcwDriverKind) ?? undefined,
      enabled: row.enabled === undefined ? undefined : Boolean(row.enabled),
      holdIntervalMs: row.holdIntervalMs == null ? null : Number(row.holdIntervalMs),
      holdObserve: isDcwHoldObserve(row.holdObserve) ? row.holdObserve : null,
      unit: row.unit != null ? String(row.unit) : undefined,
      decimals: row.decimals != null ? Number(row.decimals) : undefined,
      min: row.min != null ? Number(row.min) : undefined,
      max: row.max != null ? Number(row.max) : undefined,
      ...(row.absoluteMin != null ? { absoluteMin: Number(row.absoluteMin) } : {}),
      ...(row.absoluteMax != null ? { absoluteMax: Number(row.absoluteMax) } : {}),
      deviceBindingId: row.deviceBindingId === undefined ? undefined : (row.deviceBindingId == null ? null : String(row.deviceBindingId)),
      deviceIds: Array.isArray(row.deviceIds) ? row.deviceIds.map(String).filter(Boolean) : undefined,
      driverConfig: (row.driverConfig as Record<string, string | number | boolean>) ?? {},
      transform: (row.transform as DataTransform | undefined) ?? undefined,
      posX: row.posX == null ? undefined : Number(row.posX),
      lineId: row.lineId == null ? '' : String(row.lineId),
      semantics: row.semantics == null ? undefined : String(row.semantics),
      readIntervalMs: row.readIntervalMs == null ? null : Number(row.readIntervalMs),
      writeLockSeconds: row.writeLockSeconds == null ? undefined : Number(row.writeLockSeconds),
      stepLimit: row.stepLimit === undefined ? undefined : (row.stepLimit == null ? null : Number(row.stepLimit)),
      posZ: row.posZ == null ? undefined : Number(row.posZ),
      createdAt: row.createdAt != null ? String(row.createdAt) : undefined,
    })
    node.holdBlocked = row.holdBlocked === true
    if (row.value != null && !Number.isNaN(Number(row.value))) node.value = Number(row.value)
    if (row.readValue != null && !Number.isNaN(Number(row.readValue))) node.readValue = Number(row.readValue)
    if (row.lastReadAt != null) node.lastReadAt = String(row.lastReadAt)
    if (row.lastReadError != null) node.lastReadError = String(row.lastReadError)
    if (row.lastAckAt != null) node.lastAckAt = String(row.lastAckAt)
    if (row.lastWriteAt != null) node.lastWriteAt = String(row.lastWriteAt)
    if (row.lastChangeAt != null) node.lastChangeAt = String(row.lastChangeAt)
    if (row.lastAttemptAt != null) node.lastAttemptAt = String(row.lastAttemptAt)
    // 旧快照兼容:历史 lastWriteAt 是「尝试时间」语义,补一份到 lastAttemptAt
    else if (row.lastWriteAt != null) node.lastAttemptAt = String(row.lastWriteAt)
    if (row.state != null) {
      const restored = String(row.state)
      // 持久化恢复消毒:'writing' 是进程内瞬态(写事务在飞)。若被快照带出后进程
      // 硬杀重启,原样恢复会让该节点所有写永久 409(startAll 只复位 offline)。
      // 归一为 error:写路径放行,同时显式提示"上次写入结果未知,需核销"。
      if (restored === 'writing') {
        node.holdBlocked = true
        node.state = 'error'
        node.lastError = node.lastError || '进程中断于写入,状态已复位为 error(上次写入结果未知,请回读核销)'
      }
      else {
        node.state = restored as DcwNodeState
      }
    }
    if (row.lastError != null) node.lastError = String(row.lastError)
    return node
  }

  toView(): DcwNodeView {
    return {
      id: this.id,
      templateRef: this.templateRef,
      name: this.name,
      driver: this.driver,
      enabled: this.enabled,
      holdIntervalMs: this.holdIntervalMs,
      holdBlocked: this.holdBlocked,
      holdObserve: this.holdObserve,
      unit: this.unit,
      decimals: this.decimals,
      min: this.min,
      max: this.max,
      ...(this.absoluteMin != null ? { absoluteMin: this.absoluteMin } : {}),
      ...(this.absoluteMax != null ? { absoluteMax: this.absoluteMax } : {}),
      deviceBindingId: this.deviceBindingId,
      deviceIds: this.deviceIds,
      // 凭据脱敏(同 daq 侧 toView;toRow 持久化不掩码)
      driverConfig: maskDriverConfigSecrets(this.driverConfig),
      transform: this.transform,
      posX: this.posX,
      posZ: this.posZ,
      lineId: this.lineId,
      semantics: this.semantics,
      value: this.value,
      readValue: this.readValue,
      lastReadAt: this.lastReadAt,
      lastReadError: this.lastReadError,
      readIntervalMs: this.readIntervalMs,
      writeLockSeconds: this.writeLockSeconds,
      stepLimit: this.stepLimit,
      lastAckAt: this.lastAckAt,
      lastWriteAt: this.lastWriteAt,
      lastChangeAt: this.lastChangeAt,
      lastAttemptAt: this.lastAttemptAt,
      state: this.state,
      lastError: this.lastError,
      createdAt: this.createdAt,
    }
  }
}
