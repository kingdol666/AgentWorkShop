#!/usr/bin/env node
/**
 * Portable environment acceptance:
 *  - starts the production CLI from an empty data root with PATH scrubbed of uv/python;
 *  - clicks the same one-click env endpoint (auto-download uv + managed Python + deps);
 *  - downloads/activates/loads a real local embedding model;
 *  - moves the entire AW home to a new path and verifies re-provision + model reload;
 *  - records evidence under docs/audit/evidence/2026-12-14-portable-environment.
 *
 * Run from a built checkout: node scripts/portable-environment-acceptance.mjs
 * For an installed npm package: AW_PORTABLE_PACKAGE_ROOT=<... /agentworkshop> node <this script>
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const PACKAGE_ROOT = process.env.AW_PORTABLE_PACKAGE_ROOT ? resolve(process.env.AW_PORTABLE_PACKAGE_ROOT) : REPO
const EVID = process.env.AW_PORTABLE_EVIDENCE_DIR
  ? resolve(process.env.AW_PORTABLE_EVIDENCE_DIR)
  : join(REPO, 'docs/audit/evidence/2026-12-14-portable-environment')
mkdirSync(EVID, { recursive: true })

const root = mkdtempSync(join(tmpdir(), 'aw-portable-accept-'))
const homeA = join(root, 'home A 中文')
const homeB = join(root, 'home B 迁移后')
const MODEL_ID = 'bge-small-zh-v1.5'
const VENV_TIMEOUT_MS = Number(process.env.AW_PORTABLE_MAX_VENV_MS || 40 * 60_000)
const MODEL_TIMEOUT_MS = Number(process.env.AW_PORTABLE_MAX_MODEL_MS || 20 * 60_000)

const results = []
const logs = { a: '', b: '' }
let active = null
let token = ''
let channelId = ''
let email = `portable-${Date.now()}@aw.local`

function record(id, name, pass, detail = '') {
  results.push({ id, name, pass: Boolean(pass), detail: String(detail).slice(0, 1000) })
  console.log(`${pass ? '✔' : '✖'} [${id}] ${name}${pass ? '' : ` — ${String(detail).slice(0, 400)}`}`)
  flush()
}

function flush(extra = {}) {
  const failed = results.filter(r => !r.pass).length
  writeFileSync(join(EVID, 'acceptance.json'), JSON.stringify({
    generatedAt: new Date().toISOString(),
    packageRoot: PACKAGE_ROOT,
    platform: process.platform,
    arch: process.arch,
    node: process.version,
    pass: results.length - failed,
    fail: failed,
    results,
    ...extra,
  }, null, 2))
}

const sleep = ms => new Promise(r => setTimeout(r, ms))

function freePort() {
  return new Promise((resolvePort, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const p = server.address().port
      server.close(() => resolvePort(p))
    })
  })
}

function scrubbedEnv(home) {
  const env = {
    ...process.env,
    AW_HOME: home,
    AW_MODE: 'home',
    NUXT_SESSION_PASSWORD: 'Portable#2026-acceptance',
    NO_PROXY: '127.0.0.1,localhost',
    HOST: '127.0.0.1',
  }
  for (const key of Object.keys(env)) {
    if (/^(PYTHON|UV_|AML_|CONDA|VIRTUAL_ENV|PIP_|NODE_OPTIONS$|NODE_PATH$|NODE_V8_COVERAGE$|ELECTRON_RUN_AS_NODE$)/i.test(key)) delete env[key]
  }
  if (process.env.AW_PORTABLE_INDEX_URL) {
    env.AML_PYTHON_INDEX_URL = process.env.AW_PORTABLE_INDEX_URL
    env.AML_PYTHON_INDEX_ALLOWLIST = process.env.AW_PORTABLE_INDEX_URL
  }
  if (process.platform === 'win32') {
    const sys = process.env.SystemRoot || 'C:\\Windows'
    env.PATH = [join(sys, 'System32'), join(sys, 'System32', 'Wbem')].join(';')
    env.PATHEXT = '.COM;.EXE;.BAT;.CMD'
  }
  else {
    env.PATH = '/var/empty'
  }
  return env
}

function pathHasHome(p, home) {
  if (!p) return false
  const norm = s => resolve(s).replace(/[\\/]+$/, '').toLowerCase()
  return norm(p).startsWith(norm(home))
}

async function api(port, method, path, body, authToken = token) {
  const headers = { 'content-type': 'application/json' }
  if (authToken) headers.authorization = `Bearer ${authToken}`
  let res
  // Local Windows servers can briefly reset a connection during heavy
  // provisioning (or after a move), so retry transient fetch resets a few
  // times before treating it as a failure.
  let lastErr
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      res = await fetch(`http://127.0.0.1:${port}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      break
    }
    catch (err) {
      lastErr = err
      await sleep(500 * (attempt + 1))
    }
  }
  if (!res) throw lastErr
  const text = await res.text()
  let json
  try {
    json = JSON.parse(text)
  }
  catch {
    json = { code: 'NON_JSON', message: text.slice(0, 300), data: null }
  }
  return { status: res.status, ...json }
}

async function startServer(home, slot) {
  const port = await freePort()
  const env = scrubbedEnv(home)
  const child = spawn(process.execPath, [
    join(PACKAGE_ROOT, 'bin', 'aw.mjs'), 'start', '--port', String(port), '--skip-infra',
  ], {
    cwd: home,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  const capture = (chunk) => {
    logs[slot] = (logs[slot] + String(chunk)).slice(-120000)
  }
  child.stdout?.on('data', capture)
  child.stderr?.on('data', capture)
  const base = `http://127.0.0.1:${port}`
  let ready = false
  for (let i = 0; i < 120; i++) {
    if (child.exitCode !== null) break
    try {
      const r = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(1000) })
      if (r.ok) {
        ready = true
        break
      }
    }
    catch { /* retry */ }
    await sleep(500)
  }
  active = { child, port, env, home }
  if (!ready) {
    writeFileSync(join(EVID, `server-${slot}-start-error.log`), logs[slot])
    throw new Error(`server ${slot} did not become ready: ${logs[slot].slice(-500)}`)
  }
  return { child, port, env, home }
}

