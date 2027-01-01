/**
 * DcwNodeRuntime —— 单节点边缘控制运行时(与 DaqNodeRuntime 对称)。
 *
 * 私有状态:写入在飞互斥、保写心跳节拍。用户/Recipe 设定的是工程量;
 * PLC 底层(换算/编码/写/回读校验)由网关 executeWrite 封装,运行时只做
 * 门控与调度:手动写命令 + 保写周期心跳重下发(上位机 SPS 保活语义)。
 */

import { AppError, ErrorCodes } from '../../../utils/errors'
import type { DcwNode } from './dcw-node'
import { assertWithinLimits } from './param-limits'
import { canHoldNode } from './line-run-command'
import { getActiveLineRun } from './line-run'
import { checkHardLimits, checkLiveGate } from './recipe-write-guard'
import type { ExecutionScope } from '../agents/execution-scope'
import type { WriteAckLevel, DcwWriteMeta } from '../../../../shared/dcw-protocol'

// 代次只在当前进程内有效。删除后同 id 重建、换址后又切回原地址，均不可沿用旧响应。
const bindings = new WeakMap<DcwNode, number>()
let nextBinding = 0

export function dcwBindingVersion(node: DcwNode): number {
  if (!bindings.has(node)) bindings.set(node, ++nextBinding)
  return bindings.get(node)!
}

export function invalidateDcwBinding(node: DcwNode): void {
  bindings.set(node, ++nextBinding)
  if (node.value != null || node.state === 'writing') node.holdBlocked = true
  node.value = null
  node.readValue = null
  node.lastReadAt = null
  node.lastReadError = null
  node.lastAckAt = null
  node.lastError = null
  node.state = node.enabled ? 'idle' : 'offline'
}

/** 回读死区容差:max(0.5×10^-小数位, 量程 0.5%) */
export function writeTolerance(node: DcwNode): number {
  return Math.max(0.5 * 10 ** -node.decimals, (node.max - node.min) * 0.005)
}

/**
 * 按需读等待在飞读结束的上限(设备读超时量级):等过这个时长仍有读在飞才 409。
 */
export const READ_WAIT_MS = 2_000

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

export interface DcwWriteOutcome {
  ok: boolean
  message: string
  raw: number | null
  readback: number | null
  /** 写 ACK 鉴定等级(2026-10-08):设备证实 / 写响应回显 / 仅链路受理 / 未证实(网关归一后必有) */
  ack?: WriteAckLevel
  /** Actual driver response when the task lease expired while the write was in flight. */
  driverOutcome?: { ok: boolean, message: string, raw: number | null, readback: number | null, ack?: WriteAckLevel }
  /** 调控闭环:本次写产生的参数锚(入册成功时) */
  anchorId?: string
  /** 调控闭环:Agent/回退路径开出的优化记录 id(manual/recipe 路径无) */
  recordId?: string
  /** 写尝试账本 id（批次 N：把 accepted 干预与尝试载荷/上下文闭环） */
  attemptId?: string
}

export interface DcwRuntimeHost {
  running(): boolean
  defaults(): { holdIntervalMs: number, readIntervalMs: number }
  /** 产线活动判定(P0-1 保写产线门):绑定产线在跑(有活动批次窗口)才允许保写心跳 */
  lineActive(lineId: string): boolean
  /** 网关执行写命令(驱动写 + ACK 记账 + 写历史 + WS 广播) */
  executeWrite(node: DcwNode, eng: number, tolerance: number, recipeRunId: string | null, executionScope?: ExecutionScope, onDriverStart?: () => void, meta?: DcwWriteMeta): Promise<DcwWriteOutcome>
  /** 网关执行读数(驱动读 + 读状态记账 + WS 广播;返回物理值) */
  executeRead(node: DcwNode): Promise<{ ok: boolean, value: number | null, raw: number | null, message: string, at: string }>
}

export interface DcwReadOutcome {
  ok: boolean
  value: number | null
  raw: number | null
  message: string
  at: string
}

