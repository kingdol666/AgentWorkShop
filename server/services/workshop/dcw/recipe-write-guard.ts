/**
 * R42 配方/参数写守卫（单点编排）：硬界限（四层∩绝对上限∩寄存器物理范围）→ live gate →
 * 例外校验/消费 → 写后独立回读鉴定。所有设备写入口共用，source=recipe 不再豁免运行门。
 */
import { readFileSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { AppError, ErrorCodes } from '../../../utils/errors'
import { benchModeEnabled } from '../bench-mode'
import { getDaqNodeRepo } from '../daq/daq-node.repo'
import { limitLayersOf } from './param-limits'
import { getDcwLineRepo } from './dcw-line.repo'
import type { DcwNode } from './dcw-node'

export type GuardCode = 'RECIPE_HARD_LIMIT' | 'ABSOLUTE_LIMIT' | 'LINE_NOT_RUNNING' | 'PLC_OFFLINE'
  | 'LIVE_STATE_UNAVAILABLE' | 'EXCEPTION_REQUIRED' | 'EXCEPTION_INVALID' | 'ACK_UNVERIFIED' | 'REGISTER_RANGE'

export interface GuardFailure { ok: false, code: GuardCode, message: string, details?: Record<string, unknown> }
export interface GuardSuccess { ok: true, message?: string, ack?: 'readback-verified', readback?: number | null }

const INT_RANGES: Record<string, [number, number]> = {
  int16: [-32768, 32767], uint16: [0, 65535], int32: [-2147483648, 2147483647], uint32: [0, 4294967295],
}
const VALID_TYPES = new Set(['int16', 'uint16', 'int32', 'uint32', 'float32'])

export function checkHardLimits(node: DcwNode, eng: number, opts: { skipRecipe?: boolean, exceptionAllowed?: boolean } = {}): GuardSuccess | GuardFailure {
  const cfg = (node.driverConfig ?? {}) as Record<string, unknown>
  const unit = node.unit || ''
  const n = typeof eng === 'number' ? eng : Number.NaN
  if (!Number.isFinite(n)) return { ok: false, code: 'ABSOLUTE_LIMIT', message: `设定值必须是有限数值（当前 ${String(eng)}）`, details: { value: String(eng) } }

  // 绝对上限：节点量程 ∩ 可选 absoluteMin/Max（绝不比节点量程更宽）
  const cfgAbsMin = Number(cfg.absoluteMin)
  const cfgAbsMax = Number(cfg.absoluteMax)
  const nodeAbsMin = Number((node as unknown as { absoluteMin?: number }).absoluteMin)
  const nodeAbsMax = Number((node as unknown as { absoluteMax?: number }).absoluteMax)
  const lo = Math.max(node.min, ...[cfgAbsMin, nodeAbsMin].filter(Number.isFinite))
  const hi = Math.min(node.max, ...[cfgAbsMax, nodeAbsMax].filter(Number.isFinite))
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo > hi) return { ok: false, code: 'ABSOLUTE_LIMIT', message: `节点「${node.name}」绝对量程配置无效 [${lo}, ${hi}]`, details: { lo, hi } }
  if (n < lo || n > hi) return { ok: false, code: 'ABSOLUTE_LIMIT', message: `设定值 ${n}${unit} 超出设备绝对上限 [${lo}, ${hi}]${unit}（绝对上限不可被例外突破）`, details: { value: n, absoluteMin: lo, absoluteMax: hi, unit } }

  // 寄存器物理范围（按 dataType / scale 或 rawMin-Max 线性换算）
  const dataType = cfg.dataType == null ? 'float32' : String(cfg.dataType)
  if (!VALID_TYPES.has(dataType)) return { ok: false, code: 'REGISTER_RANGE', message: `节点「${node.name}」未知寄存器数据类型 ${dataType}，拒绝写入`, details: { dataType } }
  const rawMin = Number(cfg.rawMin)
  const rawMax = Number(cfg.rawMax)
  let raw: number
  if (Number.isFinite(rawMin) && Number.isFinite(rawMax) && rawMax !== rawMin) {
    const engMin = Number.isFinite(Number(cfg.engMin)) ? Number(cfg.engMin) : node.min
    const engMax = Number.isFinite(Number(cfg.engMax)) ? Number(cfg.engMax) : node.max
    if (engMax === engMin || n < Math.min(engMin, engMax) || n > Math.max(engMin, engMax)) {
      return { ok: false, code: 'REGISTER_RANGE', message: `设定值 ${n}${unit} 超出驱动工程量程 [${engMin}, ${engMax}]，无法安全编码`, details: { value: n, engMin, engMax } }
    }
    raw = rawMin + ((n - engMin) / (engMax - engMin)) * (rawMax - rawMin)
  }
  else {
    const scale = cfg.scale == null ? 1 : Number(cfg.scale)
    if (!Number.isFinite(scale) || scale === 0) return { ok: false, code: 'REGISTER_RANGE', message: `节点「${node.name}」无效缩放 scale=${String(cfg.scale)}`, details: { scale: String(cfg.scale) } }
    raw = n * scale
  }
  if (!Number.isFinite(raw)) return { ok: false, code: 'REGISTER_RANGE', message: `设定值 ${n}${unit} 换算寄存器值非有限数`, details: { value: n, raw: String(raw) } }
  if (dataType === 'float32') {
    if (Math.abs(raw) > 3.4028234663852886e38) return { ok: false, code: 'REGISTER_RANGE', message: `设定值 ${n}${unit} 超出 float32 可表示范围`, details: { value: n, raw } }
  }
  else {
    const [rLo, rHi] = INT_RANGES[dataType]!
    if (Math.abs(raw - Math.round(raw)) > 1e-6) return { ok: false, code: 'REGISTER_RANGE', message: `设定值 ${n}${unit} 按 ${dataType} 缩放后非整数（raw=${raw}），拒绝隐式截断`, details: { value: n, raw, dataType } }
    const r = Math.round(raw)
    if (r < rLo || r > rHi) return { ok: false, code: 'REGISTER_RANGE', message: `设定值 ${n}${unit} 换算 raw=${r} 超出 ${dataType} 物理范围 [${rLo}, ${rHi}]`, details: { value: n, raw: r, dataType, range: [rLo, rHi] } }
  }

  // 四层软界限（recipe/param/product）；例外可放宽软层，但绝不放宽 absolute/寄存器。
  if (!opts.exceptionAllowed) {
    const layers = limitLayersOf(node, { includeSoft: true, skipRecipe: opts.skipRecipe === true })
    for (const l of layers) {
      if (l.layer === 'node') continue // 已由绝对上限覆盖
      if (l.min != null && n < l.min) return { ok: false, code: 'RECIPE_HARD_LIMIT', message: `设定值 ${n}${unit} 低于${l.label}下限 ${l.min}${unit}（约束层:${l.layer}；可用例外审批仅放宽软界限，不超过绝对上限）`, details: { value: n, layer: l.layer, limitMin: l.min, limitMax: l.max ?? null, absoluteMin: lo, absoluteMax: hi } }
      if (l.max != null && n > l.max) return { ok: false, code: 'RECIPE_HARD_LIMIT', message: `设定值 ${n}${unit} 超出${l.label}上限 ${l.max}${unit}（约束层:${l.layer}；可用例外审批仅放宽软界限，不超过绝对上限）`, details: { value: n, layer: l.layer, limitMin: l.min ?? null, limitMax: l.max, absoluteMin: lo, absoluteMax: hi } }
    }
  }
  return { ok: true }
}

