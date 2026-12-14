#!/usr/bin/env node
/**
 * Acceptance for a package installed with `npm install -g` from the release tarball.
 * Runs from an arbitrary cwd with PATH stripped of pnpm/uv/python/py, boots the
 * home-mode server, checks doctor, discovery and (when provided) seeded artifacts
 * proving the installed package loads env/models from AW_HOME rather than checkout paths.
 */
import { spawn, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const PACKAGE_ROOT = resolve(process.env.AW_NPM_PACKAGE_ROOT || process.argv[2] || '')
const SEED_UV = process.env.AW_NPM_SEED_UV ? resolve(process.env.AW_NPM_SEED_UV) : ''
const SEED_MODEL_DIR = process.env.AW_NPM_SEED_MODEL_DIR ? resolve(process.env.AW_NPM_SEED_MODEL_DIR) : ''
const EVID = findEvidenceDir()

function findEvidenceDir() {
  if (process.env.AW_NPM_EVIDENCE_DIR) return resolve(process.env.AW_NPM_EVIDENCE_DIR)
  const inRepo = join(REPO, 'docs/audit/evidence/2026-12-14-portable-environment')
  try {
    mkdirSync(inRepo, { recursive: true })
    return inRepo
  }
  catch {
    return mkdtempSync(join(tmpdir(), 'aw-npm-accept-evidence-'))
  }
}

const results = []
const record = (id, name, pass, detail = '') => {
  results.push({ id, name, pass: Boolean(pass), detail: String(detail).slice(0, 800) })
  console.log(`${pass ? '✔' : '✖'} [${id}] ${name}${pass ? '' : ` — ${String(detail).slice(0, 300)}`}`)
}
const sleep = ms => new Promise(r => setTimeout(r, ms))
function freePort() {
  return new Promise((resolvePort, reject) => {
    const s = createServer()
    s.once('error', reject)
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port
      s.close(() => resolvePort(p))
    })
  })
}
function scrubbedEnv(home) {
  const env = { ...process.env, AW_HOME: home, AW_MODE: 'home', NUXT_SESSION_PASSWORD: 'Portable#2026-acceptance', NO_PROXY: '127.0.0.1,localhost', HOST: '127.0.0.1' }
  for (const key of Object.keys(env)) {
    if (/^(PYTHON|UV_|AML_|CONDA|VIRTUAL_ENV|PIP_|NODE_OPTIONS$|NODE_PATH$|NODE_V8_COVERAGE$|ELECTRON_RUN_AS_NODE$)/i.test(key)) delete env[key]
  }
  if (process.platform === 'win32') {
    const sys = process.env.SystemRoot || 'C:\\Windows'
    env.PATH = [join(sys, 'System32'), join(sys, 'System32', 'Wbem')].join(';')
    env.PATHEXT = '.COM;.EXE;.BAT;.CMD'
  }
  else env.PATH = '/var/empty'
  return env
}
const norm = p => resolve(p).replace(/[\\/]+$/, '').toLowerCase()
const underHome = (p, home) => Boolean(p) && norm(p).startsWith(norm(home))

const root = mkdtempSync(join(tmpdir(), 'aw-npm-accept-'))
const home = join(root, 'npm home 中文')
const cwd = join(root, 'arbitrary cwd')
mkdirSync(cwd, { recursive: true })
let active = null
let log = ''
let token = ''

async function api(port, method, path, body, auth = token) {
  const headers = { 'content-type': 'application/json' }
  if (auth) headers.authorization = `Bearer ${auth}`
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  let json
  try {
    json = JSON.parse(text)
  }
  catch {
    json = { code: 'NON_JSON', message: text.slice(0, 200), data: null }
  }
  return { status: res.status, ...json }
}

async function startServer() {
  const port = await freePort()
  const env = scrubbedEnv(home)
  const child = spawn(process.execPath, [
    join(PACKAGE_ROOT, 'bin', 'aw.mjs'), 'start', '--port', String(port), '--skip-infra',
  ], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  const cap = (chunk) => {
    log = (log + String(chunk)).slice(-100000)
  }
  child.stdout?.on('data', cap)
  child.stderr?.on('data', cap)
  for (let i = 0; i < 120; i++) {
    if (child.exitCode !== null) break
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1000) })
      if (r.ok) {
        active = { child, port, env, home }
        return port
      }
    }
    catch { /* retry */ }
    await sleep(500)
  }
  throw new Error(`npm-installed server did not become ready: ${log.slice(-500)}`)
}

