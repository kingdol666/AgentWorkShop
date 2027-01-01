/**
 * DaqControllerCrud —— 节点 CRUD 与设备绑定
 * (拆分层,承 DaqControllerRuntimeControl;方法体与原文件逐行一致)
 */
import { DaqControllerRuntimeControl } from './runtime-control'
import type { DaqCreateInput, DaqPatchInput } from './types'
import { AppError, ErrorCodes } from '../../../../utils/errors'
import { DaqNode } from '../daq-node'
import { daqKeyFromRef, normalizeDataTransform, stripMaskedSecrets } from '../../../../../shared/daq-protocol'
import { findDaqTemplate } from '../daq-templates'
import { validateSinkOverrides } from '../frames'
import { validateNodeMetadata } from '../node-metadata'
import { normalizeMetricRuleOverrides } from '../daq-metric-rules'
import { driverConfigKeyError, unknownDriverConfigKeys } from '../driver-config-keys'
import { getDaqHostPorts } from '../host-ports'
import { requireDriverKind } from '../drivers'
import { getObjectStore } from '../objectstore'
import { randomUUID } from 'node:crypto'

// Codes are explicit protocol values. Never infer their meaning from labels, units or ranges.
function validateDiscrete(values: unknown, min: number, max: number, low?: number | null, high?: number | null) {
  if (values == null) return
  if (low != null || high != null || !Array.isArray(values) || values.length < 1 || values.length > 64
    || values.some(x => !Number.isSafeInteger(x) || x < min || x > max) || new Set(values).size !== values.length) {
    throw new AppError(400, ErrorCodes.VALIDATION_ERROR, 'normalValues 必须为量程内 1–64 个互异整数，不可与模拟量预警带同时设置')
  }
}

