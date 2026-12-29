/**
 * 统一 API 客户端 —— 全部手写 fetch 的单一收口。
 * - 信封解析:{code, message, data};code !== 0 或非 2xx 一律抛 ApiError
 * - ApiError 保留业务码与 HTTP 状态(调用方可分支),message 为后端可读文案
 * - 网络层失败(TypeError/断网)→ ApiError('NETWORK'),不再裸奔 "Failed to fetch"
 * - 网络错误/超时/5xx 同步广播给全局连接监控(触发 /api/health 探活与自动重连)
 * - 幂等 GET 默认最多重试 2 次(5xx/网络错误/超时;指数退避+抖动);写操作永不重试
 * - 调用方取消(AbortSignal)→ ApiError('CANCELED'),不广播失败信号、不重试、不提示
 */
import { sessionRevision } from '../../utils/api-token'
import { readAuthToken, handleAuthExpired } from '~/utils/auth-session'
import { emitBackendSignal, isBackendFailureSignal, isRequestCanceled, isTimeoutReason, jitteredDelay } from '~/utils/backend-connectivity'

export { isPendingApproval, type PendingApproval } from '~/utils/pending-approval'

export class ApiError extends Error {
  readonly code: string | number
  readonly status: number

  constructor(code: string | number, status: number, message: string) {
    super(message)
    this.name = 'ApiError'
    this.code = code
    this.status = status
  }
}

/** 鉴权头(token → Bearer;三通道读取与 axios 侧共用) */
function authHeaders(json = true): Record<string, string> {
  const token = readAuthToken()
  const h: Record<string, string> = {}
  if (token) h.authorization = `Bearer ${token}`
  if (json) h['content-type'] = 'application/json'
  return h
}

const CANCELED_MESSAGE = '请求已取消'

function canceledError(): ApiError {
  return new ApiError('CANCELED', 0, CANCELED_MESSAGE)
}

function timeoutError(): ApiError {
  return new ApiError('TIMEOUT', 0, '请求超时，正在自动检查后端连接')
}

/** 调用方信号中止时区分超时与主动取消(AbortSignal.timeout 仍按 TIMEOUT 处理) */
function abortError(signal?: AbortSignal): ApiError {
  return isTimeoutReason(signal?.reason) ? timeoutError() : canceledError()
}

