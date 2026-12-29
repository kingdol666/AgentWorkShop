/**
 * mcp-adapter/lib/mcp-server.mjs —— 插件自托管 Streamable HTTP MCP 服务。
 * 基于 node:http + @modelcontextprotocol/sdk 低层 Server + StreamableHTTPServerTransport。
 */
import http from 'node:http'
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { fail, ok, truncateToolResult } from '../../../../mcp/catalog/helpers.mjs'
import { MCP_DISABLED_TEXT } from '../../../../mcp/catalog/http.mjs'

const MAX_BODY_BYTES = 16 * 1024 * 1024

function sha(s) {
  return createHash('sha256').update(String(s)).digest('hex')
}

function safeTokenEqual(a, b) {
  if (!a || !b) return false
  const da = Buffer.from(sha(a), 'hex')
  const db = Buffer.from(sha(b), 'hex')
  return timingSafeEqual(da, db)
}

function isLoopbackHost(h) {
  const s = String(h || '').trim().toLowerCase()
  return s === '127.0.0.1' || s === 'localhost' || s === '::1' || s === '[::1]'
}

function isAllowedOrigin(origin, reqHost) {
  if (!origin) return true
  try {
    const u = new URL(origin)
    if (['127.0.0.1', 'localhost', '::1', '[::1]'].includes(u.hostname.toLowerCase())) return true
    if (reqHost && u.host.toLowerCase() === String(reqHost).toLowerCase()) return true
    return false
  }
  catch {
    return false
  }
}

function sendJson(res, status, obj) {
  if (res.writableEnded) return
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(obj))
}

function readRawBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (c) => {
      size += c.length
      if (size > maxBytes) {
        reject(new Error('请求体过大'))
        try {
          req.destroy()
        }
        catch { /* ignore */ }
        return
      }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function normalizeMcpPath(p) {
  let s = String(p || '/mcp').trim()
  if (!s.startsWith('/')) s = '/' + s
  if (s.length > 1) s = s.replace(/\/+$/, '')
  return s || '/mcp'
}

/** 同进程插件热重载期间跨代交接 HTTP 监听器与会话的进程级槽位(globalThis 键) */
export const MCP_ADAPTER_HANDOFF_KEY = '__awMcpAdapterHandoffV1'

export class McpAdapterServer {
  constructor(deps) {
    this.deps = deps
    this.httpServer = null
    this.sessions = new Map()
    this.running = false
    this.boundConfigSig = null
    this._delegateRef = null
    this._handoffTimer = null
    this._adoptedAway = false
    this.url = null
    this.host = null
    this.port = null
    this.path = '/mcp'
    this.startedAt = null
    this.lastError = null
    this.lastKnownPort = null
    this.stats = { totalCalls: 0, okCalls: 0, errCalls: 0 }
    this.recentCalls = []
    this.toolsMap = new Map(deps.allTools.map(t => [t.name, t]))
  }

  exposedTools() {
    return this.deps.getExposedTools()
  }

  configSig(host, port, path) {
    return `${String(host || '127.0.0.1').trim()}|${Number(port)}|${normalizeMcpPath(path)}`
  }

  mcpMeta() {
    return {
      url: () => this.url,
      port: () => this.port,
      sessions: () => this.sessions.size,
      totalTools: () => this.deps.allTools.length,
      exposedTools: () => this.exposedTools().length,
      selfOriginCache: this.deps.selfOriginCache,
    }
  }

  status() {
    return {
      running: this.running,
      url: this.url,
      bindHost: this.host,
      port: this.port,
      path: this.path,
      startedAt: this.startedAt,
      lastError: this.lastError,
      activeSessions: this.sessions.size,
      totalTools: this.deps.allTools.length,
      exposedTools: this.exposedTools().length,
      stats: { ...this.stats },
      recentCalls: this.recentCalls.slice(-20).reverse(),
    }
  }

  async start() {
    if (this.running && this.httpServer) return this.status()
    const get = k => this.deps.getSetting(k)
    const host = String(get('host') || '127.0.0.1').trim()
    const portCfg = Number(get('port') ?? 3920)
    const path = normalizeMcpPath(get('path'))
    const portFallback = get('port_fallback') !== false
    const allowRemote = get('allow_remote_bind') === true

    if (!Number.isInteger(portCfg) || portCfg < 0 || portCfg > 65535) {
      throw new Error(`非法 MCP 监听端口: ${portCfg}(须 0~65535 整数)`)
    }
    if (!isLoopbackHost(host)) {
      if (!allowRemote) {
        throw new Error(`MCP 监听地址 ${host} 非环回:需先在插件设置开启 allow_remote_bind(默认仅允许 127.0.0.1 本地监听)`)
      }
      if (!this.deps.getAccessToken()) {
        throw new Error('MCP 监听绑定非环回地址必须配置非空 access_token,拒绝无鉴权暴露')
      }
    }

    this.host = host
    this.path = path
    this.boundConfigSig = this.configSig(host, portCfg, path)
    const maxTry = portCfg === 0 ? 0 : (portFallback ? 10 : 0)
    let lastErr = null
    const t0 = Date.now()
    for (let i = 0; i <= maxTry; i++) {
      const p = portCfg + i
      try {
        await this.listenOnce(host, p)
        lastErr = null
        break
      }
      catch (err) {
        lastErr = err
        if (err?.code !== 'EADDRINUSE') throw err
      }
    }
    // 热重载紧接旧监听关闭时,对最后已知自身端口做短重试(最多 3s)
    if (lastErr?.code === 'EADDRINUSE' && this.lastKnownPort && this.lastKnownPort >= 1 && this.lastKnownPort <= 65535) {
      while (Date.now() - t0 < 3500) {
        await new Promise(r => setTimeout(r, 250))
        try {
          await this.listenOnce(host, this.lastKnownPort)
          lastErr = null
          break
        }
        catch (err) {
          lastErr = err
          if (err?.code !== 'EADDRINUSE') break
        }
      }
    }
    if (lastErr) {
      this.lastError = lastErr.message
      throw new Error(`MCP 监听启动失败(${host}:${portCfg}): ${lastErr.message}${lastErr.code === 'EADDRINUSE' ? '(端口被占用,插件不会杀占用进程;请改端口或开启 port_fallback)' : ''}`)
    }

    this.port = this.httpServer.address().port
    this.lastKnownPort = this.port
    const connectHost = host === '0.0.0.0' || host === '::' || host === '[::]' ? '127.0.0.1' : (host.includes(':') && !host.startsWith('[') ? `[${host}]` : host)
    this.url = `http://${connectHost}:${this.port}${this.path}`
    this.startedAt = new Date().toISOString()
    this.lastError = null
    this.running = true
    this.deps.logger?.info(`MCP Streamable HTTP 服务已启动: ${this.url}(工具 ${this.exposedTools().length}/${this.deps.allTools.length},mcp.enabled=${this.deps.isMcpEnabled()})`)
    return this.status()
  }

  /**
   * 接管上一代留下的监听 socket 与全部会话(热重载切换代际,外部 MCP 连接不掉线)。
   * 已有会话的 transport/rt 保持存活;新 HTTP 请求经 _delegateRef.current 路由到本代实例处理。
   */
  adoptFrom(prev) {
    if (!prev || !prev.httpServer || !prev.running) return false
    if (prev._handoffTimer) {
      clearTimeout(prev._handoffTimer)
      prev._handoffTimer = null
    }
    this.httpServer = prev.httpServer
    this.sessions = prev.sessions
    this.running = true
    this.url = prev.url
    this.host = prev.host
    this.port = prev.port
    this.path = prev.path
    this.startedAt = prev.startedAt
    this.lastKnownPort = prev.lastKnownPort
    this.lastError = null
    this.boundConfigSig = prev.boundConfigSig
    this.stats = prev.stats
    this.recentCalls = prev.recentCalls
    this._delegateRef = prev._delegateRef
    if (this._delegateRef) this._delegateRef.current = this
    prev._adoptedAway = true
    prev.httpServer = null
    prev.running = false
    this.deps.logger?.info(`MCP 热重载交接完成:沿用监听 ${this.url} 与 ${this.sessions.size} 个存活会话(外部连接不掉线)`)
    return true
  }

  /**
   * 插件 dispose(热重载或停用都会走这里)时调用:
   * 若监听仍在运行,不立即关闭,放入 5s 交接窗口等新代 setup 认领;
   * 超过窗口无人认领(说明插件被停用/新代未启动)才由本代真正关闭监听与全部会话。
   */
  detachForHandoff(handoffKey = MCP_ADAPTER_HANDOFF_KEY) {
    if (this._adoptedAway) return false
    if (!this.running || !this.httpServer) return false
    const token = `${Date.now()}-${Math.random().toString(36).slice(2)}`
    const timer = setTimeout(() => {
      const box = globalThis[handoffKey]
      if (!box || box.token !== token) return
      globalThis[handoffKey] = null
      this._handoffTimer = null
      void this.stop().catch(() => {})
    }, 5000)
    timer.unref?.()
    this._handoffTimer = timer
    globalThis[handoffKey] = { server: this, token, timer }
    this.deps.logger?.info('MCP dispose 进入 5s 热交接窗口(暂不关闭监听,等待新代认领或超时自动关停)')
    return true
  }

  listenOnce(host, port) {
    return new Promise((resolve, reject) => {
      const delegateRef = { current: this }
      const srv = http.createServer((req, res) => {
        const cur = delegateRef.current || this
        cur.handleHttp(req, res).catch((err) => {
          cur.deps.logger?.warn(`MCP 请求处理异常: ${err?.message ?? String(err)}`)
          sendJson(res, 500, { code: 'INTERNAL_ERROR', message: 'MCP 服务内部错误' })
        })
      })
      this._delegateRef = delegateRef
      srv.requestTimeout = 0
      srv.headersTimeout = 120_000
      const onErr = (err) => {
        try {
          srv.close()
        }
        catch { /* ignore */ }
        reject(err)
      }
      srv.once('error', onErr)
      srv.listen(port, host, () => {
        srv.off('error', onErr)
        srv.on('error', (err) => {
          this.lastError = err?.message ?? String(err)
          this.deps.logger?.warn(`MCP HTTP 服务运行期错误: ${this.lastError}`)
        })
        this.httpServer = srv
        resolve()
      })
    })
  }

  async stop() {
    if (this._handoffTimer) {
      clearTimeout(this._handoffTimer)
      this._handoffTimer = null
    }
    const gBox = globalThis[MCP_ADAPTER_HANDOFF_KEY]
    if (gBox && gBox.server === this) globalThis[MCP_ADAPTER_HANDOFF_KEY] = null
    if (this._adoptedAway) return { ...this.status(), running: false }
    const srv = this.httpServer
    this.httpServer = null
    this.running = false
    const list = [...this.sessions.values()]
    this.sessions.clear()
    for (const s of list) {
      try {
        await s.transport.close()
      }
      catch { /* ignore */ }
      try {
        await s.server.close?.()
      }
      catch { /* ignore */ }
    }
    if (srv) {
      await new Promise((resolve) => {
        let done = false
        const finish = () => {
          if (done) return
          done = true
          resolve()
        }
        try {
          srv.close(() => finish())
        }
        catch { finish() }
        try {
          srv.closeAllConnections?.()
        }
        catch { /* ignore */ }
        setTimeout(finish, 2000).unref?.()
      })
    }
    this.deps.logger?.info('MCP Streamable HTTP 服务已停止')
    return this.status()
  }

  async restart() {
    await this.stop()
    return this.start()
  }

  sweepIdle() {
    const min = Number(this.deps.getSetting('session_ttl_min') ?? 30)
    if (!Number.isFinite(min) || min <= 0) return
    const ttl = Math.min(min, 24 * 60) * 60_000
    const now = Date.now()
    for (const [sid, s] of this.sessions) {
      if (now - s.lastSeen > ttl) {
        this.sessions.delete(sid)
        void s.transport.close?.().catch(() => {})
      }
    }
  }

  handleCors(req, res) {
    const origin = req.headers.origin
    if (origin && isAllowedOrigin(origin, req.headers.host)) {
      res.setHeader('Access-Control-Allow-Origin', origin)
      res.setHeader('Access-Control-Allow-Credentials', 'true')
      res.setHeader('Access-Control-Allow-Headers', 'content-type, authorization, mcp-session-id, mcp-protocol-version, last-event-id')
      res.setHeader('Access-Control-Expose-Headers', 'mcp-session-id, mcp-protocol-version')
      res.setHeader('Vary', 'Origin')
    }
  }

  authOf(req) {
    const raw = req.headers.authorization
    const bearer = typeof raw === 'string' ? raw.match(/^Bearer\s+(.+)$/i)?.[1]?.trim() : null
    const accessToken = this.deps.getAccessToken()
    const viaAccessKey = Boolean(bearer && accessToken && safeTokenEqual(bearer, accessToken))
    const authKey = bearer ? sha(bearer).slice(0, 24) : 'anonymous'
    return { bearer, viaAccessKey, authKey, hasToken: Boolean(bearer) }
  }

  async handleHttp(req, res) {
    this.handleCors(req, res)
    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }

    const u = new URL(req.url || '/', 'http://127.0.0.1')
    const expectedPath = this.running ? this.path : normalizeMcpPath(this.deps.getSetting('path'))
    if (u.pathname !== expectedPath) {
      sendJson(res, 404, { code: 'NOT_FOUND', message: `MCP 端点路径为 ${expectedPath}` })
      return
    }

    if (!isAllowedOrigin(req.headers.origin, req.headers.host)) {
      sendJson(res, 403, { code: 'ORIGIN_FORBIDDEN', message: 'Origin 不被允许(防 DNS rebinding 保护)' })
      return
    }

    this.sweepIdle()
    const auth = this.authOf(req)
    const allowAnon = this.deps.getSetting('allow_anonymous') === true
    if (!auth.hasToken && !allowAnon) {
      res.setHeader('WWW-Authenticate', 'Bearer')
      sendJson(res, 401, {
        code: 'MCP_AUTH_REQUIRED',
        message: '需要 Authorization: Bearer <MCP接入令牌(插件面板复制) 或 平台用户token(ut-...)>',
      })
      return
    }

    const sidRaw = req.headers['mcp-session-id']
    const sessionId = (Array.isArray(sidRaw) ? sidRaw[0] : sidRaw) || u.searchParams.get('sessionId') || null

    if (sessionId) {
      const s = this.sessions.get(sessionId)
      if (!s) {
        sendJson(res, 404, { code: 'MCP_SESSION_NOT_FOUND', message: 'MCP 会话不存在或已过期,请重新 initialize' })
        return
      }
      if (s.authKey !== auth.authKey) {
        sendJson(res, 403, { code: 'SESSION_PRINCIPAL_MISMATCH', message: 'MCP 会话绑定的 Bearer 主体与当前请求不一致' })
        return
      }
      s.lastSeen = Date.now()
      await s.transport.handleRequest(req, res)
      return
    }

    if (req.method !== 'POST') {
      sendJson(res, 400, { error: 'BAD_REQUEST', message: 'MCP 新会话必须先 POST initialize(或携带有效 Mcp-Session-Id)' })
      return
    }

    let raw
    try {
      raw = await readRawBody(req)
    }
    catch (err) {
      sendJson(res, 413, { code: 'PAYLOAD_TOO_LARGE', message: err?.message ?? '请求体过大' })
      return
    }
    let parsed
    try {
      parsed = JSON.parse(raw || '{}')
    }
    catch {
      sendJson(res, 400, { code: 'PARSE_ERROR', message: '请求体不是合法 JSON' })
      return
    }
    const isInit = Array.isArray(parsed)
      ? parsed.some(m => m?.method === 'initialize')
      : parsed?.method === 'initialize'
    if (!isInit) {
      sendJson(res, 400, { error: 'BAD_REQUEST', message: 'MCP 新会话首个请求必须是 initialize' })
      return
    }

    let verifiedUser = null
    if (auth.bearer && !auth.viaAccessKey && this.deps.verifyBearer) {
      const v = await this.deps.verifyBearer(auth.bearer)
      if (!v?.ok) {
        sendJson(res, v?.status === 503 ? 503 : 401, {
          code: v?.status === 503 ? 'PLATFORM_UNREACHABLE' : 'MCP_TOKEN_INVALID',
          message: 'Bearer 既不是插件 MCP 接入令牌,也不是有效的平台用户 token:请传 MCP 接入令牌(插件面板复制),或传有效平台用户 token(ut-...)',
        })
        return
      }
      verifiedUser = v.user ?? null
    }

    const maxSessions = Math.max(1, Math.min(512, Number(this.deps.getSetting('max_sessions') ?? 64) || 64))
    if (this.sessions.size >= maxSessions) {
      sendJson(res, 429, { code: 'TOO_MANY_SESSIONS', message: `MCP 会话数已达上限 ${maxSessions}` })
      return
    }

    const newSid = randomUUID()
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: () => newSid })
    const server = new Server(
      { name: 'agentworkshop-mcp-adapter', title: 'AgentWorkShop MCP 适配插件', version: this.deps.version },
      { capabilities: { tools: { listChanged: false } } },
    )
    const groupsParam = u.searchParams.get('groups')
    const rec = {
      server,
      transport,
      rt: null,
      authKey: auth.authKey,
      lastSeen: Date.now(),
      groupsOverride: groupsParam !== null ? (groupsParam.trim() || 'all') : null,
      sessionTools: null,
    }
    const baseMeta = this.mcpMeta()
    const sessionToolsList = () => rec.sessionTools ?? this.exposedTools()
    const mcpMeta = {
      ...baseMeta,
      exposedTools: () => sessionToolsList().length,
      groupsFilter: () => rec.groupsOverride ?? String(this.deps.getSetting('tool_groups') || 'all'),
    }
    const rt = this.deps.createSessionRuntime({
      bearer: auth.bearer,
      viaAccessKey: auth.viaAccessKey,
      verifiedUser,
      sessionId: newSid,
      mcpMeta,
    })
    rec.rt = rt
    if (rec.groupsOverride !== null) {
      rec.sessionTools = this.deps.filterByGroups
        ? this.deps.filterByGroups(this.deps.allTools, rec.groupsOverride)
        : this.exposedTools()
    }

    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: sessionToolsList().map(t => ({
        name: t.name,
        description: t.description,
        inputSchema: t.inputSchema,
        annotations: t.annotations,
      })),
    }))

    server.setRequestHandler(CallToolRequestSchema, async (reqMsg, extra) => this.handleCallTool(reqMsg?.params, rt, newSid, extra, sessionToolsList()))

    await server.connect(transport)
    this.sessions.set(newSid, rec)
    transport.onclose = () => {
      if (this.sessions.get(newSid) === rec) this.sessions.delete(newSid)
    }
    try {
      await transport.handleRequest(req, res, parsed)
      if (res.statusCode >= 400) {
        this.sessions.delete(newSid)
        void transport.close?.().catch(() => {})
      }
    }
    catch (err) {
      this.sessions.delete(newSid)
      void transport.close?.().catch(() => {})
      throw err
    }
  }

  async handleCallTool(params, rt, sessionId, extra, sessionTools) {
    const name = String(params?.name ?? '')
    const args = params?.arguments && typeof params.arguments === 'object' ? params.arguments : {}

    if (name !== 'aw_status' && !rt.isMcpEnabled()) {
      return fail(MCP_DISABLED_TEXT)
    }

    const list = Array.isArray(sessionTools) ? sessionTools : this.exposedTools()
    const exposed = new Map(list.map(t => [t.name, t]))
    const def = exposed.get(name)
    if (!def) {
      if (this.toolsMap.has(name)) {
        return fail(`工具 ${name} 被当前会话工具分组过滤未暴露(插件 tool_groups=${String(this.deps.getSetting('tool_groups') || 'all')}${this.sessions.get(sessionId)?.groupsOverride != null ? `,URL ?groups=${this.sessions.get(sessionId).groupsOverride}` : ''})。调整插件 tool_groups 或连接 URL 的 ?groups=all 后可调用。`)
      }
      return fail(`未知 MCP 工具: ${name}(当前会话暴露工具数 ${exposed.size})`)
    }

    const t0 = Date.now()
    this.stats.totalCalls++
    if (extra?.signal) rt.signal = extra.signal
    try {
      const raw = await def.run(args, rt)
      const result = truncateToolResult(raw, this.deps.maxResultChars ?? 100_000)
      const isErr = Boolean(result?.isError)
      if (isErr) this.stats.errCalls++
      else this.stats.okCalls++
      this.recordCall(name, !isErr, Date.now() - t0)
      return result ?? ok(null)
    }
    catch (err) {
      this.stats.errCalls++
      this.recordCall(name, false, Date.now() - t0)
      return fail(`工具执行异常(${name}): ${err?.message ?? String(err)}`)
    }
  }

  recordCall(tool, okFlag, ms) {
    this.recentCalls.push({ at: new Date().toISOString(), tool, ok: okFlag, ms })
    if (this.recentCalls.length > 50) this.recentCalls.splice(0, this.recentCalls.length - 50)
  }
}
