/**
 * DaqNode —— 数据采集节点领域对象(class 封装)。
 *
 * 一个实例 = 一条物理采集通道:模板域(量程/单位/精度)+ 运行配置(驱动/周期/启停)
 * + 绑定关系(deviceBindingId → DeviceTwin)+ 实时状态(value/state/lastAt)。
 * 序列化经 toRow/fromRow 与持久化仓库对接(daqs.json,对象快照落盘);
 * 采样历史仅驻内存(环形缓冲),不进磁盘快照 —— 磁盘只存"配置 + 最近一次读数"。
 */

import { daqKeyFromRef, maskDriverConfigSecrets, type DaqDriverKind, type DaqMetricRuleOverride, type DaqNodeState, type DaqNodeView, type DataTransform, type DaqQuality } from '../../../../shared/daq-protocol'
import { qualityFromReading } from './quality'
import { findDaqTemplate } from './daq-templates'

/** 采样历史环形缓冲长度(前端趋势图/火花线消费;1s 周期 ≈ 5 分钟窗口) */
export const DAQ_HIST_CAP = 60

interface DaqNodeOptions {
  id: string
  templateRef: string
  name?: string
  driver?: DaqDriverKind
  enabled?: boolean
  intervalMs?: number | null
  /** WS 实时下发间隔(null=跟随全局;0=每帧) */
  publishIntervalMs?: number | null
  unit?: string
  decimals?: number
  min?: number
  max?: number
  warnLow?: number | null
  warnHigh?: number | null
  normalValues?: number[] | null
  /** 节点级派生指标阈值覆盖（模板 metrics 为缺省；键必须在模板 metrics 内） */
  metricRules?: Record<string, DaqMetricRuleOverride>
  deviceBindingId?: string | null
  /** 多对多绑定(权威):deviceIds 去重列表;deviceBindingId 为兼容别名(首个) */
  deviceIds?: string[]
  /** 数据语义标定钩子(decoder:采集值 → 物理值) */
  transform?: DataTransform
  posX?: number
  posZ?: number
  /** 所属产线('' = 未分配;采集门控/场景光晕按产线隔离) */
  lineId?: string
  /** 节点级采集语义备注(覆盖模板 semantics;注入 Agent 上下文) */
  semantics?: string
  /** E8 上下文扩展:设备/腔室名与层级路径(纯标签) */
  chamber?: string
  unitPath?: string
  /** 驱动连接参数(modbus-tcp/opcua 协议参数;mock 空) */
  driverConfig?: Record<string, string | number | boolean>
  createdAt?: string
}

export class DaqNode {
  readonly id: string
  /** 模板引用(daq-<key> 形态;域缺省来源) */
  templateRef: string
  name: string
  driver: DaqDriverKind
  enabled: boolean
  /** null = 跟随 controller 全局周期 */
  intervalMs: number | null
  /** WS 实时下发(消费)间隔;null = 跟随全局,0 = 每帧(随采样节拍) */
  publishIntervalMs: number | null
  unit: string
  decimals: number
  min: number
  max: number
  warnLow: number | null
  warnHigh: number | null
  normalValues?: number[]
  /** 节点级派生指标阈值覆盖（模板 metrics 为缺省） */
  metricRules?: Record<string, DaqMetricRuleOverride>
  deviceBindingId: string | null
  /** 多对多设备绑定(权威字段;去重有序) */
  deviceIds: string[]
  driverConfig: Record<string, string | number | boolean>
  transform?: DataTransform
  posX?: number
  posZ?: number
  /** 所属产线('' = 未分配;采集门控/场景光晕按产线隔离) */
  lineId = ''
  /** 节点级采集语义备注(覆盖模板 semantics) */
  semantics?: string
  /** E8 上下文扩展:设备/腔室名(EDA commonality 的 chamber 因子;纯标签,无行为) */
  chamber?: string
  /** E8 上下文扩展:层级路径(fab/area/tool 展示语义;纯标签) */
  unitPath?: string
  value: number | null
  state: DaqNodeState = 'offline'
  quality: DaqQuality = 'offline'
  lastAt: string | null = null
  staleSince: string | null = null
  /** 最近一次采样失败原因(连接/超时/PLC 异常分类文案;成功采样后清空) */
  lastError: string | null = null
  /** 去抖候选态(连续 3 帧一致才切换;alarm/offline 立即生效,安全优先) */
  private stateCand: DaqNodeState | null = null
  private stateCandN = 0
  readonly createdAt: string