// ---------------- live-state（host 5080 /api/snapshot）----------------
type Snapshot = {
  lineId?: string
  ts?: number | string
  state?: number
  tripCode?: number
  link?: { state?: string }
  fieldBits?: { flags?: Array<{ name?: string, on?: boolean }> }
  boundaryPolicy?: { loaded?: boolean, version?: string | null, hash?: string | null }
}
export type LiveStateFetcher = (lineId: string) => Promise<{ snapshot: Snapshot }>

const LIVE_TTL_MS = 1000
const LIVE_FRESH_MS = 5000
type LiveCacheEntry = { at: number, pending: boolean, promise: Promise<{ ok: true, snapshot: Snapshot } | GuardFailure> }
const liveCache = new Map<string, LiveCacheEntry>()
let liveFetcher: LiveStateFetcher | null = null

export function __setLiveStateFetcherForTests(fn: LiveStateFetcher | null): void {
  liveFetcher = fn
  liveCache.clear()
}
export function __resetLiveStateForTests(): void {
  liveFetcher = null
  liveCache.clear()
}

function tsMs(ts: unknown): number {
  if (typeof ts === 'number' && Number.isFinite(ts)) return ts
  if (typeof ts === 'string') {
    const n = Date.parse(ts)
    return Number.isFinite(n) ? n : Number.NaN
  }
  return Number.NaN
}

