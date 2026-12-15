import { spawn, spawnSync } from 'node:child_process'
import { createHmac, randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'

const HOST = '127.0.0.1'
const PORT_FILE = 'desktop-port.json'

async function allocatePort() {
  const server = createServer()
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, HOST, resolve)
  })
  const { port } = server.address()
  await new Promise((resolve, reject) => server.close(err => err ? reject(err) : resolve()))
  return port
}

/** 端口持久化文件：<home>/.runtime/desktop-port.json。origin 稳定 = 登录态/本地存储不丢。 */
export function desktopPortFile(home) {
  return join(home, '.runtime', PORT_FILE)
}

export function readPersistedDesktopPort(home) {
  try {
    const raw = JSON.parse(readFileSync(desktopPortFile(home), 'utf8'))
    const port = Number(raw?.port)
    return Number.isInteger(port) && port > 0 && port <= 65535 ? port : null
  }
  catch {
    return null
  }
}

export function persistDesktopPort(home, port) {
  const n = Number(port)
  if (!Number.isInteger(n) || n <= 0 || n > 65535) return false
  try {
    mkdirSync(join(home, '.runtime'), { recursive: true })
    writeFileSync(desktopPortFile(home), JSON.stringify({ port: n, updatedAt: new Date().toISOString() }, null, 2), 'utf8')
    return true
  }
  catch {
    return false
  }
}

async function canListen(port) {
  const server = createServer()
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, HOST, resolve)
    })
    return true
  }
  catch {
    return false
  }
  finally {
    await new Promise((resolve) => {
      try {
        server.close(() => resolve(undefined))
      }
      catch {
        resolve(undefined)
      }
    })
  }
}

/**
 * sidecar 端口：优先 AW_DESKTOP_PORT，其次上次持久化端口；被占用时 +1 扫描（≤20），
 * 全占用才回退随机端口。重启后 origin 不变，渲染层/会话/localStorage 才能延续。
 */
export async function resolveStablePort(home, env = process.env) {
  const override = Number(env.AW_DESKTOP_PORT)
  const preferred = Number.isInteger(override) && override > 0 && override <= 65535
    ? override
    : readPersistedDesktopPort(home)
  if (preferred) {
    const end = Math.min(65535, preferred + 20)
    for (let port = preferred; port <= end; port += 1) {
      if (await canListen(port)) return port
    }
  }
  return allocatePort()
}

export function isAppUrl(raw, origin) {
  try {
    const url = new URL(raw)
    return url.protocol === 'http:' && url.origin === origin && !url.username && !url.password
  }
  catch {
    return false
  }
}