  constructor(o: DaqNodeOptions) {
    const tpl = findDaqTemplate(daqKeyFromRef(o.templateRef))
    this.id = o.id
    this.templateRef = o.templateRef
    this.name = o.name ?? (tpl ? `${tpl.name}` : '数采节点')
    this.driver = o.driver ?? 'mock'
    this.enabled = o.enabled ?? true
    this.intervalMs = o.intervalMs ?? null
    this.publishIntervalMs = o.publishIntervalMs ?? null
    this.unit = o.unit ?? tpl?.unit ?? ''
    this.decimals = o.decimals ?? tpl?.decimals ?? 2
    this.min = o.min ?? tpl?.min ?? 0
    this.max = o.max ?? tpl?.max ?? 100
    // 仅未指定任何规则的模拟量沿用默认预警带。单侧阈值不能补出另一侧的误报。
    this.normalValues = o.normalValues?.slice()
    const autoBand = !this.normalValues && o.warnLow === undefined && o.warnHigh === undefined && tpl
    this.warnLow = o.warnLow !== undefined ? o.warnLow : autoBand ? +(this.min + (this.max - this.min) * 0.08).toFixed(this.decimals) : null
    this.warnHigh = o.warnHigh !== undefined ? o.warnHigh : autoBand ? +(this.max - (this.max - this.min) * 0.08).toFixed(this.decimals) : null
    // 多对多迁移:legacy deviceBindingId(单绑)→ deviceIds 首位;去重保序
    const legacy = o.deviceBindingId ?? null
    this.deviceIds = [...new Set([...(o.deviceIds ?? []), ...(legacy ? [legacy] : [])])].filter(Boolean)
    this.deviceBindingId = this.deviceIds[0] ?? legacy ?? null
    this.driverConfig = o.driverConfig ?? {}
    if (o.transform) this.transform = o.transform
    if (o.posX !== undefined) this.posX = o.posX
    if (o.posZ !== undefined) this.posZ = o.posZ
    this.lineId = o.lineId ?? ''
    this.semantics = o.semantics
    if (o.metricRules) this.metricRules = o.metricRules
    if (o.chamber !== undefined) this.chamber = o.chamber
    if (o.unitPath !== undefined) this.unitPath = o.unitPath
    this.value = null
    this.createdAt = o.createdAt ?? new Date().toISOString()
  }

  /** 模板 key(`daq-<key>` 中提取;未知模板返回原 ref) */
  get templateKey(): string {
    return daqKeyFromRef(this.templateRef)
  }

  /** 有效采样周期(ms):节点覆盖 > 全局缺省;下限 = daq.sampling.minIntervalMs(live 可调,缺省 1s) */
  effectiveInterval(defaultIntervalMs: number, minIntervalMs = 1000): number {
    return Math.max(minIntervalMs, this.intervalMs ?? defaultIntervalMs)
  }

  /** 越限派生:硬限外 = alarm;预警带 2% 滞回(退出需越过内缩边界,防临界抖动)。
   *  注意:滞回依赖当前 state,故仅在 applyReading 的稳态链路中语义正确。 */
  deriveState(v: number): DaqNodeState {
    if (!this.enabled) return 'offline'
    if (v < this.min || v > this.max) return 'alarm'
    if (this.normalValues) return this.normalValues.includes(v) ? 'ok' : 'warn'
    if (this.state === 'warn') {
      // 报警字可能只有 0 是正常值。将滞回限制在可恢复区内，
      // 保留硬限立即告警与三帧去抖。窄带保留原区间，避免整数测点必须到达小数中点。
      const low = this.warnLow ?? this.min
      const high = this.warnHigh ?? this.max
      const margin = (this.max - this.min) * 0.02
      const narrow = this.warnLow != null && this.warnHigh != null && high - low <= 2 * margin
      if (this.warnLow != null && v < (narrow ? low : Math.min(high, low + margin))) return 'warn'
      if (this.warnHigh != null && v > (narrow ? high : Math.max(low, high - margin))) return 'warn'
      return 'ok'
    }
    if ((this.warnLow != null && v < this.warnLow) || (this.warnHigh != null && v > this.warnHigh)) return 'warn'
    return 'ok'
  }