// 快照来源只接受部署方配置，不信任节点、工具参数或请求头提供的 URL。
function snapshotBase(lineId: string): string {
  const raw = process.env.AW_LINE_HOST_BASE_URLS
  if (raw == null) {
    const lines = getDcwLineRepo().all()
    if (lines.length > 1 || (lines.length === 1 && lineId && lines[0]!.id !== lineId))
      throw new Error('无法唯一确定快照来源，请按产线配置 AW_LINE_HOST_BASE_URLS')
    return (process.env.AW_HOST_BASE_URL || 'http://127.0.0.1:5080').replace(/\/+$/, '')
  }
  let config: unknown
  try {
    config = JSON.parse(raw)
  }
  catch { throw new Error('AW_LINE_HOST_BASE_URLS JSON 无效') }
  if (!config || typeof config !== 'object' || Array.isArray(config))
    throw new Error('AW_LINE_HOST_BASE_URLS 须为产线 ID 到快照服务地址的映射')
  const seen = new Set<string>()
  let base: string | undefined
  for (const [id, value] of Object.entries(config)) {
    if (!id.trim() || id.trim() !== id || typeof value !== 'string' || !URL.canParse(value))
      throw new Error('AW_LINE_HOST_BASE_URLS 包含无效的产线或地址')
    const url = new URL(value)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
      throw new Error('快照地址仅支持无认证信息、查询和片段的 HTTP(S) 地址')
    const endpoint = url.href.replace(/\/+$/, '')
    if (seen.has(endpoint)) throw new Error('多条产线不能共用同一快照地址')
    seen.add(endpoint)
    if (id === lineId) base = endpoint
  }
  if (!base) throw new Error('AW_LINE_HOST_BASE_URLS 未配置当前产线')
  return base
}

async function defaultFetchSnapshot(base: string, lineId: string): Promise<{ snapshot: Snapshot }> {
  const r = await fetch(`${base}/api/snapshot`, { signal: AbortSignal.timeout(1000), redirect: 'error' })
  if (!r.ok) throw new Error(`host snapshot HTTP ${r.status}`)
  const body = await r.json() as { snapshot?: Snapshot } & Snapshot
  const snapshot = body.snapshot ?? body
  if (body.lineId !== undefined && body.lineId !== lineId) throw new Error('快照响应产线与目标不符')
  if (!snapshot || typeof snapshot !== 'object' || typeof snapshot.state !== 'number') throw new Error('host snapshot 缺少 state 字段')
  return { snapshot }
}

async function fetchLiveSnapshot(lineId: string, refresh: boolean | 'monitor'): Promise<{ ok: true, snapshot: Snapshot } | GuardFailure> {
  // 先判定映射再查缓存。新增第二条线或切换地址后不能复用旧的运行态。
  let base: string
  try {
    base = liveFetcher ? '' : snapshotBase(lineId)
  }
  catch (err) {
    return { ok: false, code: 'LIVE_STATE_UNAVAILABLE', message: `实时产线状态不可用，拒绝写设备：${err instanceof Error ? err.message : String(err)}` }
  }
  const key = JSON.stringify([lineId, base])
  const now = Date.now()
  const hit = liveCache.get(key)
  // 监测点只合并同一时刻在途的请求，不让下一轮采样复用上一轮的正常状态。
  if (hit && now - hit.at < LIVE_TTL_MS && (!refresh || (refresh === 'monitor' && hit.pending))) return hit.promise
  const fetcher = liveFetcher ?? (() => defaultFetchSnapshot(base, lineId))
  const promise = (async () => {
    try {
      const { snapshot } = await fetcher(lineId)
      if (snapshot.lineId !== undefined && snapshot.lineId !== lineId) throw new Error('快照产线与目标不符')
      return { ok: true as const, snapshot }
    }
    catch (err) {
      return { ok: false as const, code: 'LIVE_STATE_UNAVAILABLE' as const, message: `实时产线状态不可用（host /api/snapshot 不可达/超时），拒绝写设备：${err instanceof Error ? err.message : String(err)}` }
    }
  })()
  const entry = { at: now, promise, pending: true }
  liveCache.set(key, entry)
  try {
    return await promise
  }
  finally { entry.pending = false }
}

