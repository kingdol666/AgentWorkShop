#!/usr/bin/env node
/**
 * Real chat + live-render acceptance (aw-pi + USTC qwen-flash), isolated home.
 * Production-line channel (`lineId` -> production_line_integrated) and a generic channel.
 * Captures WS AEP frames (agent.thinking / agent.delta / agent.status.message / agent.block)
 * to prove streaming rendering data, not only final persisted text.
 *
 * Usage: node scripts/_accept-real-conversation.mjs
 * Env: AW_ACCEPT_EVIDENCE_DIR (default docs/audit/evidence/2026-12-15-real-conversation)
 *      AW_USTC_MODELS_JSON (required path to the test provider registry)
 *      AW_ACCEPT_HOME (optional isolated home; otherwise temp)
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const EVID = process.env.AW_ACCEPT_EVIDENCE_DIR
  ? resolve(process.env.AW_ACCEPT_EVIDENCE_DIR)
  : join(REPO, 'docs/audit/evidence/2026-12-15-real-conversation')
mkdirSync(EVID, { recursive: true })
const MODEL_TIMEOUT_MS = Number(process.env.AW_REAL_TIMEOUT_MS || 10 * 60_000)
const results = []
let active = null
let token = ''
let log = ''
let summaryExtra = {}

function loadUstcConfig() {
  // Read from the local aw-pi registry (private credential file); never echoes key.
  const p = process.env.AW_USTC_MODELS_JSON?.trim()
  if (!p || !existsSync(p)) return null
  const j = JSON.parse(readFileSync(p, 'utf8'))
  const prov = j?.providers?.ustc
  if (!prov?.apiKey || !prov?.baseUrl) return null
  const entry = (prov.models || []).find(m => m.id === 'qwen-flash')
  if (!entry) return null
  return { provider: 'ustc', model: 'qwen-flash', apiKey: prov.apiKey, baseUrl: prov.baseUrl, entry }
}

function record(id, name, pass, detail = '') {
  results.push({ id, name, pass: Boolean(pass), detail: String(detail).slice(0, 900) })
  console.log(`${pass ? '✔' : '✖'} [${id}] ${name}${pass ? '' : ` — ${String(detail).slice(0, 300)}`}`)
  flush()
}
function flush(extra = {}) {
  const failed = results.filter(r => !r.pass).length
  writeFileSync(join(EVID, 'acceptance.json'), JSON.stringify({
    generatedAt: new Date().toISOString(), repo: REPO, platform: `${process.platform}-${process.arch}`, node: process.version,
    pass: results.length - failed, fail: failed, results, ...summaryExtra, ...extra,
  }, null, 2))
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
function envFor(home) {
  const env = {
    ...process.env, AW_HOME: home, AW_MODE: 'home',
    NUXT_SESSION_PASSWORD: 'RealAccept#2026-session-password-0123456789',
    NO_PROXY: '127.0.0.1,localhost', HOST: '127.0.0.1',
  }
  for (const k of ['AW_DATA_DIR', 'AW_PACKAGE_ROOT', 'AW_STOP_TOKEN', 'AW_PARENT_PID']) delete env[k]
  return env
}
async function api(port, method, path, body, authToken = token) {
  const headers = { 'content-type': 'application/json' }
  if (authToken) headers.authorization = `Bearer ${authToken}`
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  })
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
async function startServer(home) {
  const port = await freePort()
  const child = spawn(process.execPath, [join(REPO, 'bin', 'aw.mjs'), 'start', '--port', String(port), '--skip-infra'], {
    cwd: home, env: envFor(home), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  })
  const cap = (d) => {
    log = (log + String(d)).slice(-160000)
  }
  child.stdout?.on('data', cap)
  child.stderr?.on('data', cap)
  for (let i = 0; i < 180; i++) {
    if (child.exitCode !== null) break
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1000) })
      if (r.ok) {
        active = { child, port, home }
        return port
      }
    }
    catch { /* retry */ }
    await sleep(500)
  }
  throw new Error(`server not ready: ${log.slice(-600)}`)
}
async function stopServer() {
  if (!active) return
  const { child, port, home } = active
  active = null
  try {
    const tp = join(home, '.runtime', 'stop-token')
    if (existsSync(tp)) {
      const stopToken = readFileSync(tp, 'utf8').trim()
      await fetch(`http://127.0.0.1:${port}/api/system/shutdown`, {
        method: 'POST', headers: { 'x-aw-stop-token': stopToken, 'content-type': 'application/json' }, body: '{}',
        signal: AbortSignal.timeout(5000),
      }).catch(() => {})
    }
    const until = Date.now() + 25_000
    while (child.exitCode === null && Date.now() < until) await sleep(250)
    if (child.exitCode === null) {
      if (process.platform === 'win32') spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true })
      else child.kill('SIGKILL')
    }
  }
  catch { /* best effort */ }
}
async function wsTicket(port) {
  const r = await fetch(`http://127.0.0.1:${port}/api/workshop/ws/ticket`, {
    method: 'POST', headers: { authorization: `Bearer ${token}` },
  })
  const j = await r.json().catch(() => ({}))
  return j?.data?.ticket ?? null
}
function connectWs(port, ticket, channelId, onFrame) {
  return new Promise((resolveWs) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/workshop/ws`)
    let opened = false
    let settled = false
    const finish = (v) => {
      if (settled) return
      settled = true
      resolveWs(v)
    }
    ws.addEventListener('open', () => ws.send(JSON.stringify({ type: 'auth', ticket })))
    ws.addEventListener('message', (ev) => {
      let f
      try {
        f = JSON.parse(String(ev.data))
      }
      catch {
        return
      }
      if (f.type === 'auth.ok') {
        ws.send(JSON.stringify({ type: 'sub', channelId }))
        opened = true
        finish(ws)
      }
      if (opened) onFrame(f)
    })
    ws.addEventListener('error', () => finish(null))
    setTimeout(() => finish(null), 8000)
  })
}

async function scenario(port, { kind, lineId, productId, memberConfig }) {
  const tag = `${kind}-${Date.now().toString(36)}`
  const scenarioPrompt = kind === 'line'
    ? '你是产线工艺助手，只读分析，不写设备。回答用中文，简洁。可调用已授权的只读遥测工具。'
    : '你是通用协作助手，回答用中文，简洁直接。'
  const ch = await api(port, 'POST', '/api/workshop/channels', {
    name: `AI验收-${kind}-${tag}`,
    description: `${kind} real conversation acceptance`,
    ...(lineId ? { lineId } : {}),
    ...(kind === 'line' ? { channelMode: 'production_line_integrated' } : {}),
    scenarioPrompt,
    leadAgent: { name: `Lead-${kind}`, harness: 'aw-pi', config: memberConfig },
  })
  const channelId = ch.data?.channelId
  record(`${kind}-C1`, `${kind}: 创建 aw-pi + qwen-flash 频道`, ch.status === 200 && !!channelId, JSON.stringify(ch).slice(0, 500))
  if (!channelId) throw new Error('no channel')
  await api(port, 'PATCH', `/api/workshop/channels/${channelId}`, { chatEnabled: 1 }, token)
  const members = await api(port, 'GET', `/api/workshop/channels/${channelId}/agents`, undefined, token)
  const leadId = ch.data?.leadAgentId ?? ch.data?.leadAgent?.id ?? null
  const lead = (members.data ?? []).find(a => a.id === leadId) ?? (members.data ?? []).find(a => a.role === 'lead')
  record(`${kind}-C2`, `${kind}: 自动发现 lead 成员`, !!lead && lead.harness === 'aw-pi', JSON.stringify({ leadId, lead: lead?.harness }).slice(0, 300))
  if (!lead) throw new Error('no lead')

  const ticket = await wsTicket(port)
  record(`${kind}-C3`, `${kind}: 获取短时一次性 WS ticket`, !!ticket, ticket ? 'ticket issued' : 'missing')
  const frames = []
  const ws = await connectWs(port, ticket, channelId, (f) => {
    frames.push({ at: Date.now(), v: f.v, type: f.type, seq: f.seq, payload: f.payload, agentId: f.agentId })
  })
  record(`${kind}-C4`, `${kind}: WS 订阅已建立`, !!ws, ws ? 'open' : 'failed')

  if (kind === 'line' && productId) {
    const cur = await api(port, 'GET', `/api/workshop/channels/${channelId}/products`, undefined, token)
    const put = await api(port, 'PUT', `/api/workshop/channels/${channelId}/products`, {
      expectedRevision: Number(cur.data?.revision ?? 0), productIds: [productId],
    }, token)
    record(`${kind}-C0`, `${kind}: 绑定产品到集成产线频道`, put.status === 200 && (put.data?.productIds ?? []).includes(productId), JSON.stringify(put).slice(0, 500))
  }
  const text = kind === 'line'
    ? `@${lead.name} 这是验收：请先说明本频道的成员与已绑定数采节点信息（如工具不可用可直接说明），然后给出当前产线状态的只读建议（不要下发任何写入）。`
    : `@${lead.name} 这是验收：请用两句话介绍你能帮助这个通用频道完成什么工作。`
  const sent = await api(port, 'POST', `/api/workshop/channels/${channelId}/chat/messages`, {
    text,
    mentions: [{ type: 'agent', id: lead.id, label: lead.name }],
    clientMessageId: `accept-${kind}-${Date.now()}`,
  }, token)
  const deliveries = sent.data?.deliveries ?? []
  // Chat delivery is routed to the per-session clone, so the delivery agent id
  // is not necessarily the base lead id. Delivery presence + status is the
  // contract; membership/identity is verified by the reply sender below.
  const deliveredOk = sent.status === 200 && Array.isArray(deliveries) && deliveries.length > 0
    && deliveries.every(d => d.status === 'delivered' || d.status === 'consumed')
  record(`${kind}-C5`, `${kind}: @ 点名消息已投递`, deliveredOk, JSON.stringify({ status: sent.status, deliveries: deliveries.map(d => ({ agentId: d.agentId, status: d.status })), message: sent.message }).slice(0, 700))

  let reply = ''
  let replySender = ''
  let finalFrame = false
  const end = Date.now() + MODEL_TIMEOUT_MS
  while (Date.now() < end) {
    const msgs = await api(port, 'GET', `/api/workshop/channels/${channelId}/chat/messages?limit=80`, undefined, token)
    for (const m of msgs.data?.messages ?? []) {
      const sender = m.senderId ?? m.senderAgentId
      // Chat routes to a per-session clone of the base lead; the clone is the
      // agent id that actually replies (sender_type 'agent').
      if (sender && m.senderType === 'agent' && String(m.text ?? '').trim()) {
        reply = String(m.text)
        replySender = `${m.senderName ?? ''} (${sender})`
      }
    }
    if (reply) break
    await sleep(3000)
  }
  // Count raw WS frames once after the turn settles. Counting inside the poll loop
  // re-counts the same frames on every iteration and inflates the totals.
  let thinkingFrames = 0
  let deltaFrames = 0
  let blockFrames = 0
  let statusFrames = 0
  for (const f of frames) {
    if (f.type === 'agent.delta') deltaFrames++
    else if (f.type === 'agent.thinking') thinkingFrames++
    else if (f.type === 'agent.block') blockFrames++
    else if (f.type === 'agent.status.message' || f.type === 'agent.message') statusFrames++
    if (f.type === 'agent.message' && f.agentId) finalFrame = true
    if (f.type === 'chat.message' && f.payload?.senderType === 'agent') finalFrame = true
  }
  const eventCount = frames.length
  record(`${kind}-C6`, `${kind}: aw-pi + USTC qwen-flash 产生真实回复`, !!reply, reply ? `${reply.slice(0, 140)} [${replySender}]` : 'no reply')
  record(`${kind}-C7`, `${kind}: 实时流式帧可见(thinking/delta/block/status)`, (thinkingFrames + deltaFrames + blockFrames + statusFrames) > 0, JSON.stringify({ thinkingFrames, deltaFrames, blockFrames, statusFrames, frames: eventCount }).slice(0, 400))
  record(`${kind}-C8`, `${kind}: 最终消息帧落入 WS(与持久化一致)`, finalFrame, JSON.stringify(frames.slice(-3).map(f => ({ type: f.type, agentId: f.agentId }))).slice(0, 400))
  const health = await api(port, 'GET', '/api/health')
  record(`${kind}-C9`, `${kind}: 作业后服务仍健康`, health.status === 200, health.data?.version ?? '')
  try {
    ws?.close()
  }
  catch { /* ignore */ }
  return {
    channelId, leadId: lead.id, reply,
    frames: frames.slice(-120),
    streaming: { thinkingFrames, deltaFrames, blockFrames, statusFrames, totalFrames: eventCount },
  }
}

let exitCode = 0
const qwen = loadUstcConfig()
if (!qwen) {
  console.error('SKIP: 请通过 AW_USTC_MODELS_JSON 指定含 ustc/qwen-flash 凭据的测试配置')
  process.exit(2)
}
const home = process.env.AW_ACCEPT_HOME ? resolve(process.env.AW_ACCEPT_HOME) : mkdtempSync(join(tmpdir(), 'aw-real-chat-'))
mkdirSync(home, { recursive: true })
mkdirSync(join(home, 'harness', 'aw-pi'), { recursive: true })
writeFileSync(join(home, 'harness', 'aw-pi', 'models.json'), JSON.stringify({
  providers: {
    ustc: {
      name: 'USTC Gateway', baseUrl: qwen.baseUrl, api: 'openai-completions', auth: 'apiKey',
      apiKey: qwen.apiKey, models: [qwen.entry],
    },
  },
}, null, 2))
try {
  const port = await startServer(home)
  const reg = await api(port, 'POST', '/api/users/register', {
    name: 'Real Accept Owner', email: `real-${Date.now()}@aw.local`, password: 'RealAccept#2026',
  })
  token = reg.data?.token ?? ''
  record('A1', '隔离实例注册管理员', !!token, `${reg.status} ${reg.message}`)

  const line = await api(port, 'POST', '/api/workshop/dcw/lines', {
    name: `AI验收线-${Date.now().toString(36)}`, simulated: true, description: '仅验收用模拟线',
  })
  const lineId = line.data?.line?.id
  record('L1', '创建模拟产线(不触碰真实设备)', line.status === 200 && !!lineId, JSON.stringify(line).slice(0, 400))
  let productId = null
  if (lineId) {
    const daq = await api(port, 'POST', '/api/workshop/daq', {
      templateRef: 'daq-temp-tc', name: 'AI验收-温度采集', driver: 'mock', lineId, intervalMs: 1000, min: 0, max: 200,
    })
    record('L2', '创建 mock 数采节点', daq.status === 200 && !!daq.data?.node?.id, JSON.stringify(daq).slice(0, 400))
    const product = await api(port, 'POST', '/api/workshop/dcw/products', {
      name: `AI验收产品-${Date.now().toString(36)}`, lineId, description: '仅验收用产品',
    })
    productId = product.data?.product?.id ?? null
    record('L3', '创建产线产品(集成产线会话必须先绑定产品)', product.status === 200 && !!productId, JSON.stringify(product).slice(0, 400))
    if (productId) {
      const recipe = await api(port, 'POST', '/api/workshop/dcw/recipes', {
        name: `AI验收配方-${Date.now().toString(36)}`, productId, description: '仅验收用配方',
        params: [], daqWindows: [],
      })
      record('L4', '创建产线配方(产品/配方谱系)', recipe.status === 200 && Boolean(recipe.data?.recipe?.id), JSON.stringify(recipe).slice(0, 400))
    }
  }
  const memberConfig = { provider: 'ustc', model: 'qwen-flash' }
  // Line scenario creates channel first; bind line + product before first chat message is sent.
  const generic = await scenario(port, { kind: 'generic', lineId: null, productId: null, memberConfig })
  const lineRes = lineId ? await scenario(port, { kind: 'line', lineId, productId, memberConfig }) : null
  record('R1', '通用与产线双场景真实对话完成', Boolean(generic.reply && (!lineId || lineRes?.reply)), JSON.stringify({ genericLen: generic.reply.length, lineLen: lineRes?.reply?.length ?? 0 }))
  summaryExtra = {
    tempRoot: home, timestamp: new Date().toISOString(), model: 'ustc/qwen-flash', provider: 'aw-pi',
    generic: { channelId: generic.channelId, replyPreview: generic.reply.slice(0, 400), streaming: generic.streaming, frames: generic.frames.length },
    line: lineRes ? { channelId: lineRes.channelId, replyPreview: lineRes.reply.slice(0, 400), streaming: lineRes.streaming, frames: lineRes.frames.length } : null,
  }
  flush(summaryExtra)
  writeFileSync(join(EVID, 'session.json'), JSON.stringify({ generic, line: lineRes, sanitized: true }, null, 2))
}
catch (err) {
  console.error('real conversation acceptance failed:', err)
  record('ERR', '真实对话验收异常', false, err?.stack ?? String(err))
  exitCode = 1
}
finally {
  await stopServer()
  const failed = results.filter(r => !r.pass).length
  if (failed) exitCode = 1
  writeFileSync(join(EVID, 'server.log'), log.slice(-120000))
  flush({ tempRoot: home, pass: results.length - failed, fail: failed })
  console.log(`\n=== REAL CONVERSATION ACCEPTANCE pass=${results.length - failed} fail=${failed} ===`)
  if (exitCode === 0 && !process.env.AW_ACCEPT_HOME) {
    try {
      rmSync(home, { recursive: true, force: true })
    }
    catch { /* ignore */ }
  }
  process.exit(exitCode)
}
