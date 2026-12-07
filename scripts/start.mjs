// ============================================================
// 生产启动入口（配置驱动 + 双模式）
// 模式判定（shared/config/home.mjs 单一入口）：
//   repo 模式：cwd 在项目检出内 → config.yml/data 都在项目根（开发/部署 checkout 场景）
//   home 模式：全局安装（aw start）→ cwd=AW Home,配置=AW Home/config.yml,
//              运行时覆盖=AW Home/runtime-settings.json,数据=AW Home/data
// 另在启动前预载 .env（cwd 的 .env;NUXT_SESSION_PASSWORD 等密钥只经环境
// 注入,绝不写入 config.yml/仓库;已导出的真实环境变量优先）。
// ============================================================
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { request } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { canonicalHomeEnv, resolveRunMode } from '../shared/config/home.mjs'
import { clearStopIntent, isIntentionalStop } from '../shared/config/stop-intent.mjs'
import { setConfiguredTimeZone, installLocalIso, DEFAULT_TIME_ZONE } from '../shared/local-time.mjs'
import { HEALTH_BUSY_GRACE_MS, HEALTH_DEGRADED_GRACE_MS, HEALTH_FAIL_STREAK_LIMIT, HEALTH_PROBE_TIMEOUT_MS, shouldRestartAfterHealthFailures } from './health-policy.mjs'

// 生产进程时间输出统一本地时区(先于 .env 预载与 worker 启动)
installLocalIso()

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')

// ---- .env 预载（KEY=VALUE 行,# 注释;不覆盖已存在的环境变量;cwd 优先,包根兜底） ----
for (const envPath of [resolve(process.cwd(), '.env'), join(packageRoot, '.env')]) {
  if (!existsSync(envPath)) continue
  for (const line of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/)
    if (!m || line.trim().startsWith('#')) continue
    const key = m[1]
    let val = m[2] ?? ''
    // 行内注释剥离(未加引号时):`KEY=value # 说明` 不应把 " # 说明" 烧进密钥
    if (hashIdx(val) >= 0) val = val.slice(0, hashIdx(val)).trim()
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith('\'') && val.endsWith('\''))) val = val.slice(1, -1)
    if (process.env[key] === undefined) process.env[key] = val
  }
}

// 共享配置引擎：config.yml + runtime-settings + env（模式感知路径）
const { loadEffective } = await import('../shared/config/engine.mjs')

/** 未加引号值中行内注释的起始下标(` #` 起算,避开 URL hash 等无空格场景) */
function hashIdx(val) {
  const i = val.indexOf(' #')
  return i
}

// CLI 传参优先（node scripts/start.mjs --port 8080）
let argPort
{
  const eq = process.argv.find(a => a.startsWith('--port='))
  const idx = process.argv.indexOf('--port')
  argPort = eq ? eq.split('=')[1] : (idx >= 0 ? process.argv[idx + 1] : undefined)
}

// 配置根路径规范化:Windows 8.3 短路径(如 %TEMP%\aw-home)展开为长路径再向下传递 ——
// 含短名分量的配置根被 fs.watch 监听时 libuv 会在首个事件上 abort 服务进程(见 shared/config/home.mjs)
canonicalHomeEnv()

const rm = resolveRunMode({ cwd: process.cwd(), packageRoot, env: process.env })
// 包根锚点(随进程环境传给应用):prompts 播种源 = <包根>/.AgentWorkShop/prompts
process.env.AW_PACKAGE_ROOT = packageRoot
const eff = loadEffective({
  configPath: rm.configPath,
  settingsPath: rm.settingsPath,
  env: { ...process.env, ...(argPort ? { PORT: argPort } : {}) },
  mode: 'prod',
})
setConfiguredTimeZone(String(eff.effective['time.timeZone'] ?? DEFAULT_TIME_ZONE))
installLocalIso()

const host = eff.effective['server.host'] ?? '0.0.0.0'
const prodPort = eff.effective['server.prod.port'] ?? 3000
const portSource = eff.sources['server.prod.port']