  /** 换线时清掉旧产线的快照和去抖历史，等首个新读数。 */
  clearReading(): void {
    this.value = null
    this.state = 'offline'
    this.quality = 'offline'
    this.lastAt = null
    this.staleSince = null
    this.lastError = null
    this.stateCand = null
    this.stateCandN = 0
  }

  /** 记录一次采样(controller 采样循环调用):去抖 + 滞回后落状态 */
  applyReading(v: number, at: string): void {
    this.value = v
    this.lastError = null
    this.quality = qualityFromReading({ enabled: this.enabled, value: v, state: this.state, driverOk: true, ageMs: 0 })
    this.staleSince = null
    const raw = this.deriveState(v)
    // alarm/offline 立即切换(安全事件不等去抖);ok↔warn 需连续 3 帧一致
    if (raw === 'alarm' || raw === 'offline' || raw === this.state) {
      this.state = raw
      this.stateCand = null
      this.stateCandN = 0
    }
    else if (raw === this.stateCand) {
      if (++this.stateCandN >= 3) {
        this.state = raw
        this.stateCand = null
        this.stateCandN = 0
      }
    }
    else {
      this.stateCand = raw
      this.stateCandN = 1
    }
    this.lastAt = at
  }

  /**
   * 帧触活(v2 多形态信号):只更新展示值(avg 派生指标)与活跃时点,
   * 不做标量量程状态派生(向量/图像无单点越限语义;帧告警由模板
   * metrics 规则在网关侧边沿判定)。告警态由网关显式置位/恢复。
   */
  touchReading(displayValue: number, at: string): void {
    this.value = Number.isFinite(displayValue) ? displayValue : null
    this.lastAt = at
  }

  /** 对象快照(磁盘形态:配置 + 最近读数;无运行时缓冲) */
  toRow(): Record<string, unknown> {
    return {
      id: this.id,
      templateRef: this.templateRef,
      name: this.name,
      driver: this.driver,
      enabled: this.enabled,
      intervalMs: this.intervalMs,
      publishIntervalMs: this.publishIntervalMs,
      unit: this.unit,
      decimals: this.decimals,
      min: this.min,
      max: this.max,
      warnLow: this.warnLow,
      warnHigh: this.warnHigh,
      normalValues: this.normalValues?.slice(),
      metricRules: this.metricRules,
      deviceBindingId: this.deviceBindingId,
      deviceIds: this.deviceIds,
      driverConfig: this.driverConfig,
      transform: this.transform,
      posX: this.posX,
      posZ: this.posZ,
      lineId: this.lineId,
      semantics: this.semantics,
      chamber: this.chamber,
      unitPath: this.unitPath,
      value: this.value,
      state: this.state,
      quality: this.quality,
      staleSince: this.staleSince,
      lastAt: this.lastAt,
      // S11:驱动不可用/采样失败原因必须随快照落盘,否则重启即丢、UI 无从解释
      lastError: this.lastError,
      createdAt: this.createdAt,
    }
  }