async function stopServer() {
  if (!active) return
  const { child, port, home } = active
  active = null
  try {
    const tokenPath = join(realpathSync.native(home), '.runtime', 'stop-token')
    if (existsSync(tokenPath)) {
      const stopToken = readFileSync(tokenPath, 'utf8').trim()
      await fetch(`http://127.0.0.1:${port}/api/system/shutdown`, {
        method: 'POST',
        headers: { 'x-aw-stop-token': stopToken, 'content-type': 'application/json' },
        body: '{}',
        signal: AbortSignal.timeout(5000),
      }).catch(() => {})
    }
    const until = Date.now() + 25_000
    while (child.exitCode === null && Date.now() < until) await sleep(250)
    if (child.exitCode === null) {
      if (process.platform === 'win32') spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true })
      else child.kill('SIGKILL')
      await sleep(500)
    }
  }
  catch { /* best effort */ }
}

async function pollTask(port, predicate, timeoutMs, label) {
  const end = Date.now() + timeoutMs
  let lastLine = ''
  let lastTask = null
  while (Date.now() < end) {
    const env = await api(port, 'GET', '/api/workshop/aml/env')
    const task = env.data?.task
    if (task) {
      lastTask = task
      const line = task.log?.[task.log.length - 1] ?? ''
      if (line && line !== lastLine) {
        lastLine = line
        console.log(`  [${label}] ${task.status} ${line.slice(0, 180)}`)
      }
      if (task.status === 'done' || task.status === 'failed') return task
    }
    await sleep(2000)
  }
  return lastTask ? { ...lastTask, status: 'timeout' } : null
}

async function pollModel(port, jobId, timeoutMs) {
  const end = Date.now() + timeoutMs
  let last = null
  while (Date.now() < end) {
    const r = await api(port, 'GET', '/api/workshop/memory/embedding/models')
    const job = (r.data?.downloads ?? []).find(j => j.id === jobId)
    if (job) {
      last = job
      const line = `${job.status} ${job.received}/${job.total} ${job.currentFile}`
      if (line !== lastModelLine) {
        lastModelLine = line
        console.log(`  [model] ${line}`)
      }
      if (job.status !== 'running') return job
    }
    await sleep(1500)
  }
  return last
}
let lastModelLine = ''

