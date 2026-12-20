/**
 * daq_export —— 可见数采节点(直接绑定 ∪ 频道绑线只读面)的**全量原始时序**导出
 * (CSV + 节点映射 manifest.json)。
 *
 * 与 daq_query(文本统计面)/diag-bridge 快照(5s 降采样单 CSV)互补:本工具把
 * Agent 自选节点的**逐样本完整时序**分页拉全,落盘到数据目录
 * `<dataDir>/daq-exports/<exportId>/`,并附 manifest.json(节点映射/单位量程/
 * 语义描述/产线-产品-配方-批次上下文/报警统计),供:
 *   - diag-bridge 的 diag_run(export_id=…)上传 IDD 做深度根因诊断;
 *   - Channel 下 worker(harness agent)直接按目录绝对路径读全量数据做分析。
 * 导出核心 exportDaqDataset 不依赖仓储单例(readPoints/nodeOf 注入),单测可全内存构造。
 */
import { createHash, randomBytes } from 'node:crypto'
import { closeSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import { ensureDataDir } from '@/shared/config/home.mjs'
import { getTsdb } from '../../daq/storage/index'
import { findDaqTemplate } from '../../daq/daq-templates'
import { getAgentNodeBindingRepo } from '../node-bindings.repo'
import { getDaqNodeRepo } from '../../daq/daq-node.repo'
import { getActiveLineRun } from '../../dcw/line-run'
import { getDcwLineRepo } from '../../dcw/dcw-line.repo'
import { getDcwController } from '../../dcw/dcw-controller'
import { getDcwRecipeRepo } from '../../dcw/dcw-recipe.repo'
import { channelBoundLineId } from './ops-tools'
import type { ChannelSessionExecutionScope } from '../host-tool-bridge/types'
import { settingOf } from '../../settings'
import { resolveWorkspaceExportDir } from '../../sessions/workspace-export'
import { PAGE_LIMIT, exportPagesPerNode, exportWindowMaxH, exportWindowMaxMs } from '../../daq/export-limits'

const MAX_TOTAL_ROWS = 4_000_000 // 单次导出总行数护栏(磁盘与上传体量)
const MAX_FRAMES_PER_NODE = 200 // 帧节点单次导出默认帧数上限(可用 max_frames 显式提高,≤硬上限)
const MAX_FRAMES_HARD_CAP = 2000 // 单节点单次导出帧数硬上限(防图像原文件体量失控)
const RETAIN_EXPORTS = 50 // 数据目录保留策略:只留最近 50 个导出(全量时序体量大,防无限增长)

export interface ExportNodeMeta {
  id: string
  name: string
  unit: string
  lineId: string
  min?: number
  max?: number
  warnLow?: number | null
  warnHigh?: number | null
  intervalMs?: number | null
  decimals?: number
  semantics?: string
  /** 信号形态(vector/image=帧节点:导出帧文件而非标量 CSV;缺省 scalar) */
  signalKind?: 'scalar' | 'vector' | 'image'
  /** 向量布局/逐点语义(导出 manifest 与 README,离线分析可读) */
  vector?: { points: number, min: number, max: number, axis?: string, pointUnit?: string, pointLabelPrefix?: string, pointIndexBase?: 0 | 1, labels?: string[] }
}

export interface ExportLineContext {
  lineId: string
  lineName: string
  description?: string
  runId?: string
  productId?: string
  productName?: string
  recipeId?: string
  recipeName?: string
  recipeVersion?: number
  daqWindows?: Array<{ nodeId: string, min?: number | null, max?: number | null }>
}

export interface DaqExportResult {
  exportId: string
  dir: string
  manifest: Record<string, unknown>
  files: Array<{ nodeId: string, file: string, rows: number }>
  totalRows: number
  truncated: string[]
  /** merge 模式产物:多节点按秒对齐的多参数宽表 CSV(绝对路径) */
  mergedFile?: string
}

/** merge 模式:多节点样本按秒取整就近对齐为多参数宽表(列名=节点名),供 IDD 等 CSV 分析服务直接消费 */
function writeMergedCsv(dir: string, files: DaqExportResult['files'], nodeOf: (id: string) => ExportNodeMeta | undefined): string | null {
  if (files.length === 0) return null
  const series = files.map((f) => {
    const raw = readFileSync(join(dir, f.file), 'utf8').trim().split(/\r?\n/).slice(1)
    const pts = raw.map((l) => {
      const cols = l.split(',')
      return { sec: Math.round(Number(cols[1]) / 1000), v: Number(cols[2]) }
    }).filter(p => Number.isFinite(p.sec) && Number.isFinite(p.v))
    const name = (nodeOf(f.nodeId)?.name ?? f.nodeId).replace(/[",\r\n]/g, ' ').trim() || f.nodeId
    return { id: f.nodeId, name, pts }
  })
  const base = series.reduce((a, b) => (b.pts.length > a.pts.length ? b : a), series[0]!)
  if (!base || base.pts.length === 0) return null
  const lookups = series.map((s) => {
    const m = new Map<number, number>()
    for (const p of s.pts) if (!m.has(p.sec)) m.set(p.sec, p.v)
    return m
  })
  const rows: string[] = [csvCell('time') + ',' + series.map(s => csvCell(`${s.name}(${s.id})`)).join(',')]
  for (const p of base.pts) {
    const vals = lookups.map((m) => {
      const v = m.get(p.sec) ?? m.get(p.sec - 1) ?? m.get(p.sec + 1)
      return v === undefined ? '' : fmtNum(v)
    })
    rows.push([csvCell(new Date(p.sec * 1000).toISOString()), ...vals.map(csvCell)].join(','))
  }
  const out = join(dir, 'merged.csv')
  writeFileSync(out, rows.join('\r\n'), 'utf8')
  return out
}

/** 数值格式化(6 位小数去尾零;非有限值 → 空串) */
function fmtNum(v: number | undefined | null): string {
  if (typeof v !== 'number' || !Number.isFinite(v)) return ''
  return String(Math.round(v * 1e6) / 1e6)
}

/** CSV 单元格转义 */
function csvCell(v: unknown): string {
  const s = String(v ?? '')
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

/** 节点 id → 安全文件名(路径穿越防护;id 本身已由白名单校验,这里兜底) */
function safeFileId(id: string): string {
  return id.replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 80) || 'node'
}

/** 帧记录(导出注入面:与 tsdb.queryFrames 返回形状一致) */
export interface ExportFrameRow {
  at: number
  kind: 'vector' | 'image'
  points?: number[]
  meta?: Record<string, unknown>
  metrics?: Record<string, number>
  lineId?: string | null
  productId?: string | null
  recipeId?: string | null
  runId?: string | null
}

/** H3:导出 CSV 的环境/工况列(行级批次归属,免人工对表) */
export interface ExportContextCols {
  lineId: string
  runId: string
  productId: string
  recipeId: string
}

export interface ExportContextResolver {
  /** 按 (line,node,ts) 解析行级工况;窗口/程序性空值返回 null */
  of(lineId: string, nodeId: string, tsMs: number): ExportContextCols | null
}

/**
 * 行级工况解析器(H3):用配方批次的 [startedAt, endedAt] 窗口给每个样本定位
 * run/product/recipe。TSDB 原始点不带打标列,而批次窗口是平台内唯一权威时间轴
 * (数据入库时的打标也按同一窗口),因此用窗口回填与直接读打标列语义一致。
 *
 * 性能:导出按节点顺序、时间升序推进;每 (line,node) 一个游标只前进不回退,
 * 单节点 O(rows + runs),不会退化成 O(rows × runs)。
 */
export function createRunContextResolver(now = Date.now()): ExportContextResolver {
  const byLine = new Map<string, Array<{ from: number, to: number, runId: string, productId: string, recipeId: string }>>()
  try {
    for (const r of getDcwRecipeRepo().listRuns()) {
      const from = Date.parse(r.startedAt)
      if (!Number.isFinite(from)) continue
      const to = r.endedAt ? Date.parse(r.endedAt) : now
      if (!Number.isFinite(to) || to < from) continue
      const arr = byLine.get(r.lineId) ?? []
      arr.push({ from, to, runId: r.id, productId: r.productId, recipeId: r.recipeId })
      byLine.set(r.lineId, arr)
    }
    for (const arr of byLine.values()) arr.sort((a, b) => a.from - b.from)
  }
  catch { /* 批次仓不可用 → 全部空列 */ }
  const cursor = new Map<string, number>()
  return {
    of(lineId, nodeId, tsMs) {
      if (!lineId) return null
      const arr = byLine.get(lineId)
      if (!arr || arr.length === 0) return null
      const key = `${lineId}\u0000${nodeId}`
      let i = cursor.get(key) ?? 0
      while (i + 1 < arr.length && arr[i + 1]!.from <= tsMs) i++
      cursor.set(key, i)
      const w = arr[i]
      if (!w || tsMs < w.from || tsMs > w.to) return null
      return { lineId, runId: w.runId, productId: w.productId, recipeId: w.recipeId }
    },
  }
}

/** mime → 文件扩展名(未知 mime 兜底 bin) */
function mimeExt(mime: string): string {
  if (mime.includes('png')) return 'png'
  if (mime.includes('jpeg') || mime.includes('jpg')) return 'jpg'
  if (mime.includes('webp')) return 'webp'
  if (mime.includes('bmp')) return 'bmp'
  if (mime.includes('gif')) return 'gif'
  return 'bin'
}

/** 近零的 6 位小数取整(统计与 CSV 保持同一显示精度) */
function round6(v: number): number {
  return Number(v.toFixed(6))
}

interface Aggregate { count: number, min: number, max: number, mean: number, m2: number, last: number }

function newAggregate(): Aggregate {
  return { count: 0, min: Number.POSITIVE_INFINITY, max: Number.NEGATIVE_INFINITY, mean: 0, m2: 0, last: 0 }
}

function pushAggregate(agg: Aggregate, value: number): void {
  if (!Number.isFinite(value)) return
  agg.count += 1
  const delta = value - agg.mean
  agg.mean += delta / agg.count
  agg.m2 += delta * (value - agg.mean)
  if (value < agg.min) agg.min = value
  if (value > agg.max) agg.max = value
  agg.last = value
}

/** Welford 汇总:min/max/mean/样本标准差(n-1)/last;count=0 返回 null */
function aggregateSummary(agg: Aggregate): { count: number, min: number, max: number, mean: number, stddev: number, last: number } | null {
  if (agg.count === 0) return null
  return {
    count: agg.count,
    min: round6(agg.min),
    max: round6(agg.max),
    mean: round6(agg.mean),
    stddev: agg.count > 1 ? round6(Math.sqrt(agg.m2 / (agg.count - 1))) : 0,
    last: round6(agg.last),
  }
}

function pushFrameMetrics(aggs: Map<string, Aggregate>, metrics: Record<string, number> | undefined): void {
  if (!metrics) return
  for (const [key, value] of Object.entries(metrics)) {
    if (!Number.isFinite(value)) continue
    let agg = aggs.get(key)
    if (!agg) {
      agg = newAggregate()
      aggs.set(key, agg)
    }
    pushAggregate(agg, value)
  }
}

function metricSummaryOf(aggs: Map<string, Aggregate>): Record<string, ReturnType<typeof aggregateSummary>> {
  const out: Record<string, ReturnType<typeof aggregateSummary>> = {}
  for (const [key, agg] of aggs) out[key] = aggregateSummary(agg)
  return out
}

/**
 * 帧节点导出:向量 → 单 CSV 长表(ts_iso,ts_ms,point_index,value);
 * 图像 → frames/<nodeId>/ 下逐帧原文件(对象存储取回)+ 清单行。
 * 返回 manifest 节点条目;readFrameContent 失败按丢帧计数不阻断。
 */
async function exportFrames(
  dir: string,
  meta: ExportNodeMeta,
  frames: ExportFrameRow[],
  readFrameContent: (nodeId: string, at: number) => Promise<{ data: Buffer, mime: string } | null>,
  truncated: boolean,
  withContext = false,
): Promise<Record<string, unknown>> {
  const id = meta.id
  if (meta.signalKind === 'vector') {
    const rows: string[] = [withContext
      ? 'ts_iso,ts_ms,point_index,value,line_id,run_id,product_id,recipe_id'
      : 'ts_iso,ts_ms,point_index,value']
    let n = 0
    const pointAgg = newAggregate()
    const metricAggs = new Map<string, Aggregate>()
    let totalPoints = 0
    let minPoints = Number.POSITIVE_INFINITY
    let maxPoints = 0
    for (const f of frames) {
      const pts = f.points ?? []
      if (pts.length > 0) {
        totalPoints += pts.length
        if (pts.length < minPoints) minPoints = pts.length
        if (pts.length > maxPoints) maxPoints = pts.length
      }
      const ctx = withContext
        ? [csvCell(f.lineId ?? meta.lineId), csvCell(f.runId ?? ''), csvCell(f.productId ?? ''), csvCell(f.recipeId ?? '')]
        : []
      for (let i = 0; i < pts.length; i++) {
        pushAggregate(pointAgg, pts[i]!)
        rows.push([new Date(f.at).toISOString(), f.at, i, fmtNum(pts[i]!), ...ctx].map(csvCell).join(','))
      }
      pushFrameMetrics(metricAggs, f.metrics)
      n += 1
    }
    const fileRel = `frames/${safeFileId(id)}.csv`
    const vectorBody = rows.join('\r\n')
    writeFileSync(join(dir, fileRel), vectorBody, 'utf8')
    const vectorSha256 = createHash('sha256').update(vectorBody, 'utf8').digest('hex')
    const pointStats = aggregateSummary(pointAgg)
    return {
      id, name: meta.name, kind: 'vector', line_id: meta.lineId,
      semantics: meta.semantics || '', unit: meta.unit,
      file: fileRel, frames: n, points: rows.length - 1,
      sha256: vectorSha256,
      value_range_observed: pointStats ? { min: pointStats.min, max: pointStats.max } : null,
      state_summary: {},
      time_range: n > 0 ? { first_at: frames[0]!.at, last_at: frames[frames.length - 1]!.at } : null,
      stats: {
        frames: n,
        points_total: totalPoints,
        points_per_frame: n > 0 ? { min: minPoints === Number.POSITIVE_INFINITY ? 0 : minPoints, max: maxPoints, mean: round6(totalPoints / n) } : null,
        point_values: pointStats,
      },
      ...(meta.vector ? { vector: meta.vector } : {}),
      metrics_summary: metricSummaryOf(metricAggs),
      ...(withContext ? { context_columns: ['line_id', 'run_id', 'product_id', 'recipe_id'] } : {}),
      ...(truncated ? { truncated: true } : {}),
    }
  }
  // image:逐帧取回对象存储原文件落盘
  const nodeDirRel = `frames/${safeFileId(id)}`
  const nodeDir = join(dir, nodeDirRel)
  mkdirSync(nodeDir, { recursive: true })
  let saved = 0
  let totalBytes = 0
  const files: string[] = []
  let mimeSeen = ''
  const mimeCounts: Record<string, number> = {}
  const metricAggs = new Map<string, Aggregate>()
  for (const f of frames) {
    pushFrameMetrics(metricAggs, f.metrics)
    try {
      const content = await readFrameContent(id, f.at)
      if (!content || content.data.length === 0) continue
      const ext = mimeExt(content.mime)
      const rel = `${nodeDirRel}/${f.at}.${ext}`
      writeFileSync(join(dir, rel), content.data)
      files.push(rel)
      mimeSeen = mimeSeen || content.mime
      mimeCounts[content.mime] = (mimeCounts[content.mime] ?? 0) + 1
      totalBytes += content.data.length
      saved += 1
    }
    catch { /* 单帧取回失败不阻断导出 */ }
  }
  return {
    id, name: meta.name, kind: 'image', line_id: meta.lineId,
    semantics: meta.semantics || '', unit: meta.unit,
    dir: nodeDirRel, frames: frames.length, saved,
    missing: frames.length - saved,
    total_bytes: totalBytes,
    mime: mimeSeen || 'image/png',
    mime_counts: mimeCounts,
    files,
    time_range: frames.length > 0 ? { first_at: frames[0]!.at, last_at: frames[frames.length - 1]!.at } : null,
    stats: {
      frames: frames.length,
      saved,
      missing: frames.length - saved,
      total_bytes: totalBytes,
    },
    metrics_summary: metricSummaryOf(metricAggs),
    ...(truncated ? { truncated: true } : {}),
  }
}

/**
 * 导出核心:逐节点分页拉全原始时序 → 每节点一份 CSV + manifest.json。
 * readPoints/nodeOf 由调用方注入(tsdb 取数与节点元数据),本函数只管取数、落盘与清单。
 * 帧节点(signalKind=vector/image)走 readFrames/readFrameContent 导出帧文件。
 */
export async function exportDaqDataset(opts: {
  targets: string[]
  nodeOf: (id: string) => ExportNodeMeta | undefined
  readPoints: (nodeId: string, win: { fromMs: number, toMs: number, limit: number }) => Promise<Array<{ at: number, value?: number, state?: string }>>
  fromMs: number
  toMs: number
  title?: string
  note?: string
  lines?: ExportLineContext[]
  rootDir?: string
  /** 指定绝对导出目录(工作目录直出):直接写入该目录,不追加 exportId 子目录、不做数据目录保留清理。 */
  destDir?: string
  now?: () => number
  /** Merge mode: emit a multi-node aligned wide table. */
  merge?: boolean
  /** Query scalar samples with trusted product tags; required for Session exports. */
  readTaggedPage?: (nodeId: string, win: { fromMs: number, toMs: number, limit: number, lineId: string, productId: string }) => Promise<Array<{ at: number, value?: number, state?: string }>>
  /** Query frame rows with trusted product tags; required for Session exports with frame nodes. */
  readTaggedFrames?: (nodeId: string, win: { fromMs: number, toMs: number, limit: number, lineId: string, productId: string }) => Promise<ExportFrameRow[]>
  /** Frame-node data and optional image blob reader. */
  readFrames?: (nodeId: string, win: { fromMs: number, toMs: number, limit: number }) => Promise<ExportFrameRow[]>
  readFrameContent?: (nodeId: string, at: number) => Promise<{ data: Buffer, mime: string } | null>
  /** Upper-bound overrides (tests); defaults are 400 pages/node, 4M rows total. */
  caps?: { pagesPerNode?: number, totalRows?: number, framesPerNode?: number }
  /** Append line/run/product/recipe context columns; false preserves the legacy CSV schema. */
  withContext?: boolean
  contextOf?: (nodeId: string, lineId: string, tsMs: number) => ExportContextCols | null
  /** Server-verified, immutable Session scope; never populated from tool arguments. */
  sessionScope?: Pick<ChannelSessionExecutionScope, 'sessionId' | 'lineId' | 'productId'>
}): Promise<DaqExportResult> {
  const { targets, nodeOf, readPoints, fromMs, toMs, title, note, lines, rootDir, destDir } = opts
  if (!rootDir && !destDir) throw new Error('EXPORT_DIR_REQUIRED')
  const sessionScope = opts.sessionScope
  if (sessionScope && (!sessionScope.sessionId || !sessionScope.lineId || !sessionScope.productId)) throw new Error('SESSION_EXPORT_SCOPE_INVALID')
  if (sessionScope && !opts.readTaggedPage) throw new Error('SESSION_EXPORT_TAGGED_QUERY_UNAVAILABLE')
  if (sessionScope && !opts.readTaggedFrames) throw new Error('SESSION_EXPORT_TAGGED_FRAME_QUERY_UNAVAILABLE')
  const withContext = opts.withContext === true
  const contextHeader = 'line_id,run_id,product_id,recipe_id'
  const contextCellsOf = (nodeId: string, lineId: string, tsMs: number): string[] => {
    if (!withContext) return []
    const c = opts.contextOf?.(nodeId, lineId, tsMs) ?? null
    // 批次窗口外仍给 line_id(节点归属是配置事实,不是批次推断)
    return [c?.lineId || lineId, c?.runId ?? '', c?.productId ?? '', c?.recipeId ?? '']
  }
  const maxPages = opts.caps?.pagesPerNode ?? exportPagesPerNode()
  const maxTotal = opts.caps?.totalRows ?? MAX_TOTAL_ROWS
  const maxFrames = opts.caps?.framesPerNode ?? MAX_FRAMES_PER_NODE
  const now = opts.now ?? Date.now
  const exportId = `daqexp-${new Date(now()).toISOString().replace(/[-:T]/g, '').slice(0, 14)}-${randomBytes(3).toString('hex')}`
  const dir = destDir || join(rootDir!, exportId)
  const nodesDir = join(dir, 'nodes')
  mkdirSync(nodesDir, { recursive: true })
  const hasFrameReader = Boolean(opts.readFrames || opts.readTaggedFrames)
  if (hasFrameReader) mkdirSync(join(dir, 'frames'), { recursive: true })

  const files: DaqExportResult['files'] = []
  const truncated: string[] = []
  const nodeMetas: Array<Record<string, unknown>> = []
  let totalRows = 0

  for (const id of targets) {
    const meta = nodeOf(id)
    if (!meta) continue
    // 帧节点(vector/image):导出帧文件而非标量 CSV —— 标量管线的 readPoints 查不到
    // 帧(帧只入 daq_frames),按标量导出会得到零行假象
    if (meta.signalKind === 'vector' || meta.signalKind === 'image') {
      if (!hasFrameReader) {
        nodeMetas.push({ id: meta.id, name: meta.name, kind: meta.signalKind, line_id: meta.lineId, semantics: meta.semantics || '', file: '', frames: 0, note: '未提供帧取数器(readFrames),帧节点跳过' })
        continue
      }
      const frameLimit = maxFrames
      const frames: ExportFrameRow[] = []
      let hitFrameCap = false
      let cursorTo = toMs
      // tsdb.queryFrames 按时间 DESC 限流返回最新段;按 minAt-1 向过去翻页直到取尽窗口或触达 max_frames。
      // 旧实现单次 limit=max_frames 只拿最新段,窗口大于上限时静默丢掉更早帧(含向量轮廓)。
      const fetchFramePage = async (toMsArg: number, limitArg: number): Promise<ExportFrameRow[]> => {
        const pageRaw = sessionScope
          ? opts.readTaggedFrames
            ? await opts.readTaggedFrames(id, { fromMs, toMs: toMsArg, limit: limitArg, lineId: sessionScope.lineId, productId: sessionScope.productId })
            : null
          : await (opts.readFrames?.(id, { fromMs, toMs: toMsArg, limit: limitArg }) ?? Promise.resolve([]))
        if (pageRaw === null) throw new Error('SESSION_EXPORT_TAGGED_FRAME_QUERY_UNAVAILABLE')
        return Array.isArray(pageRaw) ? pageRaw : []
      }
      while (frames.length < frameLimit) {
        const reqLimit = Math.min(500, frameLimit - frames.length)
        const pageRaw = await fetchFramePage(cursorTo, reqLimit)
        if (pageRaw.length === 0) break
        const page = pageRaw.slice(0, reqLimit)
        frames.push(...page)
        const minAt = page.reduce((m, f) => Math.min(m, f.at), Number.POSITIVE_INFINITY)
        if (frames.length >= frameLimit) {
          if (pageRaw.length > reqLimit) hitFrameCap = true
          else if (Number.isFinite(minAt) && minAt > fromMs) hitFrameCap = (await fetchFramePage(minAt - 1, 1)).length > 0
          break
        }
        if (pageRaw.length < reqLimit) break
        if (!Number.isFinite(minAt) || minAt <= fromMs || minAt >= cursorTo) break
        cursorTo = minAt - 1
      }
      frames.sort((a, b) => a.at - b.at)
      if (hitFrameCap) truncated.push(id)
      const entry = await exportFrames(dir, meta, frames, opts.readFrameContent ?? (async () => null), hitFrameCap, withContext)
      nodeMetas.push(entry)
      totalRows += meta.signalKind === 'vector' ? (entry.points as number ?? 0) : (entry.saved as number ?? 0)
      continue
    }
    // 分页拉全 + **流式写盘**(H7,2026-11-03):旧实现把整节点点列攒进 Map 再一次性
    // 写文件,大窗口(数百万行)内存峰值 = 全量点;现在每页解出即写,内存只有一页。
    // 单查上限 PAGE_LIMIT,满页则以本页最大 ts+1 续拉(适配器无游标)。
    const fileRel = `nodes/${safeFileId(id)}.csv`
    const nodeBaseRows = totalRows
    const header = withContext ? `ts_iso,ts_ms,value,state,${contextHeader}` : 'ts_iso,ts_ms,value,state'
    let cursor = fromMs
    let pages = 0
    let hitCap = false
    let rows = 0
    let headerWritten = false
    let lastRowAt = -Infinity
    const stateCount: Record<string, number> = {}
    const valueAgg = newAggregate()
    let firstRowAt: number | null = null
    let minV = Number.POSITIVE_INFINITY
    let maxV = Number.NEGATIVE_INFINITY
    const fd = openSync(join(dir, fileRel), 'w')
    // P1 完整性(2026-11-14):写入即逐块算 sha256,manifest 落账;读取/上传前复核
    const fileHash = createHash('sha256')
    let wroteAny = false
    const writeLine = (line: string): void => {
      // 行间分隔(首行前不写,末行后不留空行):与旧 join('\r\n') 的字节契约一致
      const buf = Buffer.from(`${wroteAny ? '\r\n' : ''}${line}`, 'utf8')
      wroteAny = true
      fileHash.update(buf)
      let off = 0
      while (off < buf.length) off += writeSync(fd, buf, off, buf.length - off)
    }
    try {
      while (cursor <= toMs) {
        if (++pages > maxPages || totalRows >= maxTotal) {
          hitCap = true
          break
        }
        const page = sessionScope
          ? await opts.readTaggedPage!(id, { fromMs: cursor, toMs, limit: PAGE_LIMIT, lineId: sessionScope.lineId, productId: sessionScope.productId })
          : await readPoints(id, { fromMs: cursor, toMs, limit: PAGE_LIMIT })
        if (!Array.isArray(page) || page.length === 0) break
        let lastAt = cursor - 1
        for (const p of page) {
          if (!p || typeof p.at !== 'number' || p.at < cursor || p.at > toMs) continue
          if (p.at > lastAt) lastAt = p.at
          // 升序契约 + 去重:同页重复/迟到点不再写(旧 Map 实现是"后者覆盖",
          // 但适配器按 ts ASC 返回,重复只可能来自异常适配器,保留先出现者更诚实)
          if (p.at <= lastRowAt) continue
          if (typeof p.value !== 'number' && !p.state) continue
          const state = p.state || 'ok'
          if (typeof p.value === 'number' && Number.isFinite(p.value)) {
            pushAggregate(valueAgg, p.value)
            if (p.value < minV) minV = p.value
            if (p.value > maxV) maxV = p.value
          }
          stateCount[state] = (stateCount[state] ?? 0) + 1
          if (!headerWritten) {
            writeLine(header)
            headerWritten = true
          }
          const ctx = contextCellsOf(id, meta.lineId, p.at)
          writeLine([new Date(p.at).toISOString(), p.at, fmtNum(p.value), state, ...ctx].map(csvCell).join(','))
          if (firstRowAt == null) firstRowAt = p.at
          lastRowAt = p.at
          rows++
        }
        // 以「本节点累计 + 既有总量」赋值(逐页累加会把已计入的前页重复计数,
        // 导致 4M 总行护栏实际在 ~20 万行就触发 —— 评审 P1-8)
        totalRows = nodeBaseRows + rows
        if (page.length < PAGE_LIMIT || lastAt >= toMs) break
        if (lastAt < cursor) break // 适配器未按 fromMs 过滤的防御:避免死循环
        cursor = lastAt + 1
      }
      if (!headerWritten) writeLine(header) // 空结果也保留表头(下游按列名解析)
    }
    finally {
      closeSync(fd)
    }
    if (hitCap) truncated.push(id)

    files.push({ nodeId: id, file: fileRel, rows })
    nodeMetas.push({
      id: meta.id,
      name: meta.name,
      unit: meta.unit,
      line_id: meta.lineId,
      sha256: fileHash.digest('hex'),
      range: { min: meta.min ?? null, max: meta.max ?? null },
      warn: { low: meta.warnLow ?? null, high: meta.warnHigh ?? null },
      interval_ms: meta.intervalMs ?? null,
      decimals: meta.decimals ?? null,
      semantics: meta.semantics || '',
      file: fileRel,
      rows,
      value_range_observed: rows ? { min: Number(minV.toFixed(4)), max: Number(maxV.toFixed(4)) } : null,
      state_summary: stateCount,
      stats: {
        count: rows,
        first_at: firstRowAt,
        last_at: rows ? lastRowAt : null,
        value: aggregateSummary(valueAgg),
        state_summary: stateCount,
      },
      ...(withContext ? { context_columns: ['line_id', 'run_id', 'product_id', 'recipe_id'] } : {}),
    })
  }

  const exactRows = files.reduce((s, f) => s + f.rows, 0)
  const mergedFile = opts.merge ? writeMergedCsv(dir, files, nodeOf) : undefined
  const manifest: Record<string, unknown> = {
    schema: 'aw.daq-export/1',
    export_id: exportId,
    destination: destDir ? 'workspace' : 'data',
    created_at: new Date(now()).toISOString(),
    title: title || '',
    note: note || '',
    window: { from_ms: fromMs, to_ms: toMs, from: new Date(fromMs).toISOString(), to: new Date(toMs).toISOString() },
    lines: lines ?? [],
    nodes: nodeMetas,
    totals: { files: files.length, rows: exactRows },
    truncated_nodes: truncated,
    context: {
      enabled: withContext,
      columns: withContext ? ['line_id', 'run_id', 'product_id', 'recipe_id'] : [],
      note: withContext
        ? '行级工况列由批次窗口回填(与入库打标同一时间轴);批次窗口外为空。'
        : '未开启 context 列(保持 ts_iso,ts_ms,value,state 契约);需要行级批次归属时导出参数传 with_context=true。',
    },
    usage: 'nodes/ 下每标量节点一份全量原始时序 CSV(ts_iso,ts_ms,value,state[+可选环境列];无降采样);帧节点(vector/image)在 frames/ 下:向量=单 CSV 长表(ts_iso,ts_ms,point_index,value[+可选环境列]),图像=逐帧原文件 frames/<node_id>/<ts>.<ext>。请结合本清单的节点语义/量程/产线-配方上下文做分析;深度根因诊断请用 diag-bridge 的 diag_run(export_id=本 export_id)。',
  }
  manifest.readme = 'README.md'
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8')
  // 人/Agent 可直读的语义说明:离线拿到目录后不必回读平台
  try {
    const md: string[] = [
      `# ${title || 'DAQ 数据导出'}`,
      '',
      `- 导出时间: ${new Date(now()).toISOString()}`,
      `- 时间窗: ${new Date(fromMs).toISOString()} ~ ${new Date(toMs).toISOString()}`,
      `- 导出目录: ${dir}`,
      `- 说明: ${note || '(无)'}`,
      '',
      '## 节点与字段',
      '',
    ]
    for (const n of nodeMetas) {
      md.push(`### ${String(n.name)} (${String(n.id)})`)
      md.push(`- 单位: ${String(n.unit || '-')};量程: ${JSON.stringify(n.range)};预警带: ${JSON.stringify(n.warn)}`)
      if (n.semantics) md.push(`- 物理意义: ${String(n.semantics)}`)
      if (n.file) md.push(`- 全量时序: ${String(n.file)}(ts_iso,ts_ms,value,state;无降采样)`)
      if (n.kind === 'vector') {
        md.push(`- 向量文件: ${String(n.file)}(长表 ts_iso,ts_ms,point_index,value)`)
        const v = n.vector as ExportNodeMeta['vector'] | undefined
        if (v) {
          const base = v.pointIndexBase === 0 ? 0 : 1
          const labels = v.labels?.slice(0, 8).map((x, i) => `${i + base}=${x}`).join(', ')
          const prefix = v.pointLabelPrefix ? `${v.pointLabelPrefix}${base}…${v.pointLabelPrefix}${v.points - 1 + base}` : ''
          md.push(`- 点位布局: ${v.points} 点;轴 ${v.axis ?? '-'};${labels ? `前 8 点: ${labels}` : prefix ? `点标签: ${prefix}` : `点序号从 ${base} 开始`}`)
        }
      }
      if (n.kind === 'image') md.push(`- 图像目录: ${String(n.dir)}(逐帧原文件;manifest 有统计)`)
      if (n.stats) md.push(`- 关键统计: ${JSON.stringify(n.stats)}`)
      if (n.metrics_summary && Object.keys(n.metrics_summary as Record<string, unknown>).length > 0) md.push(`- 派生指标汇总: ${JSON.stringify(n.metrics_summary)}`)
      md.push('')
    }
    if (mergedFile) md.push(`多参数对齐宽表: ${mergedFile}`, '')
    if (withContext) md.push('环境/工况列: nodes/*.csv 与 frames/*.csv 末尾附加 line_id,run_id,product_id,recipe_id(批次窗口外为空;由批次窗口回填)。', '')
    md.push('## 用法', '', 'CSV 首行为列名,可直接用 Python/pandas、Excel 或任何分析工具读取。产线/产品/配方/批次归属与配方监控窗口见 manifest.json 的 lines[];节点语义与逐点含义见 nodes[]。')
    writeFileSync(join(dir, 'README.md'), `${md.join('\n')}\n`, 'utf8')
  }
  catch { /* README 失败不影响数据 */ }
  // 保留策略:超出 RETAIN_EXPORTS 的最旧导出目录直接清理(mes-artifacts 同款思路)
  if (!destDir && rootDir) {
    try {
      const siblings = readdirSync(rootDir, { withFileTypes: true })
        .filter(e => e.isDirectory() && e.name.startsWith('daqexp-'))
        .map(e => e.name)
        .sort()
      for (const old of siblings.slice(0, Math.max(0, siblings.length - RETAIN_EXPORTS))) {
        rmSync(join(rootDir, old), { recursive: true, force: true })
      }
    }
    catch { /* 清理失败不阻断导出 */ }
  }
  return { exportId, dir, manifest, files, totalRows: exactRows, truncated, mergedFile: mergedFile ?? undefined }
}

/**
 * 工具:daq_export —— 导出可见数采节点(直接绑定 ∪ 频道绑线只读)全量原始时序到数据目录
 * (CSV + manifest.json)。权限边界与 daq_query 一致:绑定面 ∪ 频道绑线,node_ids/line_id 越权即拒。
 */
export async function toolDaqExport(agentId: string, args: {
  node_ids?: string | string[]
  line_id?: string
  from_ms?: number | string
  to_ms?: number | string
  last_minutes?: number | string
  title?: string
  note?: string
  /** merge 模式:额外产出多节点按秒对齐的宽表 merged.csv(IDD 等 CSV 分析服务可直接消费) */
  merge?: boolean | string
  /** H3:CSV 追加环境/工况列(line_id,run_id,product_id,recipe_id;默认关闭保持列契约) */
  with_context?: boolean | string
  /** 导出到当前会话工作目录内的相对子目录(如 analysis/run-1);缺省仍落平台数据目录。 */
  folder?: string
  /** 帧节点(vector/image)单节点最多导出帧数(缺省 200;可显式提高,硬上限 2000)。 */
  max_frames?: number | string
}, sessionScope?: ChannelSessionExecutionScope, workspaceRoot?: string): Promise<{ text: string, isError?: boolean }> {
  if (sessionScope && (!sessionScope.sessionId || !sessionScope.productId || !sessionScope.lineId)) {
    return { text: 'Session 导出 scope 不完整,拒绝导出。', isError: true }
  }
  if (sessionScope && args.line_id && String(args.line_id).trim() !== sessionScope.lineId) {
    return { text: `line_id 与 Session 固定产线 ${sessionScope.lineId} 不一致,拒绝导出。`, isError: true }
  }
  const folderArg = args.folder == null ? '' : String(args.folder).trim()
  let destDir: string | undefined
  if (folderArg) {
    const resolved = resolveWorkspaceExportDir(workspaceRoot, folderArg, { label: 'DAQ 导出' })
    if (!resolved.ok) return { text: resolved.error, isError: true }
    destDir = resolved.dir
  }
  const bindings = getAgentNodeBindingRepo().byAgent(agentId).filter(b => b.kind === 'daq')
  // 与 daq_query/daq_frames 同源:v28 频道绑线只读扩权同样覆盖全量导出
  const boundLine = channelBoundLineId(agentId)
  const lineNodes = boundLine
    ? getDaqNodeRepo().all().filter(n => n.lineId === boundLine).map(n => n.id)
    : []
  const allowed = new Set([...bindings.map(b => b.nodeId), ...lineNodes])
  if (allowed.size === 0) {
    return { text: '你尚未绑定任何数采节点,频道也未绑定产线,无权导出采集数据。请在数字孪生界面绑定数采节点,或将频道绑定到目标产线(绑线后可只读导出该线数采数据)。', isError: true }
  }
  // 目标解析:node_ids(可多个)> line_id 过滤 > 全部可见节点
  let targets = [...allowed]
  let explicitTargets = false
  const wantedRaw = args.node_ids
  if (wantedRaw != null && String(wantedRaw).trim() !== '') {
    const wanted = (Array.isArray(wantedRaw) ? wantedRaw : String(wantedRaw).split(/[,\s;]+/))
      .map(s => s.trim()).filter(Boolean)
    if (wanted.length > 0) {
      const illegal = wanted.filter(id => !allowed.has(id))
      if (illegal.length > 0) {
        return { text: `无权导出节点:${illegal.join(', ')}。你有权访问的数采节点:${[...allowed].join(', ')}。`, isError: true }
      }
      targets = wanted
      explicitTargets = true
    }
  }
  if (sessionScope) {
    const snapshotLineNodes = getDaqNodeRepo().all().filter(n => n.lineId === sessionScope.lineId).map(n => n.id)
    const snapshotAllowed = new Set(snapshotLineNodes.filter(id => allowed.has(id)))
    // 显式指定节点越界 → 拒绝;未指定时按"可见面 ∩ Session 固定产线"安全子集导出,
    // 不因该 Agent 另有跨线历史绑定而整体拒绝(旧实现让多线技术员无法做默认导出)。
    if (explicitTargets && targets.some(id => !snapshotAllowed.has(id))) {
      return { text: '指定节点不在 Session 固定产线及当前 DAQ 授权交集内,拒绝导出。', isError: true }
    }
    targets = targets.filter(id => snapshotAllowed.has(id))
    if (targets.length === 0) return { text: 'Session 固定产线没有当前授权的 DAQ 节点,拒绝导出。', isError: true }
  }
  const lineFilter = String(args.line_id ?? '').trim()
  if (lineFilter) {
    const onLine = targets.filter(id => getDaqNodeRepo().byId(id)?.lineId === lineFilter)
    if (onLine.length === 0) {
      return { text: `你的可见数采节点(绑定 ∪ 频道绑线)中没有归属产线 ${lineFilter} 的,无法导出。`, isError: true }
    }
    targets = onLine
  }
  targets = [...new Set(targets)].filter(id => getDaqNodeRepo().byId(id))
  if (targets.length === 0) {
    return { text: '没有可导出的节点:指定节点均不存在或已删除。请用 daq_query/mes_catalog 核对在线对象。', isError: true }
  }

  // 时间窗:from/to 优先,否则 last_minutes(缺省 60);护栏 ≤7 天
  const provided = (v: unknown): boolean => v !== undefined && v !== null && String(v).trim() !== ''
  if (provided(args.to_ms) && (!Number.isFinite(Number(args.to_ms)) || Number(args.to_ms) <= 0)) {
    return { text: `to_ms 必须是正的 epoch 毫秒(收到 ${String(args.to_ms)})。`, isError: true }
  }
  if (provided(args.from_ms) && (!Number.isFinite(Number(args.from_ms)) || Number(args.from_ms) <= 0)) {
    return { text: `from_ms 必须是正的 epoch 毫秒(收到 ${String(args.from_ms)})。`, isError: true }
  }
  if (provided(args.last_minutes) && (!Number.isFinite(Number(args.last_minutes)) || Number(args.last_minutes) <= 0)) {
    return { text: `last_minutes 必须大于 0(收到 ${String(args.last_minutes)})。`, isError: true }
  }
  const toMs = provided(args.to_ms) ? Number(args.to_ms) : Date.now()
  const fromMs = provided(args.from_ms)
    ? Number(args.from_ms)
    : toMs - (provided(args.last_minutes) ? Number(args.last_minutes) : 60) * 60_000
  if (fromMs >= toMs) return { text: 'from_ms 必须小于 to_ms。', isError: true }
  if (toMs - fromMs > exportWindowMaxMs()) {
    return { text: `时间窗超限(最大 ${exportWindowMaxH()} 小时):请缩小窗口(当前 ${(Math.round((toMs - fromMs) / 3600_000) / 10).toFixed(1)} 小时)。`, isError: true }
  }
  let framesCap = MAX_FRAMES_PER_NODE
  if (provided(args.max_frames) && (!Number.isFinite(Number(args.max_frames)) || Number(args.max_frames) < 1)) {
    return { text: `max_frames 必须是正整数(收到 ${String(args.max_frames)})。`, isError: true }
  }
  if (provided(args.max_frames)) framesCap = Math.min(MAX_FRAMES_HARD_CAP, Math.round(Number(args.max_frames)))

  // 节点元数据(语义 = 节点级备注 > 模板语义)与产线上下文(产线/产品/配方/批次/监控窗)
  const nodeOf = (id: string): ExportNodeMeta | undefined => {
    const n = getDaqNodeRepo().byId(id)
    if (!n) return undefined
    const tpl = findDaqTemplate(n.templateKey)
    return {
      id: n.id,
      name: n.name,
      unit: n.unit,
      lineId: n.lineId ?? '',
      min: n.min,
      max: n.max,
      warnLow: n.warnLow,
      warnHigh: n.warnHigh,
      intervalMs: n.intervalMs ?? null,
      decimals: n.decimals,
      semantics: n.semantics || tpl?.semantics || tpl?.ch || '',
      signalKind: tpl?.signalKind === 'vector' || tpl?.signalKind === 'image' ? tpl.signalKind : 'scalar',
      ...(tpl?.vector ? { vector: { ...tpl.vector, min: n.min, max: n.max } } : {}),
    }
  }
  const lineIds = [...new Set(targets.map(id => getDaqNodeRepo().byId(id)?.lineId ?? '').filter(Boolean))]
  const lines: ExportLineContext[] = []
  for (const lid of lineIds) {
    const line = getDcwLineRepo().byId(lid)
    const run = getActiveLineRun(lid)
    const recipe = run?.recipeId ? getDcwController().listRecipes().find(r => r.id === run.recipeId) : undefined
    lines.push({
      lineId: lid,
      lineName: line?.name ?? lid,
      description: (line as { description?: string } | null)?.description ?? '',
      runId: run?.runId,
      productId: run?.productId,
      productName: run?.productName,
      recipeId: recipe?.id,
      recipeName: recipe?.name,
      recipeVersion: recipe?.version,
      daqWindows: (recipe?.daqWindows ?? []).map(w => ({ nodeId: w.nodeId, min: w.min ?? null, max: w.max ?? null })),
    })
  }

  let result: DaqExportResult
  try {
    const withContext = args.with_context === true || args.with_context === 'true'
    const ctxResolver = withContext ? createRunContextResolver() : null
    result = await exportDaqDataset({
      targets,
      nodeOf,
      readPoints: (nodeId, win) => getTsdb().query(nodeId, win),
      ...(sessionScope
        ? {
            readTaggedPage: async (nodeId: string, win: { fromMs: number, toMs: number, limit: number, lineId: string, productId: string }) => {
              const tsdb = getTsdb()
              if (!tsdb.queryTaggedPage) throw new Error('SESSION_EXPORT_TAGGED_PAGE_UNAVAILABLE')
              return (await tsdb.queryTaggedPage(nodeId, win)).points
            },
            readTaggedFrames: async (nodeId: string, win: { fromMs: number, toMs: number, limit: number, lineId: string, productId: string }) => {
              const tsdb = getTsdb()
              if (!tsdb.queryTaggedFrames) throw new Error('SESSION_EXPORT_TAGGED_FRAME_QUERY_UNAVAILABLE')
              return await tsdb.queryTaggedFrames(nodeId, win)
            },
            sessionScope,
          }
        : {}),
      fromMs,
      toMs,
      title: args.title ? String(args.title) : '',
      note: args.note ? String(args.note) : '',
      lines,
      ...(destDir ? { destDir } : { rootDir: join(ensureDataDir(), 'daq-exports') }),
      caps: { framesPerNode: framesCap },
      merge: args.merge === true || args.merge === 'true',
      withContext,
      ...(ctxResolver ? { contextOf: (nodeId: string, lineId: string, tsMs: number) => ctxResolver.of(lineId, nodeId, tsMs) } : {}),
      // 帧节点(vector/image):元数据经 tsdb.queryFrames,图像原文件经对象存储(frameContent)
      readFrames: (nodeId, win) => getTsdb().queryFrames(nodeId, win),
      readFrameContent: async (nodeId, at) => {
        const { getDaqController } = await import('../../daq/daq-controller')
        return getDaqController().frameContent(nodeId, at, false)
      },
    })
  }
  catch (err) {
    return { text: `导出失败: ${err instanceof Error ? err.message : String(err)}`, isError: true }
  }

  const perNode = result.files.map(f => `${f.nodeId}(${f.rows} 行)`).join(', ')
  // manifest 声明为 Record<string, unknown>(跨进程产物契约);消费侧按写入形状收窄
  const manifestNodes = (result.manifest.nodes ?? []) as Array<{ id: string, kind?: string, frames: number, file?: string, saved?: number }>
  const frameNodes = manifestNodes.filter(n => n.kind === 'vector' || n.kind === 'image')
  const frameNote = frameNodes.length > 0
    ? `\n- 帧节点: ${frameNodes.map(n => `${n.id}[${n.kind}] ${n.frames} 帧${n.kind === 'image' ? `(已存 ${n.saved} 个原文件 → frames/${String(n.id).replace(/[^A-Za-z0-9_-]+/g, '_')}/)` : `(→ ${n.file})`}`).join(', ')}`
    : ''
  const truncNote = result.truncated.length > 0
    ? `\n⚠ 以下节点触碰导出护栏(单节点分页/单次总行数/帧数上限 max_frames=${framesCap})已截断:${result.truncated.join(', ')}(如需更完整数据请拆小时间窗分批导出、提高 max_frames(≤2000),或由管理员调升 daq.export.pagesPerNode)`
    : ''
  const mergeNote = result.mergedFile
    ? `\n- merged.csv(merge 模式): ${result.mergedFile} —— 多节点按秒对齐的多参数宽表,可直接作为 IDD sentinel_screen/watch 的 data_path(time_col=time)`
    : ''
  // IDD 交换目录免疫提示:配置了 exchange_dir 时直接给出可用的 data_path 落点,
  // 避免 Agent 把导出目录(平台数据区,在 IDD 沙箱外)当哨兵输入而首试被拒
  const exchangeDir = destDir ? '' : String(settingOf('plugins.idd-closedloop-bridge.exchange_dir') ?? '').trim()
  const exchangeNote = exchangeDir
    ? `\n- IDD 交换目录已配置: ${exchangeDir} —— 哨兵分析前把${result.mergedFile ? ' merged.csv' : ' 各 nodes/<node_id>.csv'}复制到该目录下,再以 <交换目录>/<文件名> 作为 data_path(平台导出目录在 IDD 允许根外,直接传会被路径沙箱拒绝)。`
    : ''
  const workspaceNote = destDir
    ? `\n- 落点: 当前会话工作目录下的 ${folderArg}(直出目录;可用相对路径读取/分析)`
    : ''
  const nextSteps = destDir
    ? `下一步(工作目录直出):
1. 用 read/bash 直接分析 ${folderArg}/ 下文件(相对当前工作目录):nodes/*.csv、frames/*(向量长表 CSV / 图像原文件)、manifest.json(含每节点 stats 与 frames metrics_summary)、README.md${result.mergedFile ? '、merged.csv' : ''}。
2. 需要 diag_run/sentinel 等平台服务时,另行导出到平台数据目录或复制文件到其允许目录(工作目录导出不在平台 daq-exports 索引内)。`
    : `下一步:
1. 深度根因诊断:调用 diag_run(export_id="${result.exportId}", scene=<场景名>, question=<诊断问题>)——会把 manifest 与全部 CSV 上传诊断服务做多文件分析;mode=async 提交即返(缺省),mode=sync 同步等待结果。
2. 哨兵筛查:把${result.mergedFile ? ' merged.csv 或' : ''} nodes/<node_id>.csv 的绝对路径交给 sentinel_baseline/sentinel_screen/sentinel_watch(注意数据须位于 IDD 允许根内${exchangeDir ? ';已配置的交换目录见上方' : ';可在 idd-closedloop-bridge 插件 settings 配置 exchange_dir'})。
3. 图像/向量帧离线分析:frames/ 下图像原文件(PNG)与向量长表 CSV 直接交给 IDD/worker,manifest.nodes 里带各帧节点的语义、stats 与 metrics_summary。
4. 交由其他 worker 离线分析:直接把目录绝对路径(${result.dir})交给对方,manifest.json 内含全部映射与语义说明。`
  return {
    text: `已导出 ${result.files.length} 个标量节点 + ${frameNodes.length} 个帧节点的数据(标量无降采样):
- export_id: ${result.exportId}
- 目录: ${result.dir}${workspaceNote}
- 文件: manifest.json(节点映射/单位量程/语义描述/产线-产品-配方-批次上下文/**每节点关键统计 stats 与派生指标 metrics_summary**)+ nodes/<node_id>.csv(逐样本时序,列 ts_iso,ts_ms,value,state)${frameNote}${mergeNote}${exchangeNote}
- 明细: ${perNode};共 ${result.totalRows} 行/帧;窗口 ${new Date(fromMs).toISOString()} ~ ${new Date(toMs).toISOString()}${truncNote}

${nextSteps}`,
  }
}
