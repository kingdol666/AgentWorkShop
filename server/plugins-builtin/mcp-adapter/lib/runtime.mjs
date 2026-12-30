/**
 * mcp-adapter/lib/runtime.mjs —— 插件会话级 rt 工厂。
 * - 严格锁定本宿主进程的自环 origin(uptimeMs 校验 + _fixedBase 禁止跨实例回落)
 * - 会话级用户 token 隔离;支持接入令牌模式下的懒加载服务账号
 * - 平台 mcp.enabled 总闸读取(≤3s 缓存)
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { attachRuntime, isEnvelope, networkRetryPolicy } from '../../../../mcp/catalog/http.mjs'
import { queryOf } from '../../../../mcp/catalog/helpers.mjs'
import { buildCandidates } from '../../../../mcp/discovery.mjs'

function trimSlash(u) {
  return String(u || '').replace(/\/+$/, '')
}

async function probeHealthFull(base, timeoutMs = 2500) {
  try {
    const r = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(timeoutMs) })
    if (!r.ok) return null
    const j = await r.json().catch(() => null)
    const d = j && typeof j === 'object' && 'data' in j ? j.data : j
    if (!d || d.status !== 'ok') return null
    return d
  }
  catch {
    return null
  }
}

/** 解析本进程自环 origin(优先 uptimeMs 匹配本进程 uptime,防多实例串台) */
export async function resolveSelfOrigin({ explicitOrigin, cwd = process.cwd() } = {}) {
  if (explicitOrigin && String(explicitOrigin).trim()) {
    const base = trimSlash(explicitOrigin)
    const health = await probeHealthFull(base, 4000)
    return { base, port: Number(new URL(base).port) || null, health, source: 'plugin:self_origin' }
  }
  const cands = buildCandidates({ cwd, env: process.env, defaults: ['3001', '3000'] })
  const probed = []
  const uptimeNow = process.uptime() * 1000
  for (const c of cands) {
    const base = c.base ?? `http://127.0.0.1:${c.port}`
    if (c.base && !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(base)) continue
    const key = base.replace(/\/+$/, '')
    if (probed.some(p => p.base === key)) continue
    const health = await probeHealthFull(key, 2500)
    const entry = { base: key, ok: Boolean(health), health, source: c.source }
    probed.push(entry)
    if (health && Math.abs(Number(health.uptimeMs ?? -1e12) - uptimeNow) < 5000) {
      entry.selfMatch = true
      return { base: key, port: Number(new URL(key).port) || null, health, source: c.source, candidates: probed }
    }
  }
  const envOrLock = probed.find(p => p.ok && /env:PORT|env:NUXT_PORT|lock/.test(p.source))
  if (envOrLock) {
    return { base: envOrLock.base, port: Number(new URL(envOrLock.base).port) || null, health: envOrLock.health, source: envOrLock.source, candidates: probed }
  }
  return null
}

/** 平台 MCP 总闸(与 mcp/discovery.mjs readMcpEnabled 语义一致,叠加内存配置实时值) */
export function makeMcpEnabledReader(ctx) {
  let cache = { at: 0, value: false }
  const reader = () => {
    const now = Date.now()
    if (now - cache.at < 3000) return cache.value
    let val
    const envVal = String(process.env.AW_MCP_ENABLED ?? '').trim()
    if (envVal) {
      val = /^(1|true|on|yes)$/i.test(envVal)
    }
    else {
      try {
        val = ctx.config?.get?.('mcp.enabled') === true
      }
      catch { val = false }
      if (!val) {
        try {
          const file = join(ctx.paths?.configRoot || process.cwd(), 'runtime-settings.json')
          if (existsSync(file)) {
            const raw = JSON.parse(readFileSync(file, 'utf8'))
            val = raw?.overrides?.['mcp.enabled'] === true
          }
        }
        catch { val = false }
      }
    }
    cache = { at: now, value: val }
    return val
  }
  reader.invalidate = () => {
    cache = { at: 0, value: false }
  }
  return reader
}

/**
 * 创建会话级运行时 rt(普通对象,含 token/user 会话态与统一方法)。
 * bearer/viaAccessKey 由 MCP 传输层鉴权后传入,本会话生命周期内独享。
 */
