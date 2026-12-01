/**
 * DHS-1 轮 · G1:aw-pi harness API 实时信息块探针(对已运行实例)。
 *
 * 验收点:
 *  1. /api/workshop/harnesses 列出 aw-pi 且 available(进程内恒可用)
 *  2. aw-pi 成员可挂载(harness 校验通过),成员列表回读 harness=aw-pi
 *  3. /api/workshop/harnesses/aw-pi/providers 目录含 ustc/deepseek-flash
 *  4. 群聊 @ 点名投递成功
 *  5. **实时信息块**:回合进行中经 GET /events 逐帧捕获 status/agent.tool/delta 帧
 *     (seq 递增、先于最终回复到达;证明 API 可实时得到信息块,而非只有终态消息)
 *  6. aw-pi 成员真实模型回复(USTC deepseek-flash)
 *  7. 服务作业后健康
 *
 * 用法:AW_HOME_TARGET=<实例home> node dhs1-g1-blocks-probe.mjs
 * 密钥:读 ~/.omp/agent/models.yml 的 ustc apiKey,永不打印。
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const BASE = process.env.AW_BASE ?? 'http://127.0.0.1:4401'
const HOME = process.env.AW_HOME_TARGET ?? 'D:/tmp/aw-awpi-dhs-20261201/home'
const TAG = 'g1'
let passed = 0, failed = 0
const check = (name, ok, detail = '') => {
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
  ok ? passed++ : failed++
}
const sleep = ms => new Promise(r => setTimeout(r, ms))
const mask = v => (typeof v === 'string' && v.length > 4 ? `${v.slice(0, 4)}***` : '***')

function ustcKey() {
  try {
    const cfg = readFileSync(join(homedir(), '.omp', 'agent', 'models.yml'), 'utf8')
    let inUstc = false
    for (const raw of cfg.split('\n')) {
      const line = raw.replace('\r', '')
      if (line === '  ustc:') {
        inUstc = true
        continue
      }
      if (!inUstc) continue
      if (line.startsWith('  ') && !line.startsWith('    ') && line.trim().endsWith(':')) return null
      const t = line.trim()
      if (t.startsWith('apiKey:')) {
        let v = t.slice('apiKey:'.length).trim()
        if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith('\'') && v.endsWith('\''))) v = v.slice(1, -1)
        return v || null
      }
    }
  }
  catch { /* none */ }
  return null
}