async function stopServer() {
  if (!active) return
  const { child, port, home: h } = active
  active = null
  try {
    const tp = join(realpathSync.native(h), '.runtime', 'stop-token')
    if (existsSync(tp)) {
      const stopToken = readFileSync(tp, 'utf8').trim()
      await fetch(`http://127.0.0.1:${port}/api/system/shutdown`, {
        method: 'POST', headers: { 'x-aw-stop-token': stopToken, 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(5000),
      }).catch(() => {})
    }
    const until = Date.now() + 20_000
    while (child.exitCode === null && Date.now() < until) await sleep(250)
    if (child.exitCode === null) {
      if (process.platform === 'win32') spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true })
      else child.kill('SIGKILL')
      await sleep(500)
    }
  }
  catch { /* best effort */ }
}

let exitCode = 0
try {
  const packageAssets = ['bin/aw.mjs', '.output/server/index.mjs', '.output/.AgentWorkShop/aml-python/requirements.txt', 'node_modules/onnxruntime-node/bin']
  record('N0', 'npm 全局包根有效且含 bin/.output/AML 资产', existsSync(PACKAGE_ROOT) && packageAssets.every(p => existsSync(join(PACKAGE_ROOT, p))), PACKAGE_ROOT)
  const port = await startServer()
  const shownHome = realpathSync.native(home)
  record('N1', '任意 cwd 下 aw start 以 home 模式首启并种子化 AW_HOME', existsSync(join(shownHome, 'config.yml')) && existsSync(join(shownHome, '.env')) && existsSync(join(shownHome, 'data')), shownHome)

  const doctor = spawnSync(process.execPath, [join(PACKAGE_ROOT, 'bin', 'aw.mjs'), 'doctor', '--json'], {
    cwd, env: scrubbedEnv(home), encoding: 'utf8', windowsHide: true, timeout: 60_000,
  })
  let doctorJson = null
  try {
    doctorJson = JSON.parse(doctor.stdout || '{}')
  }
  catch { /* */ }
  record('N2', '无 pnpm/无 Docker/无 uv/Python 的干净 PATH 下 aw doctor 全通过', doctor.status === 0 && doctorJson?.ok === true, `exit=${doctor.status} ${(doctor.stdout || doctor.stderr || '').slice(0, 500)}`)

  const reg = await api(port, 'POST', '/api/users/register', { name: 'NPM Owner', email: `npm-${Date.now()}@aw.local`, password: 'Portable#2026' })
  token = reg.data?.token ?? ''
  record('N3', 'npm 实例可注册并登录', reg.status === 200 && !!token, `${reg.status} ${reg.message}`)

  const env0 = await api(port, 'GET', '/api/workshop/aml/env')
  record('N4', '干净环境自动发现 uv/Python 缺失且不伪造就绪', env0.status === 200 && env0.data?.uv?.ok === false && env0.data?.python?.ok === false && env0.data?.preflight?.canRunJobs === false, JSON.stringify({ uv: env0.data?.uv, python: env0.data?.python }).slice(0, 500))
  const models0 = await api(port, 'GET', '/api/workshop/memory/embedding/models')
  record('N5', 'npm 实例自动发现本地模型注册表', models0.status === 200 && (models0.data?.models ?? []).length >= 2, JSON.stringify(models0.data?.models?.map(m => m.id)).slice(0, 300))

  await stopServer()

  if (SEED_UV && existsSync(SEED_UV)) {
    const uvDir = join(shownHome, 'aml', 'tools', 'uv-0.11.29-x86_64-pc-windows-msvc')
    mkdirSync(uvDir, { recursive: true })
    cpSync(SEED_UV, join(uvDir, 'uv.exe'))
  }
  if (SEED_MODEL_DIR && existsSync(join(SEED_MODEL_DIR, 'manifest.json'))) {
    const target = join(shownHome, 'models', 'embedding', 'bge-small-zh-v1.5')
    mkdirSync(target, { recursive: true })
    cpSync(SEED_MODEL_DIR, target, { recursive: true })
  }

  const port2 = await startServer()
  if (SEED_UV && existsSync(SEED_UV)) {
    const env1 = await api(port2, 'GET', '/api/workshop/aml/env')
    record('N6', 'npm 实例从新 AW_HOME/aml/tools 自动发现经哈希校验的 uv', env1.data?.uv?.ok === true && env1.data?.uv?.source === 'project' && underHome(env1.data?.uv?.path, shownHome), JSON.stringify(env1.data?.uv).slice(0, 500))
    const uvAgain = await api(port2, 'POST', '/api/workshop/aml/env/uv', {})
    const taskDone = uvAgain.status === 200 && uvAgain.data?.task?.kind === 'install-uv'
    record('N7', 'npm 实例调用一键安装 uv 时复用已校验本地二进制', taskDone, JSON.stringify(uvAgain).slice(0, 300))
    // wait briefly for the (instant) existing check
    let t = null
    for (let i = 0; i < 30; i++) {
      const e = await api(port2, 'GET', '/api/workshop/aml/env')
      t = e.data?.task
      if (t && t.status !== 'running') break
      await sleep(300)
    }
    record('N8', 'npm 实例的 uv 安装任务成功(existing 复用)', t?.status === 'done' && /已存在通过校验/.test(String(t?.log?.join('\n') ?? '')), JSON.stringify(t).slice(0, 400))
  }
  if (SEED_MODEL_DIR && existsSync(join(SEED_MODEL_DIR, 'manifest.json'))) {
    const models1 = await api(port2, 'GET', '/api/workshop/memory/embedding/models')
    const target = (models1.data?.models ?? []).find(m => m.id === 'bge-small-zh-v1.5')
    record('N9', 'npm 实例从新 AW_HOME/models/embedding 自动发现模型', target?.installed === true, JSON.stringify(target).slice(0, 400))
    const act = await api(port2, 'POST', '/api/workshop/memory/embedding/activate', { id: 'bge-small-zh-v1.5' })
    record('N10', 'npm 实例启用本地模型为 local provider', act.status === 200 && act.data?.provider?.kind === 'local', JSON.stringify(act.data ?? act).slice(0, 400))
    const ch = await api(port2, 'POST', '/api/workshop/channels', { name: `npm验收${Date.now()}`, leadAgent: { name: 'Lead', harness: 'mock', config: {} } })
    const cid = ch.data?.channelId
    if (cid) {
      await api(port2, 'POST', `/api/workshop/channels/${encodeURIComponent(cid)}/memories`, { title: 'npm向量验收', content: '冷却水流量与温度稳定性。' })
      const bf = await api(port2, 'POST', '/api/workshop/memory/embedding/backfill', { limit: 8 })
      record('N11', 'npm 实例加载 ONNX 并完成向量回填', bf.status === 200 && Number(bf.data?.embedded ?? 0) >= 1, JSON.stringify(bf).slice(0, 400))
    }
    else record('N11', 'npm 实例加载 ONNX 并完成向量回填', false, JSON.stringify(ch).slice(0, 300))
  }
}
catch (err) {
  console.error('npm 验收异常:', err)
  record('ERR', 'npm 验收流程异常', false, err?.stack ?? String(err))
  exitCode = 1
}
finally {
  await stopServer()
  const failed = results.filter(r => !r.pass).length
  if (failed > 0) exitCode = 1
  const report = {
    generatedAt: new Date().toISOString(),
    packageRoot: PACKAGE_ROOT,
    node: process.version,
    platform: `${process.platform}-${process.arch}`,
    pass: results.length - failed,
    fail: failed,
    seededUv: Boolean(SEED_UV),
    seededModel: Boolean(SEED_MODEL_DIR),
    results,
  }
  writeFileSync(join(EVID, 'npm-global-acceptance.json'), JSON.stringify(report, null, 2))
  writeFileSync(join(EVID, 'npm-global-server.log'), log.slice(-80000))
  console.log(`\n=== NPM GLOBAL PORTABILITY ACCEPTANCE pass=${results.length - failed} fail=${failed} ===`)
  if (exitCode === 0) {
    try {
      rmSync(root, { recursive: true, force: true })
    }
    catch { /* ignore */ }
  }
  else console.error(`Evidence kept at ${EVID}; temp root kept at ${root}`)
  process.exit(exitCode)
}