export function createSessionRuntime({ ctx, getSetting, hostBag, isMcpEnabledFn, mcpMeta, auth, verifiedUser }) {
  const explicitOrigin = String(getSetting('self_origin') || '').trim()
  const selfCacheRef = mcpMeta.selfOriginCache
  const initialBase = !explicitOrigin && Date.now() - selfCacheRef.at < 60_000 ? selfCacheRef.base : null
  const session = {
    env: { AW_MCP_ENABLED: process.env.AW_MCP_ENABLED, ...(explicitOrigin ? { AW_BASE_URL: explicitOrigin } : {}) },
    cwd: process.cwd(),
    configRoot: ctx.paths?.configRoot,
    base: initialBase,
    port: initialBase ? (Number(new URL(initialBase).port) || null) : null,
    source: initialBase ? 'cache' : null,
    token: auth?.viaAccessKey ? null : (auth?.bearer ?? null),
    user: auth?.viaAccessKey ? null : (verifiedUser ?? null),
    loginError: null,
    _fixedBase: true,
    _serviceToken: false,
    host: hostBag,
    _mcpEnabledCache: null,
  }

  const ensureSelfBase = async (forceRefresh = false) => {
    // 共享缓存只用于初始化。已有会话不得把本实例的凭据交给新发现的实例。
    if (!forceRefresh && session.base) return session.base
    const found = await resolveSelfOrigin({ explicitOrigin, cwd: process.cwd() })
    if (!found) {
      throw new Error('未找到当前宿主进程的自环监听地址(可检查插件设置 self_origin,或确认平台 HTTP 已就绪)。')
    }
    if (session.base && session.base !== found.base) {
      throw new Error('宿主地址已变化，请重新建立 MCP 会话。')
    }
    selfCacheRef.base = found.base
    selfCacheRef.at = Date.now()
    selfCacheRef.health = found.health
    session.base = found.base
    session.port = found.port
    session.source = found.source
    return found.base
  }

  const doPasswordLogin = async (email, password, base) => {
    base ??= await ensureSelfBase(true)
    const res = await fetch(`${base}/api/users/login`, {
      method: 'POST',
      redirect: 'error',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password }),
      signal: AbortSignal.timeout(20_000),
    })
    const json = await res.json().catch(() => null)
    if (!res.ok || !json?.data?.token) {
      throw new Error(`登录失败(HTTP ${res.status}): ${json?.message ?? res.statusText}`)
    }
    return json.data
  }

  const ensureServiceAccountToken = async (base) => {
    const email = String(getSetting('service_email') || '').trim()
    const password = String(getSetting('service_password') || '')
    if (!email || !password) return null
    const data = await doPasswordLogin(email, password, base)
    session.token = data.token
    session.user = data.user ?? null
    session._serviceToken = true
    return session.token
  }

  const rawFetch = async (base, method, fullPath, body, token, timeoutMs) => {
    const headers = { 'content-type': 'application/json', 'accept': 'application/json' }
    if (token) headers.authorization = `Bearer ${token}`
    const res = await fetch(`${base}${fullPath}`, {
      method,
      redirect: 'error',
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs ?? 30_000),
    })
    const json = await res.json().catch(() => null)
    return { res, json }
  }

  const callSelf = async (method, path, body, opts = {}) => {
    const { timeoutMs = 30_000, auth: needAuth = true } = opts
    const unauthorizedResult = () => ({
      ok: false,
      status: 401,
      data: null,
      message: '未鉴权(401):请在 MCP 客户端 Authorization Bearer 配置平台用户 token(ut-...),或调用 aw_login(email, password),或在 MCP 适配插件设置配置 service_email/service_password 服务账号。',
    })
    const resolveToken = async () => {
      if (!needAuth) return null
      if (session.token) return session.token
      return await ensureServiceAccountToken()
    }

    let token
    try {
      token = await resolveToken()
    }
    catch (err) {
      return { ok: false, status: 401, data: null, message: `服务账号登录失败: ${err?.message ?? String(err)}` }
    }
    if (needAuth && !token) return unauthorizedResult()

    let round, base
    try {
      base = await ensureSelfBase()
      round = await rawFetch(base, method, path, body, token, timeoutMs)
    }
    catch (err) {
      const retry = networkRetryPolicy(method, path, body)
      if (retry === 'none' || !base) {
        return { ok: false, status: 0, data: null, message: `平台请求结果未知，未自动重试: ${err?.message ?? String(err)}` }
      }
      try {
        if (retry === 'rediscover') base = await ensureSelfBase(true)
        round = await rawFetch(base, method, path, body, token, timeoutMs)
      }
      catch (err2) {
        return { ok: false, status: 0, data: null, message: `平台自环不可达: ${err2?.message ?? err?.message ?? String(err)}` }
      }
    }

    if (round.res.status === 401 && needAuth && session._serviceToken && session.token === token) {
      session.token = null
      const retryToken = await ensureServiceAccountToken(base).catch(() => null)
      if (retryToken) {
        try {
          round = await rawFetch(base, method, path, body, retryToken, timeoutMs)
        }
        catch (err) {
          return { ok: false, status: 0, data: null, message: `重登后平台请求结果未确认: ${err?.message ?? String(err)}` }
        }
      }
    }

    const { res, json } = round
    const bizErr = json && typeof json === 'object' && 'code' in json && typeof json.code === 'number' && json.code !== 0
    return {
      ok: res.ok && !bizErr,
      status: res.status,
      data: isEnvelope(json) ? json.data : json,
      message: res.status === 401 && needAuth && !session._serviceToken
        ? `${json?.message ?? '未授权'}（当前会话平台 token 无效或已过期，请用 aw_login 重新登录或更新 MCP 客户端 Bearer token）`
        : (json?.message ?? res.statusText),
    }
  }

  const request = async (method, path, opts = {}) => {
    const { query, body, timeoutMs, auth: needAuth = true } = opts
    const qs = query ? queryOf(query) : ''
    const sep = path.includes('?') ? '&' : '?'
    const fullPath = qs ? `${path}${sep}${qs.replace(/^\?/, '')}` : path
    return callSelf(String(method).toUpperCase(), fullPath, body, { timeoutMs, auth: needAuth })
  }

  const login = async (email, password) => {
    const e = email ?? ''
    const p = password ?? ''
    if (!e || !p) return { ok: false, message: '缺少凭据:请在 aw_login 参数中传 email 与 password。' }
    try {
      const data = await doPasswordLogin(e, p)
      session.token = data.token
      session.user = data.user ?? null
      session._serviceToken = false
      session.loginError = null
      return { ok: true, user: session.user }
    }
    catch (err) {
      session.loginError = err?.message ?? String(err)
      return { ok: false, message: session.loginError }
    }
  }

  const discoverReport = async () => {
    try {
      const base = await ensureSelfBase(true)
      const health = selfCacheRef.health ?? await probeHealthFull(base, 2000)
      return {
        hit: { base, port: session.port, source: session.source ?? 'plugin:self-origin', health },
        candidates: [{ base, source: session.source ?? 'plugin:self-origin', ok: true, health }],
      }
    }
    catch (err) {
      return { hit: null, candidates: [{ source: 'plugin:self-origin', ok: false, error: err?.message ?? String(err) }] }
    }
  }

  const state = attachRuntime(session, {
    request,
    callPlatform: (m, p, b, o) => callSelf(m, p, b, o),
    login,
    isMcpEnabledFn: isMcpEnabledFn,
    statusExtra: () => ({
      transport: 'streamable-http',
      plugin: 'mcp-adapter',
      mcpUrl: mcpMeta.url(),
      mcpPort: mcpMeta.port(),
      totalTools: mcpMeta.totalTools(),
      exposedTools: mcpMeta.exposedTools(),
      groupsFilter: mcpMeta.groupsFilter ? mcpMeta.groupsFilter() : undefined,
      activeSessions: mcpMeta.sessions(),
      note: '本 MCP 服务由内置插件 mcp-adapter 进程内托管;工具以当前会话平台用户身份经自环 REST 执行',
    }),
  })
  state.discoverReport = discoverReport
  return state
}