const invalidPolicy = '场侧监测配置无效，请核对 AW_LINE_FIELD_PVS 或 AW_LINE_FIELD_PVS_FILE 及节点归属'

/** 部署方显式列出依赖场侧通信的 DAQ 节点。禁止从名称、备注猜测诊断字或过程值。 */
function fieldPvs(lineId: string): string[] | null | 'invalid' {
  const path = process.env.AW_LINE_FIELD_PVS_FILE
  const inline = process.env.AW_LINE_FIELD_PVS
  if (path === undefined && inline === undefined) return null
  if (path !== undefined && (!isAbsolute(path) || inline !== undefined)) return 'invalid'
  try {
    const lines: unknown = JSON.parse(path === undefined ? inline! : readFileSync(path, 'utf8').replace(/^\uFEFF/, ''))
    if (!lines || typeof lines !== 'object' || Array.isArray(lines)
      || Object.keys(lines).some(id => !id || id.trim() !== id)) return 'invalid'
    if (!Object.hasOwn(lines, lineId)) return null
    const ids = (lines as Record<string, unknown>)[lineId]
    if (!lineId || !Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length
      || !ids.every(id => typeof id === 'string' && id && id.trim() === id)) return 'invalid'
    return ids
  }
  catch { return 'invalid' }
}

/** 观测不要求运行态，启动、升温和待机仍可采集。调参另要求 state=3。 */
function snapshotIssue(s: Snapshot, monitored: boolean): GuardFailure | null {
  const age = Date.now() - tsMs(s.ts)
  if (!Number.isFinite(age) || Math.abs(age) > LIVE_FRESH_MS)
    return { ok: false, code: 'LIVE_STATE_UNAVAILABLE', message: '实时快照时间戳无效或过期', details: { age } }
  if (typeof s.link?.state !== 'string' || !['ok', 'online', 'connected'].includes(s.link.state.toLowerCase()))
    return { ok: false, code: 'PLC_OFFLINE', message: 'PLC 链路不可用' }
  if (monitored || s.fieldBits !== undefined) {
    const flags = s.fieldBits?.flags
    const comm = Array.isArray(flags) ? flags.filter(f => f?.name === 'comm_ok') : []
    if (comm.length !== 1 || comm[0]?.on !== true)
      return { ok: false, code: 'PLC_OFFLINE', message: comm.length === 1 && comm[0]?.on === false ? '场侧通信中断（comm_ok=false）' : '场侧通信状态缺失或无效（须有唯一的 comm_ok=true）' }
  }
  if (!Number.isSafeInteger(s.state) || !Number.isSafeInteger(s.tripCode) || s.state! < 0 || s.tripCode! < 0)
    return { ok: false, code: 'LIVE_STATE_UNAVAILABLE', message: '实时快照缺少有效的 state 或 tripCode' }
  if (s.state === 4 || s.tripCode !== 0)
    return { ok: false, code: 'LINE_NOT_RUNNING', message: '设备跳车，产线不在正常运行态', details: { state: s.state, tripCode: s.tripCode } }
  return null
}

function validBindings(lineId: string, ids: string[]): boolean {
  const repo = getDaqNodeRepo()
  return ids.every((id) => {
    const node = repo.byId(id)
    return node?.enabled && node.lineId === lineId
  })
}

export interface LineFieldHealth {
  status: 'unknown' | 'healthy' | 'fault'
  state: number | null
  tripCode: number | null
  message: string
}

