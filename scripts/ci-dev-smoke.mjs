#!/usr/bin/env node
/**
 * 开发模式启动冒烟(CI 用):在隔离 home 上真起 `aw dev`(nuxt dev),
 * 断言健康门、首页与业务页 SSR、鉴权 401。
 *
 * 为什么单列:生产构建冒烟(ci-boot-smoke)只验证 `.output`,而 dev 走的是另一条
 * 模块图 —— 2026-12-08 实测,server 插件用相对路径导入 `shared/` 后生产构建与全部单测
 * 都通过,dev 实例却对任何请求返回 500;同一轮首页 SSR 还因 setup 顶层的 setInterval
 * 直接 500。README 的「从源码运行」走的就是 dev,必须单独守住。
 *
 * 只读本地端口与临时目录;不接触现用实例、共享 home 或外部服务。
 * 用法:node scripts/ci-dev-smoke.mjs(依赖已安装;冷启动首次编译约 1–3 分钟)。
 */
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const HOST = '127.0.0.1'
const failures = []
const passes = []

function check(name, ok, detail = '') {
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
  ;(ok ? passes : failures).push(name)
}

async function freePort() {
  const server = createServer()
  await new Promise((res, rej) => {
    server.once('error', rej)
    server.listen(0, HOST, res)
  })
  const { port } = server.address()
  await new Promise(res => server.close(() => res()))
  return port
}

const sleep = ms => new Promise(r => setTimeout(r, ms))

/** 不抛错的 HTTP 探测:连接被拒/超时返回 status=0 与原因,交给判 FAIL */
async function probe(port, path, timeoutMs = 60_000) {
  try {
    const res = await fetch(`http://${HOST}:${port}${path}`, { signal: AbortSignal.timeout(timeoutMs) })
    return { status: res.status, body: await res.text(), error: '' }
  }
  catch (err) {
    return { status: 0, body: '', error: err?.cause?.code ?? err?.message ?? String(err) }
  }
}

/** 日志摘录:保留头部与尾部(崩溃原因在末尾) */
function headTail(text, headChars, tailChars) {
  if (text.length <= headChars + tailChars) return text
  return `${text.slice(0, headChars)}\n  ...(省略 ${text.length - headChars - tailChars} 字符)...\n${text.slice(-tailChars)}`
}

async function waitHealthy(port, timeoutMs) {
  const end = Date.now() + timeoutMs
  let last = ''
  while (Date.now() < end) {
    const r = await probe(port, '/api/health', 5000)
    if (r.status === 200) {
      const health = JSON.parse(r.body)
      if (health?.data?.workshop === 'ready') return health
    }
    else if (r.status > 0) last = `HTTP ${r.status} ${r.body.slice(0, 200)}`
    await sleep(1000)
  }
  return { failed: last || 'timeout' }
}

/** dev 进程是一棵树(cli → nuxt → nitro worker):整树结束,不留监听 */
function stopTree(child) {
  if (child.exitCode !== null || child.signalCode !== null) return
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
  else {
    try {
      process.kill(-child.pid, 'SIGTERM')
    }
    catch {
      child.kill('SIGTERM')
    }
  }
}

const home = mkdtempSync(join(tmpdir(), 'aw-ci-dev-'))
const port = await freePort()
// 冒烟只验证本机数据面:显式清掉可能指向共享后端/现用实例的变量
const env = {
  ...process.env,
  AW_MODE: 'home',
  AW_HOME: home,
  NUXT_SESSION_PASSWORD: randomBytes(32).toString('hex'),
  NO_PROXY: '127.0.0.1,localhost',
  no_proxy: '127.0.0.1,localhost',
  HTTP_PROXY: '',
  HTTPS_PROXY: '',
  BACKUP_DISABLED: '1',
}
for (const key of ['DAQ_TSDB_URL', 'AW_DATA_DIR', 'AW_PORT', 'AW_BASE', 'AW_PARENT_PID', 'AW_BENCH_MODE', 'AW_BENCH_ACK']) delete env[key]

console.log(`\n━━━ D1. aw dev 启动:健康门 + SSR + 鉴权(port=${port},home=${home}) ━━━`)
let child
let output = ''
try {
  child = spawn(process.execPath, [join(repo, 'bin', 'aw.mjs'), 'dev', '--port', String(port), '--host', HOST], {
    cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: process.platform !== 'win32',
  })
  child.stdout.on('data', (d) => {
    output += String(d)
  })
  child.stderr.on('data', (d) => {
    output += String(d)
  })
  const health = await waitHealthy(port, 300_000)
  check('GET /api/health 可达且 workshop=ready', !health.failed, health.failed ? String(health.failed) : `version=${health.data?.version}`)
  if (health.failed) console.log(`  INFO  dev log:\n${headTail(output, 1500, 2500)}`)
  else {
    for (const path of ['/', '/daq']) {
      // dev 的首个页面请求要按需编译整条依赖链(冷缓存或机器繁忙时可能远超一分钟):给足时间,超时再试一次
      let page = await probe(port, path, 180_000)
      if (page.status === 0) page = await probe(port, path, 180_000)
      check(`GET ${path} SSR 200 且返回 HTML`, page.status === 200 && /<html/i.test(page.body), page.status ? `status=${page.status} bytes=${page.body.length}` : `服务未监听: ${page.error}`)
    }
    const guarded = await probe(port, '/api/workshop/aml')
    check('未鉴权 /api/workshop/aml → 401', guarded.status === 401, guarded.status ? `status=${guarded.status}` : `服务未监听: ${guarded.error}`)
  }
}
finally {
  if (child) {
    stopTree(child)
    await Promise.race([new Promise(res => child.once('close', res)), sleep(20_000)])
  }
  // 清理是尽力而为:Windows 上刚退出的子进程可能短暂占用 sqlite 句柄,清理失败不算门禁失败
  try {
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
  catch {
    console.log(`  INFO  临时 home 未立即删除(句柄占用): ${home}`)
  }
}

console.log(`\nRESULT ${failures.length === 0 ? 'PASS' : 'FAIL'} ${passes.length}/${passes.length + failures.length}`)
process.exit(failures.length === 0 ? 0 : 1)
