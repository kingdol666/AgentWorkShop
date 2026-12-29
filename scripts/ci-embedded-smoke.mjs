#!/usr/bin/env node
/**
 * 无 Docker 的生产包冒烟。仅用 Node 内置模块，在隔离 home 内创建模拟线。
 * node scripts/ci-embedded-smoke.mjs [--report result.json]
 * 桌面包另加 --backend <resources/backend> --node <resources/node/node.exe>
 * 验证内置队列、SQLite、磁盘帧和重启恢复，不代表外部 MQTT 或物理设备验收。
 */
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const { values } = parseArgs({ options: {
  backend: { type: 'string' },
  node: { type: 'string' },
  report: { type: 'string' },
} })
const root = resolve(values.backend ?? join(dirname(fileURLToPath(import.meta.url)), '..'))
const node = resolve(values.node ?? process.execPath)
const entry = join(root, '.output/server/index.mjs')
const host = '127.0.0.1'
const home = mkdtempSync(join(tmpdir(), 'aw-embedded-'))
const emptyPath = join(home, 'empty-bin')
const hex = n => randomBytes(n).toString('hex')
const result = { startedAt: new Date().toISOString(), ok: false, boots: [] }
const credentials = { email: 'smoke-' + hex(6) + '@example.test', password: 'Aw!' + hex(18) }
const stopToken = hex(32)
// 白名单避免继承 AW_*/DAQ_*、代理、外部服务地址、数据库口令及工具配置。
const env = {
  ...Object.fromEntries(['SystemRoot', 'WINDIR', 'ComSpec', 'PATHEXT'].filter(k => process.env[k]).map(k => [k, process.env[k]])),
  PATH: emptyPath, HOME: home, USERPROFILE: home, TMP: home, TEMP: home, TMPDIR: home,
  APPDATA: home, LOCALAPPDATA: home, XDG_CONFIG_HOME: home, XDG_CACHE_HOME: home,
  NODE_ENV: 'production', NUXT_SESSION_PASSWORD: hex(32), NITRO_HOST: host, HOST: host,
  AW_MODE: 'home', AW_HOME: home, AW_PACKAGE_ROOT: root, AW_STOP_TOKEN: stopToken,
  BACKUP_DISABLED: '1', NO_PROXY: host + ',localhost',
}
let base
let child
let closed
let token
let stage = 'runtime'

// 只对隔离的 mock 产线提供回环上位机，保持真实 guard 和拒绝路径。
let hostRunning = false
const simulator = createServer((req, res) => {
  if (req.url !== '/api/snapshot') return res.writeHead(404).end()
  // 跨过两个 250ms 采集节拍，检查慢拒绝期间不会提前给批次写样本。
  if (!hostRunning) return setTimeout(() => res.writeHead(503).end(), 670)
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ ts: Date.now(), state: 3, tripCode: 0, link: { state: 'ok' } }))
})

async function listen(server) {
  await new Promise((res, rej) => server.once('error', rej).listen(0, host, res))
  return server.address().port
}

async function freePort() {
  const server = createServer()
  const port = await listen(server)
  await new Promise(res => server.close(res))
  return String(port)
}

async function until(check, timeout, label) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    assert.equal(child.exitCode, null, '服务提前退出')
    const value = await check()
    if (value) return value
    await sleep(400)
  }
  throw new Error(label + ' 超时')
}

async function api(path, body, expected = 200) {
  const headers = {}
  if (token) headers.authorization = 'Bearer ' + token
  if (body) headers['content-type'] = 'application/json'
  const response = await fetch(base + '/api/' + path, {
    method: body ? 'POST' : 'GET', headers, body: JSON.stringify(body),
    redirect: 'error', signal: AbortSignal.timeout(20_000),
  })
  const json = await response.json()
  assert.equal(response.status, expected, path + ' HTTP ' + response.status + ' code=' + json.code)
  return json.data ?? json
}

async function boot() {
  const port = await freePort()
  const instance = hex(32)
  const challenge = hex(16)
  const started = Date.now()
  base = 'http://' + host + ':' + port
  token = undefined
  child = spawn(node, [entry], {
    cwd: root, windowsHide: true, stdio: 'ignore',
    env: { ...env, AW_DESKTOP_INSTANCE: instance, NITRO_PORT: port, PORT: port },
  })
  closed = new Promise(res => child.once('close', res))
  await new Promise((res, rej) => child.once('error', rej).once('spawn', res))
  const health = await until(async () => {
    const r = await fetch(base + '/api/health', {
      headers: { 'x-aw-desktop-challenge': challenge }, signal: AbortSignal.timeout(3000), redirect: 'error',
    }).catch(() => null)
    if (!r?.ok) return
    const { data } = await r.json()
    // 确认响应来自此子进程，再进行注册或其他写操作。
    assert.equal(data.desktopProof, createHmac('sha256', instance).update(challenge).digest('hex'), '实例证明不匹配')
    if (data.status === 'ok' && data.workshop === 'ready') return data
  }, 120_000, '服务就绪')
  const { version, workshop } = health
  result.boots.push({ pid: child.pid, port, version, workshop, ms: Date.now() - started })
  await api('workshop/daq', undefined, 401)
  result.anonymousDaq = 401
}