// ---- 单实例互斥(hardening ST-1):同配置根双开直接退出码 2,防 SQLite 锁崩溃 ----
// ---- 单实例互斥 + 自动顶替:同配置根已有实例 → 自动停止后重启新实例(防 SQLite 锁崩溃) ----
const { acquireLock, checkPort, terminatePid, enforceLockHeartbeat } = await import('../shared/config/single-instance.mjs')
let requestedPort = argPort ? Number(argPort) : prodPort
// CLI 传参校验:--port -1 之类会被 parseArgs 弄成怪值,这里显式拒绝而非绑定到端口 1
if (!Number.isInteger(requestedPort) || requestedPort < 1 || requestedPort > 65535) {
  console.error(`✖ 无效端口:${argPort ?? requestedPort}(须为 1-65535 的整数)`)
  process.exit(1)
}
const desktop = typeof process.send === 'function' && /^[a-f0-9]{64}$/.test(process.env.AW_DESKTOP_INSTANCE ?? '')
let lock = acquireLock(rm.configRoot, { mode: `prod:${rm.mode}`, port: requestedPort })
if (!lock.ok && desktop) {
  const h = lock.holder
  console.error(`该桌面数据目录已有服务运行(pid=${h?.pid ?? '?'}${h?.port ? `,端口=${h.port}` : ''})，拒绝启动第二个写入者。`)
  console.error('处理:退出托盘中的旧实例;或 taskkill /PID ' + (h?.pid ?? '<pid>') + ' /T /F;如需并行测试请用独立 AW_HOME。')
  process.exit(2)
}
if (!lock.ok) {
  const h = lock.holder
  console.log(`› 发现已运行实例(pid=${h.pid}${h.port ? `,端口=${h.port}` : ''},启动于 ${h.startedAt ?? '未知'})— 自动停止后重启 ...`)
  const stopped = await terminatePid(h.pid).catch(() => false)
  if (!stopped) {
    console.error(`✖ 旧实例(pid=${h.pid})自动停止失败,请手动执行 aw stop 或 taskkill /PID ${h.pid} /T /F`)
    process.exit(2)
  }
  lock = acquireLock(rm.configRoot, { mode: `prod:${rm.mode}`, port: requestedPort })
  if (!lock.ok) {
    console.error(`✖ 旧实例已停止但锁仍被占用(可能并发启动):pid=${lock.holder?.pid ?? '?'}`)
    process.exit(2)
  }
}
// 锁心跳:持锁期间锁被他人接管(多写者=JSON 快照互相毁灭,2026-10-04 实测事故)→ 本进程主动退出
enforceLockHeartbeat(lock, rm.configRoot)

// ---- 端口顺延:配置端口被任意进程占用(含其他配置根的实例)→ 逐个 +1(最多 10 次) ----
let port = requestedPort
let bumped = 0
while (bumped < 10 && await checkPort(host, port)) {
  console.log(`› 端口 ${port} 被占用,顺延至 ${port + 1} ...`)
  port += 1
  bumped += 1
}
if (bumped >= 10) {
  console.error(`✖ ${host} 上 ${requestedPort}-${port} 全部被占用,无法启动`)
  process.exit(1)
}
if (bumped > 0) {
  console.log(`✔ 使用顺延端口 ${port}(配置端口 ${requestedPort} 被占用)`)
  // 顺延结果回写锁文件:aw stop 的展示、aw status/TUI 的端口发现都读锁
  try {
    const cur = JSON.parse(readFileSync(lock.lockPath, 'utf8'))
    if (cur?.pid === process.pid) {
      cur.port = port
      writeFileSync(lock.lockPath, JSON.stringify(cur, null, 2), 'utf-8')
    }
  }
  catch { /* 锁自清/被接管等场景:展示值回退为配置端口,可接受 */ }
}

// 下发探测后的实际端口；不能让旧 PORT 覆盖 CLI 参数或顺延结果。
process.env.HOST = String(host)
process.env.PORT = String(port)
process.env.NITRO_HOST = process.env.HOST
process.env.NITRO_PORT = process.env.PORT