export class DcwNodeRuntime {
  private writing = false
  private lastHoldAt = 0
  // 仅本次进程内成功下发后授权。批次对象、设备绑定和目标值不能从历史快照恢复。
  private hold: { run: ReturnType<typeof getActiveLineRun>, target: string, value: number } | null = null
  /** 保写被限界拒绝的最近告警时刻(节流,避免每拍刷日志) */
  private holdBlockedAt = 0
  /** 周期读节拍 + 在飞互斥(读事务不与写事务互斥,但同节点读不重入) */
  private lastReadTick = 0
  private reading = false
  /** 在飞读结束时唤醒的等待者:按需读等周期读(或另一个按需读)让开 */
  private readWaiters: Array<() => void> = []

  constructor(
    public readonly node: DcwNode,
    private readonly host: DcwRuntimeHost,
  ) {}

  private holdTarget(): string {
    const node = this.node
    const run = getActiveLineRun(node.lineId)
    return JSON.stringify([dcwBindingVersion(node), node.lineId, run?.runId, run?.recipeId, run?.productId,
      node.driver, node.driverConfig, node.deviceBindingId, node.deviceIds, node.transform, node.min, node.max, node.holdIntervalMs])
  }

  revokeHold(): void {
    this.hold = null
  }

  /** 元数据变更后重置保写/周期读节拍 */
  rearm(): void {
    this.revokeHold()
    this.lastHoldAt = 0
    this.lastReadTick = 0
  }

  /** 释放在飞读闸门并唤醒等待的按需读(同一时刻只有一个等待者能接上闸门,其余继续等) */
  private releaseRead(): void {
    this.reading = false
    const waiters = this.readWaiters
    this.readWaiters = []
    for (const wake of waiters) wake()
  }

  /**
   * 用户/Recipe 设定值(核心写命令入口)。
   * 工艺安全量程硬校验(越界拒绝)+ 在飞互斥(同一通道同时只允许一个写事务)。
   */
  async write(eng: number, recipeRunId: string | null = null, toleranceOverride?: number, executionScope?: ExecutionScope, onDriverStart?: () => void, meta?: DcwWriteMeta): Promise<DcwWriteOutcome> {
    executionScope?.assertActive()
    const node = this.node
    const invalid = node.validateEng(eng)
    if (invalid) throw new AppError(400, ErrorCodes.VALIDATION_ERROR, invalid)
    if (this.writing || node.state === 'writing') {
      throw new AppError(409, ErrorCodes.CONFLICT, `通道「${node.name}」写入进行中,请稍后重试`)
    }
    const run = getActiveLineRun(node.lineId)
    const target = this.holdTarget()
    this.revokeHold()
    this.writing = true
    node.state = 'writing'
    // 只记「尝试」;成功时间由 applyWriteResult 在设备证实后写入
    node.lastAttemptAt = new Date().toISOString()
    try {
      // D8 基准消融:no-readback/ungated 臂由 write() 传入 MAX 容差 → 回读差异不再致败(假成功语义)
      const result = await this.host.executeWrite(node, eng, toleranceOverride ?? writeTolerance(node), recipeRunId, executionScope, onDriverStart, meta)
      // transport/echo 仍由 holdBlocked 等待独立观测证实；控制命令永不保写。
      if (result.ok && !meta?.controlCommand && node.value != null && this.host.running() && node.enabled
        && (node.lineId ? run && run === getActiveLineRun(node.lineId) : process.env.AW_HOLD_UNASSIGNED === '1')
        && this.holdTarget() === target) {
        this.hold = { run, target, value: node.value }
        this.lastHoldAt = Date.now()
      }
      return result
    }
    catch (err) {
      // 执行链抛错(异常不流向 outcome):状态机必须离开 writing,否则通道永久 409
      if (node.state === 'writing') node.state = 'error'
      throw err
    }
    finally {
      this.writing = false
    }
  }