async function stop(abrupt) {
  if (abrupt) assert.ok(child.kill('SIGKILL'), '强制中断失败')
  else {
    const r = await fetch(base + '/api/system/shutdown', {
      method: 'POST', headers: { 'x-aw-stop-token': stopToken }, redirect: 'error', signal: AbortSignal.timeout(8000),
    })
    assert.equal(r.status, 200, '优雅停机失败')
  }
  const code = await Promise.race([closed, sleep(20_000, 'timeout', { ref: false })])
  assert.notEqual(code, 'timeout', '服务未退出')
  if (!abrupt) assert.equal(code, 0)
  child = null
}

const workshop = (path, body) => api('workshop/' + path, body)

async function backends() {
  const { meta, infra } = await workshop('daq')
  const actual = { mode: infra.mode, degraded: infra.degraded, tsdb: meta.tsdb, queue: meta.queue, store: meta.objectstore }
  assert.deepEqual(actual, { mode: 'embedded', degraded: false, tsdb: 'sqlite-emulated', queue: 'inproc', store: 'disk' })
  return actual
}

async function startLine() {
  const { line } = await workshop('dcw/lines', { name: '隔离验收线', simulated: true, controlMode: 'manual' })
  const lineId = line.id
  assert.equal(line.simulated, true)
  const { product } = await workshop('dcw/products', { name: '测试产品', lineId })
  const signal = { ch: '温度', unit: '℃', min: 100, max: 300, decimals: 1 }
  const { template } = await workshop('dcw/templates', { ...signal, name: '温度设定' })
  const { node } = await workshop('dcw', {
    ...signal, name: '模拟设定', lineId, driver: 'mock', templateRef: template.key, holdIntervalMs: 0,
  })
  assert.equal(node.driver, 'mock')
  const { recipe } = await workshop('dcw/recipes', { name: '模拟配方', productId: product.id, params: [{ nodeId: node.id, value: 200 }] })
  async function add(spec) {
    const { template } = await workshop('daq/templates', spec)
    const { node } = await workshop('daq', {
      name: spec.name, templateRef: template.key, driver: 'mock', lineId, intervalMs: 1000, publishIntervalMs: 0,
    })
    return node.id
  }
  const scalar = await add({ ...signal, name: '模拟温度', base: 200, amp: 3 })
  const camera = await add({ name: '模拟图像', ch: '图像', signalKind: 'image', unit: 'px', min: 0, max: 255, decimals: 0 })
  await workshop('daq/controller', { action: 'start' })
  const path = 'dcw/lines/' + lineId + '/start'
  const rejected = await api('workshop/' + path, { recipeId: recipe.id }, 409)
  assert.equal(rejected.code, 'LINE_START_FAILED')
  hostRunning = true
  await sleep(1200) // 等待上位机不可用缓存和在途队列排空
  const { controller: { produced, samplesStoredSession, nodesOnline, framesStored } } = await workshop('daq')
  const { states } = await workshop('dcw/lines')
  const active = states.some(s => s.lineId === lineId && s.active)
  result.rejectedStart = { code: rejected.code, active, produced, samplesStoredSession, framesStored, nodesOnline }
  assert.deepEqual(result.rejectedStart, {
    code: 'LINE_START_FAILED', active: false, produced: 0, samplesStoredSession: 0, framesStored: 0, nodesOnline: 0,
  }, '开线失败期间不应采集或持久化样本')
  const { run } = await workshop(path, { recipeId: recipe.id })
  assert.equal(run.results.length, 1)
  assert.equal(run.results[0].ok, true)
  return { scalar, camera, runId: run.id, lineId }
}

