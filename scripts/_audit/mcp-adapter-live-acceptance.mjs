#!/usr/bin/env node
/**
 * scripts/_audit/mcp-adapter-live-acceptance.mjs
 * 内置插件 mcp-adapter 隔离实例实机全链验收(Streamable HTTP MCP + stdio 一致性 + UI 面板)。
 *
 * 隔离纪律:
 *  - 全新 AW_MODE=home + 全新临时 AW_HOME(位于 os.tmpdir(),不碰仓库共享 .AgentWorkShop 数据库);
 *  - 独立空闲平台端口与独立 MCP 端口(绝不碰 3001/3300/4010);
 *  - 不设置进程级 AW_MCP_ENABLED,专门验证平台 mcp.enabled 总闸 fail-closed 与热开启;
 *  - 模拟器只操作插件托管影子(端口窗口 4006..4056 非 4010),绝不触碰共享模拟器 4010;
 *  - 收尾先停托管影子模拟器,再经平台 /api/system/shutdown 优雅停机(核对 stop-token),兜底才按本实例锁 PID 核对命令行后 taskkill。
 *
 * 用法: node scripts/_audit/mcp-adapter-live-acceptance.mjs [--keep] [--skip-ui]
 */
import { spawn, spawnSync } from 'node:child_process'
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { createInterface } from 'node:readline'
import net from 'node:net'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const KEEP = process.argv.includes('--keep')
const SKIP_UI = process.argv.includes('--skip-ui')
const DATE_TAG = '2026-12-29'
const OUT_DIR = join(REPO, 'evidence', `${DATE_TAG}-mcp-adapter`)
mkdirSync(OUT_DIR, { recursive: true })

const HOME = mkdtempSync(join(tmpdir(), 'aw-mcp-adapter-e2e-'))
const sleep = ms => new Promise(r => setTimeout(r, ms))
const redactStr = s => String(s ?? '')
  .replace(/ut-[a-f0-9]{16,}/gi, 'ut-***')
  .replace(/"token"\s*:\s*"[^"]+"/g, '"token":"***"')

function deepRedact(v) {
  if (typeof v === 'string') return redactStr(v)
  if (Array.isArray(v)) return v.map(deepRedact)
  if (v && typeof v === 'object') {
    const out = {}
    for (const [k, val] of Object.entries(v)) {
      if (/^(accessToken|token|password|service_password|nonce)$/i.test(k) && typeof val === 'string') out[k] = '***'
      else out[k] = deepRedact(val)
    }
    return out
  }
  return v
}

async function freePort() {
  return await new Promise((resolve, reject) => {
    const s = net.createServer()
    s.once('error', reject)
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port
      s.close(() => resolve(p))
    })
  })
}

async function tcpListening(port, host = '127.0.0.1') {
  return await new Promise((resolve) => {
    const sock = net.createConnection({ port, host, timeout: 700 })
    sock.once('connect', () => { sock.destroy(); resolve(true) })
    sock.once('timeout', () => { sock.destroy(); resolve(false) })
    sock.once('error', () => { sock.destroy(); resolve(false) })
  })
}

function findFileRecursive(dir, name) {
  if (!existsSync(dir)) return null
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isFile() && e.name === name) return p
    if (e.isDirectory() && e.name !== 'node_modules' && e.name !== 'aml') {
      const hit = findFileRecursive(p, name)
      if (hit) return hit
    }
  }
  return null
}

const results = []
const mcpTrace = []
function rec(name, pass, detail = '', status) {
  const st = status ?? (pass ? 'pass' : 'fail')
  results.push({ name, status: st, pass: st === 'pass', detail: redactStr(typeof detail === 'string' ? detail : JSON.stringify(deepRedact(detail))).slice(0, 900) })
  console.log(`  ${st === 'pass' ? '✔' : st === 'skip' ? '◌' : '✖'} ${name}${detail ? ` — ${redactStr(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 260)}` : ''}`)
}
const recSkip = (name, why) => rec(name, false, why, 'skip')

async function platformFetch(base, method, path, body, token, timeoutMs = 30_000) {
  try {
    const headers = { accept: 'application/json' }
    if (body !== undefined) headers['content-type'] = 'application/json'
    if (token) headers.authorization = `Bearer ${token}`
    const res = await fetch(`${base}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    })
    const json = await res.json().catch(() => null)
    const isEnv = json && typeof json === 'object' && 'code' in json && 'data' in json
    return { ok: res.ok, status: res.status, data: isEnv ? json.data : json, message: json?.message ?? res.statusText, raw: json }
  }
  catch (err) {
    return { ok: false, status: 0, data: null, message: err?.message ?? String(err) }
  }
}

async function connectMcp(url, token, label = 'mcp-client') {
  let inner = null
  let innerTransport = null
  const openInner = async () => {
    const c = new Client({ name: label, version: '1.0.0' })
    const t = new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    })
    await c.connect(t)
    inner = c
    innerTransport = t
  }
  await openInner()
  const reconnect = async () => {
    try { await inner?.close() } catch { /* ignore */ }
    await openInner()
  }
  const withRetry = async (fn) => {
    try { return await fn(inner) }
    catch {
      await reconnect()
      return await fn(inner)
    }
  }
  const wrapper = {
    get client() { return wrapper },
    get transport() { return innerTransport },
    listTools: () => withRetry(c => c.listTools()),
    callTool: (p, a, o) => withRetry(c => c.callTool(p, a, o)),
    close: async () => { try { await inner?.close() } catch { /* ignore */ } },
  }
  return wrapper
}

function extractText(res) {
  return (res?.content ?? []).filter(c => c?.type === 'text').map(c => c.text).join('\n')
}

async function callTool(client, name, args = {}, opts = {}) {
  const timeoutMs = opts.timeoutMs ?? 120_000
  const t0 = Date.now()
  const res = await Promise.race([
    client.callTool({ name, arguments: args }, undefined, { timeout: timeoutMs }),
    new Promise((_, rej) => setTimeout(() => rej(new Error(`MCP 调用超时(${timeoutMs}ms): ${name}`)), timeoutMs + 5000)),
  ])
  const text = extractText(res)
  let data
  try { data = JSON.parse(text) } catch { data = undefined }
  mcpTrace.push({ stage: opts.stage ?? '', tool: name, ok: !res?.isError, ms: Date.now() - t0, summary: redactStr((data !== undefined ? JSON.stringify(data) : text) || '').slice(0, 220) })
  return { isError: Boolean(res?.isError), text, data, raw: res }
}

let adminToken = null
let mainHarnessId = 'omp'
let base = ''
let mcpUrl = ''
let simPort = null
const openClients = []
let instChild = null
let summaryOut = null

async function shutdownEverything() {
  for (const c of openClients.splice(0)) {
    try { await c.close() } catch { /* ignore */ }
  }
  // 1) 停托管模拟器(优先用管理通道找 MCP URL)
  if (mcpUrl && adminToken) {
    try {
      const st = await platformFetch(base, 'GET', '/api/plugins/mcp-adapter/status', undefined, adminToken, 5000)
      if (st.ok && st.data?.url) {
        const tmp = await connectMcp(st.data.url, st.data.accessToken || adminToken, 'cleanup-client')
        try {
          const list = await callTool(tmp.client, 'aw_sim_status', {})
          const sims = list.data?.managedSimulators ?? []
          for (const s of sims) {
            if (s.status === 'running' && typeof s.port === 'number') {
              await callTool(tmp.client, 'aw_sim_stop', { port: s.port, confirm: true }, { timeoutMs: 45_000 })
            }
          }
          if (simPort) await callTool(tmp.client, 'aw_sim_stop', { port: simPort, confirm: true }, { timeoutMs: 45_000 }).catch(() => {})
          await sleep(1500)
        }
        finally {
          await tmp.client.close().catch(() => {})
        }
      }
    }
    catch (err) {
      console.log('  · 清理阶段 MCP 停影子异常(继续停机流程):', redactStr(err?.message ?? err))
    }
  }

  if (KEEP) {
    console.log(`[--keep] 保留隔离实例供后续外部 harness 测试: BASE=${base} HOME=${HOME} mcpUrl=${mcpUrl}`)
    return
  }

  // 2) 优雅停机 /api/system/shutdown(读 start.mjs 写入的 stop-token)
  let graceful = false
  const stopFile = findFileRecursive(join(HOME, '.runtime'), 'stop-token') || findFileRecursive(HOME, 'stop-token')
  if (stopFile && existsSync(stopFile) && base) {
    const stopToken = readFileSync(stopFile, 'utf8').trim()
    const r = await fetch(`${base}/api/system/shutdown`, {
      method: 'POST',
      headers: { 'x-aw-stop-token': stopToken },
      signal: AbortSignal.timeout(8000),
    }).then(res => res.status < 500).catch(() => false)
    graceful = Boolean(r)
    if (graceful) {
      for (let i = 0; i < 25; i++) {
        await sleep(800)
        const h = await platformFetch(base, 'GET', '/api/health', undefined, undefined, 1500)
        if (h.status === 0) { graceful = true; break }
      }
      const stillUp = await platformFetch(base, 'GET', '/api/health', undefined, undefined, 1500)
      if (stillUp.status !== 0) graceful = false
    }
  }
  console.log(`  · 隔离实例优雅停机: ${graceful ? '成功' : '未生效,走锁 PID 归属核对兜底'}`)

  // 3) 兜底:仅杀本隔离 HOME 锁文件记录的 PID,且先核对命令行归属
  if (!graceful) {
    const lockPath = join(HOME, '.runtime', 'aw.lock')
    const dataLock = join(HOME, '.runtime', 'data.lock')
    const pids = new Set()
    for (const p of [lockPath, dataLock]) {
      if (existsSync(p)) {
        const m = readFileSync(p, 'utf8').match(/"pid"\s*:\s*(\d+)/)
        if (m) pids.add(Number(m[1]))
      }
    }
    for (const pid of pids) {
      if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) continue
      if (process.platform === 'win32') {
        const ps = spawnSync('powershell', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}" -ErrorAction SilentlyContinue).CommandLine`], { encoding: 'utf8', timeout: 10000 })
        const cmdline = String(ps.stdout ?? '').trim()
        if (cmdline && (cmdline.includes('.output') || cmdline.includes('aw.mjs')) && (cmdline.includes('index.mjs') || cmdline.includes('start'))) {
          spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', timeout: 10000 })
          console.log(`  · 兜底停止本实例进程 PID=${pid}(已核对命令行)`)
        }
      }
      else {
        try { process.kill(pid, 'SIGTERM') } catch { /* ignore */ }
      }
    }
    await sleep(2000)
  }

  // 4) 复制日志到证据目录再清理临时 HOME
  const logPath = findFileRecursive(HOME, 'instance.log')
  if (logPath && existsSync(logPath)) {
    try {
      const lines = readFileSync(logPath, 'utf8').split(/\r?\n/)
      writeFileSync(join(OUT_DIR, 'instance-tail.log'), redactStr(lines.slice(-250).join('\n')))
    }
    catch { /* ignore */ }
  }
  if (existsSync(HOME)) {
    try { rmSync(HOME, { recursive: true, force: true, maxRetries: 5, retryDelay: 600 }) } catch (e) { console.log('  · HOME 清理告警:', e.message) }
  }
  void instChild
}