console.log(`[config] 生产服务启动 -> http://${process.env.HOST}:${process.env.PORT}  (模式: ${rm.mode}, port source: ${portSource}${bumped > 0 ? ' + 顺延' : ''})`)

// ---- P0-4 子进程监管(spawn + respawn)----
// 此前 `await import(.output)` 同进程直载:OOM(exit 134)= start.mjs 自身死亡,无人重启。
// 现由本父进程 spawn 服务子进程并监管:崩溃/健康失联/堆水位持续越限自动 respawn
// (退避 2s→60s,滑动 1h 窗口最多 10 次);父进程任何退出路径先杀子进程 ——
// 孤儿子进程占端口会让新实例顺延 +1(双实例假象);子进程侧另有 parent-watch 插件双保险。

const outputEntry = join(packageRoot, '.output', 'server', 'index.mjs')
if (!existsSync(outputEntry)) {
  console.error('✖ 未找到构建产物 .output/server/index.mjs —— 请先执行 aw build')
  process.exit(1)
}

// ---- 优雅停机令牌(Windows 无信号语义:`aw stop` 走 HTTP 触发 nitro close 钩子) ----
// 令牌只落 <configRoot>/.runtime/stop-token(0600) 与子进程 env,不进日志;
// 端点另要求环回地址 + 自定义 header(浏览器 drive-by POST 过不了 preflight)。
const stopToken = randomBytes(24).toString('hex')
const runtimeDir = join(rm.configRoot, '.runtime')
try {
  mkdirSync(runtimeDir, { recursive: true })
  writeFileSync(join(runtimeDir, 'stop-token'), stopToken, { encoding: 'utf8', mode: 0o600 })
}
catch (err) {
  console.warn('› 停机令牌写入失败(aw stop 将回退强制终止):', String(err?.message ?? err))
}
// 清掉上次运行残留的停机意图标记:陈旧标记不得影响本次的"崩溃即重启"判定
clearStopIntent(rm.configRoot)

if (desktop) process.send({ type: 'aw.desktop.binding', port, stopToken })

const childEnv = { ...process.env, AW_PARENT_PID: String(process.pid), AW_STOP_TOKEN: stopToken }
if (!desktop) delete childEnv.AW_DESKTOP_INSTANCE
// 堆限额固化:父进程未带 --max-old-space-size 时给子进程补默认 4096MB(3GB 事故线以上)
if (!/max-old-space-size/.test(String(childEnv.NODE_OPTIONS ?? ''))) {
  const cfg = Number(childEnv.AW_HEAP_LIMIT_MB ?? 4096)
  const heapMb = Number.isFinite(cfg) && cfg >= 1024 ? cfg : 4096
  childEnv.NODE_OPTIONS = `${childEnv.NODE_OPTIONS ? `${childEnv.NODE_OPTIONS} ` : ''}--max-old-space-size=${heapMb}`
}

const HEALTH_URL = `http://127.0.0.1:${process.env.PORT}/api/health`
const RESTART_WINDOW_MS = 3_600_000
const MAX_RESTARTS_PER_WINDOW = 10
const START_GRACE_MS = 45_000
const PROACTIVE_HEAP_RATIO = 0.94

let serviceChild = null
let givingUp = false
let restartTimes = []
let healthFailStreak = 0
let healthDegradedAt = 0
let heapHotStreak = 0

/**
 * 停止服务子进程。**必须杀整棵进程树**:
 *  - Windows 上 child.kill('SIGTERM') 等价 TerminateProcess —— 子进程的信号处理器
 *    (nitro graceful shutdown / close 钩子)根本不执行,且 omp/AML python 等孙进程
 *    不在 Job Object 里,父被杀后成为孤儿,继续占 venv/env.lock;
 *  - taskkill /T 递归终止整棵树,是 Windows 上唯一可靠口径(与 shared/config/single-instance.mjs
 *    的 terminatePid 同源)。
 * POSIX 保留 SIGTERM 优雅语义,由调用方在超时后升级 SIGKILL。
 */