  static fromRow(row: Record<string, unknown>): DaqNode {
    const node = new DaqNode({
      id: String(row.id),
      templateRef: String(row.templateRef ?? ''),
      name: row.name != null ? String(row.name) : undefined,
      driver: (row.driver as DaqDriverKind) ?? undefined,
      enabled: row.enabled === undefined ? undefined : Boolean(row.enabled),
      intervalMs: row.intervalMs == null ? null : Number(row.intervalMs),
      publishIntervalMs: row.publishIntervalMs == null ? null : Number(row.publishIntervalMs),
      unit: row.unit != null ? String(row.unit) : undefined,
      decimals: row.decimals != null ? Number(row.decimals) : undefined,
      min: row.min != null ? Number(row.min) : undefined,
      max: row.max != null ? Number(row.max) : undefined,
      normalValues: Array.isArray(row.normalValues) ? row.normalValues.slice() : undefined,
      warnLow: row.warnLow === undefined ? undefined : (row.warnLow == null ? null : Number(row.warnLow)),
      warnHigh: row.warnHigh === undefined ? undefined : (row.warnHigh == null ? null : Number(row.warnHigh)),
      metricRules: (row.metricRules as Record<string, DaqMetricRuleOverride> | undefined) ?? undefined,
      deviceBindingId: row.deviceBindingId === undefined ? undefined : (row.deviceBindingId == null ? null : String(row.deviceBindingId)),
      deviceIds: Array.isArray(row.deviceIds) ? row.deviceIds.map(String).filter(Boolean) : undefined,
      driverConfig: (row.driverConfig as Record<string, string | number | boolean>) ?? {},
      transform: (row.transform as DataTransform | undefined) ?? undefined,
      posX: row.posX == null ? undefined : Number(row.posX),
      posZ: row.posZ == null ? undefined : Number(row.posZ),
      lineId: row.lineId == null ? '' : String(row.lineId),
      semantics: row.semantics == null ? undefined : String(row.semantics),
      chamber: row.chamber == null ? undefined : String(row.chamber),
      unitPath: row.unitPath == null ? undefined : String(row.unitPath),
      createdAt: row.createdAt != null ? String(row.createdAt) : undefined,
    })
    if (row.value != null && !Number.isNaN(Number(row.value))) {
      node.value = Number(row.value)
      node.state = node.deriveState(node.value)
      node.quality = qualityFromReading({ enabled: node.enabled, value: node.value, state: node.state, driverOk: true, ageMs: 0 })
    }
    if (row.lastAt != null) node.lastAt = String(row.lastAt)
    if (row.lastError != null) node.lastError = String(row.lastError)
    if (row.quality === 'good' || row.quality === 'uncertain' || row.quality === 'bad' || row.quality === 'stale' || row.quality === 'offline') node.quality = row.quality
    if (row.staleSince != null) node.staleSince = String(row.staleSince)
    return node
  }

  /** AEP/REST 投影(view 同构载荷) */
  toView(): DaqNodeView {
    return {
      id: this.id,
      templateRef: this.templateRef,
      name: this.name,
      driver: this.driver,
      enabled: this.enabled,
      intervalMs: this.intervalMs,
      publishIntervalMs: this.publishIntervalMs,
      unit: this.unit,
      decimals: this.decimals,
      min: this.min,
      max: this.max,
      warnLow: this.warnLow,
      warnHigh: this.warnHigh,
      normalValues: this.normalValues?.slice(),
      metricRules: this.metricRules,
      deviceBindingId: this.deviceBindingId,
      deviceIds: this.deviceIds,
      // 凭据脱敏(2026-10-04 评审):REST/AEP 投影不回显 password/secret/token 类字段;
      // 编辑流从仓储取原值,掩码只影响外发视图
      driverConfig: maskDriverConfigSecrets(this.driverConfig),
      transform: this.transform,
      posX: this.posX,
      posZ: this.posZ,
      lineId: this.lineId,
      semantics: this.semantics,
      chamber: this.chamber,
      unitPath: this.unitPath,
      // 多字段组:driverConfig 里存 groupId/label(随节点持久化),视图面提升为一级字段
      fieldGroup: typeof this.driverConfig.fieldGroup === 'string' && this.driverConfig.fieldGroup
        ? this.driverConfig.fieldGroup
        : undefined,
      fieldLabel: typeof this.driverConfig.fieldLabel === 'string' && this.driverConfig.fieldLabel
        ? this.driverConfig.fieldLabel
        : undefined,
      value: this.value,
      state: this.state,
      quality: this.quality,
      lastAt: this.lastAt,
      staleSince: this.staleSince,
      lastError: this.lastError,
      createdAt: this.createdAt,
    }
  }
}
