/**
 * DaqControllerFrames —— 帧缓冲:检索、淘汰、内容与点列
 * (拆分层,承 DaqControllerViews;方法体与原文件逐行一致)
 */
import { DaqControllerViews } from './views'
import type { DaqFrameRecord, DaqFrameRow } from '../storage/tsdb-port'
import { getObjectStore } from '../objectstore'
import { getTsdb, waitForTsdb } from '../storage'
import { getDcwNodeRepo } from '../../dcw/dcw-node.repo'
import { AppError } from '../../../../utils/errors'

export abstract class DaqControllerFrames extends DaqControllerViews {
  /**
   * 帧查询的「内存读穿透」索引 —— 帧先入 frameBuffer 再广播 thumbUrl(contentUrl),
   * TSDB 为 500ms 防抖异步刷盘,收到 WS 立刻回查会在落库前 404,故查询侧先看 buffer。
   *
   * 为什么要有索引:早先 frameContent 直接线性扫 frameBuffer,而 frames() 更糟 ——
   * 它对每个 pending 行都调一次 framesFromBuffer(),即**在 O(n) 的外层里再套 O(n) 的全扫**
   * (n = FRAME_BUFFER_CAP = 2000):突发写入后缓冲全满时,单次 REST 查询 ≈ 4×10⁶ 次迭代
   * + 2000 次多余对象构造,而它和 250ms 采样 sweep 跑在同一个事件循环上。
   *
   * 现在:byNode 按节点分桶(范围查询只扫该节点的行),byKey 给出 (nodeId, tsMs) 的 O(1) 命中。
   * 两个索引与 frameBuffer 严格同生命周期 —— 所有 push/淘汰/flush 都必须经下面的私有方法,
   * 不允许直接操作 frameBuffer,否则索引会与缓冲漂移(表现为"刚采到的帧查不到")。
   */
  protected readonly frameByNode = new Map<string, DaqFrameRow[]>()
  protected readonly frameByKey = new Map<string, DaqFrameRow>()

  /** 帧索引键((nodeId, tsMs) 唯一:同一节点同一毫秒只会有一帧) */
  protected static frameKey(nodeId: string, tsMs: number): string {
    return `${nodeId}@${tsMs}`
  }

  /** 入缓冲 + 同步三处索引 */
  protected pushFrame(row: DaqFrameRow): void {
    this.frameBuffer.push(row)
    const key = DaqControllerFrames.frameKey(row.nodeId, row.tsMs)
    this.frameByKey.set(key, row)
    const bucket = this.frameByNode.get(row.nodeId)
    if (bucket) bucket.push(row)
    else this.frameByNode.set(row.nodeId, [row])
  }

  /** 淘汰最旧若干行,并同步清理索引(避免索引持有已淘汰行的强引用 → 内存泄漏) */
  protected evictFrames(keepLast: number): number {
    const excess = this.frameBuffer.length - keepLast
    if (excess <= 0) return 0
    const dropped = this.frameBuffer.splice(0, excess)
    for (const row of dropped) {
      const key = DaqControllerFrames.frameKey(row.nodeId, row.tsMs)
      // 同键只可能有一行;但仍比对引用,防同毫秒重采覆盖后误删新行
      if (this.frameByKey.get(key) === row) this.frameByKey.delete(key)
      const bucket = this.frameByNode.get(row.nodeId)
      if (!bucket) continue
      const idx = bucket.indexOf(row)
      if (idx >= 0) bucket.splice(idx, 1)
      if (bucket.length === 0) this.frameByNode.delete(row.nodeId)
    }
    return dropped.length
  }

  /** 取走全部帧(刷盘用)并清空索引 */
  protected drainFrames(): DaqFrameRow[] {
    if (this.frameBuffer.length === 0) return []
    const batch = this.frameBuffer.splice(0, this.frameBuffer.length)
    this.frameByNode.clear()
    this.frameByKey.clear()
    return batch
  }

  /** 单行 → 对外记录(纯映射,不做任何扫描) */
  protected static toFrameRecord(r: DaqFrameRow): DaqFrameRecord {
    return {
      at: r.tsMs,
      kind: r.kind,
      points: r.kind === 'vector' ? DaqControllerFrames.pointsFromMeta(r.meta) : undefined,
      metrics: r.metrics,
      meta: r.meta,
      deviceBindingId: r.deviceBindingId ?? null,
      lineId: r.lineId ?? null,
      productId: r.productId ?? null,
      recipeId: r.recipeId ?? null,
      runId: r.runId ?? null,
    }
  }

  /** (nodeId, tsMs) 精确命中未刷盘帧;O(1) */
  protected bufferedFrameAt(id: string, tsMs: number): DaqFrameRow | undefined {
    return this.frameByKey.get(DaqControllerFrames.frameKey(id, tsMs))
  }

  /** 向量点列从 meta.points 还原(与 TSDB adapter 同规则:非数组/空/越界/非数值 → undefined) */
  protected static pointsFromMeta(meta: Record<string, unknown>): number[] | undefined {
    const p = meta.points
    if (!Array.isArray(p) || p.length === 0 || p.length > 4096) return undefined
    return p.every(x => Number.isFinite(Number(x))) ? p.map(Number) : undefined
  }