export async function startSidecar({ node, backend, home, log, env = process.env, onStage = () => {} }) {
  const port = await resolveStablePort(home, env)
  const secret = randomBytes(32).toString('hex')
  const sessionPassword = env.NUXT_SESSION_PASSWORD || randomBytes(32).toString('hex')
  const launcher = join(backend, 'scripts', 'start.mjs')
  const baseEnv = { ...env }
  for (const key of ['AW_DATA_DIR', 'AW_PACKAGE_ROOT', 'AW_STOP_TOKEN', 'AW_PARENT_PID', 'NODE_OPTIONS', 'NODE_PATH', 'NODE_USE_ENV_PROXY', 'ELECTRON_RUN_AS_NODE']) delete baseEnv[key]
  const stage = (name) => {
    try {
      onStage(name)
    }
    catch {
      // A splash callback must never break the backend lifecycle.
    }
  }
  const init = spawnSync(node, [join(backend, 'scripts', 'home-bootstrap.mjs'), '--no-session-secret'], {
    cwd: backend, env: { ...baseEnv, AW_HOME: home }, windowsHide: true, timeout: 20_000,
  })
  if (init.error || init.status !== 0) throw new Error('Could not initialize the desktop data directory', { cause: init.error })
  stage('data')

  const childEnv = {
    ...baseEnv,
    AW_HOME: home, AW_MODE: 'home', NODE_ENV: 'production', HOST,
    PORT: String(port), NITRO_HOST: HOST, NITRO_PORT: String(port),
    NITRO_UNIX_SOCKET: '', NITRO_SSL_CERT: '', NITRO_SSL_KEY: '',
    AW_DESKTOP_INSTANCE: secret, NUXT_SESSION_PASSWORD: sessionPassword,
  }
  const child = spawn(node, [launcher, '--port', String(port)], {
    cwd: home, env: childEnv, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true,
  })
  stage('service')
  // Keep the tail so a failed boot reports the real reason (e.g. single-writer lock)
  // in desktop-status.json instead of a generic "exited before ready".
  let outputTail = ''
  const capture = (chunk) => {
    outputTail = (outputTail + String(chunk)).slice(-4000)
  }
  child.stdout.on('data', capture)
  child.stderr.on('data', capture)
  child.stdout.pipe(log, { end: false })
  child.stderr.pipe(log, { end: false })
  let failure
  const closed = new Promise((resolve) => {
    child.once('error', (err) => {
      failure = err
      resolve(-1)
    })
    child.once('close', resolve)
  })
  let binding
  child.on('message', (msg) => {
    if (msg?.type === 'aw.desktop.binding' && Number.isInteger(msg.port) && msg.port > 0 && msg.port <= 65535
      && /^[a-f0-9]{48}$/.test(msg.stopToken)) {
      binding = msg
      // start.mjs 在占用顺延后会回传实际端口；持久化实际值，下次重启直接复用。
      persistDesktopPort(home, msg.port)
    }
  })
  const client = (route, options = {}) => fetch(`http://${HOST}:${binding.port}${route}`, {
    ...options, signal: options.signal ?? AbortSignal.timeout(1500), redirect: 'error',
  })
  /**
   * 探活并校验桌面实例 HMAC 证明。返回细粒度状态给主进程做连接监控与重连决策,
   * 避免只拿到 true/false 无法区分 HTTP 错误、超时与 workshop 启动中。
   */
  async function checkHealth({ timeoutMs = 1500 } = {}) {
    if (!binding) {
      return { ok: false, status: 0, latencyMs: null, workshop: '', version: '', uptimeMs: null, lagMs: null, error: 'not_bound' }
    }
    const challenge = randomBytes(16).toString('hex')
    const startedAt = Date.now()
    try {
      const res = await fetch(`http://${HOST}:${binding.port}/api/health`, {
        headers: { 'x-aw-desktop-challenge': challenge },
        signal: AbortSignal.timeout(timeoutMs),
        redirect: 'error',
      })
      let raw = null
      try {
        raw = await res.json()
      }
      catch { /* 非 JSON 响应按 HTTP 状态归类 */ }
      const data = raw && typeof raw === 'object' && raw.data && typeof raw.data === 'object' ? raw.data : raw
      const expected = createHmac('sha256', secret).update(challenge).digest('hex')
      const proofOk = Boolean(data && data.desktopProof === expected)
      const healthy = res.ok && proofOk && data?.status === 'ok'
      return {
        ok: healthy,
        status: res.status,
        latencyMs: Math.max(0, Date.now() - startedAt),
        workshop: typeof data?.workshop === 'string' ? data.workshop : '',
        version: typeof data?.version === 'string' ? data.version : '',
        uptimeMs: Number.isFinite(data?.uptimeMs) ? data.uptimeMs : null,
        lagMs: Number.isFinite(data?.lagMs) ? data.lagMs : null,
        error: healthy ? '' : (!res.ok ? `HTTP ${res.status}` : !proofOk ? 'proof_mismatch' : data?.status !== 'ok' ? 'unhealthy' : ''),
      }
    }
    catch (err) {
      return {
        ok: false,
        status: 0,
        latencyMs: Math.max(0, Date.now() - startedAt),
        workshop: '',
        version: '',
        uptimeMs: null,
        lagMs: null,
        error: err?.name === 'TimeoutError' || err?.name === 'AbortError' ? 'timeout' : (err?.message || 'network'),
      }
    }
  }
  async function ready() {
    const health = await checkHealth({ timeoutMs: 1500 })
    return Boolean(health.ok && health.workshop === 'ready')
  }
  async function stop({ gracefulOnly = false } = {}) {
    if (failure || child.exitCode !== null || child.signalCode) return
    // Authenticate the actual listener before sending the stop token.
    // 后端已僵死/未就绪时不再空等 11s 优雅窗:直接走属主校验 + 进程树强杀快速重启。
    const healthy = await ready().catch(() => false)
    if (healthy) {
      await client('/api/system/shutdown', {
        method: 'POST',
        headers: { 'x-aw-stop-token': binding.stopToken },
        signal: AbortSignal.timeout(2000),
      }).catch(() => {})
      const result = await Promise.race([closed, wait(8_000, 'timeout', { ref: false })])
      if (result !== 'timeout' || child.exitCode !== null || child.signalCode) return
    }
    if (gracefulOnly) throw new Error('Desktop server did not exit gracefully')
    if (process.platform === 'win32') {
      // PID must still be our live supervisor and its command line must be the packaged launcher.
      const q = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-CimInstance Win32_Process -Filter 'ProcessId=${child.pid}').CommandLine`], { encoding: 'utf8', windowsHide: true, timeout: 4000 })
      if (q.status !== 0 || !String(q.stdout).toLowerCase().includes(launcher.toLowerCase()) || child.exitCode !== null) {
        throw new Error('Could not confirm ownership of the desktop server process')
      }
      const killed = spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 4000 })
      if (killed.status !== 0) throw new Error('Could not stop the desktop server process tree')
    }
    else child.kill('SIGTERM')
    let result = await Promise.race([closed, wait(8_000, 'timeout', { ref: false })])
    if (result === 'timeout') {
      if (process.platform === 'win32') throw new Error('Desktop server did not exit')
      try {
        child.kill('SIGKILL')
      }
      catch { /* 已退出 */ }
      result = await Promise.race([closed, wait(4_000, 'timeout', { ref: false })])
    }
    if (result === 'timeout') throw new Error('Desktop server did not exit')
  }

  try {
    const until = Date.now() + 90_000
    while (Date.now() < until) {
      if (failure || child.exitCode !== null || child.signalCode) {
        const detail = outputTail.trim().split(/\r?\n/).filter(Boolean).slice(-2).join(' | ')
        throw new Error(`Desktop server exited before becoming ready${detail ? `: ${detail}` : ''}`, { cause: failure })
      }
      if (await ready()) return { origin: `http://${HOST}:${binding.port}`, port: binding.port, pid: child.pid, ready, checkHealth, stop, closed }
      await wait(250)
    }
    throw new Error('Desktop server did not become ready')
  }
  catch (err) {
    await stop()
    throw err
  }
}
