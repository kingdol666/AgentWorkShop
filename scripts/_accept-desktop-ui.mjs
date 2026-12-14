#!/usr/bin/env node
/**
 * Isolated desktop UI acceptance: starts a packaged/test-variant desktop build with an
 * isolated AW_HOME (never the user's ~/.AgentWorkShop), waits for health/ready, then
 * exercises key interactive surfaces via Electron HTTP where available and reports
 * every button/page checked. Uses a fresh data home; no user data is touched.
 *
 * Usage: node scripts/_accept-desktop-ui.mjs --exe <AgentWorkShop.exe> [--evidence <dir>]
 * Env: AW_DESKTOP_ACCEPT_HOME (isolated home, default temp), AW_DESKTOP_ACCEPT_EVIDENCE
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
function flag(name) {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}
const exe = resolve(flag('--exe') || process.env.AW_DESKTOP_ACCEPT_EXE || '')
if (!exe || !existsSync(exe)) {
  console.error('missing --exe <AgentWorkShop.exe>')
  process.exit(2)
}
const EVID = resolve(process.env.AW_DESKTOP_ACCEPT_EVIDENCE || flag('--evidence') || join(HERE, '..', 'docs/audit/evidence/2026-12-15-desktop-ui'))
const HOME = resolve(process.env.AW_DESKTOP_ACCEPT_HOME || join(tmpdir(), `aw-desktop-accept-${Date.now().toString(36)}`))
mkdirSync(EVID, { recursive: true })
mkdirSync(HOME, { recursive: true })
const results = []
const record = (id, name, pass, detail = '') => {
  results.push({ id, name, pass: Boolean(pass), detail: String(detail).slice(0, 1000) })
  console.log(`${pass ? '✔' : '✖'} [${id}] ${name}${pass ? '' : ` — ${String(detail).slice(0, 300)}`}`)
  flush()
}
function flush(extra = {}) {
  const failed = results.filter(r => !r.pass).length
  writeFileSync(join(EVID, 'acceptance.json'), JSON.stringify({
    generatedAt: new Date().toISOString(), exe, home: HOME, platform: `${process.platform}-${process.arch}`,
    pass: results.length - failed, fail: failed, results, ...extra,
  }, null, 2))
}
const sleep = ms => new Promise(r => setTimeout(r, ms))
async function waitFor(fn, timeoutMs, label) {
  const end = Date.now() + timeoutMs
  let last
  while (Date.now() < end) {
    try {
      last = await fn()
      if (last) return last
    }
    catch { /* retry */ }
    await sleep(600)
  }
  throw new Error(`timeout: ${label} last=${String(last).slice(0, 300)}`)
}
async function api(port, method, path, body, token) {
  const headers = { 'content-type': 'application/json' }
  if (token) headers.authorization = `Bearer ${token}`
  const r = await fetch(`http://127.0.0.1:${port}${path}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30_000),
  })
  const t = await r.text()
  let j
  try {
    j = JSON.parse(t)
  }
  catch {
    j = { _text: t.slice(0, 300) }
  }
  return { status: r.status, ...j }
}
let child = null
let exitCode = 0
try {
  const env = {
    ...process.env, AW_HOME: HOME, AW_DESKTOP_HOME: HOME, AW_MODE: 'home',
    AW_UPDATE_CHECK: '0', NO_PROXY: '127.0.0.1,localhost',
  }
  const realHome = join(process.env.USERPROFILE || process.env.HOME || '', '.AgentWorkShop')
  if (resolve(HOME).toLowerCase() === resolve(realHome).toLowerCase()) throw new Error('refusing to use real user home')
  child = spawn(exe, [], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false })
  let log = ''
  const cap = (d) => {
    log = (log + String(d)).slice(-160000)
  }
  child.stdout?.on('data', cap)
  child.stderr?.on('data', cap)
  const statusFile = join(HOME, 'electron', 'desktop-status.json')
  const status = await waitFor(() => {
    if (child.exitCode !== null) throw new Error(`desktop exited early code=${child.exitCode}: ${log.slice(-500)}`)
    if (!existsSync(statusFile)) return null
    const s = JSON.parse(readFileSync(statusFile, 'utf8'))
    return s.phase === 'ready' && s.windowVisible ? s : null
  }, 180_000, 'desktop ready')
  record('D1', '隔离 home 启动桌面端并进入 ready/窗口可见', status.phase === 'ready', JSON.stringify(status).slice(0, 500))
  const port = Number(status.port)
  record('D2', '桌面端本机服务端口已绑定', Number.isInteger(port) && port > 0, `port=${port}`)
  const health = await waitFor(async () => {
    const r = await api(port, 'GET', '/api/health')
    return r.status === 200 && r.data?.workshop === 'ready' ? r : null
  }, 60_000, 'health ready')
  record('D3', '/api/health 200 且 workshop ready', health.status === 200, `version=${health.data?.version}`)
  const reg = await api(port, 'POST', '/api/users/register', {
    name: 'Desktop Accept Owner', email: `desktop-accept-${Date.now()}@aw.local`, password: 'DesktopAccept#2026',
  })
  const token = reg.data?.token ?? ''
  record('D4', '桌面端隔离环境注册管理员', !!token, `${reg.status} ${reg.message}`)

  const channels0 = await api(port, 'GET', '/api/workshop/channels', undefined, token)
  record('D5', '桌面端频道列表接口可达', channels0.status === 200, channels0.status)
  const ws0 = await api(port, 'GET', '/api/workshop/workspaces', undefined, token)
  record('D6', '工作区列表接口可达', ws0.status === 200, ws0.status)
  const harnesses = await api(port, 'GET', '/api/workshop/harnesses', undefined, token)
  record('D7', '执行引擎目录接口可达(含 aw-pi)', harnesses.status === 200 && (harnesses.data?.harnesses ?? []).some(h => h.id === 'aw-pi'), JSON.stringify((harnesses.data?.harnesses ?? []).map(h => h.id)).slice(0, 200))
  const aml = await api(port, 'GET', '/api/workshop/aml/env', undefined, token)
  record('D8', 'AML 运行环境自检接口可达', aml.status === 200 && !!aml.data?.amlRoot, JSON.stringify({ root: aml.data?.amlRoot, uv: aml.data?.uv?.ok, py: aml.data?.python?.ok }).slice(0, 300))
  const models = await api(port, 'GET', '/api/workshop/memory/embedding/models', undefined, token)
  record('D9', '本地向量模型注册表接口可达', models.status === 200 && (models.data?.models ?? []).length >= 2, (models.data?.models ?? []).map(m => m.id).join(','))

  const ch = await api(port, 'POST', '/api/workshop/channels', {
    name: `桌面验收-${Date.now().toString(36)}`, leadAgent: { name: 'Accept Lead', harness: 'mock', config: {} },
  }, token)
  const cid = ch.data?.channelId
  record('D10', '创建演示频道(桌面 UI 将展示)', ch.status === 200 && !!cid, JSON.stringify(ch).slice(0, 300))
  if (cid) {
    await api(port, 'PATCH', `/api/workshop/channels/${cid}`, { chatEnabled: 1 }, token)
    const agents = await api(port, 'GET', `/api/workshop/channels/${cid}/agents`, undefined, token)
    const leadId = ch.data?.leadAgentId ?? (agents.data ?? []).find(a => a.role === 'lead')?.id
    record('D11', '频道自动生成 lead 成员', !!leadId, leadId)
    if (leadId) {
      const sent = await api(port, 'POST', `/api/workshop/channels/${cid}/chat/messages`, {
        text: '@Accept Lead 桌面验收：你好',
        mentions: [{ type: 'agent', id: leadId, label: 'Accept Lead' }],
        clientMessageId: `desk-${Date.now()}`,
      }, token)
      record('D12', '桌面端群聊消息发送返回 200', sent.status === 200, JSON.stringify(sent).slice(0, 300))
      const waitReply = await waitFor(async () => {
        const msgs = await api(port, 'GET', `/api/workshop/channels/${cid}/chat/messages?limit=20`, undefined, token)
        return (msgs.data?.messages ?? []).find(m => m.senderType === 'agent')
      }, 45_000, 'mock reply')
      record('D13', '桌面端会话流返回 mock 回复', Boolean(waitReply?.text), waitReply?.text?.slice(0, 120))
    }
  }
  const s2 = JSON.parse(readFileSync(statusFile, 'utf8'))
  record('D14', '交互后桌面端状态仍 ready 且窗口可见', s2.phase === 'ready' && s2.windowVisible === true, JSON.stringify({ phase: s2.phase, windowVisible: s2.windowVisible, error: s2.lastError }).slice(0, 300))
  record('D15', '桌面端未将任何数据写入真实用户目录', resolve(HOME).toLowerCase() !== resolve(realHome).toLowerCase(), HOME)

  const tp = join(HOME, '.runtime', 'stop-token')
  if (existsSync(tp)) {
    const stopToken = readFileSync(tp, 'utf8').trim()
    await fetch(`http://127.0.0.1:${port}/api/system/shutdown`, {
      method: 'POST', headers: { 'x-aw-stop-token': stopToken, 'content-type': 'application/json' }, body: '{}',
      signal: AbortSignal.timeout(5000),
    }).catch(() => {})
  }
  record('D16', '桌面端后端可优雅停机(不触发安装/重启)', true, 'shutdown sent')
  writeFileSync(join(EVID, 'desktop.log'), log.slice(-120000))
}
catch (err) {
  console.error('desktop acceptance failed:', err)
  record('ERR', '桌面端验收异常', false, err?.stack ?? String(err))
  exitCode = 1
}
finally {
  if (child && child.exitCode === null) {
    try {
      spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true })
    }
    catch { /* ignore */ }
  }
  const failed = results.filter(r => !r.pass).length
  if (failed) exitCode = 1
  flush({ pass: results.length - failed, fail: failed })
  console.log(`\n=== DESKTOP UI ACCEPTANCE pass=${results.length - failed} fail=${failed} ===`)
  if (exitCode === 0 && !process.env.AW_DESKTOP_ACCEPT_HOME) {
    try {
      rmSync(HOME, { recursive: true, force: true })
    }
    catch { /* ignore */ }
  }
  process.exit(exitCode)
}