function killChild(mode = 'graceful') {
  const c = serviceChild
  if (!c || c.exitCode !== null || c.signalCode) return
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/PID', String(c.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
    }
    else {
      c.kill(mode === 'force' ? 'SIGKILL' : 'SIGTERM')
    }
  }
  catch { /* 已死 */ }
}

function spawnServiceChild() {
  const gen = restartTimes.length + 1
  const heapMb = String(childEnv.NODE_OPTIONS ?? '').match(/max-old-space-size=(\d+)/)?.[1] ?? 'default'
  console.log(`[start] 拉起服务子进程 #${gen}(heap ${heapMb}MB)`)
  const c = spawn(process.execPath, [outputEntry], { stdio: 'inherit', env: childEnv })
  c.spawnTime = Date.now()
  serviceChild = c
  c.once('error', (err) => {
    console.error('[start] 无法启动服务:', err.message)
    givingUp = true
    process.exit(1)
  })
  c.on('exit', (code, signal) => {
    if (givingUp || serviceChild !== c) return
    // 意图停机握手:退出码 0 + 标记与本次启动令牌一致 → 不重启,监管进程退出。
    // 任何异常退出(非 0/信号)即便存在标记也不会命中,仍按崩溃重启。
    if (isIntentionalStop(rm.configRoot, stopToken, { exitCode: code, signal })) {
      givingUp = true
      console.log('[start] 收到 aw stop 意图停机标记 —— 不重启,监管进程退出')
      clearStopIntent(rm.configRoot)
      try {
        rmSync(join(runtimeDir, 'stop-token'), { force: true })
      }
      catch { /* 残留令牌由下次启动覆盖 */ }
      process.exit(0)
    }
    const now = Date.now()
    restartTimes = restartTimes.filter(t => now - t < RESTART_WINDOW_MS)
    restartTimes.push(now)
    if (restartTimes.length > MAX_RESTARTS_PER_WINDOW) {
      givingUp = true
      console.error(`[start] 子进程 1 小时内第 ${restartTimes.length} 次退出,超出上限 —— 放弃重启,请人工排查(exit=${code} signal=${signal})`)
      process.exit(1)
    }
    const backoff = Math.min(60_000, 2000 * 2 ** Math.min(restartTimes.length - 1, 5))
    console.error(`[start] 服务子进程 #${gen} 退出 code=${code} signal=${signal} —— ${Math.round(backoff / 1000)}s 后自动重启`)
    setTimeout(() => {
      if (!givingUp) spawnServiceChild()
    }, backoff)
  })
}

async function probeHealth() {
  // A busy but alive service can miss a short fetch window while a batch query
  // or dataset build occupies the DB pool. Use a fresh socket per probe (no
  // keep-alive reuse) and a 30s budget so only a real hang reaches the streak.
  return new Promise((resolve) => {
    const req = request(HEALTH_URL, {
      method: 'GET',
      agent: false,
      timeout: HEALTH_PROBE_TIMEOUT_MS,
      headers: { connection: 'close' },
    }, (res) => {
      if (res.statusCode !== 200) {
        res.resume()
        resolve(null)
        return
      }
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => {
        if (body.length < 1_000_000) body += chunk
      })
      res.on('end', () => {
        try {
          const parsed = JSON.parse(body)
          resolve(parsed?.data?.memory ?? parsed?.memory ?? null)
        }
        catch {
          resolve(null)
        }
      })
    })
    req.on('timeout', () => req.destroy(new Error('health probe timeout')))
    req.on('error', () => resolve(null))
    req.end()
  })
}

/**
 * 事件循环被长任务阻塞时，健康探针会失联；此时若还有在跑任务/待审批，
 * 直接 SIGKILL 会丢工具结果、HITL 卡片和回合续作。读同目录 SQLite（只读）
 * 作为独立于 HTTP 的“有活”信号；读不到就按无活处理，绝不阻塞启动器。
 */
