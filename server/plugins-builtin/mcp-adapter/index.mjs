/**
 * mcp-adapter —— AgentWorkShop 内置 MCP 适配插件。
 *
 * 在宿主进程内自启/自管/自回收标准 MCP Streamable HTTP 服务,把平台 Agent 配置与产线节点
 * 配置等业务能力以一等 MCP 工具(共享 mcp/catalog/ 工具事实源)暴露给外部 Agent harness。
 * 业务调用一律携带真实平台用户 token 走平台既有 REST,权限/四层限界/HITL/审计零旁路。
 */
import { createHash, randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { buildCatalogTools, filterToolsByGroups, TOOL_GROUPS } from '../../../mcp/catalog/index.mjs'
import { createHostBag } from '../../../mcp/host-bag.mjs'
import { MCP_ADAPTER_HANDOFF_KEY, McpAdapterServer } from './lib/mcp-server.mjs'
import { createSessionRuntime, makeMcpEnabledReader, resolveSelfOrigin } from './lib/runtime.mjs'

const VERSION = '1.0.0'

const GROUPS = [
  { id: 'default', labelKey: 'plugin.mcp-adapter.group.default', label: 'MCP 运行控制', description: '内置 MCP 服务的监听、自启与工具面配置(保存即热生效)', order: 400 },
  { id: 'auth', labelKey: 'plugin.mcp-adapter.group.auth', label: 'MCP 鉴权与限额', description: '接入令牌、服务账号与会话配额(保存即热生效)', order: 410, collapsed: true },
  { id: 'sim', labelKey: 'plugin.mcp-adapter.group.sim', label: '模拟器与插件开发联动', description: '影子模拟器与受控插件开发工具的安全开关', order: 420, collapsed: true },
]

const SETTINGS = [
  { key: 'auto_start', type: 'boolean', default: true, group: 'default', labelKey: 'plugin.mcp-adapter.settings.auto_start', label: '启用插件时自动启动 MCP 服务', description: '业务工具仍受平台总闸「系统设置 → MCP 集成 → 启动 MCP 集成」(mcp.enabled)约束' },
  { key: 'host', type: 'string', default: '127.0.0.1', group: 'default', labelKey: 'plugin.mcp-adapter.settings.host', label: '监听地址', description: '默认仅本机环回 127.0.0.1;非环回需开启 allow_remote_bind' },
  { key: 'port', type: 'number', default: 3920, min: 0, max: 65535, group: 'default', labelKey: 'plugin.mcp-adapter.settings.port', label: '监听端口', description: '默认 3920(0 = 系统分配空闲端口);MCP Streamable HTTP 端点' },
  { key: 'path', type: 'string', default: '/mcp', group: 'default', labelKey: 'plugin.mcp-adapter.settings.path', label: 'MCP 路径', description: '默认 /mcp(如 http://127.0.0.1:3920/mcp)' },
  { key: 'port_fallback', type: 'boolean', default: true, group: 'default', labelKey: 'plugin.mcp-adapter.settings.port_fallback', label: '端口占用时自动顺延', description: '默认端口被占时向后顺延最多 10 个端口(绝不杀占用进程)' },
  { key: 'allow_remote_bind', type: 'boolean', default: false, group: 'default', labelKey: 'plugin.mcp-adapter.settings.allow_remote_bind', label: '允许绑定非环回地址', description: '安全红线:开启后外部机器才能直连;必须配合非空 access_token' },
  { key: 'tool_groups', type: 'string', default: 'all', group: 'default', labelKey: 'plugin.mcp-adapter.settings.tool_groups', label: '暴露工具分组', description: 'all=全部;\'core\'=精简核心组;或逗号分隔分组 id(如 core,lines,nodes,sim)' },
  { key: 'self_origin', type: 'string', default: '', group: 'default', labelKey: 'plugin.mcp-adapter.settings.self_origin', label: '平台自环地址覆盖(可选)', description: '留空自动按当前进程 uptime 探测自身监听端口,多实例下不会串台' },

  { key: 'access_token', type: 'string', default: '', group: 'auth', labelKey: 'plugin.mcp-adapter.settings.access_token', label: 'MCP 接入令牌', description: '留空自动生成强随机令牌并持久化;客户端配 Bearer 它即可连接(再在会话内 aw_login 或用服务账号)' },
  { key: 'service_email', type: 'string', default: '', group: 'auth', labelKey: 'plugin.mcp-adapter.settings.service_email', label: '服务账号邮箱(可选)', description: '接入令牌模式下未调用 aw_login 时,自动用该服务账号登录平台执行工具' },
  { key: 'service_password', type: 'string', default: '', group: 'auth', labelKey: 'plugin.mcp-adapter.settings.service_password', label: '服务账号密码(可选)', description: '仅服务端使用,不在状态接口或日志中回显' },
  { key: 'max_sessions', type: 'number', default: 64, min: 1, max: 512, group: 'auth', labelKey: 'plugin.mcp-adapter.settings.max_sessions', label: '最大并发 MCP 会话数', description: '超出后新 initialize 返回 429' },
  { key: 'session_ttl_min', type: 'number', default: 30, min: 0, max: 1440, group: 'auth', labelKey: 'plugin.mcp-adapter.settings.session_ttl_min', label: '会话空闲回收(分钟)', description: '0 = 不自动回收;会话绑定 Bearer 主体指纹防劫持' },
  { key: 'allow_anonymous', type: 'boolean', default: false, group: 'auth', labelKey: 'plugin.mcp-adapter.settings.allow_anonymous', label: '允许无 Bearer 建立 MCP 连接', description: '默认 false 必须带 Authorization Bearer;即使开启,业务工具仍需平台用户鉴权' },

  { key: 'sim_default_base', type: 'string', default: 'http://127.0.0.1:4010', group: 'sim', labelKey: 'plugin.mcp-adapter.settings.sim_default_base', label: '默认模拟器地址', description: '模拟器只读工具未指定 port/simBase 时的默认目标(共享 4010 默认只读)' },
  { key: 'sim_source_dir', type: 'string', default: '', group: 'sim', labelKey: 'plugin.mcp-adapter.settings.sim_source_dir', label: '模拟器源码目录(可选)', description: 'plc-node-simulator 目录路径覆盖;留空自动定位仓库内目录(用于拉起托管影子)' },
  { key: 'allow_shared_sim_write', type: 'boolean', default: false, group: 'sim', labelKey: 'plugin.mcp-adapter.settings.allow_shared_sim_write', label: '允许写共享/外部模拟器', description: '默认 false 只允许写托管影子模拟器;开启后仍需工具 confirm:true' },
  { key: 'enable_plugin_file_write', type: 'boolean', default: false, group: 'sim', labelKey: 'plugin.mcp-adapter.settings.enable_plugin_file_write', label: '允许受控写 project 插件文件', description: '供 aw_plugin_scaffold / aw_plugin_write_file 使用;仍需 admin 用户 token + confirm:true + 语法预检' },
]

const DEFAULTS = Object.fromEntries(SETTINGS.map(s => [s.key, s.default]))

function headerOf(event, name) {
  const lower = name.toLowerCase()
  try {
    const h = event?.headers
    if (h && typeof h.get === 'function') {
      const v = h.get(lower) ?? h.get(name)
      if (v) return String(v)
    }
  }
  catch { /* fallback */ }
  const nodeH = event?.node?.req?.headers ?? {}
  const v = nodeH[lower] ?? nodeH[name]
  return Array.isArray(v) ? v[0] : (v != null ? String(v) : '')
}

function safeSimSummary(list) {
  if (!Array.isArray(list)) return []
  return list.map(s => ({
    port: s.port,
    brokerPort: s.brokerPort ?? null,
    pid: s.pid ?? null,
    simBase: s.simBase ?? (s.port ? `http://127.0.0.1:${s.port}` : null),
    status: s.status ?? (s.running ? 'running' : 'unknown'),
    attested: s.attested === true,
    noncePrefix: s.nonce ? String(s.nonce).slice(0, 8) : null,
    startedAt: s.startedAt ?? null,
    shadowDir: s.shadowDir ?? null,
  }))
}

export default {
  name: 'mcp-adapter',
  version: VERSION,
  description: '内置 MCP 适配服务:进程内自启 Streamable HTTP MCP,封装 Agent 与产线节点全量配置工具供外部 Agent harness 调用',
  auth: 'admin',
  client: './client.mjs',
  configGroups: GROUPS,
  settings: SETTINGS,

  async setup(ctx) {
    const getSetting = (k) => {
      const v = ctx.config?.get?.(`plugins.mcp-adapter.${k}`)
      return v === undefined || v === null ? DEFAULTS[k] : v
    }
    const getAccessToken = () => {
      const s = String(getSetting('access_token') || '').trim()
      if (s) return s
      let t = ctx.kv.get('access_token')
      if (typeof t !== 'string' || t.length < 24) {
        t = randomBytes(24).toString('hex')
        ctx.kv.set('access_token', t)
      }
      return t
    }

    const isMcpEnabledFn = makeMcpEnabledReader(ctx)
    const selfOriginCache = { base: null, at: 0, health: null }

    let allTools = []
    let catalogError = null
    try {
      allTools = buildCatalogTools()
    }
    catch (err) {
      catalogError = err?.message ?? String(err)
      ctx.logger.error('MCP 工具目录构建失败:', catalogError)
    }

    let exposedCache = { spec: null, tools: [] }
    const getExposedTools = () => {
      const spec = String(getSetting('tool_groups') || 'all').trim()
      if (exposedCache.spec !== spec) {
        exposedCache = { spec, tools: filterToolsByGroups(allTools, spec) }
      }
      return exposedCache.tools
    }

    const hostBag = createHostBag({
      dataDir: ctx.dataDir,
      pkgRoot: fileURLToPath(new URL('../../../', import.meta.url)).replace(/[\\/]$/, ''),
      canWritePluginFiles: () => getSetting('enable_plugin_file_write') === true,
      allowSharedSimWrite: () => getSetting('allow_shared_sim_write') === true,
      simSourceDir: () => String(getSetting('sim_source_dir') || '').trim() || undefined,
      simDefaultBase: () => String(getSetting('sim_default_base') || '').trim() || 'http://127.0.0.1:4010',
    })

    const tokenVerifyCache = new Map()
    const verifyBearer = async (bearer) => {
      const key = createHash('sha256').update(String(bearer)).digest('hex')
      const hit = tokenVerifyCache.get(key)
      if (hit && Date.now() - hit.at < 60_000) return hit.value
      const self = await resolveSelfOrigin({ explicitOrigin: String(getSetting('self_origin') || '').trim(), cwd: process.cwd() }).catch(() => null)
      const base = self?.base || selfOriginCache.base
      if (!base) return { ok: false, status: 503 }
      try {
        const r = await fetch(`${base}/api/users/me`, {
          headers: { authorization: `Bearer ${bearer}`, accept: 'application/json' },
          signal: AbortSignal.timeout(5000),
        })
        const json = await r.json().catch(() => null)
        if (!r.ok) return { ok: false, status: r.status }
        const user = json && typeof json === 'object' && 'data' in json ? json.data : json
        const value = { ok: true, user }
        if (tokenVerifyCache.size >= 512) tokenVerifyCache.clear()
        tokenVerifyCache.set(key, { at: Date.now(), value })
        return value
      }
      catch {
        return { ok: false, status: 503 }
      }
    }

    const mcpServer = new McpAdapterServer({
      verifyBearer,
      filterByGroups: (tools, spec) => filterToolsByGroups(tools, spec),
      version: VERSION,
      allTools,
      getSetting,
      getAccessToken,
      isMcpEnabled: isMcpEnabledFn,
      getExposedTools,
      selfOriginCache,
      maxResultChars: 100_000,
      logger: ctx.logger,
      createSessionRuntime: ({ bearer, viaAccessKey, verifiedUser, mcpMeta }) => createSessionRuntime({
        ctx,
        getSetting,
        hostBag,
        isMcpEnabledFn,
        mcpMeta,
        verifiedUser,
        auth: { bearer, viaAccessKey },
      }),
    })

    const listenSig = () => mcpServer.configSig(getSetting('host'), Number(getSetting('port') ?? 3920), getSetting('path'))
    let disposed = false
    let queue = Promise.resolve()
    const enqueue = (fn) => {
      const next = queue.then(fn).catch((err) => {
        mcpServer.lastError = err?.message ?? String(err)
        ctx.logger.warn('MCP 服务生命周期操作失败:', mcpServer.lastError)
      })
      queue = next
      return next
    }

    const reconcile = async () => {
      if (disposed) return
      const sig = listenSig()
      const autoStart = getSetting('auto_start') !== false
      try {
        if (!autoStart) {
          if (mcpServer.running) await mcpServer.stop()
        }
        else if (!mcpServer.running) {
          await mcpServer.start()
        }
        else if (sig !== mcpServer.boundConfigSig) {
          await mcpServer.restart()
        }
      }
      catch (err) {
        mcpServer.lastError = err?.message ?? String(err)
        ctx.logger.warn('MCP reconcile 异常:', mcpServer.lastError)
      }
    }

    const offCfg = ctx.config?.onChange?.(() => {
      ctx.timer?.setTimeout(() => {
        if (!disposed) enqueue(reconcile)
      }, 400)
    })

    ctx.hooks?.on('server:close', async () => {
      // 宿主真正优雅停机:取消热交接窗口并立即回收全部会话与 HTTP 监听
      const box = globalThis[MCP_ADAPTER_HANDOFF_KEY]
      if (box && box.server === mcpServer) globalThis[MCP_ADAPTER_HANDOFF_KEY] = null
      await mcpServer.stop()
    })

    ctx.onDispose(async () => {
      disposed = true
      offCfg?.()
      await Promise.race([
        queue.catch(() => {}),
        new Promise(resolve => setTimeout(resolve, 1500)),
      ])
      // 同进程热重载:不直接关闭监听,留给新代 setup 认领(超时无人认领才自动关闭)
      const detached = mcpServer.detachForHandoff(MCP_ADAPTER_HANDOFF_KEY)
      if (!detached && !mcpServer._adoptedAway && mcpServer.httpServer) {
        await mcpServer.stop()
      }
    })

    // 宿主在 setup 完成后才把插件 overrides 同步进 config.effective 且不发 config:changed:
    // 延迟做一次幂等 reconcile,让预设监听端口自动收敛(比对 boundConfigSig,无差异不重启)。
    ctx.timer?.setTimeout(() => {
      if (!disposed) enqueue(reconcile)
    }, 1500)

    // 优先认领上一代热重载移交的监听 socket 与存活会话(仅当端口签名一致且允许自启)
    const handoffBox = globalThis[MCP_ADAPTER_HANDOFF_KEY]
    if (handoffBox?.server && getSetting('auto_start') !== false) {
      const prevServer = handoffBox.server
      const desiredSig = mcpServer.configSig(getSetting('host'), Number(getSetting('port') ?? 3920), getSetting('path'))
      if (prevServer.running && prevServer.httpServer && prevServer.boundConfigSig === desiredSig) {
        if (mcpServer.adoptFrom(prevServer)) {
          globalThis[MCP_ADAPTER_HANDOFF_KEY] = null
        }
      }
    }

    if (getSetting('auto_start') !== false) {
      await enqueue(async () => {
        try {
          await mcpServer.start()
        }
        catch (err) {
          mcpServer.lastError = err?.message ?? String(err)
          ctx.logger.warn('MCP 自动启动未成功(管理面板可改端口后重试):', mcpServer.lastError)
        }
      })
    }

    const platformAdminFetch = async (event, method, path, body) => {
      const self = await resolveSelfOrigin({ explicitOrigin: String(getSetting('self_origin') || '').trim(), cwd: process.cwd() })
      const base = self?.base || selfOriginCache.base
      if (!base) return { ok: false, status: 503, data: null, message: '无法解析平台自环地址' }
      const headers = { 'content-type': 'application/json', 'accept': 'application/json' }
      const authH = headerOf(event, 'authorization')
      const cookieH = headerOf(event, 'cookie')
      if (authH) headers.authorization = authH
      if (cookieH) headers.cookie = cookieH
      const res = await fetch(`${base}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(20_000),
      })
      const json = await res.json().catch(() => null)
      const data = json && typeof json === 'object' && 'code' in json && 'data' in json ? json.data : json
      return { ok: res.ok, status: res.status, data, message: json?.message ?? res.statusText }
    }

    ctx.route('GET', '/status', async () => {
      try {
        const simList = await Promise.race([
          hostBag.simManager.list(),
          new Promise(resolve => setTimeout(() => resolve([]), 1500)),
        ])
        return {
          ok: catalogError == null,
          message: catalogError ? `工具目录加载失败: ${catalogError}` : 'ok',
          ...mcpServer.status(),
          mcpEnabled: isMcpEnabledFn(),
          accessToken: getAccessToken(),
          tokenSource: String(getSetting('access_token') || '').trim() ? 'settings' : 'auto-generated',
          autoStart: getSetting('auto_start') !== false,
          toolGroupsSetting: String(getSetting('tool_groups') || 'all'),
          serviceAccountConfigured: Boolean(getSetting('service_email') && getSetting('service_password')),
          simDefaultBase: getSetting('sim_default_base'),
          simulators: safeSimSummary(simList),
          catalogError,
        }
      }
      catch (err) {
        return { ok: false, running: false, message: err?.message ?? String(err), mcpEnabled: isMcpEnabledFn() }
      }
    })

    ctx.route('POST', '/control', async (event) => {
      const body = event?.awBody && typeof event.awBody === 'object' ? event.awBody : {}
      const action = String(body.action || '')
      try {
        if (action === 'start' || action === 'stop' || action === 'restart') {
          await enqueue(async () => {
            if (action === 'start') await mcpServer.start()
            else if (action === 'stop') await mcpServer.stop()
            else await mcpServer.restart()
          })
          return { ok: true, message: `MCP 服务 ${action} 完成`, status: mcpServer.status(), mcpEnabled: isMcpEnabledFn() }
        }
        if (action === 'enable-integration') {
          const r = await platformAdminFetch(event, 'PATCH', '/api/system/settings', { override: { 'mcp.enabled': true } })
          isMcpEnabledFn.invalidate?.()
          return {
            ok: r.ok,
            message: r.ok ? '平台 MCP 集成总闸(mcp.enabled)已开启' : `开启失败: HTTP ${r.status} ${r.message}`,
            mcpEnabled: isMcpEnabledFn(),
          }
        }
        if (action === 'disable-integration') {
          const r = await platformAdminFetch(event, 'PATCH', '/api/system/settings', { override: { 'mcp.enabled': false } })
          isMcpEnabledFn.invalidate?.()
          return {
            ok: r.ok,
            message: r.ok ? '平台 MCP 集成总闸(mcp.enabled)已关闭' : `关闭失败: HTTP ${r.status} ${r.message}`,
            mcpEnabled: isMcpEnabledFn(),
          }
        }
        if (action === 'rotate-token') {
          const tok = randomBytes(24).toString('hex')
          const r = await platformAdminFetch(event, 'PATCH', '/api/system/settings', { override: { 'plugins.mcp-adapter.access_token': tok } })
          if (r.ok) {
            return { ok: true, message: 'MCP 接入令牌已轮换并持久化到插件设置', accessToken: tok, accessTokenSavedTo: 'settings' }
          }
          ctx.kv.set('access_token', tok)
          return { ok: true, message: `设置持久化未成功(${r.message}),已轮换并持久化到插件私有 KV`, accessToken: getAccessToken(), accessTokenSavedTo: 'kv' }
        }
        return { ok: false, message: `未知 action: ${action}(支持 start|stop|restart|enable-integration|disable-integration|rotate-token)` }
      }
      catch (err) {
        return { ok: false, message: err?.message ?? String(err) }
      }
    })

    ctx.route('GET', '/tools', (event) => {
      try {
        const nodeUrl = event?.node?.req?.url || '/tools'
        const groupFilter = new URL(nodeUrl, 'http://127.0.0.1').searchParams.get('group') || ''
        const exposed = new Set(getExposedTools().map(t => t.name))
        const tools = (groupFilter ? allTools.filter(t => t.group === groupFilter) : allTools).map(t => ({
          name: t.name,
          group: t.group,
          risk: t.risk,
          description: t.description,
          inputSchema: t.inputSchema,
          annotations: t.annotations,
          exposed: exposed.has(t.name),
        }))
        return {
          ok: true,
          total: allTools.length,
          exposedCount: exposed.size,
          groups: TOOL_GROUPS.map(g => ({ ...g, count: allTools.filter(t => t.group === g.id).length })),
          tools,
        }
      }
      catch (err) {
        return { ok: false, message: err?.message ?? String(err), tools: [] }
      }
    })

    ctx.route('GET', '/client-config', () => {
      const st = mcpServer.status()
      const url = st.url || `http://127.0.0.1:${getSetting('port') || 3920}${getSetting('path') || '/mcp'}`
      const token = getAccessToken()
      const stdioScript = fileURLToPath(new URL('../../../mcp/aw-mcp-server.mjs', import.meta.url))
      const selfBase = selfOriginCache.base || `http://127.0.0.1:${process.env.PORT || process.env.NITRO_PORT || 3001}`
      const jsonMcpHttp = JSON.stringify({
        mcpServers: {
          aw: {
            type: 'http',
            url,
            headers: { Authorization: `Bearer ${token}` },
          },
        },
      }, null, 2)
      const claudeCmd = `claude mcp add --transport http aw "${url}" --header "Authorization: Bearer ${token}"`
      const codexToml = [
        '# ~/.codex/config.toml 追加片段(Streamable HTTP)',
        `[mcp_servers.aw]`,
        `url = "${url}"`,
        `bearer_token_env_var = "AW_MCP_TOKEN"`,
        '# 把环境变量 AW_MCP_TOKEN 设为上方「MCP 接入令牌」(点上方「复制」获取,勿将明文写入配置文件)',
        '',
      ].join('\n')
      const codexTomlInline = `[mcp_servers.aw]\nurl = "${url}"\nhttp_headers = { Authorization = "Bearer ${token}" }\n`
      const stdioJson = JSON.stringify({
        mcpServers: {
          aw: {
            command: process.execPath,
            args: [stdioScript],
            env: {
              AW_BASE_URL: selfBase,
              AW_MCP_ENABLED: 'true',
              AW_TOKEN: '<填入平台用户token ut-...>',
            },
          },
        },
      }, null, 2)
      const curlInit = `curl -s -X POST "${url}" -H "Authorization: Bearer ${token}" -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" -d "{\\"jsonrpc\\":\\"2.0\\",\\"id\\":1,\\"method\\":\\"initialize\\",\\"params\\":{\\"protocolVersion\\":\\"2025-03-26\\",\\"capabilities\\":{},\\"clientInfo\\":{\\"name\\":\\"curl\\",\\"version\\":\\"1.0\\"}}}"`
      const leanUrl = `${url}${url.includes('?') ? '&' : '?'}groups=core,lines,nodes,sim,onboarding`
      return {
        ok: true,
        url,
        leanUrl,
        accessToken: token,
        stdioScript: existsSync(stdioScript) ? stdioScript : null,
        mcpEnabled: isMcpEnabledFn(),
        configs: {
          jsonMcpHttp,
          claudeCmd,
          codexToml,
          codexTomlInline,
          stdioJson,
          curlInit,
        },
      }
    })

    ctx.logger.info(`mcp-adapter v${VERSION} 已装载(工具目录 ${allTools.length} 个,监听 ${mcpServer.running ? mcpServer.url : '未启动'})`)
  },
}