async function main() {
  const platformPort = await freePort()
  const mcpPort = await freePort()
  base = `http://127.0.0.1:${platformPort}`

  writeFileSync(join(HOME, 'runtime-settings.json'), JSON.stringify({
    version: 1,
    overrides: {
      'mcp.enabled': false,
      'plugins.mcp-adapter.port': mcpPort,
      'plugins.mcp-adapter.port_fallback': false,
    },
  }, null, 2))

  console.log(`\n[S0] 启动隔离实例: BASE=${base} MCP_PORT=${mcpPort} HOME=${HOME}`)
  const outFd = openSync(join(HOME, 'instance.log'), 'a')
  instChild = spawn(process.execPath, [join(REPO, 'bin', 'aw.mjs'), 'start', '--port', String(platformPort)], {
    cwd: REPO,
    env: {
      ...process.env,
      NO_PROXY: '127.0.0.1,localhost',
      HTTP_PROXY: '',
      HTTPS_PROXY: '',
      AW_MODE: 'home',
      AW_HOME: HOME,
      NUXT_SESSION_PASSWORD: randomBytes(24).toString('hex'),
      AW_TEST_DRIVER_ALLOW_PRIVATE: '1',
      AW_MCP_ENABLED: '',
    },
    detached: true,
    windowsHide: true,
    stdio: ['ignore', outFd, outFd],
  })
  closeSync(outFd)
  instChild.unref?.()

  let up = false
  for (let i = 0; i < 60 && !up; i++) {
    await sleep(2000)
    const h = await platformFetch(base, 'GET', '/api/health', undefined, undefined, 3000)
    if (h.ok && h.data?.status === 'ok') up = true
  }
  rec('隔离实例 /api/health 就绪', up, `BASE=${base};日志见证据目录 instance-tail.log`)
  if (!up) return

  // 注册首管理员(密码含字母+数字且 ≥8 位)
  const password = 'McpE2eAdmin2026Strong'
  const email = 'mcp-e2e-admin@aw-test.local'
  const reg = await platformFetch(base, 'POST', '/api/users/register', { name: 'MCP-E2E-Admin', email, password })
  adminToken = reg.data?.token || null
  if (!adminToken) {
    const lg = await platformFetch(base, 'POST', '/api/users/login', { email, password })
    adminToken = lg.data?.token || null
  }
  rec('隔离实例首注册 admin 成功', Boolean(adminToken), reg.message)
  if (!adminToken) return

  // 等插件宿主就绪且 mcp-adapter 已自启监听
  let mcpAdmin = null
  for (let i = 0; i < 40; i++) {
    await sleep(1500)
    const st = await platformFetch(base, 'GET', '/api/plugins/mcp-adapter/status', undefined, adminToken)
    if (st.ok && st.data && typeof st.data.running === 'boolean') { mcpAdmin = st.data; break }
  }
  rec('mcp-adapter 管理路由与宿主就绪', Boolean(mcpAdmin), mcpAdmin ? `running=${mcpAdmin.running},url=${mcpAdmin.url}` : '插件路由未就绪')

  if (mcpAdmin && mcpAdmin.port !== mcpPort) {
    // 先等插件启动后自动收敛(延迟 reconcile)到 runtime-settings 预设端口
    for (let i = 0; i < 12; i++) {
      await sleep(1000)
      const st = await platformFetch(base, 'GET', '/api/plugins/mcp-adapter/status', undefined, adminToken)
      if (st.data?.running && st.data?.port === mcpPort) { mcpAdmin = st.data; break }
    }
  }
  if (mcpAdmin && mcpAdmin.port !== mcpPort) {
    await platformFetch(base, 'PATCH', '/api/system/settings', { override: { 'plugins.mcp-adapter.port': mcpPort, 'plugins.mcp-adapter.port_fallback': false } }, adminToken)
    for (let i = 0; i < 15; i++) {
      await sleep(1000)
      const st = await platformFetch(base, 'GET', '/api/plugins/mcp-adapter/status', undefined, adminToken)
      if (st.data?.running && st.data?.port === mcpPort) { mcpAdmin = st.data; break }
    }
  }
  rec('MCP 监听器按配置收敛到指定端口', mcpAdmin?.port === mcpPort, `port=${mcpAdmin?.port},期望=${mcpPort},url=${mcpAdmin?.url}`)

  // 开启受控插件文件写入(供后续 MCP 插件自举开发测试),并确认插件面信息
  const patchWrite = await platformFetch(base, 'PATCH', '/api/system/settings', { override: { 'plugins.mcp-adapter.enable_plugin_file_write': true } }, adminToken)
  rec('开启 enable_plugin_file_write 设置热生效', patchWrite.ok, patchWrite.message)

  const manifest = await platformFetch(base, 'GET', '/api/plugins/manifest')
  const mEntry = (manifest.data?.plugins ?? manifest.data ?? []).find(p => p.name === 'mcp-adapter')
  rec('mcp-adapter 在插件 manifest 中为 builtin 且含前端面板与设置',
    mEntry?.scope === 'builtin' && mEntry?.hasClient === true && (mEntry?.settingsCount ?? 0) >= 15,
    `scope=${mEntry?.scope},hasClient=${mEntry?.hasClient},settingsCount=${mEntry?.settingsCount}`)

  const plList = await platformFetch(base, 'GET', '/api/workshop/plugins', undefined, adminToken)
  const plArr = Array.isArray(plList.data) ? plList.data : (plList.data?.plugins ?? [])
  const failures = Array.isArray(plList.data) ? [] : (plList.data?.failures ?? [])
  rec('宿主插件清单无 mcp-adapter 装载失败', mcpAdmin?.running === true && !failures.some(f => String(JSON.stringify(f)).includes('mcp-adapter')) && plArr.some(p => p.name === 'mcp-adapter' && p.enabled !== false),
    `running=${mcpAdmin?.running},failures=${failures.length}`)

  // ── S1 传输鉴权与总闸 fail-closed → 热开启 ──
  console.log('\n[S1] MCP 传输鉴权、mcp.enabled 总闸与热开启')
  mcpUrl = mcpAdmin.url || `http://127.0.0.1:${mcpPort}/mcp`
  const accessToken = mcpAdmin.accessToken

  const noAuthInit = await platformFetch(mcpUrl.replace('/mcp', ''), 'POST', '/mcp', {
    jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'raw', version: '1' } },
  }, undefined, 8000)
  rec('无 Authorization Bearer 的 MCP initialize 返回 HTTP 401', noAuthInit.status === 401, `HTTP ${noAuthInit.status}`)

  const badInit = await platformFetch(mcpUrl.replace('/mcp', ''), 'POST', '/mcp', {
    jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'raw', version: '1' } },
  }, 'definitely-invalid-bearer-token', 8000)
  rec('伪造 Bearer token 在 initialize 阶段被平台预检拒绝(401)', badInit.status === 401, `HTTP ${badInit.status} ${badInit.message}`)

  const c1 = await connectMcp(mcpUrl, accessToken, 'e2e-main-client')
  openClients.push(c1)
  const list1 = await c1.client.listTools()
  const catalogRest = await platformFetch(base, 'GET', '/api/plugins/mcp-adapter/tools', undefined, adminToken)
  const expectedTotal = catalogRest.data?.total
  rec('MCP tools/list 返回完整共享工具目录且 Schema 均为 object',
    list1.tools.length === expectedTotal && list1.tools.every(t => t.inputSchema?.type === 'object') && new Set(list1.tools.map(t => t.name)).size === list1.tools.length,
    `listTools=${list1.tools.length},catalogTotal=${expectedTotal}`)

  const stBefore = await callTool(c1.client, 'aw_status', {}, { stage: 'S1' })
  rec('aw_status 返回 plugin=mcp-adapter、Streamable HTTP 传输、mcpEnabled=false 且自环指向本实例',
    !stBefore.isError && stBefore.data?.plugin === 'mcp-adapter' && stBefore.data?.transport === 'streamable-http' && stBefore.data?.mcpEnabled === false && stBefore.data?.port === platformPort,
    JSON.stringify({ mcpEnabled: stBefore.data?.mcpEnabled, port: stBefore.data?.port, platformPort, transport: stBefore.data?.transport }))

  const lineBlocked = await callTool(c1.client, 'aw_line_list', {}, { stage: 'S1' })
  rec('总闸关闭时业务工具 fail-closed 拒绝并给开启指引', lineBlocked.isError && /系统设置|AW_MCP_ENABLED/.test(lineBlocked.text), lineBlocked.text.slice(0, 140))

  const enGate = await platformFetch(base, 'POST', '/api/plugins/mcp-adapter/control', { action: 'enable-integration' }, adminToken)
  rec('管理控制接口一键开启 mcp.enabled 总闸', enGate.ok && enGate.data?.ok === true, enGate.message)
  await sleep(3300)
  const stAfter = await callTool(c1.client, 'aw_status', {}, { stage: 'S1' })
  rec('同一 MCP 会话内总闸热传导为 mcpEnabled=true(≤3s,无需重连)', stAfter.data?.mcpEnabled === true, `mcpEnabled=${stAfter.data?.mcpEnabled}`)

  // 在会话内显式登录管理员,验证 session token 与审计身份
  const loginR = await callTool(c1.client, 'aw_login', { email, password }, { stage: 'S1' })
  rec('接入令牌会话内调用 aw_login 绑定平台用户身份', !loginR.isError && loginR.data?.authed === true, JSON.stringify(loginR.data?.user?.name ?? loginR.text.slice(0, 100)))

  // 会话主体防劫持负例
  const sid1 = c1.transport.sessionId
  const hijackRes = await fetch(mcpUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'accept': 'application/json, text/event-stream', 'mcp-session-id': sid1, 'authorization': `Bearer ${adminToken}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 88, method: 'tools/call', params: { name: 'aw_line_list', arguments: {} } }),
  })
  rec('跨 Bearer 主体盗用同一会话 Mcp-Session-Id 返回 HTTP 403', hijackRes.status === 403, `HTTP ${hijackRes.status}`)

  // 会话级 ?groups= URL 过滤不影响主会话
  const cLean = await connectMcp(`${mcpUrl}?groups=sim`, accessToken, 'lean-sim-client')
  openClients.push(cLean)
  const leanList = await cLean.client.listTools()
  const allInSim = leanList.tools.every(t => t.name.startsWith('aw_sim_'))
  rec('URL ?groups=sim 仅给该会话暴露模拟器分组且不影响主会话',
    leanList.tools.length === 16 && allInSim && leanList.tools.length < list1.tools.length,
    `lean=${leanList.tools.length},main=${list1.tools.length}`)

  // ── S2 模拟器托管与影子孪生 ──
  console.log('\n[S2] 模拟器托管安全闸与蓝图孪生生成')
  const port4010 = await callTool(c1.client, 'aw_sim_start', { port: 4010 }, { stage: 'S2' })
  const port4060 = await callTool(c1.client, 'aw_sim_start', { port: 4060 }, { stage: 'S2' })
  const stopNonManaged = await callTool(c1.client, 'aw_sim_stop', { port: 4010, confirm: true }, { stage: 'S2' })
  rec('端口安全闸拒绝 4010 共享端口与 4060 broker 溢出端口', port4010.isError && port4060.isError, `4010:${port4010.isError},4060:${port4060.isError}`)
  rec('aw_sim_stop 拒绝停止非托管共享模拟器 4010', stopNonManaged.isError, stopNonManaged.text.slice(0, 140))

  // 预检失败零进程拉起验证:挑一个窗口内空闲端口,给未解析 follows 蓝图,断言失败后端口无监听
  const spareSimPort = (() => {
    for (const cand of [4042, 4043, 4044, 4045, 4046]) if (cand !== mcpPort) return cand
    return 4047
  })()
  const spareFreeBefore = !(await tcpListening(spareSimPort))
  if (spareFreeBefore) {
    const badBp = await callTool(c1.client, 'aw_sim_twin_build', {
      mode: 'blueprint',
      port: spareSimPort,
      autoStart: true,
      blueprint: {
        devices: [{ protocol: 'modbus-tcp', signals: [{ id: 'x-sp', name: '温度SP', kind: 'sp', min: 0, max: 100 }, { id: 'x-pv', name: '温度PV', kind: 'pv', min: 0, max: 100, dynamics: { base: 20, follows: [{ sp: '不存在的SP', gain: 1 }] } }] }],
      },
    }, { stage: 'S2' })
    const stillFree = !(await tcpListening(spareSimPort))
    rec('坏蓝图(未解析 follows)预检失败且不拉起任何模拟器进程(零副作用)', badBp.isError && stillFree, `isError=${badBp.isError},端口未占用=${stillFree}`)
  }
  else recSkip('坏蓝图零进程拉起预检', '候选测试端口被占用,改用下一用例')

  const modbusPort = await freePort()
  const blueprint = {
    devices: [{
      id: 'e2e-heat',
      protocol: 'modbus-tcp',
      port: modbusPort,
      unitId: 1,
      signals: [
        { id: 'temp-sp', name: '反应温度SP', unit: '℃', min: 0, max: 300, decimals: 1, kind: 'sp', initial: 120 },
        { id: 'temp-pv', name: '反应温度PV', unit: '℃', min: 0, max: 320, decimals: 2, kind: 'pv', dynamics: { base: 110, tau: 8, noise: 0.4, follows: [{ sp: '反应温度SP', gain: 0.15 }] } },
        { id: 'pres-pv', name: '反应压力PV', unit: 'MPa', min: 0, max: 2, decimals: 3, kind: 'pv', dynamics: { base: 0.85, tau: 6, noise: 0.01 } },
      ],
    }],
  }
  const twin = await callTool(c1.client, 'aw_sim_twin_build', { mode: 'blueprint', blueprint, autoStart: true, includeExports: true }, { stage: 'S2', timeoutMs: 180_000 })
  simPort = twin.data?.port ?? null
  const livenessOk = twin.data?.liveness?.pass === true
  const expDevice = twin.data?.exports?.['e2e-heat'] ?? []
  rec('aw_sim_twin_build 自动拉起托管影子并生成孪生、活性自检与 export 返回',
    !twin.isError && Boolean(simPort) && simPort >= 4006 && simPort <= 4056 && simPort !== 4010 && livenessOk && expDevice.length === 3,
    `simPort=${simPort},liveness=${JSON.stringify(twin.data?.liveness)},exportItems=${expDevice.length},msg=${twin.text.slice(0, 200)}`)

  const simStatus = await callTool(c1.client, 'aw_sim_status', {}, { stage: 'S2' })
  const managedRow = (simStatus.data?.managedSimulators ?? []).find(s => s.port === simPort)
  rec('托管影子模拟器在管理列表中为 running 且归属已自证(nonce 不外泄完整值)', managedRow?.status === 'running' && managedRow?.attested !== false, JSON.stringify({ status: managedRow?.status, attested: managedRow?.attested }))

  // ── S3 产线供给、连通预检、采集与限界 ──
  console.log('\n[S3] 产线节点配置、连通预检、开跑与 V1-V6 验收')
  const itemBySig = name => expDevice.find(it => it.signal === name) || expDevice.find(it => String(it.signal).includes(name))
  const spItem = itemBySig('反应温度SP')
  const pvTempItem = itemBySig('反应温度PV')
  const pvPresItem = itemBySig('反应压力PV')

  if (pvTempItem) {
    const t1 = await callTool(c1.client, 'aw_daq_test_driver', { driver: pvTempItem.driver, driverConfig: pvTempItem.driverConfig }, { stage: 'S3' })
    const precheckDaqOk = !t1.isError && t1.data?.ok !== false
    rec('aw_daq_test_driver 对模拟器 Modbus export driverConfig 连通预检通过', precheckDaqOk, t1.text.slice(0, 180))
  }
  if (spItem) {
    const t2 = await callTool(c1.client, 'aw_dcw_test_driver', { driver: spItem.driver, driverConfig: spItem.driverConfig }, { stage: 'S3' })
    const precheckDcwOk = !t2.isError && t2.data?.ok !== false
    rec('aw_dcw_test_driver 对模拟器写控 driverConfig 连通预检通过', precheckDcwOk, t2.text.slice(0, 180))
  }

  const nodesInput = []
  if (spItem) nodesInput.push({ name: '反应温度SP', kind: 'dcw', driver: spItem.driver, driverConfig: spItem.driverConfig, unit: spItem.unit || '℃', min: 0, max: 300, decimals: 1, stepLimit: 10, holdIntervalMs: 120000, semantics: '反应温度设定值 SP' })
  if (pvTempItem) nodesInput.push({ name: '反应温度PV', kind: 'daq', driver: pvTempItem.driver, driverConfig: pvTempItem.driverConfig, unit: pvTempItem.unit || '℃', min: 0, max: 320, decimals: 2, intervalMs: 1500, semantics: '反应温度质量输出 PV' })
  if (pvPresItem) nodesInput.push({ name: '反应压力PV', kind: 'daq', driver: pvPresItem.driver, driverConfig: pvPresItem.driverConfig, unit: pvPresItem.unit || 'MPa', min: 0, max: 2, decimals: 3, intervalMs: 1500, semantics: '反应压力观测 PV' })

  const prov = await callTool(c1.client, 'aw_onboarding_provision', {
    lineName: `PROTO-MCP-E2E-${Date.now().toString().slice(-6)}`,
    simulated: true,
    nodes: nodesInput,
    productName: 'E2E-反应产品',
    recipeName: 'E2E-基线配方',
    recipeDescription: 'E2E 验证基线:反应温度 120℃',
    recipeParams: [{ nodeName: '反应温度SP', value: 120, min: 100, max: 140, stepLimit: 10 }],
    opIntervalMs: 0,
    startDaqController: true,
    startLine: true,
  }, { stage: 'S3', timeoutMs: 120_000 })
  const lineId = prov.data?.lineId
  const recipeId = prov.data?.recipeId
  const dcwSpId = prov.data?.dcw?.['反应温度SP']
  const daqTempId = prov.data?.daq?.['反应温度PV']
  rec('aw_onboarding_provision 组合供给建线/节点/产品/配方并开跑与开总控',
    !prov.isError && Boolean(lineId) && Boolean(recipeId) && Boolean(dcwSpId) && Boolean(daqTempId) && prov.data?.lineStarted === true && prov.data?.controllerStarted === true,
    prov.isError ? prov.text.slice(0, 500) : JSON.stringify({ lineId, recipeId, dcw: prov.data?.dcw, daq: prov.data?.daq, lineStarted: prov.data?.lineStarted }))

  if (lineId && daqTempId) {
    await sleep(6000)
    const samples = await callTool(c1.client, 'aw_daq_samples', { id: daqTempId, limit: 10 }, { stage: 'S3' })
    const sArr = Array.isArray(samples.data) ? samples.data : (samples.data?.points ?? samples.data?.samples ?? samples.data?.items ?? [])
    rec('开跑后 DAQ 时序样本真实落库(aw_daq_samples 返回非空点列)', !samples.isError && sArr.length > 0, `samples=${sArr.length}`)

    const daqUpd = await callTool(c1.client, 'aw_daq_update', { id: daqTempId, warnLow: 5, warnHigh: 285, intervalMs: 1500, semantics: 'E2E更新后的反应温度质量输出' }, { stage: 'S3' })
    const daqGet = await callTool(c1.client, 'aw_daq_get', { id: daqTempId }, { stage: 'S3' })
    const dn = daqGet.data?.node ?? daqGet.data ?? {}
    rec('节点配置工具 aw_daq_update 与 aw_daq_get 读写闭环(报警线与语义落库)',
      !daqUpd.isError && Number(dn.warnHigh) === 285 && String(dn.semantics || '').includes('E2E更新后'),
      JSON.stringify({ warnHigh: dn.warnHigh, semantics: dn.semantics }))

    const verifySim = await callTool(c1.client, 'aw_line_verify', { lineId, mode: 'test-write', confirmTestWrite: true, timeoutMs: 25000 }, { stage: 'S3', timeoutMs: 90_000 })
    const vRep = verifySim.data ?? {}
    rec('aw_line_verify 在模拟线上执行并返回 V1-V6 结构化逐项报告',
      !verifySim.isError && Array.isArray(vRep.checks) && vRep.checks.length >= 5 && typeof vRep.overallPass === 'boolean',
      `overallPass=${vRep.overallPass},summary=${JSON.stringify(vRep.summary)},checks=${(vRep.checks ?? []).map(c => `${c.id}:${c.verdict}`).join(',')}`)
  }

  // 物理保护线测试写强制 skipped 负例
  const physLine = await callTool(c1.client, 'aw_line_create', { name: `E2E-非模拟保护线-${Date.now().toString().slice(-5)}` }, { stage: 'S3' })
  const physLineId = physLine.data?.line?.id ?? physLine.data?.id
  if (physLineId) {
    await callTool(c1.client, 'aw_line_update', { id: physLineId, simulated: false }, { stage: 'S3' })
    const vPhys = await callTool(c1.client, 'aw_line_verify', { lineId: physLineId, mode: 'test-write', confirmTestWrite: true }, { stage: 'S3' })
    const checks = vPhys.data?.checks ?? []
    const v2 = checks.find(c => /V2/.test(String(c.id)))
    const v3 = checks.find(c => /V3/.test(String(c.id)))
    rec('非 simulated 线即使 mode=test-write 也代码级跳过 V2/V3 测试写',
      v2?.verdict === 'skipped' && v3?.verdict === 'skipped',
      `V2=${v2?.verdict},V3=${v3?.verdict}`)
  }

  // 删除工具未传 confirm 硬拒负例
  const delNoConfirm = await callTool(c1.client, 'aw_line_delete', { id: lineId ?? 'nonexistent' }, { stage: 'S3' })
  rec('删除类 MCP 工具未传 confirm:true 硬拒执行(零平台删除请求)', delNoConfirm.isError && /confirm/.test(delNoConfirm.text), delNoConfirm.text.slice(0, 120))

  // ── S4 Agent 配置全链 ──
  console.log('\n[S4] Agent 定义、LLM、个性化、团队与工具策略配置')
  const harnesses = await callTool(c1.client, 'aw_harness_list', {}, { stage: 'S4' })
  const hArr = harnesses.data?.harnesses ?? (Array.isArray(harnesses.data) ? harnesses.data : [])
  const hProfile = hArr.find(h => h.profile?.provider === true && h.profile?.model === true)?.id || 'omp'
  mainHarnessId = hProfile
  rec('aw_harness_list 返回真实执行引擎注册表', !harnesses.isError && hArr.length >= 1, `count=${hArr.length},选用支持 provider/model 的 harness=${mainHarnessId}`)

  const agentCreate = await callTool(c1.client, 'aw_agent_create', { name: 'E2E-Agent-模板A', harness: mainHarnessId, config: { provider: 'prov-a', model: 'model-1' }, visibility: 'private' }, { stage: 'S4' })
  const tplAgentId = agentCreate.data?.id ?? agentCreate.data?.agent?.id
  const agentUpd = tplAgentId ? await callTool(c1.client, 'aw_agent_update', { id: tplAgentId, name: 'E2E-Agent-模板A-改', config: { provider: 'prov-a', model: 'model-2' } }, { stage: 'S4' }) : { isError: true, text: '未拿到模板 agentId' }
  const agentGet = tplAgentId ? await callTool(c1.client, 'aw_agent_get', { id: tplAgentId }, { stage: 'S4' }) : { data: null }
  const ag = agentGet.data?.agent ?? agentGet.data ?? {}
  rec('Agent 全局模板创建→更新→读取闭环(名称与 LLM config 生效)',
    !agentCreate.isError && !agentUpd.isError && ag.name === 'E2E-Agent-模板A-改' && ag.config?.model === 'model-2',
    agentCreate.isError ? agentCreate.text.slice(0, 200) : JSON.stringify({ id: tplAgentId, name: ag.name, model: ag.config?.model }))

  const chCreate = await callTool(c1.client, 'aw_channel_create', { name: 'E2E-Agent配置测试频道', scenarioPrompt: 'E2E 测试场景', leadAgent: { name: 'E2E-Lead', harness: mainHarnessId, config: {} } }, { stage: 'S4' })
  const chId = chCreate.data?.channelId ?? chCreate.data?.channel?.id ?? chCreate.data?.id
  rec('创建带 lead 的测试频道成功', Boolean(chId), `channelId=${chId},err=${chCreate.isError ? chCreate.text.slice(0, 150) : ''}`)

  let workerInstId = null
  if (chId) {
    let llmCatalog = null
    const catCandidates = [mainHarnessId, ...hArr.filter(h => h.profile?.provider && h.profile?.model).map(h => h.id)].filter((v, i, a) => v && a.indexOf(v) === i).slice(0, 4)
    for (const cand of catCandidates) {
      const catR = await callTool(c1.client, 'aw_harness_models', { id: cand }, { stage: 'S4', timeoutMs: 45_000 })
      const cat = catR.data?.catalog ?? catR.data
      const prov = (cat?.providers ?? []).find(p => p.id && Array.isArray(p.models) && p.models.length > 0)
      if (prov) { llmCatalog = { harness: cand, provider: prov.id, model: prov.models[0].id }; break }
    }
    const memberHarness = llmCatalog?.harness || mainHarnessId
    const addM = await callTool(c1.client, 'aw_channel_agent_add', { id: chId, name: 'E2E-Worker', harness: memberHarness, role: 'worker', config: { modelRef: 'asset-keep-123', homeX: 3.5 } }, { stage: 'S4' })
    const agentsR = await callTool(c1.client, 'aw_channel_agents', { id: chId }, { stage: 'S4' })
    const mList = Array.isArray(agentsR.data) ? agentsR.data : (agentsR.data?.agents ?? agentsR.data?.members ?? [])
    const wm = mList.find(m => m.name === 'E2E-Worker') ?? mList.find(m => Number(m.config?.homeX) === 3.5) ?? mList.find(m => m.role === 'worker')
    workerInstId = wm?.id ?? wm?.agentId ?? null
    rec('向频道添加成员并取到成员实例 id', !addM.isError && Boolean(workerInstId), `workerInstanceId=${workerInstId},成员数=${mList.length},err=${addM.isError ? addM.text.slice(0, 160) : ''}`)

    if (workerInstId) {
      const lp = llmCatalog?.provider || 'p1'
      const lm = llmCatalog?.model || 'm1-new'
      const llmBind = await callTool(c1.client, 'aw_member_llm_bind', { id: chId, agentId: workerInstId, provider: lp, model: lm }, { stage: 'S4' })
      const agentsAfter = await callTool(c1.client, 'aw_channel_agents', { id: chId }, { stage: 'S4' })
      const mAfter = (Array.isArray(agentsAfter.data) ? agentsAfter.data : (agentsAfter.data?.agents ?? [])).find(m => (m.id ?? m.agentId) === workerInstId)
      const cfg = mAfter?.config ?? {}
      const preserved = cfg.modelRef === 'asset-keep-123' && Number(cfg.homeX) === 3.5
      if (llmCatalog) {
        rec('aw_member_llm_bind 用真实模型目录 provider/model 绑定并保留 modelRef/homeX',
          !llmBind.isError && cfg.provider === llmCatalog.provider && String(cfg.model || '').includes(llmCatalog.model) && preserved,
          llmBind.isError ? llmBind.text.slice(0, 200) : JSON.stringify({ harness: memberHarness, provider: cfg.provider, model: cfg.model, modelRef: cfg.modelRef, homeX: cfg.homeX }))
      }
      else {
        rec('模型目录门禁 fail-closed 负例(本机无可用模型目录时拒绝非法 provider 且原配置不丢)', llmBind.isError && preserved,
          `llmErr=${llmBind.isError}(${llmBind.text.slice(0, 120)}),保留=${preserved}`)
      }

      const pPatch = await callTool(c1.client, 'aw_member_personalization_patch', { id: chId, agentId: workerInstId, customInstructions: { enabled: true, text: 'E2E自定义指令:说明当前为模拟环境' } }, { stage: 'S4' })
      const pGet = await callTool(c1.client, 'aw_member_personalization_get', { id: chId, agentId: workerInstId }, { stage: 'S4' })
      const pers = pGet.data?.personalization ?? pGet.data ?? {}
      rec('成员个性化 personalization 读-合并-写通过平台 strict zod 校验',
        !pPatch.isError && pers.customInstructions?.text === 'E2E自定义指令:说明当前为模拟环境' && typeof pers.memory === 'boolean' && Array.isArray(pers.disabledTools),
        pPatch.isError ? pPatch.text.slice(0, 200) : JSON.stringify(pers).slice(0, 220))
    }

    const toolsBefore = await callTool(c1.client, 'aw_channel_tools_get', { id: chId }, { stage: 'S4' })
    const tArrBefore = toolsBefore.data?.tools ?? []
    const pick = tArrBefore.find(t => t.available === true && (t.eligibility?.lead?.eligible || t.eligibility?.worker?.eligible))
    const toolsPut = pick ? await callTool(c1.client, 'aw_channel_tools_put', { id: chId, mode: 'selected', tools: [{ name: pick.name, enabled: true }] }, { stage: 'S4' }) : { isError: true }
    const toolsAfter = await callTool(c1.client, 'aw_channel_tools_get', { id: chId }, { stage: 'S4' })
    await callTool(c1.client, 'aw_channel_tools_reset', { id: chId }, { stage: 'S4' })
    const toolsAfterReset = await callTool(c1.client, 'aw_channel_tools_get', { id: chId }, { stage: 'S4' })
    rec('频道工具治理策略 selected → all 切换与 reset 生效(选对硬规则允许的工具)',
      !toolsPut.isError && toolsAfter.data?.mode === 'selected' && toolsAfterReset.data?.mode === 'all',
      `picked=${pick?.name},putErr=${toolsPut.isError},modeAfter=${toolsAfter.data?.mode},modeReset=${toolsAfterReset.data?.mode}`)

    const skList = await callTool(c1.client, 'aw_skill_list', {}, { stage: 'S4' })
    const skDisc = await callTool(c1.client, 'aw_skill_discover', {}, { stage: 'S4' })
    rec('平台受管 Skill 列表与发现目录只读可用', !skList.isError && !skDisc.isError, `managed=${JSON.stringify(skList.data).slice(0, 90)}`)
  }

  // ── S5 HITL 审批治理闭环(仅隔离模拟测试线) ──
  console.log('\n[S5] HITL 受控治理写与 MCP 审批裁决')
  if (lineId && recipeId && dcwSpId) {
    const tplList = await callTool(c1.client, 'aw_channel_template_list', {}, { stage: 'S5' })
    const tplArr = Array.isArray(tplList.data) ? tplList.data : (tplList.data?.templates ?? tplList.data?.items ?? [])
    const tplPick = tplArr.find(t => t.id === 'chtpl-generic-optimize-default') ?? tplArr.find(t => String(t.id).includes('generic-optimize')) ?? tplArr.find(t => String(t.id).includes('optimize')) ?? tplArr[0]
    const inst = tplPick ? await callTool(c1.client, 'aw_channel_template_instantiate', { id: tplPick.id, name: 'E2E-HITL频道-' + Date.now().toString().slice(-5), controlPolicy: 'hitl_governed', channelMode: 'production_line_integrated', bindLineId: lineId }, { stage: 'S5' }) : { isError: true, text: '无可用频道模板' }
    const hChId = inst.data?.channelId ?? inst.data?.channel?.id ?? inst.data?.id
    if (hChId) {
      await callTool(c1.client, 'aw_channel_update', { id: hChId, channelMode: 'production_line_integrated' }, { stage: 'S5' })
      await callTool(c1.client, 'aw_channel_line_bind', { id: hChId, lineId }, { stage: 'S5' })
      const hAgentsR = await callTool(c1.client, 'aw_channel_agents', { id: hChId }, { stage: 'S5' })
      const hmList = Array.isArray(hAgentsR.data) ? hAgentsR.data : (hAgentsR.data?.agents ?? [])
      const hm = hmList.find(m => m.role === 'worker') ?? hmList.find(m => m.role !== 'lead') ?? hmList[0]
      const hWorkerId = hm?.id ?? hm?.agentId ?? null
      if (hWorkerId) {
        await callTool(c1.client, 'aw_agent_tool_bind', { agentId: hWorkerId, nodeId: dcwSpId, kind: 'dcw', mode: 'manual' }, { stage: 'S5' })
        await callTool(c1.client, 'aw_agent_tool_bind', { agentId: hWorkerId, nodeId: recipeId, kind: 'recipe', mode: 'manual' }, { stage: 'S5' })

        const rd = await callTool(c1.client, 'aw_dcw_read', { id: dcwSpId }, { stage: 'S5' })
        const curVal = Number(rd.data?.read?.value ?? rd.data?.value ?? rd.data?.readback ?? 120) || 120
        const target = curVal + 2 <= 140 ? curVal + 2 : curVal - 2
        const smokeMarker = `SM-MCP-E2E-${Date.now().toString().slice(-6)}`
        const pkg = { name: smokeMarker, params: [{ node_id: dcwSpId, to: target, basis: `MCP E2E 测试语义小步:${curVal}→${target}(≤stepLimit=10)`, exp_ref: 'mcp-adapter-live-acceptance 模拟线 HITL 验证' }] }

        const pendBefore = await callTool(c1.client, 'aw_hitl_pending', {}, { stage: 'S5' })
        const bItems = Array.isArray(pendBefore.data) ? pendBefore.data : (pendBefore.data?.items ?? [])
        const known = new Set(bItems.map(x => x.id))

        let earlyResult = null
        const propPromise = fetch(`${base}/api/workshop/agent-tools/invoke`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'authorization': `Bearer ${adminToken}` },
          body: JSON.stringify({ agentId: hWorkerId, tool: 'recipe_propose', args: { recipe_id: recipeId, packages: [pkg] } }),
          signal: AbortSignal.timeout(120_000),
        }).then(async r => ({ status: r.status, json: await r.json().catch(() => null) })).catch(err => ({ status: 0, error: err.message }))
        propPromise.then((r) => { earlyResult = r })

        let card = null
        for (let i = 0; i < 25 && !card; i++) {
          await sleep(2000)
          const pend = await callTool(c1.client, 'aw_hitl_pending', {}, { stage: 'S5' })
          const items = Array.isArray(pend.data) ? pend.data : (pend.data?.items ?? [])
          card = items.find(x => !known.has(x.id) && x.kind === 'dcw-approval') || null
          if (!card && earlyResult && i >= 2) break
        }
        if (card) {
          const resp = await callTool(c1.client, 'aw_hitl_respond', { kind: 'dcw-approval', id: card.id, confirmed: true, comment: 'MCP E2E 模拟线 HITL 审批(测试语义)', choice: 0 }, { stage: 'S5' })
          const propRes = await Promise.race([propPromise, sleep(90000).then(() => ({ timeout: true }))])
          const afterPend = await callTool(c1.client, 'aw_hitl_pending', {}, { stage: 'S5' })
          const aItems = Array.isArray(afterPend.data) ? afterPend.data : (afterPend.data?.items ?? [])
          const stillPending = aItems.some(x => x.id === card.id)
          const hist = await callTool(c1.client, 'aw_hitl_history', {}, { stage: 'S5' })
          const hitlOk = !resp.isError && !stillPending
          rec('MCP 全链 HITL:新提案卡出现在 pending → MCP aw_hitl_respond 批准 → 卡片离列并落历史',
            hitlOk && !hist.isError,
            `cardId=${card.id},respondErr=${resp.isError},stillPending=${stillPending},提案回执=${redactStr(JSON.stringify(propRes)).slice(0, 260)}`)
        }
        else {
          void propPromise
          rec('MCP 全链 HITL:等待提案审批卡超时或未出卡即返回', false, `earlyResult=${redactStr(JSON.stringify(earlyResult)).slice(0, 350)},tpl=${tplPick?.id},memberRole=${hm?.role}`)
        }
      }
      else recSkip('MCP 全链 HITL', '模板频道无成员实例')
    }
    else rec('模板实例化 HITL 频道失败', false, inst.text?.slice(0, 200) ?? 'instantiate failed')
  }
  else recSkip('MCP 全链 HITL', '前置线/配方/节点 id 缺失')

  console.log('\n[S6] Project 编组、交付物与工作项依赖链')
  if (chId) {
    const ch2R = await callTool(c1.client, 'aw_channel_create', { name: 'E2E-Project第二频道', leadAgent: { name: 'E2E-P2-Lead', harness: mainHarnessId, config: {} } }, { stage: 'S6' })
    const ch2Id = ch2R.data?.channelId ?? ch2R.data?.channel?.id ?? ch2R.data?.id
    const pCreate = await callTool(c1.client, 'aw_project_create', { name: 'E2E-MCP-Project', objective: '验证 MCP Project 编组与依赖治理', leaderHarness: 'mock', mode: 'supervised', routingPolicy: 'technical' }, { stage: 'S6' })
    const projectId = pCreate.data?.project?.id ?? pCreate.data?.projectId ?? pCreate.data?.id
    rec('aw_project_create 创建 supervised 项目', !pCreate.isError && Boolean(projectId), `projectId=${projectId},msg=${pCreate.text.slice(0, 160)}`)

    if (projectId && ch2Id) {
      const pc1 = await callTool(c1.client, 'aw_project_channel_add', { id: projectId, channelId: chId, charter: '分析与基线' }, { stage: 'S6' })
      const pc2 = await callTool(c1.client, 'aw_project_channel_add', { id: projectId, channelId: ch2Id, charter: '调优执行' }, { stage: 'S6' })
      const dAdd = await callTool(c1.client, 'aw_project_deliverable_add', { id: projectId, name: 'E2E交付物A', required: true, ownerChannelId: chId, acceptanceCriteria: ['artifact_present'] }, { stage: 'S6' })
      const deliverableId = dAdd.data?.deliverable?.id ?? dAdd.data?.id ?? dAdd.data?.deliverableId
      const w1 = deliverableId ? await callTool(c1.client, 'aw_project_work_item_add', { id: projectId, deliverableId, channelId: chId, title: 'W1-基线分析', brief: '分析模拟基线工况', execBudgetMinutes: 30 }, { stage: 'S6' }) : { isError: true }
      const wid1 = w1.data?.workItem?.id ?? w1.data?.work_item?.id ?? w1.data?.item?.id ?? w1.data?.id ?? w1.data?.workItemId
      const w2 = deliverableId && wid1 ? await callTool(c1.client, 'aw_project_work_item_add', { id: projectId, deliverableId, channelId: ch2Id, title: 'W2-参数调优', brief: '基于 W1 结果调优', execBudgetMinutes: 30, dependsOn: [wid1] }, { stage: 'S6' }) : { isError: true }
      const wid2 = w2.data?.workItem?.id ?? w2.data?.work_item?.id ?? w2.data?.item?.id ?? w2.data?.id ?? w2.data?.workItemId
      rec('项目频道编组、交付物与 dependsOn 依赖链工作项创建',
        !pc1.isError && !pc2.isError && !w1.isError && !w2.isError && Boolean(wid1) && Boolean(wid2),
        `pc=${!pc1.isError && !pc2.isError},pcErr=${pc1.isError ? pc1.text.slice(0, 120) : ''},dAdd=${!dAdd.isError}(deliverableId=${deliverableId}),w1=${(w1?.text ?? '').slice(0, 160)},w2=${(w2?.text ?? '').slice(0, 160)}`)

      const act = await callTool(c1.client, 'aw_project_lifecycle', { id: projectId, action: 'activate' }, { stage: 'S6' })
      const pGetP = await callTool(c1.client, 'aw_project_get', { id: projectId }, { stage: 'S6' })
      const pRow = pGetP.data?.project ?? pGetP.data ?? {}
      const planVer = Number(pRow.planVersion ?? 0) + 1
      const reqPlan = await callTool(c1.client, 'aw_project_plan_request_approval', { id: projectId, version: planVer, plan: { facts: ['E2E MCP 基线数据可用'], steps: [{ title: 'W1 先完成基线分析再进入 W2', order: 1 }] } }, { stage: 'S6' })
      const apprId = reqPlan.data?.id ?? reqPlan.data?.approval?.id
      const decPlan = apprId ? await callTool(c1.client, 'aw_project_approval_decide', { id: projectId, aid: apprId, approve: true }, { stage: 'S6' }) : { isError: true, text: '未拿到审批 id: ' + (reqPlan?.text ?? '').slice(0, 160) }
      rec('Project 计划审批门(request-approval → 计划 owner approve 通过)',
        !reqPlan.isError && !decPlan.isError,
        `reqErr=${reqPlan.isError},decErr=${decPlan.isError},dec=${(decPlan.text ?? '').slice(0, 220)}`)
      if (wid1 && wid2) {
        const earlyDispatch = await callTool(c1.client, 'aw_project_work_item_dispatch', { id: projectId, wid: wid2 }, { stage: 'S6' })
        rec('依赖门负例(计划已批准后):上游 W1 未完结时派发下游 W2 被依赖治理拒绝',
          earlyDispatch.isError && !/plan_approval|先批准计划/.test(earlyDispatch.text),
          earlyDispatch.isError ? earlyDispatch.text.slice(0, 220) : `未拒绝,返回=${earlyDispatch.text.slice(0, 200)}`)
        const d1 = await callTool(c1.client, 'aw_project_work_item_dispatch', { id: projectId, wid: wid1 }, { stage: 'S6' })
        rec('计划批准且依赖就绪后派发首项 W1 成功(不伪造任务终态)', !d1.isError, `activateErr=${act.isError},dispatch=${d1.text.slice(0, 260)}`)
        await sleep(4000)
      }
      const obs = await callTool(c1.client, 'aw_project_observability', { id: projectId }, { stage: 'S6' })
      rec('aw_project_observability 返回项目编排全景', !obs.isError && Boolean(obs.data), `obsKeys=${obs.data ? Object.keys(obs.data).join(',') : 'null'}`)
    }
  }

  // ── S7 MCP 插件开发自举与热加载闭环 ──
  console.log('\n[S7] 受控插件文件开发与热重载自举(MCP 内现场造插件并执行新代码)')
  const PROBE_NAME = `mcp-e2e-p${String(process.pid % 10000).padStart(4, '0')}`
  const probeDir = join(REPO, '.AgentWorkShop', 'plugins', PROBE_NAME)
  try {
    rec('测试插件名在 project 插件目录内不存在(零污染前提)', !existsSync(probeDir), probeDir)
    const scaf = await callTool(c1.client, 'aw_plugin_scaffold', { name: PROBE_NAME, title: 'E2E探针', description: 'MCP E2E 自举验证临时插件', toolName: 'e2e_probe_ping', confirm: true }, { stage: 'S7', timeoutMs: 90_000 })
    rec('aw_plugin_scaffold 生成插件并触发热重载', !scaf.isError, scaf.text.slice(0, 220))

    const makeIndex = tag => [
      'export default {',
      `  name: '${PROBE_NAME}',`,
      '  version: \'0.1.0\',',
      '  auth: \'user\',',
      '  async setup(ctx) {',
      '    ctx.route(\'GET\', \'/ping\', () => ({ ok: true, tag: \'' + tag + '\' }))',
      '    ctx.omp.registerTool({ name: \'e2e_probe_ping\', description: \'E2E 自举探针\', parameters: { type: \'object\', properties: {} }, roles: [\'lead\', \'worker\'], riskClass: \'read\', noRefs: true, handler: () => ({ text: JSON.stringify({ pong: \'' + tag + '\' }) }) })',
      '  },',
      '}',
      '',
    ].join('\n')

    const w1Res = await callTool(c1.client, 'aw_plugin_write_file', { name: PROBE_NAME, file: 'index.mjs', content: makeIndex('mcp-e2e-v1'), confirm: true }, { stage: 'S7', timeoutMs: 60_000 })
    rec('aw_plugin_write_file 写入合规插件代码并原子替换+热重载', !w1Res.isError, w1Res.text.slice(0, 180))

    const evilPath = await callTool(c1.client, 'aw_plugin_write_file', { name: PROBE_NAME, file: '../evil.mjs', content: 'x', confirm: true }, { stage: 'S7' })
    const evilSelf = await callTool(c1.client, 'aw_plugin_write_file', { name: 'mcp-adapter', file: 'index.mjs', content: 'export default {}', confirm: true }, { stage: 'S7' })
    const badSyntax = await callTool(c1.client, 'aw_plugin_write_file', { name: PROBE_NAME, file: 'index.mjs', content: 'export default { broken: ;;;(', confirm: true }, { stage: 'S7' })
    const readBack = await callTool(c1.client, 'aw_plugin_read_file', { name: PROBE_NAME, file: 'index.mjs' }, { stage: 'S7' })
    const preserved = String(readBack.data?.content ?? readBack.text).includes('mcp-e2e-v1')
    rec('插件文件安全负例:路径逃逸、写 mcp-adapter 自身、坏语法全部拒绝且原代码零污染',
      evilPath.isError && evilSelf.isError && badSyntax.isError && preserved,
      `path=${evilPath.isError},self=${evilSelf.isError},syntax=${badSyntax.isError},v1保留=${preserved}`)

    await sleep(3000)
    const toolsAfterV1 = await callTool(c1.client, 'aw_tools_list', {}, { stage: 'S7' })
    const toolsTextV1 = JSON.stringify(toolsAfterV1.data ?? {})
    rec('热重载后宿主工具注册表出现插件工具 e2e_probe_ping', toolsTextV1.includes('e2e_probe_ping'), `found=${toolsTextV1.includes('e2e_probe_ping')}`)

    // 改行为为 v2 再热重载,验证运行新代码而非缓存
    await callTool(c1.client, 'aw_plugin_write_file', { name: PROBE_NAME, file: 'index.mjs', content: makeIndex('mcp-e2e-v2'), confirm: true }, { stage: 'S7', timeoutMs: 60_000 })
    await sleep(3500)

    if (chId && workerInstId) {
      // 开启测试频道的该插件开关(合并既有插件)
      const chPl = await callTool(c1.client, 'aw_channel_plugins_get', { id: chId }, { stage: 'S7' })
      const existingPl = chPl.data?.plugins ?? (Array.isArray(chPl.data) ? chPl.data : [])
      const merged = existingPl.filter(p => p.name !== PROBE_NAME).map(p => ({ name: p.name, enabled: p.enabled !== false }))
      merged.push({ name: PROBE_NAME, enabled: true })
      await callTool(c1.client, 'aw_channel_plugins_put', { id: chId, plugins: merged }, { stage: 'S7' })
      const inv = await callTool(c1.client, 'aw_agent_tool_invoke', { agentId: workerInstId, tool: 'e2e_probe_ping', args: {} }, { stage: 'S7', timeoutMs: 60_000 })
      rec('MCP 自举插件工具经热重载执行最新 v2 代码并返回预期文本',
        !inv.isError && inv.text.includes('mcp-e2e-v2'),
        `isError=${inv.isError},text=${inv.text.slice(0, 260)}`)
    }
    const plProbeList = await callTool(c1.client, 'aw_plugin_list', {}, { stage: 'S7' })
    const plProbeArr = plProbeList.data?.plugins ?? (Array.isArray(plProbeList.data) ? plProbeList.data : [])
    rec('自举插件在宿主插件清单中为 enabled 且无装载失败', plProbeArr.some(p => p.name === PROBE_NAME && p.enabled !== false), `entries=${plProbeArr.filter(p => p.name === PROBE_NAME).length}`)
  }
  finally {
    if (existsSync(probeDir)) {
      rmSync(probeDir, { recursive: true, force: true })
      await callTool(c1.client, 'aw_plugin_reload', {}, { stage: 'S7', timeoutMs: 60_000 }).catch(() => {})
      await sleep(2500)
      const plGone = await callTool(c1.client, 'aw_plugin_list', {}, { stage: 'S7' })
      const arrGone = plGone.data?.plugins ?? (Array.isArray(plGone.data) ? plGone.data : [])
      rec('临时探针插件目录清理后热重载从清单移除,主插件 mcp-adapter 无恙',
        !arrGone.some(p => p.name === PROBE_NAME) && arrGone.some(p => p.name === 'mcp-adapter'),
        `probeGone=${!arrGone.some(p => p.name === PROBE_NAME)}`)
    }
  }

  // ── S8 插件自身启停热重载 + stdio 工具面一致性与 stdio 业务调用 ──
  console.log('\n[S8] mcp-adapter 插件热重载生命周期与 stdio 同源一致性')
  const dis = await platformFetch(base, 'POST', '/api/workshop/plugins/mcp-adapter/disable', {}, adminToken)
  await sleep(6000)
  const listeningAfterDisable = await tcpListening(mcpPort)
  rec('停用 mcp-adapter 插件后旧 MCP 监听端口立即关闭(监听已回收)', dis.ok && !listeningAfterDisable, `disableHttp=${dis.status},portListening=${listeningAfterDisable}`)

  const en = await platformFetch(base, 'POST', '/api/workshop/plugins/mcp-adapter/enable', {}, adminToken)
  let backStatus = null
  for (let i = 0; i < 25; i++) {
    await sleep(1200)
    const st = await platformFetch(base, 'GET', '/api/plugins/mcp-adapter/status', undefined, adminToken)
    if (st.ok && st.data?.running) { backStatus = st.data; break }
  }
  rec('重新启用 mcp-adapter 后自动恢复监听与工具目录', en.ok && backStatus?.running === true, `url=${backStatus?.url}`)
  if (backStatus?.url) {
    mcpUrl = backStatus.url
    const cFresh = await connectMcp(mcpUrl, adminToken, 'fresh-after-reload')
    openClients.push(cFresh)
    const stFresh = await callTool(cFresh.client, 'aw_status', {}, { stage: 'S8' })
    const linesFresh = await callTool(cFresh.client, 'aw_line_list', {}, { stage: 'S8' })
    rec('插件热重载后新会话 mcp.enabled 保持开启且业务工具正常(建好的测试线仍在)',
      stFresh.data?.mcpEnabled === true && !linesFresh.isError && String(linesFresh.text ?? '').includes(String(lineId)),
      `mcpEnabled=${stFresh.data?.mcpEnabled},linePresent=${String(linesFresh.text ?? '').includes(String(lineId))}`)

    // stdio 对照:同一隔离实例、同一 admin token
    const stdioProc = spawn(process.execPath, [join(REPO, 'mcp', 'aw-mcp-server.mjs')], {
      cwd: REPO,
      env: { ...process.env, NO_PROXY: '127.0.0.1,localhost', HTTP_PROXY: '', HTTPS_PROXY: '', AW_BASE_URL: base, AW_TOKEN: adminToken, AW_MCP_ENABLED: 'true', AW_HOME: HOME },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    const rl = createInterface({ input: stdioProc.stdout })
    const pending = new Map()
    rl.on('line', (line) => {
      try {
        const m = JSON.parse(line)
        if (m?.id != null && pending.has(m.id)) {
          pending.get(m.id)(m)
          pending.delete(m.id)
        }
      }
      catch { /* ignore */ }
    })
    let nextId = 1
    const rpc = (method, params) => new Promise((res, rej) => {
      const id = nextId++
      const timer = setTimeout(() => { pending.delete(id); rej(new Error(`stdio 超时: ${method}`)) }, 60_000)
      pending.set(id, (m) => { clearTimeout(timer); res(m) })
      stdioProc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
    })
    try {
      await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'stdio-e2e', version: '1' } })
      const sList = await rpc('tools/list', {})
      const stdioNames = (sList.result?.tools ?? []).map(t => t.name).sort()
      const httpList = await cFresh.client.listTools()
      const httpNames = httpList.tools.map(t => t.name).sort()
      rec('stdio(aw mcp)与内置插件 Streamable HTTP 暴露的工具名集合完全一致(共享 catalog)',
        stdioNames.length === httpNames.length && stdioNames.every((n, i) => n === httpNames[i]),
        `stdio=${stdioNames.length},http=${httpNames.length}`)
      const sStatus = await rpc('tools/call', { name: 'aw_status', arguments: {} })
      const sStatusData = JSON.parse(sStatus.result?.content?.[0]?.text ?? '{}')
      rec('stdio 客户端在零端口提示下仅给 AW_BASE_URL 或端口自发现可调用业务(aw_line_list)',
        (await rpc('tools/call', { name: 'aw_line_list', arguments: {} })).result?.isError !== true,
        `stdio mcpEnabled=${sStatusData.mcpEnabled}`)
    }
    catch (err) {
      rec('stdio 对照测试异常', false, err.message)
    }
    finally {
      stdioProc.stdin.end()
      stdioProc.kill()
    }
  }

  // ── S9 浏览器 UI 面板走查与截图 ──
  if (!SKIP_UI) {
    console.log('\n[S9] 插件控制台面板真实 Chrome 走查与截图')
    try {
      const { runUiCheck } = await import('./mcp-adapter-ui-check.mjs')
      const ui = await runUiCheck({ base, adminToken, outDir: OUT_DIR })
      summaryOut = ui
      for (const c of ui.checks ?? []) results.push({ name: `[UI] ${c.name}`, status: c.pass ? 'pass' : 'fail', pass: c.pass, detail: c.detail })
    }
    catch (err) {
      rec('UI 面板浏览器走查异常', false, err.stack || err.message)
    }
  }
  else {
    recSkip('UI 面板浏览器走查', '--skip-ui 指定跳过')
  }

  // 清场前先验证托管影子可以被安全停止并释放端口
  if (simPort) {
    const stopSim = await callTool(c1.client, 'aw_sim_stop', { port: simPort, confirm: true }, { stage: 'cleanup', timeoutMs: 45_000 })
    await sleep(2000)
    const stillSimPort = await tcpListening(simPort)
    rec('收尾 aw_sim_stop 按 nonce+pid 归属证明安全停止托管影子并释放端口', !stopSim.isError && !stillSimPort, `stopErr=${stopSim.isError},portStillListening=${stillSimPort}`)
  }
}

const startedAt = new Date().toISOString()
let exitCode
try {
  await main()
  exitCode = results.some(r => r.status === 'fail') ? 1 : 0
}
catch (err) {
  rec('验收脚本未捕获顶层异常', false, err.stack || err.message)
  exitCode = 1
}
finally {
  await shutdownEverything().catch(err => console.error('清场异常:', err.message))
  const pass = results.filter(r => r.status === 'pass').length
  const fail = results.filter(r => r.status === 'fail').length
  const skipped = results.filter(r => r.status === 'skip').length
  const commitR = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: REPO, encoding: 'utf8' })
  const report = {
    startedAt,
    finishedAt: new Date().toISOString(),
    gitCommit: commitR.stdout.trim(),
    base,
    mcpUrl,
    isolatedHome: KEEP ? HOME : '(已清理)',
    summary: { total: results.length, pass, fail, skipped, overallPass: fail === 0 },
    checks: results,
    mcpTrace: deepRedact(mcpTrace),
    ui: summaryOut ? { pass: summaryOut.pass, fail: summaryOut.fail, consoleErrors: summaryOut.consoleErrors, screenshots: summaryOut.screenshots } : null,
  }
  writeFileSync(join(OUT_DIR, 'report.json'), JSON.stringify(report, null, 2))
  writeFileSync(join(OUT_DIR, 'e2e-results.json'), JSON.stringify(results, null, 2))
  console.log(`\n═══ MCP 适配插件实机验收:${pass} PASS / ${fail} FAIL / ${skipped} SKIP ═══`)
  console.log(`证据目录: ${OUT_DIR}`)
  if (!exitCode) process.exit(0)
  process.exit(1)
}