async function frameHash(camera, at) {
  const r = await fetch(base + '/api/workshop/daq/' + camera + '/frames/content?ts=' + at, {
    headers: { authorization: 'Bearer ' + token }, redirect: 'error', signal: AbortSignal.timeout(10_000),
  })
  assert.equal(r.status, 200)
  assert.match(r.headers.get('content-type'), /^image\//)
  const bytes = Buffer.from(await r.arrayBuffer())
  assert.ok(bytes.length)
  return createHash('sha256').update(bytes).digest('hex')
}

async function test() {
  mkdirSync(emptyPath)
  assert.ok(existsSync(entry), '缺少 .output/server/index.mjs，请先构建')
  const version = spawnSync(node, ['--version'], { env, cwd: root, encoding: 'utf8', windowsHide: true })
  assert.equal(version.status, 0, '指定的 Node 不可用')
  result.runtime = version.stdout.trim()
  const docker = spawnSync('docker', ['--version'], { env, cwd: root, timeout: 3000, windowsHide: true })
  assert.equal(docker.error?.code, 'ENOENT', '子进程仍可找到 Docker')
  result.docker = docker.error.code

  env.AW_HOST_BASE_URL = 'http://' + host + ':' + await listen(simulator)
  stage = 'boot'
  await boot()
  assert.equal((await api('users/setup-status')).needsSetup, true)
  stage = 'register'
  token = (await api('users/register', { name: '验收员', ...credentials })).token
  assert.ok(token)
  result.registeredRole = (await workshop('users/me')).role
  assert.equal(result.registeredRole, 'admin')
  result.backends = await backends()
  const { plugins } = await workshop('plugins')
  assert.ok(plugins.length > 0)
  result.plugins = plugins.length

  stage = 'line'
  const { scalar, camera, runId, lineId } = await startLine()
  stage = 'sample'
  const samples = 'daq/' + scalar + '/samples?bucketMs=1000&limit=100'
  const points = await until(async () => {
    const { points } = await workshop(samples)
    return points.length >= 3 && points
  }, 30_000, 'SQLite 采样')
  result.queue = []
  await until(async () => {
    const { controller: { produced, consumed, dropped, tsdbDropped, nodesOnline } } = await workshop('daq')
    result.queue.push({ produced, consumed, dropped, tsdbDropped, nodesOnline })
    assert.equal(dropped, 0, '队列误报在途帧或发生真实丢弃')
    assert.equal(tsdbDropped, 0, '持久化失败')
    return produced > 0 && consumed === produced && nodesOnline === 2
  }, 10_000, '队列排空')
  const dbPath = join(home, 'data/daq-timeseries.sqlite')
  assert.ok(existsSync(dbPath))
  stage = 'image'
  const frame = await until(async () => {
    const { frames } = await workshop('daq/' + camera + '/frames?kind=image&limit=1')
    return frames[0]
  }, 30_000, '图像帧')
  assert.equal(frame.runId, runId)
  assert.equal(frame.lineId, lineId)
  // 列表会合并内存缓冲。首次 GET 成功后立即从独立只读连接确认提交，不等下一轮刷盘。
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const lookup = db.prepare(`
      SELECT 1 FROM daq_frames
      WHERE node_id = ? AND ts_ms = ? AND line_id = ? AND run_id = ? AND kind = 'image'
    `)
    result.frameSha256 = await frameHash(camera, frame.at)
    const committed = !!lookup.get(camera, frame.at, lineId, runId)
    result.imageCommit = { nodeId: camera, at: frame.at, lineId, runId, committed }
    assert.ok(committed, '图像首次 GET 成功后 SQLite 尚未提交对应帧')
  }
  finally {
    db.close()
  }

  stage = 'crash'
  await stop(true)
  result.forcedExit = true
  stage = 'restart'
  await boot()
  token = (await api('users/login', credentials)).token
  assert.ok(token)
  await backends()
  const stored = (await workshop(samples)).points
  // 最后一个聚合桶可能在请求发出后继续写入，只比对已结束的窗口。
  assert.deepEqual(stored.slice(0, points.length - 1), points.slice(0, -1))
  result.recoveredBuckets = points.length - 1
  assert.equal(await frameHash(camera, frame.at), result.frameSha256)
  const { states } = await workshop('dcw/lines')
  assert.ok(states.some(s => s.lineId === lineId && s.runId === runId && s.active), '原批次未恢复')
  const lastAt = Date.now()
  await until(async () => (await workshop(samples)).points.some(p => p.at > lastAt), 30_000, '重启后新采样')
  stage = 'shutdown'
  result.recovery = { imageHashMatched: true, runRestored: true, newSamples: true }
  await stop(false)
  result.gracefulExit = true
  result.ok = true
}

try {
  await test()
}
catch (err) {
  result.failure = { stage, message: err.message }
  process.exitCode = 1
}
finally {
  if (child) {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await closed
  }
  simulator.close()
  rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  const report = JSON.stringify(result, null, 2)
  if (values.report) writeFileSync(values.report, report + '\n')
  console.log(report)
}
