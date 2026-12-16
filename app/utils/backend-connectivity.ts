/**
 * 后端连通性监控的纯算法与客户端信号总线。
 *
 * 这里不依赖 Vue/Pinia/DOM 全局,便于两端共用与单测:
 *  - 健康探活的超时、退避、抖动、状态判定(单次失败先 degraded,连续失败才 offline);
 *  - WebSocket 重连退避;
 *  - apiFetch / axios / WS 把失败与恢复信号汇聚给全局连接 store。
 */

export const BACKEND_RECONNECTED_EVENT = 'aw:backend-reconnected'
export const HEALTH_PROBE_TIMEOUT_MS = 3_000
export const HEALTH_POLL_ONLINE_MS = 15_000
export const HEALTH_POLL_HIDDEN_MS = 30_000
export const HEALTH_RETRY_BASE_MS = 1_000
export const HEALTH_RETRY_MAX_MS = 10_000
export const HEALTH_STARTING_RETRY_MS = 1_000
export const HEALTH_SLOW_LATENCY_MS = 2_000
export const HEALTH_SLOW_LAG_MS = 1_000
export const OFFLINE_FAILURE_THRESHOLD = 2

export type BackendStatus = 'checking' | 'online' | 'degraded' | 'offline' | 'restarting'
export type BackendDesktopState = '' | 'connecting' | 'online' | 'degraded' | 'offline'
export type BackendTone = 'neutral' | 'success' | 'warning' | 'error'

/** 指示灯/文案语义:绿=正常,橙=警告(波动/重启中),红=错误(已断开),灰=检查中 */
export function backendStatusTone(status: BackendStatus): BackendTone {
  if (status === 'online') return 'success'
  if (status === 'degraded' || status === 'restarting') return 'warning'
  if (status === 'offline') return 'error'
  return 'neutral'
}

export interface HealthPayloadLike {
  status?: string
  workshop?: string
  version?: string
  uptimeMs?: number
  lagMs?: number
  timestamp?: string
  memory?: { heapRatio?: number }
}

export interface HealthProbeResult {
  ok: boolean
  status: number | null
  latencyMs: number | null
  payload: HealthPayloadLike | null
  errorCode: '' | 'NETWORK' | 'TIMEOUT' | 'HTTP' | 'MALFORMED' | 'WORKSHOP_STARTING'
  errorMessage: string
}

export type BackendSignalType = 'request-ok' | 'request-failed' | 'ws-open' | 'ws-closed' | 'backend-state'
export interface BackendSignal {
  type: BackendSignalType
  code?: string
  status?: number
  at: number
}

/**
 * 指数退避 + 有界抖动:避免断连时同端多个轮询/多个客户端在同一毫秒重试。
 * 抖动范围 [1-ratio, 1+ratio],不会被压到 0。
 */
export function jitteredDelay(baseMs: number, random: () => number = Math.random, jitterRatio = 0.2): number {
  const safeBase = Number.isFinite(baseMs) && baseMs > 0 ? baseMs : HEALTH_RETRY_BASE_MS
  const safeRatio = Number.isFinite(jitterRatio) ? Math.min(Math.max(jitterRatio, 0), 0.5) : 0.2
  const sample = Number.isFinite(random()) ? Math.min(Math.max(random(), 0), 1) : 0.5
  const factor = 1 - safeRatio + sample * safeRatio * 2
  return Math.max(100, Math.round(safeBase * factor))
}

/** 连续失败 → 下次探活间隔(1s 起指数退避,10s 封顶,带抖动) */
export function healthRetryDelayMs(consecutiveFailures: number, random: () => number = Math.random): number {
  const failures = Math.max(1, Math.trunc(Number.isFinite(consecutiveFailures) ? consecutiveFailures : 1))
  const base = Math.min(HEALTH_RETRY_MAX_MS, HEALTH_RETRY_BASE_MS * 2 ** Math.min(failures - 1, 5))
  return jitteredDelay(base, random)
}

/** 健康探活完成后的下一次间隔:正常 15s(页签隐藏 30s),启动中 1s,失败走指数退避 */
export function nextHealthPollDelay(input: {
  consecutiveFailures: number
  workshop?: string
  hidden?: boolean
  random?: () => number
}): number {
  const random = input.random ?? Math.random
  if (input.consecutiveFailures > 0) return healthRetryDelayMs(input.consecutiveFailures, random)
  if (input.workshop && input.workshop !== 'ready') return jitteredDelay(HEALTH_STARTING_RETRY_MS, random, 0.1)
  return jitteredDelay(input.hidden ? HEALTH_POLL_HIDDEN_MS : HEALTH_POLL_ONLINE_MS, random, 0.05)
}

/** WebSocket 断线重连退避:1s→2s→4s→8s→10s 封顶,带抖动 */
export function wsRetryDelayMs(retry: number, random: () => number = Math.random): number {
  const n = Math.max(0, Math.min(4, Math.trunc(Number.isFinite(retry) ? retry : 0)))
  return jitteredDelay(Math.min(10_000, 1_000 * 2 ** n), random, 0.2)
}

/** 单次失败先提示 degraded,连续失败达到阈值才判 offline */
export function statusAfterProbeFailure(consecutiveFailures: number): 'degraded' | 'offline' {
  return consecutiveFailures >= OFFLINE_FAILURE_THRESHOLD ? 'offline' : 'degraded'
}

