/**
 * DcwControllerCrud —— 节点 CRUD
 * (拆分层,承 DcwControllerControl;方法体与原文件逐行一致)
 */
import { DcwControllerControl } from './control'
import type { DcwCreateInput, DcwPatchInput } from './types'
import { AppError, ErrorCodes } from '../../../../utils/errors'
import { DcwNode } from '../dcw-node'
import { invalidateDcwBinding } from '../dcw-runtime'
import type { DcwHoldObserve } from '../dcw-node'
import { dcwKeyFromRef, normalizeDataTransform } from '../../../../../shared/dcw-protocol'
import { stripMaskedSecrets } from '../../../../../shared/daq-protocol'
import { findDcwTemplate } from '../dcw-templates'
import { getDcwLineRepo } from '../dcw-line.repo'
import { getDcwParamRepo } from '../param-map.repo'
import { requireDcwDriverKind } from '../drivers'
import { assertDriverRawRange } from '../drivers/shared'
import { validateMqttWriteConfig } from '../mqtt-payload'
import { randomUUID } from 'node:crypto'

function normalizeStepLimitInput(value: unknown): number | null | undefined {
  if (value === undefined) return undefined
  if (value === null || value === '') return null
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `stepLimit 必须为正数或 null(当前: ${String(value)})`)
  return n
}

/** 观测证实声明归一:daqId 必填且为合法节点 id 形态;容差/超时收敛为安全区间。 */
function normalizeHoldObserve(value: DcwHoldObserve | null | undefined): DcwHoldObserve | null {
  if (value == null) return null
  if (typeof value !== 'object' || Array.isArray(value) || typeof value.daqId !== 'string'
    || !/^[A-Za-z0-9_-]+$/.test(value.daqId)) {
    throw new AppError(400, ErrorCodes.VALIDATION_ERROR, 'holdObserve.daqId 必填:观测证实需指向独立 DAQ 节点')
  }
  const tolerance = value.tolerance == null ? undefined : Number(value.tolerance)
  if (tolerance !== undefined && (!Number.isFinite(tolerance) || tolerance <= 0)) {
    throw new AppError(400, ErrorCodes.VALIDATION_ERROR, 'holdObserve.tolerance 必须为正数')
  }
  const timeoutMs = value.timeoutMs == null ? undefined : Number(value.timeoutMs)
  if (timeoutMs !== undefined && (!Number.isFinite(timeoutMs) || timeoutMs < 250 || timeoutMs > 600_000)) {
    throw new AppError(400, ErrorCodes.VALIDATION_ERROR, 'holdObserve.timeoutMs 需在 [250, 600000] 内')
  }
  return { daqId: value.daqId, tolerance: tolerance ?? undefined, timeoutMs: timeoutMs ?? undefined }
}

export abstract class DcwControllerCrud extends DcwControllerControl {
  create(input: DcwCreateInput): DcwNode {
    this.ensureLoop()
    if (!input.templateRef) {
      throw new AppError(400, ErrorCodes.VALIDATION_ERROR, 'templateRef 必填:控制节点必须绑定工艺参数模板')
    }
    const tpl = findDcwTemplate(dcwKeyFromRef(input.templateRef))
    if (!tpl) {
      throw new AppError(404, ErrorCodes.NOT_FOUND, `未知控制模板: ${input.templateRef}`)
    }
    const seq = this.repo.all().filter(n => n.templateKey === dcwKeyFromRef(input.templateRef!)).length + 1
    const node = new DcwNode({
      id: `dw-${randomUUID().slice(0, 8)}`,
      templateRef: input.templateRef,
      name: input.name ?? `${tpl.name} ${String(seq).padStart(2, '0')}`,
      driver: input.driver ? requireDcwDriverKind(input.driver) : undefined,
      driverConfig: stripMaskedSecrets(input.driverConfig ?? {}),
      transform: normalizeDataTransform(input.transform),
      enabled: input.enabled,
      holdIntervalMs: input.holdIntervalMs ?? null,
      holdObserve: normalizeHoldObserve(input.holdObserve),
      readIntervalMs: input.readIntervalMs ?? null,
      unit: input.unit,
      decimals: input.decimals,
      min: input.min,
      max: input.max,
      deviceBindingId: input.deviceBindingId ?? null,
      deviceIds: input.deviceIds ?? (input.deviceBindingId ? [input.deviceBindingId] : []),
      posX: input.posX,
      posZ: input.posZ,
      lineId: input.lineId,
      semantics: input.semantics,
      writeLockSeconds: input.writeLockSeconds,
      stepLimit: normalizeStepLimitInput(input.stepLimit),
    })
    // S15:Modbus 原始量程必须在配置期可被 dataType 表示(越界运行期会拒绝写,但提前拦更好)
    try {
      assertDriverRawRange(node.driver, node.driverConfig)
      // MQTT 下发载荷模板配置期校验:jsonTemplate 必须可渲染且渲染后是合法 JSON
      // (坏模板若留到写入期才炸,一次下发失败会占用写锁/留下半套审计)
      if (node.driver === 'mqtt') validateMqttWriteConfig(node.driverConfig)
    }
    catch (err) {
      throw new AppError(400, ErrorCodes.VALIDATION_ERROR, err instanceof Error ? err.message : String(err))
    }
    this.repo.insert(node)
    // 工艺参数映射面:节点创建即自动生成同名映射(用户/Agent 的参数语义面;
    // PLC 寻址细节仍封装在节点驱动配置内)。失败不阻断节点创建(可事后手工补建)。
    getDcwParamRepo().ensureForNode(node)
    this.syncRuntimes()
    this.emitNodeChanged('added', node)
    return node
  }