async function observeField(lineId: string, ids: ReturnType<typeof fieldPvs>): Promise<LineFieldHealth> {
  const unavailable = { state: null, tripCode: null } as const
  if (!ids) return { ...unavailable, status: 'unknown', message: '未知（未配置场侧监测）' }
  if (ids === 'invalid' || !validBindings(lineId, ids)) return { ...unavailable, status: 'fault', message: invalidPolicy }
  const res = await fetchLiveSnapshot(lineId, 'monitor')
  if (!res.ok) return { ...unavailable, status: 'fault', message: '场侧实时快照不可用，请检查链路及产线映射' }
  const s = res.snapshot
  const issue = snapshotIssue(s, true)
  const state = Number.isSafeInteger(s.state) ? s.state! : null
  const tripCode = Number.isSafeInteger(s.tripCode) ? s.tripCode! : null
  let message = issue?.message ?? (state === 3 ? '运行中，场侧通信正常' : '非运行态，场侧通信正常')
  if (issue?.code === 'PLC_OFFLINE' && (state === 4 || (tripCode != null && tripCode > 0))) message += '，快照同时报告跳车'
  return { status: issue ? 'fault' : 'healthy', state, tripCode, message }
}

export function readLineFieldHealth(lineId: string): Promise<LineFieldHealth> {
  return observeField(lineId, fieldPvs(lineId))
}

/** 无监测或独立诊断点保持同步消费；同线过程值共享在途快照。 */
export function fieldSampleIssue(lineId: string, nodeId: string): Promise<string | null> | null {
  const ids = fieldPvs(lineId)
  if (!ids || (ids !== 'invalid' && !ids.includes(nodeId))) return null
  return observeField(lineId, ids).then(health => health.status === 'healthy' ? null : health.message)
}

export async function checkLiveGate(lineId = '', refresh = false): Promise<GuardSuccess | GuardFailure> {
  const ids = fieldPvs(lineId)
  if (ids === 'invalid' || (ids && !validBindings(lineId, ids)))
    return { ok: false, code: 'LIVE_STATE_UNAVAILABLE', message: invalidPolicy + '，拒绝写设备' }
  // 兼容未启用场侧监测的隔离测试。已配置的产线不能通过基准开关绕开现场检查。
  if (!ids && (benchModeEnabled() || (process.env.AGENTWORKSHOP_TEST === '1' && !liveFetcher && process.env.AW_R42_LIVE_GATE !== '1'))) return { ok: true }
  const res = await fetchLiveSnapshot(lineId, refresh || !!ids)
  if (!res.ok) return res
  // 等待快照时允许管理员原子更新配置。旧策略下的检查不能给新配置授权。
  const current = fieldPvs(lineId)
  if (current === 'invalid' || JSON.stringify(current) !== JSON.stringify(ids) || (current && !validBindings(lineId, current)))
    return { ok: false, code: 'LIVE_STATE_UNAVAILABLE', message: '场侧监测配置或节点归属已变更，拒绝写设备' }
  const s = res.snapshot
  const issue = snapshotIssue(s, !!ids)
  if (issue) {
    const codes = issue.code === 'LINE_NOT_RUNNING' ? `（state=${s.state}, tripCode=${s.tripCode}）` : ''
    return { ...issue, message: issue.message + codes + '，拒绝写设备' }
  }
  if (s.state !== 3)
    return { ok: false, code: 'LINE_NOT_RUNNING', message: `产线不在运行态（state=${s.state}, tripCode=${s.tripCode}；要求 state=3 且 tripCode=0），拒绝写设备`, details: { state: s.state, tripCode: s.tripCode } }
  return { ok: true }
}