  /** 网关 tick:保写心跳(元数据 holdIntervalMs;null = 仅手动下发)。
   *  对当前设定值周期性重下发(PLC 掉电重启后的设定恢复语义)。
   *  周期读(元数据 readIntervalMs):读是被动观测,不受产线运行/写在飞限制
   *  (仅与在飞读互斥),failures 只记 lastReadError 不改写状态机。 */
  tick(now: number): void {
    const node = this.node
    const hold = this.hold
    const interval = node.holdIntervalMs ?? this.host.defaults().holdIntervalMs
    if (hold && !hold.run?.starting && interval > 0 && now - this.lastHoldAt >= interval && !this.writing && !node.holdBlocked
      && node.enabled && node.state === 'ok' && node.value != null) {
      const current = () => this.hold === hold && this.host.running() && node.enabled
        && node.value === hold.value && this.holdTarget() === hold.target && canHoldNode(node)
        && (node.lineId ? hold.run === getActiveLineRun(node.lineId) && this.host.lineActive(node.lineId) : process.env.AW_HOLD_UNASSIGNED === '1')
      if (!current()) this.revokeHold()
      else {
        this.lastHoldAt = now
        this.writing = true
        const previousState = node.state
        node.state = 'writing'
        const check = () => {
          if (!current() || node.state !== 'writing') throw new Error('保写授权、批次或设备绑定已变更')
          const limits = checkHardLimits(node, hold.value)
          if (!limits.ok) throw new Error(limits.message)
          assertWithinLimits(node, hold.value, { includeSoft: true, skipRecipe: false })
        }
        // 心跳与显式设定共用在飞锁，现场检查返回后和进入驱动时均重新核对。
        void checkLiveGate(node.lineId, true)
          .then((gate) => {
            if (!gate.ok) throw new Error(gate.message)
            if (node.holdBlocked) throw new Error('保写已暂停')
            check()
            // executeWrite 进入驱动前会先设置本次尝试的保写锁。
            return this.host.executeWrite(node, hold.value, writeTolerance(node), null, undefined, check).then((result) => {
              if (!result.ok && this.hold === hold) this.revokeHold()
            })
          })
          .catch((err) => {
            if (now - this.holdBlockedAt > 60_000) {
              this.holdBlockedAt = now
              console.warn(`[dcw] 保写心跳已跳过:${node.name}(${node.id}) ${err instanceof Error ? err.message : String(err)}`)
            }
          })
          .finally(() => {
            this.writing = false
            if (node.state === 'writing') node.state = previousState
          })
      }
    }
    // 周期读:被动观测,不依赖写过、不与写在飞互斥(仅同节点读串行)。
    // reading 闸门全程持有:与 readNow() 双向互斥(手动读在飞时本拍跳过;
    // 周期读在飞时手动读先等它结束,等不到才 409) —— 早先此处只查不置,闸门形同虚设。
    if (this.reading || !node.enabled) return
    const readInt = node.readIntervalMs ?? this.host.defaults().readIntervalMs
    if (!readInt || readInt <= 0) return
    if (now - this.lastReadTick < readInt) return
    this.lastReadTick = now
    this.reading = true
    void Promise.resolve()
      .then(() => this.host.executeRead(node))
      .catch(() => {})
      .finally(() => this.releaseRead())
  }

  /**
   * 手动读取(on-demand;REST/Agent 工具共用;与周期读同一在飞互斥)。
   * 有读在飞时先等它结束(上限 waitMs),等不到才 409。此前立刻 409:真实设备一次读上百毫秒,
   * 相当比例的按需读(Agent 回读、写后补验、REST 读)会白跑一趟 —— 2026-12-08 集成流水线
   * 实测撞上一次,优化任务的设定值回读拿不到值,被误判"未达标"。等到之后读的仍是新值。
   */
  async readNow(waitMs: number = READ_WAIT_MS): Promise<DcwReadOutcome> {
    const deadline = Date.now() + waitMs
    while (this.reading) {
      const left = deadline - Date.now()
      if (left <= 0) throw new AppError(409, ErrorCodes.CONFLICT, `通道「${this.node.name}」读取进行中,请稍后重试`)
      await Promise.race([new Promise<void>(resolve => this.readWaiters.push(resolve)), sleep(left)])
    }
    this.reading = true
    try {
      return await this.host.executeRead(this.node)
    }
    finally {
      this.releaseRead()
    }
  }
}