  patch(id: string, patch: DcwPatchInput): DcwNode {
    const current = this.repo.byId(id)
    if (!current) throw new AppError(404, ErrorCodes.NOT_FOUND, `控制节点不存在: ${id}`)
    // 运行时持有原节点。先校验整份草稿，嵌套配置只替换不原地修改，拒绝时保留原地址与保写值。
    const node = { ...current }
    let rearm = false
    // P0-1 变更点清值:驱动/连接配置/产线变更后,旧 value 不再指向当前写目标 ——
    // 保写心跳若继续按旧值周期重下发,会把陈旧设定写向新目标(10-07 换绑残留事故根因①)。
    // 清值后心跳自动停驻,须新写成功才重新锚定。
    let invalidateValue = false
    if (patch.name !== undefined) node.name = patch.name
    if (patch.driver !== undefined) {
      node.driver = requireDcwDriverKind(patch.driver)
      invalidateValue = true
    }
    if (patch.driverConfig !== undefined) {
      // P0-2(2026-10-28 审查):掩码回显不得覆盖真实凭据(与 DAQ 同源单点过滤)
      node.driverConfig = { ...node.driverConfig, ...stripMaskedSecrets(patch.driverConfig) }
      invalidateValue = true
    }
    // S15:配置期校验
    try {
      assertDriverRawRange(node.driver, node.driverConfig)
      if (node.driver === 'mqtt') validateMqttWriteConfig(node.driverConfig)
    }
    catch (err) {
      throw new AppError(400, ErrorCodes.VALIDATION_ERROR, err instanceof Error ? err.message : String(err))
    }
    if (patch.transform !== undefined) {
      if (patch.transform.kind === 'linear' && (!Number.isFinite(Number(patch.transform.scale)) || Number(patch.transform.scale) === 0)) {
        throw new AppError(400, ErrorCodes.VALIDATION_ERROR, '标定系数 scale 必须为非零数字(物理值 = scale × PLC值 + offset)')
      }
      node.transform = normalizeDataTransform(patch.transform)
      // 标定变了 → 旧 value 的物理含义变了,保写心跳必须停驻到下一次成功写
      invalidateValue = true
    }
    if (patch.unit !== undefined) node.unit = patch.unit
    // decimals 必须 0..6 整数:它同时喂给 toFixed() —— 越界值会在**驱动已经写进 PLC 之后**
    // 由 applyWriteResult/applyReadResult 抛 RangeError,造成「硬件已改、账本无记录、
    // 调用方吃 500」(审计实测:decimals=101 → PLC 写入成功、无锚点、无写历史)。
    // 在校验入口一次性拒掉,别让脏值走到写路径。
    if (patch.decimals !== undefined) {
      const d = Number(patch.decimals)
      if (!Number.isInteger(d) || d < 0 || d > 6) {
        throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `decimals 必须为 0..6 的整数(当前: ${String(patch.decimals)})`)
      }
      node.decimals = d
    }
    if (patch.min !== undefined) {
      const v = Number(patch.min)
      if (!Number.isFinite(v)) throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `min 必须为有限数字(当前: ${String(patch.min)})`)
      if (node.min !== v) invalidateValue = true
      node.min = v
    }
    if (patch.max !== undefined) {
      const v = Number(patch.max)
      if (!Number.isFinite(v)) throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `max 必须为有限数字(当前: ${String(patch.max)})`)
      if (node.max !== v) invalidateValue = true
      node.max = v
    }
    // 量程交叉校验放在两者都应用之后:min>max 会让 writeTolerance 变负、越界判定恒真
    if (node.max < node.min) {
      throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `量程无效:max(${node.max}) 不得小于 min(${node.min})`)
    }
    if (patch.holdIntervalMs !== undefined) {
      node.holdIntervalMs = patch.holdIntervalMs == null ? null : Math.max(0, Math.min(3_600_000, Math.round(patch.holdIntervalMs)))
      rearm = true
    }
    if (patch.holdObserve !== undefined) {
      node.holdObserve = normalizeHoldObserve(patch.holdObserve)
    }
    if (patch.readIntervalMs !== undefined) {
      node.readIntervalMs = patch.readIntervalMs == null ? null : Math.max(0, Math.min(3_600_000, Math.round(patch.readIntervalMs)))
      rearm = true
    }
    if (patch.enabled !== undefined) {
      node.enabled = patch.enabled
      // 暂停/恢复的状态同步:暂停 → offline(暂停控制);恢复 → 回到待机(等下次写 ACK 转 ok)
      if (!patch.enabled) node.state = 'offline'
      else if (node.state === 'offline') node.state = 'idle'
      rearm = true
    }
    if (patch.posX !== undefined) node.posX = patch.posX
    if (patch.posZ !== undefined) node.posZ = patch.posZ
    if (patch.lineId !== undefined) {
      const lid = String(patch.lineId)
      if (lid && !getDcwLineRepo().byId(lid)) throw new AppError(404, ErrorCodes.NOT_FOUND, `产线不存在: ${lid}`)
      if (node.lineId !== lid) invalidateValue = true
      node.lineId = lid
    }
    if (patch.semantics !== undefined) node.semantics = String(patch.semantics)
    if (patch.writeLockSeconds !== undefined) {
      const v = Number(patch.writeLockSeconds)
      if (!Number.isFinite(v) || v < 0 || v > 3600) {
        throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `writeLockSeconds 必须为 0..3600 的整数秒(当前: ${String(patch.writeLockSeconds)})`)
      }
      node.writeLockSeconds = Math.round(v)
    }
    if (patch.stepLimit !== undefined) node.stepLimit = normalizeStepLimitInput(patch.stepLimit) ?? null
    invalidateValue ||= current.unit !== node.unit || current.decimals !== node.decimals
      || (patch.holdObserve !== undefined && JSON.stringify(node.holdObserve) !== JSON.stringify(current.holdObserve))
      || (!node.enabled && current.state === 'writing')
    Object.assign(current, node)
    if (invalidateValue) invalidateDcwBinding(current)
    if (invalidateValue || rearm) this.runtimes.get(id)?.rearm()
    this.repo.flushNow()
    this.emitNodeChanged('updated', current)
    return current
  }

  remove(id: string): void {
    const node = this.repo.byId(id)
    if (!node) throw new AppError(404, ErrorCodes.NOT_FOUND, `控制节点不存在: ${id}`)
    this.repo.remove(id)
    invalidateDcwBinding(node)
    this.runtimes.delete(id)
    // 级联清理:工艺参数映射面随执行节点删除(参数不存在悬空引用)
    getDcwParamRepo().removeForNode(id)
    // 级联清理:该节点的 Agent 绑定移除,挂起中的手动审批按失效收敛
    void import('../../agents/node-bindings.repo').then(({ getAgentNodeBindingRepo }) => {
      const repo = getAgentNodeBindingRepo()
      for (const b of repo.byNode(id)) {
        void import('../../agents/tool-approvals').then(({ getToolApprovals }) => {
          getToolApprovals().cancelPendingFor(b.agentId, id)
        }).catch(() => {})
        repo.removeAgentNode(b.agentId, id, 'dcw')
      }
    }).catch(() => {})
    this.emitNodeChanged('removed', node)
  }
}
