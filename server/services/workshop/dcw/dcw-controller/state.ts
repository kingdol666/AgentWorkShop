/**
 * DcwControllerState —— 字段 / 巡检循环 / 运行时同步 / 宿主
 * (拆分层,承 DcwControllerContracts;方法体与原文件逐行一致)
 */
import { DcwControllerContracts } from './contracts'
import type { BroadcastFn } from './types'
import { DEFAULT_READ_INTERVAL_MS, SWEEP_MS } from './helpers'
import type { DcwNode } from '../dcw-node'
import { DcwNodeRuntime } from '../dcw-runtime'
import { getDcwNodeRepo } from '../dcw-node.repo'
import { getDcwLineRepo } from '../dcw-line.repo'
import { getDcwRecipeRepo } from '../dcw-recipe.repo'
import { getRecipeRollBackManager } from '../recipe-rollback-manager'
import { getSamplingLineRun } from '../line-run'
import { hydrateWriteLocks } from './gate-persist'
import { createLogger } from '../../logger'
import type { ExecutionScope } from '../../agents/execution-scope'
import type { DcwWriteMeta } from '../../../../../shared/dcw-protocol'

const log = createLogger('dcw.controller')

export abstract class DcwControllerState extends DcwControllerContracts {
  protected repo = getDcwNodeRepo()
  protected broadcast: BroadcastFn | null = null
  protected timer: NodeJS.Timeout | null = null
  /** 边缘控制运行时注册表(节点 id → 独立运行时) */
  protected runtimes = new Map<string, DcwNodeRuntime>()

  running = true
  protected writesTotal = 0
  protected writesFailed = 0
  /** R70 漂移看门狗节拍（30 s；只读回读，不触发任何写） */
  private lastDriftPollAt = 0
  /** 写入保持窗注册表(nodeId → lockUntil epoch ms;P1-5 落盘:重启读盘续算,防"重启即绕保持窗") */
  protected writeLocks = new Map<string, number>(
    Object.entries(hydrateWriteLocks()).map(([k, v]) => [k, Number(v)]),
  )

  // ---------- 生命周期 ----------

  protected ensureLoop(): void {
    this.syncRuntimes()
    if (this.timer) return
    this.timer = setInterval(() => this.sweep(), SWEEP_MS)
    this.timer.unref?.()
  }

  /** R70：启动后即挂只读漂移巡检；不依赖首个页面/写请求触发。 */
  ensureDriftMonitor(): void {
    this.ensureLoop()
  }

  /** 网关统一调度:保写心跳在各运行时内部自治(单节点写事务不波及邻居);
   *  调控闭环:open 优化记录的系统兜底评估复用本节拍(F1,不建新定时器) */
  protected sweep(): void {
    const now = Date.now()
    // 暂停全部控制时停止写控/保写心跳，但漂移看门狗是只读观测，仍需保持监控。
    if (this.running) {
      // 500ms 定时器回调:逐 runtime 兜底,单个节点 tick 抛错不得跳过其余节点、
      // 也不得升级为进程级 uncaughtException(与 runtime/manager/state.ts 同口径)。
      for (const rt of this.runtimes.values()) {
        try {
          rt.tick(now)
        }
        catch (err) {
          log.error(`[dcw] 节点 ${rt.node.id} tick 异常(已隔离):`, err)
        }
      }
      try {
        getRecipeRollBackManager().evaluateOpenRecords(now)
      }
      catch (err) {
        log.error('[dcw] 回退评估异常(已隔离):', err)
      }
    }
    if (now - this.lastDriftPollAt >= 30_000) {
      this.lastDriftPollAt = now
      // 延迟加载避免状态基类/看门狗之间循环依赖；只读检测，绝不写设备。
      void import('../drift-watchdog')
        .then(async ({ pollDriftWatchdog, getAllLineDriftStates }) => {
          await pollDriftWatchdog({
            byId: id => this.repo.byId(id),
            readNow: (id: string) => (this as unknown as { readNow: (nodeId: string) => Promise<{ ok: boolean, value: number | null, message: string }> }).readNow(id),
          }, now)
          for (const drift of Object.values(getAllLineDriftStates())) {
            this.broadcast?.('dcw.line.drift', { lineId: drift.lineId, drift })
          }
        })
        .catch((err: unknown) => log.error('[dcw] 漂移看门狗异常(已隔离):', err))
    }
  }

  protected syncRuntimes(): void {
    const live = new Set<string>()
    for (const node of this.repo.all()) {
      live.add(node.id)
      if (!this.runtimes.has(node.id)) {
        this.runtimes.set(node.id, new DcwNodeRuntime(node, this.host))
      }
    }
    for (const id of [...this.runtimes.keys()]) {
      if (!live.has(id)) this.runtimes.delete(id)
    }
  }

  // ---------- 网关服务面(runtime host)----------

  protected host = {
    running: () => this.running,
    defaults: () => ({ holdIntervalMs: 0, readIntervalMs: DEFAULT_READ_INTERVAL_MS }),
    lineActive: (lineId: string) => {
      const active = getSamplingLineRun(lineId)
      const run = active && getDcwRecipeRepo().runById(active.runId)
      return !!run && !run.endedAt && run.lineId === lineId && getDcwLineRepo().controlModeOf(lineId) !== 'observe'
    },
    executeWrite: async (node: DcwNode, eng: number, tolerance: number, recipeRunId: string | null, executionScope?: ExecutionScope, onDriverStart?: () => void, meta?: DcwWriteMeta) =>
      this.executeWrite(node, eng, tolerance, recipeRunId, executionScope, onDriverStart, meta),
    executeRead: async (node: DcwNode) => this.executeRead(node),
  }
}