function hasBusyWork() {
  const dbPath = resolve(process.cwd(), 'data', 'workshop.sqlite')
  if (!existsSync(dbPath)) return false
  let db
  try {
    db = new DatabaseSync(dbPath, { readOnly: true })
    const recent = Date.now() - 15 * 60_000
    const task = db.prepare(
      `SELECT COUNT(*) AS c FROM tasks WHERE state IN ('SUBMITTED','ASSIGNED','WORKING','WAITING') AND COALESCE(updated_at, created_at, 0) >= ?`,
    ).get(recent)
    const hitl = db.prepare(
      `SELECT COUNT(*) AS c FROM hitl_requests WHERE status = 'pending' AND COALESCE(created_at, 0) >= ?`,
    ).get(recent)
    return Number(task?.c ?? 0) + Number(hitl?.c ?? 0) > 0
  }
  catch {
    return false
  }
  finally {
    try {
      db?.close()
    }
    catch { /* 只读句柄关闭失败不影响探针 */ }
  }
}

const healthTimer = setInterval(async () => {
  const c = serviceChild
  if (!c || c.exitCode !== null || givingUp) return
  if (Date.now() - (c.spawnTime ?? 0) < START_GRACE_MS) return
  const mem = await probeHealth()
  if (!mem) {
    healthFailStreak++
    // degraded 宽限从「进入 degraded」起算(2026-11-30 评审:从首次失败起算时,
    // 30s 一拍的第 3 次失败恰好满 60s,宽限窗形同虚设)。
    const busyWork = hasBusyWork()
    if (healthFailStreak === HEALTH_FAIL_STREAK_LIMIT) {
      healthDegradedAt = Date.now()
      const grace = busyWork ? HEALTH_BUSY_GRACE_MS : HEALTH_DEGRADED_GRACE_MS
      console.error(`[start] 健康探针连续 ${HEALTH_FAIL_STREAK_LIMIT} 次失联 —— 进入 degraded,继续观察 ${Math.round(grace / 1000)}s 后再决定是否重启${busyWork ? '(检测到在跑任务/待审批)' : ''}`)
    }
    if (shouldRestartAfterHealthFailures({ failStreak: healthFailStreak, degradedAt: healthDegradedAt, busyWork })) {
      console.error('[start] degraded 观察窗后仍失联 —— 判定服务僵死,重启子进程')
      healthFailStreak = 0
      healthDegradedAt = 0
      heapHotStreak = 0
      killChild('SIGKILL') // Windows = TerminateProcess;启动对账链自愈(crash-safe)
    }
    return
  }
  healthFailStreak = 0
  healthDegradedAt = 0
  if (typeof mem?.heapRatio === 'number' && mem.heapRatio >= PROACTIVE_HEAP_RATIO) {
    heapHotStreak++
    if (heapHotStreak >= 3) {
      console.error(`[start] 堆水位 ${Math.round(mem.heapRatio * 100)}% 连续 ${heapHotStreak} 拍越限 —— 主动重启(先于 V8 OOM abort)`)
      heapHotStreak = 0
      killChild('SIGTERM')
    }
  }
  else {
    heapHotStreak = 0
  }
}, 30_000)
healthTimer.unref?.()

// 父进程任何退出路径先杀子进程树(含锁心跳自杀 process.exit → 'exit' 事件)
// POSIX:先 SIGTERM 让 nitro 跑完 close 钩子(杀训练树/关库),12s 未退出再强杀;
// Windows:taskkill /T 直接树杀(无信号语义,见 killChild 注释)。
const GRACE_MS = 12_000
for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK']) {
  process.on(sig, () => {
    killChild('graceful')
    const c = serviceChild
    if (!c || c.exitCode !== null || c.signalCode) {
      process.exit(0)
      return
    }
    const t = setTimeout(() => {
      killChild('force')
      setTimeout(() => process.exit(0), 200).unref?.()
    }, GRACE_MS)
    t.unref?.()
    c.once('exit', () => {
      clearTimeout(t)
      process.exit(0)
    })
  })
}
process.on('exit', () => killChild('force'))

spawnServiceChild()