/** 退避等待可被调用方取消/超时,中止后立刻结束而不是继续发起下一个 attempt */
function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError(signal))
      return
    }
    const onAbort = () => {
      clearTimeout(timer)
      reject(abortError(signal))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function isIdempotent(init?: RequestInit): boolean {
  const method = (init?.method ?? 'GET').toUpperCase()
  return method === 'GET' || method === 'HEAD'
}

/** 单次请求:信封解析 + 错误归一化(所有失败路径都抛 ApiError) */
async function attemptOnce<T>(base: string, path: string, init?: RequestInit, timeoutMs?: number): Promise<T> {
  const requestRevision = sessionRevision()
  const callerSignal = init?.signal ?? undefined
  // 调用方可用 timeoutMs 放宽单请求上限(如 compact 需要数分钟),否则用默认值防连接黑洞挂起。
  const timeoutSignal = AbortSignal.timeout(timeoutMs ?? (init?.method && init.method.toUpperCase() !== 'GET' ? 30_000 : 15_000))
  const signal = callerSignal ? AbortSignal.any([callerSignal, timeoutSignal]) : timeoutSignal
  let res: Response
  try {
    // 超时防挂起:无 AbortSignal 的 fetch 在连接黑洞时 promise 永不 settle,loading 永卡
    res = await fetch(base + path, {
      ...init,
      headers: { ...authHeaders(!!init?.body && !(init.body instanceof FormData)), ...init?.headers },
      signal,
    })
  }
  catch (err) {
    const failure = err as { name?: string, code?: string | number, message?: string }
    const timedOut = timeoutSignal.aborted
      || isTimeoutReason(callerSignal?.reason)
      || failure?.name === 'TimeoutError'
      || failure?.code === 'ECONNABORTED'
      || (failure?.name === 'AbortError' && !callerSignal?.aborted)
    if (timedOut) {
      emitBackendSignal({ type: 'request-failed', code: 'TIMEOUT' })
      throw timeoutError()
    }
    // 调用方主动取消(切换文件/页面卸载等)不是后端故障:不广播信号、不重试、换掉裸 AbortError。
    if (callerSignal?.aborted || isRequestCanceled(err as { name?: string, code?: string | number })) {
      throw abortError(callerSignal)
    }
    emitBackendSignal({ type: 'request-failed', code: 'NETWORK' })
    throw new ApiError('NETWORK', 0, '无法连接后端服务，正在尝试自动重连')
  }
  let json: { code?: string | number, message?: string, data?: T } | null = null
  try {
    json = await res.json()
  }
  catch {
    if (callerSignal?.aborted) throw abortError(callerSignal)
    // 非 JSON 响应(代理/网关 HTML 错误页等)——按状态码归一化
  }
  if (callerSignal?.aborted) throw abortError(callerSignal)
  // 401 与 axios 路径共用同一收尾:清登录态 + 去重 toast + 打开登录框。
  // 旧实现只抛 ApiError,65 处 apiFetch 调用点在凭据过期时不会自愈。
  if (res.status === 401) handleAuthExpired(requestRevision)
  if (!res.ok) {
    if (isBackendFailureSignal(json?.code, res.status)) {
      emitBackendSignal({ type: 'request-failed', code: String(json?.code ?? `HTTP_${res.status}`), status: res.status })
    }
    throw new ApiError(
      json?.code ?? `HTTP_${res.status}`,
      res.status,
      json?.message || `请求失败(HTTP ${res.status})`,
    )
  }
  if (json?.code !== 0) {
    throw new ApiError(json?.code ?? 'REQUEST_ERROR', res.status, json?.message || '请求失败')
  }
  emitBackendSignal({ type: 'request-ok' })
  return json.data as T
}

/**
 * 统一请求入口。
 * @param opts.base   API 前缀(如 '/api/workshop/daq')
 * @param opts.path   路径后缀(如 '/:id/bind')
 * @param opts.init   fetch RequestInit(body 由调用方 JSON.stringify)
 * @param opts.retries 幂等请求额外重试次数(仅 5xx/网络错误/超时;缺省 2,显式 0 关闭)
 */
export async function apiFetch<T>(opts: { base: string, path?: string, init?: RequestInit, retries?: number, timeoutMs?: number }): Promise<T> {
  const { base, path = '', init, timeoutMs } = opts
  const idempotent = isIdempotent(init)
  const retries = idempotent ? Math.max(0, opts.retries ?? 2) : 0
  const attempts = idempotent ? retries + 1 : 1
  let lastError: ApiError | undefined
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      return await attemptOnce<T>(base, path, init, timeoutMs)
    }
    catch (err) {
      const apiErr = err instanceof ApiError
        ? err
        : new ApiError('INTERNAL_ERROR', 0, apiErrorMessage(err))
      const retryable = idempotent && (apiErr.code === 'NETWORK' || apiErr.code === 'TIMEOUT' || apiErr.status >= 500)
      lastError = apiErr
      if (!retryable || attempt === attempts - 1) throw apiErr
      const signal = init?.signal ?? undefined
      // 调用方信号已中止(例如 AbortSignal.timeout 已触发):不再等待下一次重试,保留 TIMEOUT/CANCELED 原语义。
      if (signal?.aborted) throw apiErr
      await sleep(jitteredDelay(300 * 2 ** attempt, Math.random, 0.2), signal)
    }
  }
  throw lastError ?? new ApiError('INTERNAL_ERROR', 0, '请求失败')
}