  /**
   * 帧数据面的节点解析(H5,2026-11-03):
   * DAQ 节点优先;mes-rest 数控节点同样可用 —— MES 图像/向量帧经
   * mes_bridge / archiveMesImageRows 以**源点位 id** 写入 daq_frames,
   * 图像检索面(frames API / frameContent)与 DAQ CCD 完全同一路径。
   * 返回 null = 未知节点(404),不把任意 id 当合法命名空间。
   */
  protected nodeOfFrames(id: string): { lineId: string } | null {
    const n = this.repo.byId(id)
    if (n) return { lineId: n.lineId ?? '' }
    const dcw = getDcwNodeRepo().byId(id)
    if (dcw && dcw.driver === 'mes-rest') return { lineId: dcw.lineId ?? '' }
    return null
  }

  /**
   * 节点/帧命名空间的产线归属(API 权限面前移用):
   * DAQ 节点 → 节点产线;MES 点位(桥接帧)→ 所属产线;未知 → null。
   * 权限判定必须拿真实产线,不能因"不是 DAQ 节点"退化成无产线口径。
   */
  async lineIdOf(id: string): Promise<string | null> {
    const n = this.nodeOfFrames(id)
    return n ? n.lineId : null
  }

  /** 节点帧历史(v2:向量/图像元数据;像素按需经 frameContent 从对象存储取) */
  async frames(id: string, opts: { fromMs?: number, toMs?: number, kind?: 'vector' | 'image', limit?: number }) {
    this.ensureLoop()
    const node = this.nodeOfFrames(id)
    if (!node) throw new AppError(404, 'NOT_FOUND', `数采节点不存在: ${id}`)
    const toMs = opts.toMs ?? Date.now()
    const fromMs = opts.fromMs ?? 0
    const limit = Math.min(Math.max(opts.limit ?? 100, 1), 1000)
    // 先取本线缓冲快照，避免等待查询期间刷盘清空；同毫秒重复帧以落库记录为准。
    const byTime = new Map<number, DaqFrameRecord>()
    for (const r of this.frameByNode.get(id) ?? []) {
      if ((r.lineId ?? '') !== node.lineId || (opts.kind != null && r.kind !== opts.kind)
        || r.tsMs < fromMs || r.tsMs > toMs || byTime.has(r.tsMs)) continue
      byTime.set(r.tsMs, DaqControllerFrames.toFrameRecord(r))
    }
    await waitForTsdb()
    const rows = await getTsdb().queryFrames(id, { ...opts, lineId: node.lineId, fromMs, toMs, limit })
    if (this.nodeOfFrames(id)?.lineId !== node.lineId) throw new AppError(404, 'NOT_FOUND', `数采节点已变更: ${id}`)
    for (const r of rows) {
      if ((r.lineId ?? '') === node.lineId) byTime.set(r.at, r)
    }
    return [...byTime.values()].sort((a, b) => b.at - a.at).slice(0, limit)
  }

  /** 帧内容(图像主图/缩略图;从对象存储读取后由 REST 流式返回) */
  async frameContent(id: string, tsMs: number, thumb: boolean): Promise<{ data: Buffer, mime: string }> {
    this.ensureLoop()
    const node = this.nodeOfFrames(id)
    if (!node) throw new AppError(404, 'NOT_FOUND', `数采节点不存在: ${id}`)
    // 内置模式下图像文件和索引是分开写入的。首次返回内容前确认索引已提交，
    // 否则只读到内存里的元数据，进程异常退出后同一 URL 会立即变成 404。
    const buffered = this.bufferedFrameAt(id, tsMs)
    const local = getTsdb().backend === 'sqlite-emulated'
    const sameLine = buffered && (buffered.lineId ?? '') === node.lineId
    let row: DaqFrameRecord | undefined
    if (!local && sameLine) row = DaqControllerFrames.toFrameRecord(buffered)
    else {
      // 刷盘期间行已经从内存索引取走，等共享的写入结束再回查，避免短暂的空窗。
      if (local && (sameLine || this.tsdbWriting)) await this.flushBufferedWrites()
      await waitForTsdb()
      const rows = await getTsdb().queryFrames(id, { lineId: node.lineId, fromMs: tsMs - 1, toMs: tsMs + 1, limit: 5 })
      row = rows.find(r => r.at === tsMs && (r.lineId ?? '') === node.lineId)
    }
    if (!row || row.kind !== 'image' || this.nodeOfFrames(id)?.lineId !== node.lineId) throw new AppError(404, 'NOT_FOUND', `帧不存在: ${id}@${tsMs}`)
    // H5:外部归档帧(MES 图像)没有缩略图 —— thumb=1 时回退主图,
    // 不让"缩略图缺失"把可用的主图变成 404。
    const key = (thumb ? (row.meta.thumbKey ?? row.meta.objectKey) : row.meta.objectKey) as string | undefined
    if (!key) throw new AppError(404, 'NOT_FOUND', `帧对象缺失: ${id}@${tsMs}`)
    const data = await getObjectStore().get(String(key))
    if (this.nodeOfFrames(id)?.lineId !== node.lineId) throw new AppError(404, 'NOT_FOUND', `帧不存在: ${id}@${tsMs}`)
    return { data, mime: typeof row.meta.mime === 'string' ? row.meta.mime : 'image/png' }
  }
}
