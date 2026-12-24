/**
 * R42 配方/参数写守卫（单点编排）：硬界限（四层∩绝对上限∩寄存器物理范围）→ live gate →
 * 例外校验/消费 → 写后独立回读鉴定。所有设备写入口共用，source=recipe 不再豁免运行门。
 */
import { AppError, ErrorCodes } from '../../../utils/errors'
import { limitLayersOf } from './param-limits'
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
type Snapshot = { ts?: number | string, state?: number, tripCode?: number, link?: { state?: string }, boundaryPolicy?: { loaded?: boolean, version?: string | null, hash?: string | null } }
export type LiveStateFetcher = (lineId: string) => Promise<{ snapshot: Snapshot }>

const LIVE_TTL_MS = 1000
const LIVE_FRESH_MS = 5000
type LiveCacheEntry = { at: number, promise: Promise<{ ok: true, snapshot: Snapshot } | GuardFailure> }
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

async function defaultFetchSnapshot(): Promise<{ snapshot: Snapshot }> {
  const base = (process.env.AW_HOST_BASE_URL || 'http://127.0.0.1:5080').replace(/\/$/, '')
  const r = await fetch(`${base}/api/snapshot`, { signal: AbortSignal.timeout(1000) })
  if (!r.ok) throw new Error(`host snapshot HTTP ${r.status}`)
  const body = await r.json() as { snapshot?: Snapshot } & Snapshot
  const snapshot = body.snapshot ?? body
  if (!snapshot || typeof snapshot !== 'object' || typeof snapshot.state !== 'number') throw new Error('host snapshot 缺少 state 字段')
  return { snapshot }
}

function cacheKey(lineId: string): string {
  return lineId || '_default'
}

async function fetchLiveSnapshot(lineId: string): Promise<{ ok: true, snapshot: Snapshot } | GuardFailure> {
  const key = cacheKey(lineId)
  const now = Date.now()
  const hit = liveCache.get(key)
  if (hit && now - hit.at < LIVE_TTL_MS) return hit.promise
  const fetcher = liveFetcher ?? (() => defaultFetchSnapshot())
  const promise = (async () => {
    try {
      const { snapshot } = await fetcher(lineId)
      return { ok: true as const, snapshot }
    }
    catch (err) {
      return { ok: false as const, code: 'LIVE_STATE_UNAVAILABLE' as const, message: `实时产线状态不可用（host /api/snapshot 不可达/超时），拒绝写设备：${err instanceof Error ? err.message : String(err)}` }
    }
  })()
  liveCache.set(key, { at: now, promise })
  return promise
}

export async function checkLiveGate(_lineId?: string): Promise<GuardSuccess | GuardFailure> {
  if (process.env.AW_BENCH_MODE === '1') return { ok: true }
  // 既有单测环境无 host 进程：未显式开启 R42 live gate 且无测试注入 fetcher 时跳过，避免把历史单测全变成离线失败。
  if (process.env.AGENTWORKSHOP_TEST === '1' && !liveFetcher && process.env.AW_R42_LIVE_GATE !== '1') return { ok: true }
  const res = await fetchLiveSnapshot(_lineId ?? '')
  if (!res.ok) return res
  const s = res.snapshot
  const now = Date.now()
  const ts = tsMs(s.ts)
  if (!Number.isFinite(ts)) return { ok: false, code: 'LIVE_STATE_UNAVAILABLE', message: '实时快照缺少有效时间戳，拒绝写设备' }
  const age = now - ts
  if (age > LIVE_FRESH_MS || age < -60_000) return { ok: false, code: 'LIVE_STATE_UNAVAILABLE', message: `实时快照过期（age=${age}ms > ${LIVE_FRESH_MS}ms），拒绝写设备`, details: { age } }
  const linkState = String(s.link?.state ?? '').toLowerCase()
  if (!['ok', 'online', 'connected'].includes(linkState)) return { ok: false, code: 'PLC_OFFLINE', message: `PLC 链路不可用（link.state=${s.link?.state ?? 'missing'}），拒绝写设备`, details: { linkState: s.link?.state ?? null } }
  if (s.state !== 3 || Number(s.tripCode ?? 0) !== 0) {
    return { ok: false, code: 'LINE_NOT_RUNNING', message: `产线不在运行态（state=${s.state}, tripCode=${s.tripCode ?? 0}；要求 state=3 且 tripCode=0），拒绝写设备`, details: { state: s.state, tripCode: s.tripCode ?? 0 } }
  }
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
  paramsSnapshot?: Array<{ nodeId: string, value: number }>
  commitException?: boolean
}): Promise<{ ok: true, exceptionUsed?: string } | GuardFailure> {
  const hard0 = checkHardLimits(args.node, args.eng, { skipRecipe: args.skipRecipe, exceptionAllowed: false })
  if (hard0.ok) {
    if (args.checkLive !== false) {
      const live = await checkLiveGate(args.lineId ?? args.node.lineId)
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
    const live = await checkLiveGate(args.lineId ?? args.node.lineId)
    if (!live.ok) return live
  }
  return { ok: true, exceptionUsed: args.exceptionId }
}

export { ErrorCodes }