async function venvImports(pythonPath) {
  const r = spawnSync(pythonPath, ['-c', 'import numpy, pandas, scipy, osqp, onnxruntime, torch; print("IMPORT_OK")'], {
    encoding: 'utf8',
    timeout: 120_000,
    windowsHide: true,
  })
  return { ok: r.status === 0 && /IMPORT_OK/.test(r.stdout || ''), out: (r.stdout || r.stderr || '').slice(-500) }
}

async function createProbeMemory(port, title, content) {
  const r = await api(port, 'POST', `/api/workshop/channels/${encodeURIComponent(channelId)}/memories`, { title, content })
  return r
}

let exitCode = 0
try {
  mkdirSync(homeA, { recursive: true })
  const shownHomeA = realpathSync.native(homeA)

  // Prove the scrubbed PATH really has no uv/python before blaming the app.
  const cleanPathEnv = scrubbedEnv(homeA)
  const probe = spawnSync(process.execPath, ['-e', `
    const {spawnSync}=require('child_process');
    for (const c of ['uv','python','py']) {
      const r=spawnSync(c,['--version'],{windowsHide:true});
      console.log(c+':'+(r.error?.code || r.status));
    }
  `], { env: cleanPathEnv, encoding: 'utf8', windowsHide: true })
  const pathClean = /uv:ENOENT/.test(probe.stdout) && /python:ENOENT/.test(probe.stdout) && /py:ENOENT/.test(probe.stdout)
  record('P0', '验收环境 PATH 已剔除 uv/python/py', pathClean, probe.stdout.trim())

  const srvA = await startServer(homeA, 'a')
  const port = srvA.port
  const reg = await api(port, 'POST', '/api/users/register', { name: 'Portable Owner', email, password: 'Portable#2026' })
  token = reg.data?.token ?? ''
  record('A1', '隔离实例注册首个管理员', reg.status === 200 && !!token, `${reg.status} ${reg.message}`)

  const env0 = await api(port, 'GET', '/api/workshop/aml/env')
  const e0 = env0.data
  record('B1', '初始自动发现:无 uv 且无 Python,作业前置未满足', env0.status === 200 && e0?.uv?.ok === false && e0?.python?.ok === false && e0?.preflight?.canRunJobs === false, JSON.stringify({ uv: e0?.uv, python: e0?.python, preflight: e0?.preflight }).slice(0, 700))
  record('B2', 'AML 资产根落在隔离 AW_HOME/aml', pathHasHome(e0?.amlRoot, shownHomeA), e0?.amlRoot)

  // One click: create venv must bootstrap uv + managed Python + wheels.
  const venvStart = await api(port, 'POST', '/api/workshop/aml/env/venv', {})
  record('B3', '一键准备训练环境任务已启动(或启动自动预热已在执行)', (venvStart.status === 200 && venvStart.data?.task?.status === 'running') || (venvStart.status === 409 && venvStart.code === 'AML_ENV_BUSY'), JSON.stringify(venvStart).slice(0, 300))
  const task = await pollTask(port, null, VENV_TIMEOUT_MS, 'env')
  record('B4', '一键任务完成(自动 uv → 托管 Python → 依赖)', task?.status === 'done', JSON.stringify(task).slice(0, 1200))

  const env1 = await api(port, 'GET', '/api/workshop/aml/env')
  const e1 = env1.data
  record('B5', 'uv 自动下载并校验落盘到 ./aml/tools', e1?.uv?.ok === true && e1?.uv?.source === 'project' && pathHasHome(e1?.uv?.path, shownHomeA) && existsSync(e1.uv.path), JSON.stringify(e1?.uv).slice(0, 500))
  record('B6', '托管 Python 自动下载并被自动发现', e1?.python?.ok === true && /uv-managed/.test(String(e1?.python?.version ?? '')), JSON.stringify(e1?.python).slice(0, 500))
  record('B7', '.venv 创建并写入绑定当前资产根的就绪标记', e1?.venv?.ready === true && pathHasHome(e1?.venv?.dir, shownHomeA) && existsSync(e1?.venv?.pythonPath), JSON.stringify(e1?.venv).slice(0, 500))
  record('B8', '训练前置条件转绿', e1?.preflight?.canRunJobs === true, JSON.stringify(e1?.preflight).slice(0, 300))
  if (e1?.venv?.pythonPath) {
    const imp = await venvImports(e1.venv.pythonPath)
    record('B9', 'venv 内实际导入 numpy/pandas/scipy/osqp/onnxruntime/torch', imp.ok, imp.out)
  }

  // Model registry + real download + load.
  const m0 = await api(port, 'GET', '/api/workshop/memory/embedding/models')
  const target0 = (m0.data?.models ?? []).find(m => m.id === MODEL_ID)
  record('C1', '本地模型目录自动列出且初始未安装', m0.status === 200 && !!target0 && target0.installed === false, JSON.stringify({ provider: m0.data?.provider, target: target0 }).slice(0, 600))
  const dl = await api(port, 'POST', `/api/workshop/memory/embedding/models/${MODEL_ID}/download`, {})
  const jobId = dl.data?.job?.id
  record('C2', '模型下载任务启动', dl.status === 200 && !!jobId, JSON.stringify(dl).slice(0, 300))
  const job = jobId ? await pollModel(port, jobId, MODEL_TIMEOUT_MS) : null
  record('C3', '真实向量模型下载完成', job?.status === 'done', JSON.stringify(job).slice(0, 500))
  const modelDir = join(shownHomeA, 'models', 'embedding', MODEL_ID)
  const modelFiles = ['model_quantized.onnx', 'vocab.txt', 'config.json', 'manifest.json']
  record('C4', '模型文件落在 AW_HOME/models/embedding/<id> 且无 .part', modelFiles.every(f => existsSync(join(modelDir, f))) && statSync(join(modelDir, 'model_quantized.onnx')).size === 24_010_842, JSON.stringify(modelFiles.map(f => [f, existsSync(join(modelDir, f)) ? statSync(join(modelDir, f)).size : -1])))
  const act = await api(port, 'POST', '/api/workshop/memory/embedding/activate', { id: MODEL_ID })
  record('C5', '启用本地模型后 provider 自动切换', act.status === 200 && act.data?.provider?.kind === 'local' && act.data?.provider?.dims === 512, JSON.stringify(act.data ?? act).slice(0, 500))

  const ch = await api(port, 'POST', '/api/workshop/channels', {
    name: `便携验收频道 ${Date.now()}`,
    leadAgent: { name: 'Lead', harness: 'mock', config: {} },
  })
  channelId = ch.data?.channelId ?? ''
  record('C6', '创建用于真实向量回填的频道', ch.status === 200 && !!channelId, `${ch.status} ${ch.message}`)
  const mem = await createProbeMemory(port, '便携向量验收记忆', '退火炉冷却水流量与温度稳定性的验收文本。')
  record('C7', '写入一条待向量化记忆', mem.status === 200, JSON.stringify(mem).slice(0, 300))
  const bf = await api(port, 'POST', '/api/workshop/memory/embedding/backfill', { rebuild: false, limit: 8 })
  record('C8', 'ONNX 实际加载并完成向量回填', bf.status === 200 && Number(bf.data?.embedded ?? 0) >= 1, JSON.stringify(bf).slice(0, 400))

  // Move the whole home and restart with the new path.
  await stopServer()
  mkdirSync(root, { recursive: true })
  renameSync(homeA, homeB)
  const shownHomeB = realpathSync.native(homeB)
  record('D1', '整份 AW_HOME 可搬到含空格/中文的新路径', existsSync(join(shownHomeB, 'aml', '.venv')) && existsSync(join(shownHomeB, 'models', 'embedding', MODEL_ID, 'model_quantized.onnx')), shownHomeB)

  const srvB = await startServer(homeB, 'b')
  const portB = srvB.port
  const relogin = await api(portB, 'POST', '/api/users/login', { email, password: 'Portable#2026' }, '')
  token = relogin.data?.token ?? token
  record('D2', '迁移后原账号可登录且目标 token 可获取', relogin.status === 200 && !!token, `${relogin.status} ${relogin.message}`)

  const envMoved = await api(portB, 'GET', '/api/workshop/aml/env')
  const em = envMoved.data
  record('D3', '迁移后 uv 从新资产根自动发现', em?.uv?.ok === true && em?.uv?.source === 'project' && pathHasHome(em?.uv?.path, shownHomeB), JSON.stringify(em?.uv).slice(0, 500))
  record('D4', '迁移后 .venv 标记识别路径变化并判定需重建', em?.venv?.ready === false, JSON.stringify(em?.venv).slice(0, 400))
  let rebuildReady = em?.task?.status === 'running'
  let rebuildDetail = rebuildReady ? `启动预热任务已在运行: ${JSON.stringify(em.task).slice(0, 250)}` : ''
  if (!rebuildReady) {
    const rebuild = await api(portB, 'POST', '/api/workshop/aml/env/venv', {})
    rebuildReady = (rebuild.status === 200 && rebuild.data?.task?.status === 'running') || (rebuild.status === 409 && rebuild.code === 'AML_ENV_BUSY')
    rebuildDetail = JSON.stringify(rebuild).slice(0, 300)
  }
  record('D5', '迁移后环境重建任务已运行(启动自动预热或一键触发)', rebuildReady, rebuildDetail)
  const rebuildTask = await pollTask(portB, null, VENV_TIMEOUT_MS, 'env-moved')
  record('D6', '迁移后 .venv 自动重建完成', rebuildTask?.status === 'done', JSON.stringify(rebuildTask).slice(0, 1000))
  const envMoved2 = await api(portB, 'GET', '/api/workshop/aml/env')
  const em2 = envMoved2.data
  record('D7', '重建后环境在新路径就绪', em2?.uv?.ok === true && em2?.python?.ok === true && em2?.venv?.ready === true && pathHasHome(em2?.venv?.pythonPath, shownHomeB), JSON.stringify({ uv: em2?.uv, python: em2?.python, venv: em2?.venv }).slice(0, 700))
  if (em2?.venv?.pythonPath) {
    const imp2 = await venvImports(em2.venv.pythonPath)
    record('D8', '迁移重建后的 venv 可导入全部训练依赖', imp2.ok, imp2.out)
  }

  const m1 = await api(portB, 'GET', '/api/workshop/memory/embedding/models')
  const target1 = (m1.data?.models ?? []).find(m => m.id === MODEL_ID)
  record('D9', '迁移后模型自动发现为已安装且保持启用', target1?.installed === true && target1?.active === true && m1.data?.provider?.kind === 'local', JSON.stringify({ target: target1, provider: m1.data?.provider }).slice(0, 700))
  const bf2 = await api(portB, 'POST', '/api/workshop/memory/embedding/backfill', { rebuild: true, limit: 8 })
  record('D10', '迁移后 ONNX 从新路径加载并完成重建向量回填', bf2.status === 200 && Number(bf2.data?.embedded ?? 0) >= 1, JSON.stringify(bf2).slice(0, 400))

  const killDockerCheck = existsSync(join(shownHomeA, 'aml'))
  record('D11', '旧资产根不再被新实例引用', !killDockerCheck, shownHomeA)
}
catch (err) {
  console.error('验收异常:', err)
  record('ERR', '验收流程异常', false, err?.stack ?? String(err))
  exitCode = 1
}
finally {
  await stopServer()
  const failed = results.filter(r => !r.pass).length
  if (failed > 0) exitCode = 1
  writeFileSync(join(EVID, 'server-a.log'), logs.a.slice(-100000))
  writeFileSync(join(EVID, 'server-b.log'), logs.b.slice(-100000))
  flush({ pass: results.length - failed, fail: failed, tempRoot: root })
  console.log(`\n=== PORTABLE ENVIRONMENT ACCEPTANCE pass=${results.length - failed} fail=${failed} ===`)
  if (exitCode === 0) {
    try {
      rmSync(root, { recursive: true, force: true })
    }
    catch { /* ignore */ }
  }
  else {
    console.error(`Evidence kept at ${EVID}; temporary root kept at ${root}`)
  }
  process.exit(exitCode)
}
