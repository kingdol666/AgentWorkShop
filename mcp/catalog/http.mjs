/**
 * mcp/catalog/http.mjs —— 平台 HTTP 调用与运行时(rt)装配(纯 Node ESM,零别名依赖)。
 * 保留旧 mcp/aw-mcp-server.mjs 的 apiCall / doLogin 抛出语义(供 legacy 工具与单测原样复用),
 * 同时提供新工具首选的不抛异常 rt.request(method, path, { query, body, timeoutMs, auth })。
 */
import { discoverInstance, discoverWithReport, readMcpEnabled } from '../discovery.mjs'
import { queryOf } from './helpers.mjs'

export const DEFAULT_TIMEOUT_MS = Number(process.env.AW_MCP_TIMEOUT_MS ?? 30_000)
export const INVOKE_TIMEOUT_MS = 200_000
export const MCP_DISABLED_TEXT = 'MCP 集成已停用:请到平台「系统设置 → MCP 集成」打开「启动 MCP 集成」(或在 MCP 适配插件面板一键开启),或为 MCP 进程设置环境变量 AW_MCP_ENABLED=true。'

export class AuthRequiredError extends Error {}

/** 登录被拒(凭据错误/账号不存在)——不是网络问题,不得触发端口重发现 */
export class LoginError extends Error {}

export function isNetworkError(err) {
  return err instanceof TypeError || err?.name === 'AbortError' || err?.name === 'TimeoutError'
}

// 丢失响应不代表请求未落库。只有读请求可重新发现实例，有幂等键的任务也必须留在原实例。
export function networkRetryPolicy(method, path, body) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(method)) return 'rediscover'
  if (method === 'POST' && /^\/api\/workshop\/channels\/[^/?#]+\/tasks$/.test(path)
    && typeof body?.clientTaskId === 'string' && body.clientTaskId.trim() && body.clientTaskId.length <= 128) return 'same-origin'
  return 'none'
}

export function isEnvelope(json) {
  return json != null && typeof json === 'object' && !Array.isArray(json) && 'code' in json && 'data' in json
}

// 未显式指定实例时，首次发现即绑定。手工登录可换 token，但不能迁移环境变量中的账号密码。
export function pinCredentials(state, base) {
  if (!base) return
  if (state.token) state._tokenBase ??= base
  if (state.env?.AW_EMAIL || state.env?.AW_PASSWORD || state.env?.AW_PASS) state._envBase ??= base
}

export async function ensureBase(state) {
  if (state.base) {
    pinCredentials(state, state.base)
    return state.base
  }
  const found = await discoverInstance({ cwd: state.cwd, env: state.env })
  if (!found) {
    throw new Error('未发现运行中的 AgentWorkShop 实例(已探测锁文件/惯例端口/config.yml)。请先 aw start,或为 MCP 进程设置 AW_BASE_URL / AW_PORT。')
  }
  state.base = found.base
  pinCredentials(state, found.base)
  state.port = found.port
  state.source = found.source
  return state.base
}

export async function doLogin(state, email, password, fromEnv = false) {
  const base = await ensureBase(state)
  if (base !== state.base || (fromEnv && base !== state._envBase)) {
    throw new LoginError('平台地址已变化，请在 aw_login 中显式提供新实例的用户名和密码。')
  }
  const res = await fetch(`${base}/api/users/login`, {
    method: 'POST',
    redirect: 'error',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
    signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
  })
  const json = await res.json().catch(() => null)
  if (!res.ok || !json?.data?.token) {
    throw new LoginError(`登录失败(HTTP ${res.status}): ${json?.message ?? res.statusText}`)
  }
  if (base !== state.base) throw new LoginError('登录期间平台地址已变化，请重新登录。')
  state._tokenBase = base
  state.token = json.data.token
  state.user = json.data.user ?? null
  state.loginError = null
  return { user: state.user }
}

export async function ensureToken(state) {
  if (state.token) return state.token
  const email = state.env?.AW_EMAIL
  const password = state.env?.AW_PASSWORD ?? state.env?.AW_PASS
  if (!email || !password) {
    throw new AuthRequiredError('未鉴权:请先调用 aw_login 工具,或设置环境变量 AW_EMAIL + AW_PASSWORD(或 AW_TOKEN);也可在 MCP 客户端 headers 直接配置 Authorization: Bearer <平台用户token>。实例若从未初始化管理员,先用 Web /setup 注册(首注册即 admin)。')
  }
  await doLogin(state, email, password, true)
  return state.token
}