export abstract class DaqControllerCrud extends DaqControllerRuntimeControl {
  create(input: DaqCreateInput): DaqNode {
    this.ensureLoop()
    // 节点必绑模板:模板是量程/单位/物理语义(ch)的唯一来源,无模板节点在孪生
    // 场景无元信息可展示(UI 全路径经模板创建;直接 REST 裸调在此收口)
    if (!input.templateRef) {
      throw new AppError(400, ErrorCodes.VALIDATION_ERROR, 'templateRef 必填:数采节点必须绑定信号模板')
    }
    const tpl = findDaqTemplate(daqKeyFromRef(input.templateRef))
    if (!tpl) {
      throw new AppError(404, ErrorCodes.NOT_FOUND, `未知数采模板: ${input.templateRef}`)
    }
    // H2(2026-11-03):节点级 sink 覆盖(如向量 resample 网格)配置期校验;
    // 坏 JSON / 非法参数直接 400,不让错误配置等到采样时才静默回退。
    const sinkErr = validateSinkOverrides(input.driverConfig as Record<string, unknown> | undefined)
    if (sinkErr) throw new AppError(400, ErrorCodes.VALIDATION_ERROR, sinkErr)
    const seq = this.repo.all().filter(n => n.templateKey === daqKeyFromRef(input.templateRef!)).length + 1
    validateDiscrete(input.normalValues, input.min ?? tpl.min, input.max ?? tpl.max, input.warnLow, input.warnHigh)
    const node = new DaqNode({
      id: `dn-${randomUUID().slice(0, 8)}`,
      templateRef: input.templateRef,
      name: input.name ?? (tpl ? `${tpl.name} ${String(seq).padStart(2, '0')}` : (input.driver && input.driver !== 'mock' ? `${input.driver.toUpperCase()} 通道` : undefined)),
      driver: input.driver ? requireDriverKind(input.driver) : undefined,
      driverConfig: stripMaskedSecrets(input.driverConfig ?? {}),
      transform: normalizeDataTransform(input.transform),
      enabled: input.enabled,
      intervalMs: input.intervalMs == null ? null : Math.max(this.minIntervalMs, Math.min(60_000, Math.round(input.intervalMs))),
      publishIntervalMs: input.publishIntervalMs == null
        ? null
        : Math.max(this.minPublishIntervalMs, Math.min(60_000, Math.round(input.publishIntervalMs))),
      unit: input.unit,
      decimals: input.decimals,
      min: input.min,
      max: input.max,
      warnLow: input.warnLow,
      warnHigh: input.warnHigh,
      normalValues: input.normalValues,
      deviceBindingId: input.deviceBindingId ?? null,
      posX: input.posX,
      posZ: input.posZ,
      lineId: input.lineId,
      semantics: input.semantics,
    })
    // P2-12：创建时严格拒绝未知 driverConfig 键（拼错 host 不再静默保存）。
    const unknownConfig = unknownDriverConfigKeys(node.driver, input.driverConfig)
    if (unknownConfig.length > 0) {
      throw new AppError(400, ErrorCodes.VALIDATION_ERROR, driverConfigKeyError(node.driver, unknownConfig))
    }
    const metaErrors = validateNodeMetadata({
      name: node.name,
      unit: node.unit,
      decimals: node.decimals,
      min: node.min,
      max: node.max,
      warnLow: node.warnLow,
      warnHigh: node.warnHigh,
      semantics: node.semantics,
    })
    if (metaErrors.length > 0) {
      throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `节点元数据非法: ${metaErrors.join('; ')}`)
    }
    // 节点级 metric 阈值覆盖:键必须在模板 metrics 内、值必须在节点量程内
    const metricRules = normalizeMetricRuleOverrides(input.metricRules, {
      min: node.min,
      max: node.max,
      templateMetrics: tpl.metrics,
    })
    if (metricRules) node.metricRules = metricRules
    this.repo.insert(node)
    this.syncRuntimes() // 新节点即刻入网关注册表(边缘运行时实例化)
    this.emitNodeChanged('added', node)
    return node
  }

  patch(id: string, patch: DaqPatchInput): DaqNode {
    const node = this.repo.byId(id)
    if (!node) throw new AppError(404, 'NOT_FOUND', `数采节点不存在: ${id}`)
    const normalValues = patch.normalValues === undefined ? node.normalValues : patch.normalValues
    const low = patch.warnLow !== undefined ? patch.warnLow : patch.normalValues ? null : node.warnLow
    const high = patch.warnHigh !== undefined ? patch.warnHigh : patch.normalValues ? null : node.warnHigh
    validateDiscrete(normalValues, patch.min ?? node.min, patch.max ?? node.max, low, high)
    // 元数据自洽性在**落库前**按合并后的有效值校验:半套 patch(只改 min)也不能
    // 让节点进入 min>=max / warn 带反转的带病状态。
    const metaErrors = validateNodeMetadata({
      name: patch.name !== undefined ? patch.name : node.name,
      unit: patch.unit !== undefined ? patch.unit : node.unit,
      decimals: patch.decimals !== undefined ? patch.decimals : node.decimals,
      min: patch.min !== undefined ? patch.min : node.min,
      max: patch.max !== undefined ? patch.max : node.max,
      warnLow: low,
      warnHigh: high,
      semantics: patch.semantics !== undefined ? patch.semantics : node.semantics,
    })
    if (metaErrors.length > 0) {
      throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `节点元数据非法: ${metaErrors.join('; ')}`)
    }
    // 所有可能失败的配置校验先于节点赋值，避免拒绝 PATCH 后留下未换代的半套新配置。
    const lid = patch.lineId === undefined ? node.lineId : String(patch.lineId)
    if (lid && lid !== node.lineId && !getDaqHostPorts()?.lineRun.lineExists(lid)) throw new AppError(404, ErrorCodes.NOT_FOUND, `产线不存在: ${lid}`)
    const driver = patch.driver === undefined ? node.driver : requireDriverKind(patch.driver)
    // P0-2(2026-10-28 审查):GET 投影的 `******` 可能是整包 PATCH 回来的回显,
    // 入口单点剔除,绝不让掩码覆盖真实凭据(新明文照常写入)。
    let driverConfig = node.driverConfig
    if (patch.driverConfig !== undefined) {
      // P2-12：PATCH 只拒绝“新增的未知键”；节点上已有的历史未知键允许继续携带。
      const unknownConfig = unknownDriverConfigKeys(
        patch.driver ?? node.driver,
        patch.driverConfig,
        Object.keys(node.driverConfig),
      )
      if (unknownConfig.length > 0) {
        throw new AppError(400, ErrorCodes.VALIDATION_ERROR, driverConfigKeyError(patch.driver ?? node.driver, unknownConfig))
      }
      const merged = { ...node.driverConfig, ...stripMaskedSecrets(patch.driverConfig) }
      const sinkErr = validateSinkOverrides(merged as Record<string, unknown>)
      if (sinkErr) throw new AppError(400, ErrorCodes.VALIDATION_ERROR, sinkErr)
      driverConfig = merged
    }
    if (patch.transform !== undefined) {
      if (patch.transform.kind === 'linear' && (!Number.isFinite(Number(patch.transform.scale)) || Number(patch.transform.scale) === 0)) {
        throw new AppError(400, ErrorCodes.VALIDATION_ERROR, '标定系数 scale 必须为非零数字(物理值 = scale × PLC值 + offset)')
      }
    }
    const metricRules = patch.metricRules === undefined
      ? node.metricRules
      : normalizeMetricRuleOverrides(patch.metricRules, {
          min: patch.min ?? node.min,
          max: patch.max ?? node.max,
          templateMetrics: findDaqTemplate(node.templateKey)?.metrics,
        })
    const driverConfigChanged = driverConfig !== node.driverConfig || driver !== node.driver
    if (patch.transform !== undefined) node.transform = normalizeDataTransform(patch.transform)
    if (patch.name !== undefined) node.name = patch.name
    node.driver = driver
    node.driverConfig = driverConfig
    node.metricRules = metricRules
    if (patch.unit !== undefined) node.unit = patch.unit
    if (patch.decimals !== undefined) node.decimals = patch.decimals
    if (patch.min !== undefined) node.min = patch.min
    if (patch.max !== undefined) node.max = patch.max
    node.warnLow = low
    node.warnHigh = high
    if (patch.normalValues !== undefined) node.normalValues = normalValues?.slice()
    let rearm = driverConfigChanged || patch.transform !== undefined
      || patch.unit !== undefined || patch.decimals !== undefined || patch.min !== undefined || patch.max !== undefined
      || patch.warnLow !== undefined || patch.warnHigh !== undefined || patch.normalValues !== undefined || patch.metricRules !== undefined
    if (patch.intervalMs !== undefined) {
      node.intervalMs = patch.intervalMs == null ? null : Math.max(this.minIntervalMs, Math.min(60_000, Math.round(patch.intervalMs)))
      rearm = true
    }
    if (patch.publishIntervalMs !== undefined) {
      // 下发节拍:null=跟随全局;否则钳到 [minPublishIntervalMs, 60s]
      // (minPublishIntervalMs 默认 0 → 0 仍表示「每帧随采样」语义)
      node.publishIntervalMs = patch.publishIntervalMs == null
        ? null
        : Math.max(this.minPublishIntervalMs, Math.min(60_000, Math.round(patch.publishIntervalMs)))
      rearm = true
    }
    if (patch.enabled !== undefined) {
      node.enabled = patch.enabled
      if (!patch.enabled) node.state = 'offline'
      rearm = true
    }
    if (lid !== node.lineId) {
      node.lineId = lid
      node.clearReading()
      this.clearMetricStates(id)
      const binding = this.pushBindings.get(id)
      if (binding) {
        binding.lastValue = null
        binding.lastAt = 0
        binding.startedAt = Date.now()
        binding.runId = null
        binding.runSeeded = false
      }
      rearm = true
    }
    if (rearm) this.runtimes.get(id)?.rearm() // 旧配置在飞读数与队列帧同时失效
    // R-2(2026-11-01):driverConfig 变更与轮询路径 rearm 对齐 —— 清推送订阅重试
    // 退避并即刻对账订阅。旧行为:退避(map 值)跨 driverConfig 变更存续,broker
    // 长时间死亡后修好配置仍要等满退避窗(实测"Mqtt 拒连后修配置必须重建节点");
    // 现在改配置 = 立即放弃旧退避,下一拍 syncPushBindings 按新指纹重建订阅;
    // 同时驱逐该 broker 的死连接(池条目在 broker 长期死亡后可能处于僵尸态,
    // mqtt.js 重连循环不再推进 —— 驱逐让下一次订阅全新建连)。
    if (driverConfigChanged) this.daqPushRearm(id)
    if (patch.posZ !== undefined) node.posZ = patch.posZ
    if (patch.semantics !== undefined) node.semantics = String(patch.semantics)
    if (patch.chamber !== undefined) node.chamber = String(patch.chamber)
    if (patch.unitPath !== undefined) node.unitPath = String(patch.unitPath)
    if (node.value != null) node.state = node.deriveState(node.value)
    this.repo.flushNow()
    this.emitNodeChanged('updated', node)
    return node
  }

  private clearMetricStates(id: string): void {
    const prefix = `${id}::`
    for (const key of this.metricStates.keys()) {
      if (key.startsWith(prefix)) this.metricStates.delete(key)
    }
  }

  remove(id: string): void {
    const node = this.repo.byId(id)
    if (!node) throw new AppError(404, 'NOT_FOUND', `数采节点不存在: ${id}`)
    this.repo.remove(id)
    this.runtimes.delete(id) // 运行时随节点注销(先停采样,再删对象)
    // P0-2 级联:该节点的像素对象(daqs 下 daq/<nodeId>/** 全部天目录)随节点删除。
    // fire-and-forget:在飞 put 最多漏 1 个文件,由周期 GC 兜底;失败不影响节点删除。
    void getObjectStore().removePrefix?.(`daq/${id}/`).catch(() => {})
    // 键为 `${nodeId}::${metricKey}` 的告警态:节点删除后必须一并清理,
    // 否则「建-删节点」循环会让该 Map 单调增长(长跑内存泄漏),且重建同名节点会继承陈旧告警态。
    this.clearMetricStates(id)
    // 级联清理:该节点的 Agent 绑定移除
    void import('../../agents/node-bindings.repo').then(({ getAgentNodeBindingRepo }) => {
      getAgentNodeBindingRepo().removeNode(id)
    }).catch(() => {})
    this.emitNodeChanged('removed', node)
  }

  bind(id: string, deviceId: string | null): DaqNode {
    const node = this.repo.byId(id)
    if (!node) throw new AppError(404, ErrorCodes.NOT_FOUND, `数采节点不存在: ${id}`)
    if (deviceId && !getDaqHostPorts()?.telemetry.deviceExists(deviceId)) {
      throw new AppError(404, ErrorCodes.NOT_FOUND, `目标设备不存在: ${deviceId}`)
    }
    // 排他语义保留(deviceId=null 清空全部);多对多增删用 bindDevice/unbindDeviceNode/setDeviceBindings
    node.deviceIds = deviceId ? [deviceId] : []
    node.deviceBindingId = deviceId
    this.repo.flushNow()
    this.emitNodeChanged('updated', node)
    return node
  }

  /** 追加一台绑定设备((节点,设备)对唯一;已绑定则幂等返回) */
  bindDevice(id: string, deviceId: string): DaqNode {
    const node = this.repo.byId(id)
    if (!node) throw new AppError(404, ErrorCodes.NOT_FOUND, `数采节点不存在: ${id}`)
    if (!getDaqHostPorts()?.telemetry.deviceExists(deviceId)) {
      throw new AppError(404, ErrorCodes.NOT_FOUND, `目标设备不存在: ${deviceId}`)
    }
    if (node.deviceIds.includes(deviceId)) return node
    node.deviceIds = [...node.deviceIds, deviceId]
    node.deviceBindingId = node.deviceIds[0] ?? null
    this.repo.flushNow()
    this.emitNodeChanged('updated', node)
    return node
  }

  /** 解绑一台设备(其余绑定保留) */
  unbindDeviceNode(id: string, deviceId: string): DaqNode {
    const node = this.repo.byId(id)
    if (!node) throw new AppError(404, 'NOT_FOUND', `数采节点不存在: ${id}`)
    if (!node.deviceIds.includes(deviceId)) return node
    node.deviceIds = node.deviceIds.filter(d => d !== deviceId)
    node.deviceBindingId = node.deviceIds[0] ?? null
    this.repo.flushNow()
    this.emitNodeChanged('updated', node)
    return node
  }

  /** 整体设定绑定设备列表(去重、校验存在性;全量替换) */
  setDeviceBindings(id: string, deviceIds: string[]): DaqNode {
    const node = this.repo.byId(id)
    if (!node) throw new AppError(404, 'NOT_FOUND', `数采节点不存在: ${id}`)
    const unique = [...new Set(deviceIds.map(String).filter(Boolean))]
    for (const d of unique) {
      if (!getDaqHostPorts()?.telemetry.deviceExists(d)) {
        throw new AppError(404, ErrorCodes.NOT_FOUND, `目标设备不存在: ${d}`)
      }
    }
    node.deviceIds = unique
    node.deviceBindingId = unique[0] ?? null
    this.repo.flushNow()
    this.emitNodeChanged('updated', node)
    return node
  }

  /** 设备删除级联:解绑其全部 DAQ 节点 + 清回写积压 + 广播(链路不再依赖下次回写失败自愈)。
   *  flushNow(全量 JSON 序列化落盘)移出循环:逐节点落盘会随匹配数重复序列化整库 */
  unbindDevice(deviceId: string): void {
    this.pendingBackfill.delete(deviceId)
    this.siblingsCache.delete(deviceId)
    // twinPushAt 以 twinId 为键:设备删除后同样要清,否则节流表随设备增删单调增长
    this.twinPushAt.delete(deviceId)
    let touched = false
    for (const node of this.repo.all()) {
      if (!node.deviceIds.includes(deviceId)) continue
      node.deviceIds = node.deviceIds.filter(d => d !== deviceId)
      node.deviceBindingId = node.deviceIds[0] ?? null
      touched = true
      this.emitNodeChanged('updated', node)
    }
    if (touched) this.repo.flushNow()
  }
}