// ---------------- 写后鉴定 ----------------
export interface FreshReadResult { ok: boolean, value: number | null, message?: string }
export async function verifyWriteOutcome(args: {
  node: Pick<DcwNode, 'id' | 'name' | 'decimals'>
  eng: number
  outcome: { ok: boolean, ack?: string, readback?: number | null, message?: string }
  readFresh: (nodeId: string) => Promise<FreshReadResult>
  tolerance: number
}): Promise<GuardSuccess | GuardFailure> {
  const { node, eng, outcome, readFresh, tolerance } = args
  if (!outcome.ok) return { ok: false, code: 'ACK_UNVERIFIED', message: `驱动写失败：${outcome.message ?? 'unknown'}` }
  // R42 F-6：写后鉴定只信独立新鲜回读（readFresh），驱动器回声/缓存 readValue 不能冒充 ACK。
  // 即提供 outcome.ack='readback-verified' 也仍必须通过 readFresh 的独立回读一致性校验。
  let r: FreshReadResult
  try {
    r = await readFresh(node.id)
  }
  catch (err) {
    r = { ok: false, value: null, message: err instanceof Error ? err.message : String(err) }
  }
  if (!r.ok || typeof r.value !== 'number' || !Number.isFinite(r.value)) {
    return { ok: false, code: 'ACK_UNVERIFIED', message: `写后独立回读失败/无 ACK（驱动 ack=${outcome.ack ?? 'none'}；${r.message ?? '无读数'}）；不标记成功` }
  }
  if (Math.abs(r.value - eng) > tolerance) {
    return { ok: false, code: 'ACK_UNVERIFIED', message: `写后独立回读不一致：目标 ${eng}，回读 ${Number(r.value.toFixed(node.decimals))}（容差 ${tolerance}）；不标记成功`, details: { target: eng, readback: r.value } }
  }
  return { ok: true, ack: 'readback-verified', readback: r.value, message: '写后独立回读证实' }
}

export function guardError(code: GuardCode, message: string, status = 409): AppError {
  return new AppError(status, code, message)
}

/** 统一编排入口：硬界限 → live gate →（可选 human 例外校验/消费）。 */
export async function evaluateRecipeWrite(args: {
  node: DcwNode
  eng: number
  lineId?: string
  recipeId?: string
  recipeVersion?: number
  exceptionId?: string
  exceptionActor?: string
  skipRecipe?: boolean
  checkLive?: boolean
  refreshLive?: boolean
  paramsSnapshot?: Array<{ nodeId: string, value: number }>
  commitException?: boolean
}): Promise<{ ok: true, exceptionUsed?: string } | GuardFailure> {
  if (args.lineId !== undefined && args.node.lineId !== args.lineId)
    return { ok: false, code: 'LIVE_STATE_UNAVAILABLE', message: '目标节点与写入产线不符，拒绝写设备' }
  const hard0 = checkHardLimits(args.node, args.eng, { skipRecipe: args.skipRecipe, exceptionAllowed: false })
  if (hard0.ok) {
    if (args.checkLive !== false) {
      const live = await checkLiveGate(args.lineId ?? args.node.lineId, args.refreshLive)
      if (!live.ok) return live
    }
    return { ok: true }
  }
  if (hard0.code === 'ABSOLUTE_LIMIT' || hard0.code === 'REGISTER_RANGE') return hard0
  // 软界限越界：只有人类已批准且绑定的例外可放宽；auto/agent 不能创建/自批/消费。
  if (!args.exceptionId) return { ...hard0, code: 'EXCEPTION_REQUIRED', message: `${hard0.message}（需要人类手动发起并获批的例外；auto/agent 不可自行发起或绕过）`, details: { ...(hard0.details ?? {}), originalCode: hard0.code } }
  try {
    const mod = await import('./recipe-exceptions')
    const ex = mod.consumeApprovedException({
      exceptionId: args.exceptionId,
      recipeId: args.recipeId,
      recipeVersion: args.recipeVersion,
      actor: args.exceptionActor,
      params: args.paramsSnapshot ?? [{ nodeId: args.node.id, value: args.eng }],
      target: { nodeId: args.node.id, value: args.eng },
      validateOnly: args.commitException === false,
    })
    if (!ex.ok) return { ok: false, code: 'EXCEPTION_INVALID', message: ex.message }
  }
  catch (err) {
    return { ok: false, code: 'EXCEPTION_INVALID', message: `例外校验异常：${err instanceof Error ? err.message : String(err)}` }
  }
  const hard1 = checkHardLimits(args.node, args.eng, { skipRecipe: args.skipRecipe, exceptionAllowed: true })
  if (!hard1.ok) return hard1
  if (args.checkLive !== false) {
    const live = await checkLiveGate(args.lineId ?? args.node.lineId, args.refreshLive)
    if (!live.ok) return live
  }
  return { ok: true, exceptionUsed: args.exceptionId }
}

export { ErrorCodes }