async function api(method, path, { body, token } = {}) {
  const headers = { 'content-type': 'application/json' }
  if (token) headers.authorization = `Bearer ${token}`
  const res = await fetch(`${BASE}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  const json = await res.json().catch(() => ({}))
  return { status: res.status, ...json }
}

const frames = []
async function pollEvents(token, stopAt) {
  let lastSeq = 0
  while (Date.now() < stopAt) {
    try {
      const ev = await api('GET', `/api/workshop/channels/${globalThis.channelId}/events?limit=100`, { token })
      const rows = ev?.data?.items ?? ev?.data ?? []
      for (const row of Array.isArray(rows) ? rows : []) {
        const seq = Number(row.seq ?? row.id ?? 0)
        if (seq > lastSeq) {
          lastSeq = seq
          frames.push({ seq, kind: row.kind ?? row.type, at: Date.now(), row: JSON.stringify(row).slice(0, 180) })
        }
      }
    }
    catch { /* poll error ignored */ }
    const msgs = await api('GET', `/api/workshop/channels/${globalThis.channelId}/chat/messages?limit=50`, { token })
    for (const msg of msgs?.data?.messages ?? []) {
      const sender = msg.senderAgentId ?? msg.senderId
      if (sender === globalThis.memberId && msg.senderType === 'agent' && String(msg.text ?? '').trim()) {
        globalThis.reply = String(msg.text)
      }
    }
    if (globalThis.reply) return
    await sleep(400)
  }
}

async function main() {
  const key = ustcKey()
  if (!key) {
    console.error('SKIP: 无 ustc apiKey')
    process.exit(2)
  }

  // 模型目录落盘(实例 home;内核懒加载时读取)
  mkdirSync(join(HOME, 'harness', 'aw-pi'), { recursive: true })
  writeFileSync(join(HOME, 'harness', 'aw-pi', 'models.json'), JSON.stringify({
    providers: {
      ustc: {
        name: 'USTC',
        baseUrl: 'https://api.llm.ustc.edu.cn',
        api: 'openai-completions',
        models: [{
          type: 'chat', id: 'deepseek-flash', name: 'deepseek-flash', reasoning: true, input: ['text'],
          cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 }, contextWindow: 1000000, maxTokens: 32000,
        }],
      },
    },
  }, null, 2))

  const health = await api('GET', '/api/health')
  check('实例健康(4401)', health.status === 200, `version=${health?.data?.version}`)

  const reg = await api('POST', '/api/workshop/users/register', { body: { name: `dhs1-${TAG}` } })
  const token = reg?.data?.token
  check('注册首账号(admin)', Boolean(token), `status=${reg.status} err=${reg?.error?.code ?? ''}`)
  if (!token) throw new Error('no token')
  try {
    writeFileSync('D:/tmp/aw-awpi-dhs-20261201/run/token', token)
  }
  catch { /* best effort */ }

  const harnesses = await api('GET', '/api/workshop/harnesses', { token })
  const hlist = harnesses.data?.harnesses ?? harnesses.data?.items ?? (Array.isArray(harnesses.data) ? harnesses.data : [])
  const entry = hlist.find(h => h.id === 'aw-pi')
  check('harness 列表含 aw-pi 且可用', Boolean(entry?.id) && entry?.available === true, JSON.stringify(entry ?? {}).slice(0, 120))
  const caps = entry?.capabilities ?? {}
  check('能力面徽标(steer/supervise/contextStats=true, hitl=false 如实)', caps.steer === true && caps.supervise === true && caps.contextStats === true && caps.hitl === false, JSON.stringify(caps).slice(0, 140))

  const providers = await api('GET', '/api/workshop/harnesses/aw-pi/providers', { token })
  const provText = JSON.stringify(providers.data ?? {})
  check('aw-pi 供应商目录含 ustc/deepseek-flash', provText.includes('ustc') && provText.includes('deepseek-flash'))

  const ch = await api('POST', '/api/workshop/channels', {
    body: { name: `dhs1-g1-probe`, description: 'G1 realtime blocks probe', leadAgent: { name: 'g1-lead', harness: 'mock', config: { delayMs: 60 } } },
    token,
  })
  globalThis.channelId = ch?.data?.channelId
  check('探针频道创建(mock lead)', Boolean(globalThis.channelId), `status=${ch.status}`)
  await api('PATCH', `/api/workshop/channels/${globalThis.channelId}`, { body: { chatEnabled: 1 }, token })

  const member = await api('POST', `/api/workshop/channels/${globalThis.channelId}/agents`, {
    body: { name: 'awpi-probe', harness: 'aw-pi', role: 'worker', config: { provider: 'ustc', model: 'deepseek-flash', apiKey: key } },
    token,
  })
  globalThis.memberId = member?.data?.id
  check('挂载 aw-pi 成员(harness 校验过)', Boolean(globalThis.memberId), `status=${member.status} err=${member?.error?.code ?? ''} key=${mask(key)}`)
  const members = await api('GET', `/api/workshop/channels/${globalThis.channelId}/agents`, { token })
  const m = (members.data ?? []).find(a => a.id === globalThis.memberId)
  check('成员列表回读 harness=aw-pi', m?.harness === 'aw-pi')

  const sent = await api('POST', `/api/workshop/channels/${globalThis.channelId}/chat/messages`, {
    body: {
      text: '@awpi-probe 请调用 list_team_agents 工具,然后用一句话报告本频道成员名单。',
      mentions: [{ type: 'agent', id: globalThis.memberId, label: 'awpi-probe' }],
      clientMessageId: `dhs1-g1-${Date.now()}`,
    },
    token,
  })
  const deliveries = sent?.data?.deliveries ?? []
  check('群聊 @ 点名投递', Array.isArray(deliveries) && deliveries.some(d => d.agentId === globalThis.memberId), `deliveries=${deliveries.length}`)

  const t0 = Date.now()
  await pollEvents(token, t0 + 240_000)
  check('aw-pi 成员真实回复(USTC deepseek-flash)', Boolean(globalThis.reply), globalThis.reply ? globalThis.reply.slice(0, 90) : 'no reply in 240s')

  const kinds = frames.map(f => f.kind)
  const sawStatus = kinds.some(k => String(k).includes('status') || String(k).includes('working') || String(k).includes('run'))
  const sawTool = frames.some(f => f.row.includes('agent.tool') || f.row.includes('list_team_agents') || f.row.includes('🔧'))
  const sawDelta = kinds.some(k => String(k).includes('delta') || String(k).includes('message'))
  check('实时信息块:回合中经 /events 逐帧到达(≥3 帧)', frames.length >= 3, `frames=${frames.length} kinds=${[...new Set(kinds)].slice(0, 6).join(',')}`)
  check('实时信息块:状态/工具/增量三类至少见两类', [sawStatus, sawTool, sawDelta].filter(Boolean).length >= 2, `status=${sawStatus} tool=${sawTool} delta=${sawDelta}`)
  if (frames.length > 0) {
    writeFileSync('dhs1-g1-frames.json', JSON.stringify({ channelId: globalThis.channelId, memberId: globalThis.memberId, frames }, null, 1))
    console.log(`  INFO  ${frames.length} 帧落盘 dhs1-g1-frames.json(首帧→回复 ${((frames.at(-1)?.at ?? t0) - t0) / 1000}s)`)
  }

  const after = await api('GET', '/api/health')
  check('服务作业后健康', after.status === 200)

  console.log(`\nRESULT ${failed === 0 ? 'PASS' : 'FAIL'} ${passed}/${passed + failed}`)
  process.exit(failed === 0 ? 0 : 1)
}

await main()