/** 与旧 aw-mcp-server.mjs apiCall 完全一致的语义(HTTP 非 2xx 返回 {ok:false},网络/登录失败抛异常) */
export async function apiCall(state, method, path, body, opts = {}) {
  const { timeoutMs = DEFAULT_TIMEOUT_MS, auth = true } = opts
  let base, token
  const doFetch = async () => {
    base ??= await ensureBase(state)
    const headers = { 'content-type': 'application/json' }
    if (auth) {
      // aw_status 或并发读请求可能更新 state.base，已签发的凭据只能用于原实例。
      token = await ensureToken(state)
      if (base !== state.base || base !== state._tokenBase || token !== state.token) throw new LoginError('平台地址已变化，请重新登录。')
      headers.authorization = `Bearer ${token}`
    }
    return fetch(`${base}${path}`, {
      method,
      redirect: 'error',
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    })
  }
  let res
  try {
    res = await doFetch()
  }
  catch (err) {
    if (!isNetworkError(err)) throw err
    const retry = networkRetryPolicy(method, path, body)
    if (retry === 'none' || !base) throw err
    if (retry === 'rediscover') {
      if (state._fixedBase) throw new Error(`平台自环不可达(${state.base}): ${err?.message ?? err}`, { cause: err })
      state.base = null
      state.port = null
      state.source = null
      base = await ensureBase(state)
    }
    try {
      res = await doFetch()
    }
    catch (err2) {
      throw new Error(`平台不可达(重试 ${base} 仍失败): ${err2?.message ?? err?.message}`, { cause: err2 })
    }
  }
  if (res.status === 401 && auth) {
    if (base !== state.base || token !== state.token) {
      return { ok: false, status: 401, data: null, message: '平台地址或会话凭据已变化，未重登或重发请求。' }
    }
    if (state.token && state._externalTokenOnly) {
      // 外部显式传入的 token 过期/无效时不拿旧 env 密码盲目覆盖,直接返回 401 让调用方重新登录
      return { ok: false, status: 401, data: null, message: '鉴权失败(401):当前会话 token 无效或已过期,请用 aw_login 重新登录或在 MCP 配置中更新 Bearer token。' }
    }
    state.token = null
    await ensureToken(state)
    res = await doFetch()
  }
  const json = await res.json().catch(() => null)
  return {
    ok: res.ok,
    status: res.status,
    data: isEnvelope(json) ? json.data : json,
    message: json?.message ?? res.statusText,
  }
}

/** 默认总闸读取:AW_MCP_ENABLED env > runtime-settings.json(configRoot 优先),3s 缓存 */
export function defaultIsMcpEnabled(state) {
  const now = Date.now()
  if (!state._mcpEnabledCache || now - state._mcpEnabledCache.at > 3000) {
    state._mcpEnabledCache = { at: now, value: readMcpEnabled({ cwd: state.cwd, env: state.env, ...(state.configRoot ? { configRoot: state.configRoot } : {}) }) }
  }
  return state._mcpEnabledCache.value
}

/**
 * 给会话 state 装配统一的 rt 接口(非破坏、幂等)。
 * state 本身即会话凭证载体(token/user/loginError),保证多会话互相隔离。
 */
export function attachRuntime(state, extras = {}) {
  if (extras && typeof extras === 'object') {
    for (const [k, v] of Object.entries(extras)) {
      if (['statusExtra', 'isMcpEnabledFn', 'request', 'callPlatform', 'login'].includes(k)) continue
      state[k] = v
    }
  }
  state.request = extras.request ?? (async (method, path, opts = {}) => {
    const { query, body, timeoutMs, auth = true } = opts
    const qs = query ? queryOf(query) : ''
    const sep = path.includes('?') ? '&' : '?'
    const fullPath = qs ? `${path}${sep}${qs.replace(/^\?/, '')}` : path
    try {
      return await apiCall(state, String(method).toUpperCase(), fullPath, body, { timeoutMs, auth })
    }
    catch (err) {
      return { ok: false, status: Number(err?.status ?? 0) || 0, data: null, message: err?.message ?? String(err) }
    }
  })
  state.callPlatform = extras.callPlatform ?? ((method, path, body, opts) => apiCall(state, method, path, body, opts))
  state.login = extras.login ?? (async (email, password) => {
    const e = email ?? state.env?.AW_EMAIL
    const p = password ?? state.env?.AW_PASSWORD ?? state.env?.AW_PASS
    if (!e || !p) return { ok: false, message: '缺少凭据:请传 email/password,或设置 AW_EMAIL/AW_PASSWORD 环境变量。' }
    try {
      const { user } = await doLogin(state, e, p, email == null || password == null)
      state._externalTokenOnly = false
      return { ok: true, user }
    }
    catch (err) {
      state.loginError = err?.message ?? String(err)
      return { ok: false, message: state.loginError }
    }
  })
  state.isMcpEnabled = extras.isMcpEnabledFn ?? (() => defaultIsMcpEnabled(state))
  state.discoverReport = async () => discoverWithReport({ cwd: state.cwd, env: state.env })
  state.statusExtra = typeof extras.statusExtra === 'function'
    ? extras.statusExtra
    : () => ({ transport: 'stdio', plugin: null, mcpUrl: null })
  return state
}
