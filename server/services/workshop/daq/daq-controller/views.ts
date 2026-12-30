/**
 * DaqControllerViews —— 视图投影 / 状态与广播装配 / 队列重挂
 * (拆分层,承 DaqControllerTsdbTwin;方法体与原文件逐行一致)
 */
import { AppError } from '../../../../utils/errors'
import { DaqControllerTsdbTwin } from './tsdb-twin'
import type { AepDaqControllerState, AepDaqNodeChange, DaqNodeView } from '../../../../../shared/daq-protocol'
import { isLiveReading, readingState } from '../../../../../shared/daq-state'
import type { BroadcastFn } from './types'
import type { DaqNode } from '../daq-node'
import { g_queueLost, log } from './helpers'
import { getDaqQueue } from '../bus'
import { getDaqHostPorts } from '../host-ports'
import { getTsdb, waitForTsdb } from '../storage'
import { queryLatest } from '../storage/latest-window'

/** 持久化样本统计的复用窗(ms):30s 内重复读取状态不重复 COUNT 全表 */
const PERSISTED_STATS_TTL_MS = 30_000

export abstract class DaqControllerViews extends DaqControllerTsdbTwin {
  protected emitNodeChanged(op: AepDaqNodeChange['op'], node: DaqNode | null): void {
    const payload: AepDaqNodeChange = { op, node: node ? node.toView() : null }
    this.broadcast?.('daq.node.changed', payload)
  }

  protected emitController(): void {
    this.broadcast?.('daq.controller', this.controllerState())
  }

  /** ws.ts 的 broadcastSceneEvent 在此装配(daq 路由模块加载时调用一次) */
  setBroadcast(fn: BroadcastFn | null): void {
    this.broadcast = fn
  }

  /** minIntervalMs / alarmsRaised / framesStored 都是本方法**实际返回**的字段,但 AepDaqControllerState
   *  未收录(协议类型与实现漂移):minIntervalMs 被前端 useDaqStream 消费,alarmsRaised 被
   *  server/api/metrics.ts 消费(framesStored 供管线指标展示)。这里按实现补齐返回面 —— 见报告。 */
  controllerState(): AepDaqControllerState & { minIntervalMs: number, alarmsRaised: number, framesStored: number, produced?: number, consumed?: number, dropped?: number, samplesStored?: number, samplesStoredSession?: number, tsdbDropped?: number } {
    const nodes = this.repo.all()
    const lineRun = getDaqHostPorts()?.lineRun
    const now = Date.now()
    let nodesOnline = 0
    if (this.running && lineRun) {
      for (const node of nodes) {
        if (!node.enabled || !node.lineId) continue
        if (isLiveReading(readingState(node, !!lineRun.activeRun(node.lineId), this, now))) nodesOnline++
      }
    }
    return {
      running: this.running,
      defaultIntervalMs: this.defaultIntervalMs,
      minIntervalMs: this.minIntervalMs,
      defaultPublishIntervalMs: this.defaultPublishIntervalMs,
      minPublishIntervalMs: this.minPublishIntervalMs,
      queryDisplayIntervalMs: this.queryDisplayIntervalMs,
      minQueryDisplayIntervalMs: this.minQueryDisplayIntervalMs,
      nodesTotal: nodes.length,
      nodesOnline,
      produced: this.producedCount,
      consumed: this.consumedCount,
      // 产消差包含在途帧，也可能混入其他 MQTT 发布者；只统计已确认丢弃，写库失败另列。
      dropped: this.publishFailed + g_queueLost() + this.lateDropped,
      // samplesStored/framesStored = 已持久化累计总量(重启后从时序库真实行数恢复,不从 0 开始);
      // 时序库尚未加载完成时回退为进程内计数,加载后即跨重启累计。
      samplesStored: this.persistedSampleTotal ?? this.storedCount,
      samplesStoredSession: this.storedCount,
      tsdbDropped: this.tsdbDropped,
      alarmsRaised: this.alarmsRaised,
      framesStored: this.persistedFramesTotal ?? this.framesStored,
    }
  }

  /** 从时序库刷新「已持久化样本/帧总量」(跨进程重启累计;仪表盘「累计采集样本」/控制卡「入库」口径)。
   *  TTL 内复用上次结果(force 强制刷新);失败只记日志并保留上次值,不阻塞采集。 */
  async refreshPersistedStats(opts: { force?: boolean } = {}): Promise<void> {
    if (this.persistedStatsInflight) return this.persistedStatsInflight
    if (!opts.force && this.persistedStatsAt > 0 && Date.now() - this.persistedStatsAt < PERSISTED_STATS_TTL_MS) return
    const run = (async () => {
      try {
        await waitForTsdb()
        const tsdb = getTsdb()
        if (typeof tsdb.persistedStats !== 'function') return
        const st = await tsdb.persistedStats()
        this.persistedSampleTotal = st.totalSamples
        this.persistedFramesTotal = st.totalFrames
        this.persistedStatsAt = Date.now()
      }
      catch (err) {
        log.warn('[daq] 持久化样本统计刷新失败(保留上次值):', err instanceof Error ? err.message : err)
      }
      finally {
        this.persistedStatsInflight = null
      }
    })()
    this.persistedStatsInflight = run
    return run
  }

  /** infra 重连后重挂消费者到新队列实例(MQTT↔进程内切换) */
  async reattachQueue(): Promise<void> {
    this.pipelineReady = false
    const queue = await getDaqQueue()
    this.queueUnsub?.()
    this.queueUnsub = queue.consume(env => this.onSampleFromQueue(env))
    this.pipelineReady = true
  }

  // ---------- 查询 ----------

  listViews(): DaqNodeView[] {
    this.ensureLoop()
    return this.repo.all().map(n => n.toView())
  }

  byId(id: string): DaqNode | undefined {
    return this.repo.byId(id)
  }

  /** 节点历史(时序库查询透传;raw 或 bucket 聚合形态)。
   *  实时面固定取**窗口末尾** limit 段(tail):样本/趋势/Agent 都按「末元素=最新」消费,
   *  窗口超 limit 时不能拿最旧段冒充最新(2026-10-27 MQTT 审计实测的静默说谎)。 */
  async samples(id: string, opts: { fromMs?: number, toMs?: number, bucketMs?: number, limit?: number, lineId?: string, productId?: string, recipeId?: string, runId?: string }) {
    this.ensureLoop()
    await waitForTsdb()
    const node = this.repo.byId(id)
    if (!node) throw new AppError(404, 'NOT_FOUND', `数采节点不存在: ${id}`)
    return queryLatest(getTsdb(), id, opts)
  }
}