/** 解析 /api/health 的信封或裸响应 */
export function readHealthPayload(raw: unknown): HealthPayloadLike | null {
  if (!raw || typeof raw !== 'object') return null
  const obj = raw as Record<string, unknown>
  const candidate = obj.data && typeof obj.data === 'object' ? obj.data as Record<string, unknown> : obj
  const workshop = typeof candidate.workshop === 'string' ? candidate.workshop : undefined
  const status = typeof candidate.status === 'string' ? candidate.status : undefined
  const version = typeof candidate.version === 'string' ? candidate.version : undefined
  const uptimeMs = typeof candidate.uptimeMs === 'number' ? candidate.uptimeMs : undefined
  const lagMs = typeof candidate.lagMs === 'number' ? candidate.lagMs : undefined
  const timestamp = typeof candidate.timestamp === 'string' ? candidate.timestamp : undefined
  const memoryRaw = candidate.memory && typeof candidate.memory === 'object' ? candidate.memory as Record<string, unknown> : null
  const heapRatio = typeof memoryRaw?.heapRatio === 'number' ? memoryRaw.heapRatio : undefined
  if (!status && !workshop && !version) return null
  return {
    ...(status !== undefined ? { status } : {}),
    ...(workshop !== undefined ? { workshop } : {}),
    ...(version !== undefined ? { version } : {}),
    ...(uptimeMs !== undefined ? { uptimeMs } : {}),
    ...(lagMs !== undefined ? { lagMs } : {}),
    ...(timestamp !== undefined ? { timestamp } : {}),
    ...(memoryRaw ? { memory: { ...(heapRatio !== undefined ? { heapRatio } : {}) } } : {}),
  }
}

/** 判定一次 HTTP 响应是否代表后端健康;workshop 尚未就绪单独归类(服务活着但还在装配) */
export function classifyHealthResponse(httpOk: boolean, httpStatus: number, payload: HealthPayloadLike | null): HealthProbeResult {
  if (!httpOk) {
    return {
      ok: false,
      status: httpStatus,
      latencyMs: null,
      payload,
      errorCode: 'HTTP',
      errorMessage: `健康检查返回 HTTP ${httpStatus}`,
    }
  }
  if (!payload || payload.status !== 'ok') {
    return {
      ok: false,
      status: httpStatus,
      latencyMs: null,
      payload,
      errorCode: 'MALFORMED',
      errorMessage: '健康检查响应格式异常',
    }
  }
  if (payload.workshop && payload.workshop !== 'ready') {
    return {
      ok: false,
      status: httpStatus,
      latencyMs: null,
      payload,
      errorCode: 'WORKSHOP_STARTING',
      errorMessage: '工作台仍在初始化',
    }
  }
  return {
    ok: true,
    status: httpStatus,
    latencyMs: null,
    payload,
    errorCode: '',
    errorMessage: '',
  }
}

/** 从 fetch/ofetch/axios/ApiError 错误形态提取 HTTP 状态(无状态返回 0) */
export function httpStatusOf(err: unknown): number {
  if (!err || typeof err !== 'object') return 0
  const e = err as { response?: { status?: number }, statusCode?: number, status?: number }
  return Number(e.response?.status ?? e.statusCode ?? e.status ?? 0)
}

/** 哪些请求错误提示后端可能不可达(业务 4xx 不触发探活,避免误报) */
export function isBackendFailureSignal(code: string | number | undefined, status: number | undefined): boolean {
  if (code === 'NETWORK' || code === 'TIMEOUT') return true
  return typeof status === 'number' && (status === 502 || status === 503 || status === 504 || status >= 500)
}

/** AbortSignal.timeout()/axios 超时与调用方主动取消必须区分:超时仍应探活与重试 */
export function isTimeoutReason(reason: unknown): boolean {
  if (!reason || typeof reason !== 'object') return false
  const candidate = reason as { name?: string, code?: string | number }
  return candidate.name === 'TimeoutError' || candidate.code === 'ETIMEDOUT' || candidate.code === 'ECONNABORTED'
}

/** 调用方主动取消(AbortController / axios cancel)不是后端故障,不触发探活/重试/提示 */
export function isRequestCanceled(error: {
  name?: string
  code?: string | number
  message?: string
  signal?: { aborted?: boolean, reason?: unknown }
  config?: { signal?: { aborted?: boolean, reason?: unknown } }
} | null | undefined): boolean {
  if (!error) return false
  if (error.name === 'TimeoutError') return false
  if (isTimeoutReason(error.signal?.reason) || isTimeoutReason(error.config?.signal?.reason)) return false
  if (error.code === 'ECONNABORTED' || /timeout/i.test(String(error.message ?? ''))) return false
  if (error.code === 'ERR_CANCELED' || error.code === 'CANCELED') return true
  if (error.name === 'CanceledError') return true
  // 信号已中止(且上面已排除超时)即调用方主动取消;无信号归属的裸 AbortError 可能是内部超时,不当作取消。
  return Boolean(error.signal?.aborted || error.config?.signal?.aborted)
}

// ── 客户端信号总线:apiFetch / axios / WS 共享,不引入 store 循环依赖 ──
type BackendSignalListener = (signal: BackendSignal) => void
const listeners = new Set<BackendSignalListener>()

export function subscribeBackendSignals(listener: BackendSignalListener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function emitBackendSignal(signal: Omit<BackendSignal, 'at'> & { at?: number }): void {
  if (!listeners.size) return
  const payload: BackendSignal = { ...signal, at: signal.at ?? Date.now() }
  for (const listener of [...listeners]) {
    try {
      listener(payload)
    }
    catch {
      // 观测信号绝不能影响主请求/连接流程
    }
  }
}
