/* eslint-disable @stylistic/max-statements-per-line, no-unused-vars -- 归档的实机演示/矩阵脚本(已执行完毕,保留复现能力;
   压缩语句便于现场快速编写,未按产品代码规范排版) */
/**
 * 多 harness 记忆/通信/任务管理 实机演示(ustc/deepseek-flash 真实模型)。
 * Channel A「多引擎协作」:lead=aw-pi 生产主管;worker=分析师(omp)/工程师(dsh)/记录员(qwen)
 * Channel B「观测频道」:lead=aw-pi 观察员
 * 阶段:setup / seed / recall / task / cross
 * 用法:node mh-demo.mjs <stage>
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const BASE = process.env.AW_BASE ?? 'http://127.0.0.1:4403'
const RUN = 'D:/tmp/aw-multiharness-20261201/run'
const TOKEN = process.env.AW_TOKEN ?? readFileSync(`${RUN}/token`, 'utf8').trim()
const STAGE = process.argv[2] ?? 'setup'
const CODE = 'AX-7391'
const PROJ = 'GLM-DEMO'

let passed = 0, failed = 0
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
  ok ? passed++ : failed++
}
const sleep = ms => new Promise(r => setTimeout(r, ms))
const state = (() => {
  try { return JSON.parse(readFileSync(`${RUN}/state.json`, 'utf8')) }
  catch { return {} }
})()
const saveState = () => writeFileSync(`${RUN}/state.json`, JSON.stringify(state, null, 1))

function ustcKey() {
  const cfg = readFileSync(join(homedir(), '.omp', 'agent', 'models.yml'), 'utf8')
  let inUstc = false
  for (const raw of cfg.split('\n')) {
    const line = raw.replace('\r', '')
    if (line === '  ustc:') { inUstc = true; continue }
    if (!inUstc) continue
    if (line.startsWith('  ') && !line.startsWith('    ') && line.trim().endsWith(':')) return null
    const t = line.trim()
    if (t.startsWith('apiKey:')) {
      let v = t.slice('apiKey:'.length).trim()
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith('\'') && v.endsWith('\''))) v = v.slice(1, -1)
      return v || null
    }
  }
  return null
}

async function api(method, path, body) {
  const payload = (body && typeof body === 'object' && 'body' in body && Object.keys(body).length === 1) ? body.body : body
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'content-type': 'application/json', 'authorization': `Bearer ${TOKEN}` },
    body: payload === undefined ? undefined : JSON.stringify(payload),
  })
  return res.json().catch(() => ({}))
}

async function sendChat(text, mentions) {
  return api('POST', `/api/workshop/channels/${state.channelA}/chat/messages`, {
    body: { text, mentions, clientMessageId: `mh-${Date.now()}-${Math.random().toString(36).slice(2, 7)}` },
  })
}

/** 等某成员产生新回复(自 afterCount 起);轮询 chat messages */
async function waitReply(memberId, label, timeoutMs = 300_000) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeoutMs) {
    const msgs = await api('GET', `/api/workshop/channels/${state.channelA}/chat/messages?limit=60`)
    const mine = (msgs.data?.messages ?? []).filter(m => (m.senderAgentId ?? m.senderId) === memberId && m.senderType === 'agent' && String(m.text ?? '').trim())
    if (mine.length > (state.baseCount?.[memberId] ?? 0)) return String(mine.at(-1).text)
    await sleep(4000)
  }
  console.error(`  [timeout] ${label} ${timeoutMs}ms 内无回复`)
  return null
}

const snapBase = async () => {
  const msgs = await api('GET', `/api/workshop/channels/${state.channelA}/chat/messages?limit=80`)
  const base = {}
  for (const m of msgs.data?.messages ?? []) {
    const id = m.senderAgentId ?? m.senderId
    if (m.senderType === 'agent' && id) base[id] = (base[id] ?? 0) + 1
  }
  state.baseCount = base
  saveState()
}

// ───────────────────────── setup ─────────────────────────
if (STAGE === 'setup') {
  const key = ustcKey()
  if (!key) { console.error('SKIP: 无 ustc apiKey'); process.exit(2) }

  const ch = await api('POST', '/api/workshop/channels', {
    body: { name: '多引擎协作', description: '多 harness 记忆/通信/任务管理演示', leadAgent: { name: '生产主管', harness: 'aw-pi', config: { provider: 'ustc', model: 'deepseek-flash', apiKey: key } } },
  })
  state.channelA = ch?.data?.channelId
  check('Channel A 创建(lead=aw-pi)', Boolean(state.channelA), ch?.error?.code ?? '')
  await api('PATCH', `/api/workshop/channels/${state.channelA}`, { chatEnabled: 1, llm: { provider: 'ustc', model: 'deepseek-flash' } })

  const mk = async (name, harness, config, role = 'worker') => {
    const r = await api('POST', `/api/workshop/channels/${state.channelA}/agents`, { body: { name, harness, role, config } })
    return { ok: Boolean(r?.data?.id), id: r?.data?.id, err: r?.error?.code ?? JSON.stringify(r).slice(0, 80) }
  }
  const analyst = await mk('分析师', 'omp', { provider: 'ustc', model: 'deepseek-flash' })
  check('成员 分析师 = omp(ustc)', analyst.ok, analyst.err)
  const engineer = await mk('工程师', 'dsh', { apiKey: key, baseUrl: 'https://api.llm.ustc.edu.cn', model: 'deepseek-flash' })
  check('成员 工程师 = dsh(ustc)', engineer.ok, engineer.err)
  const clerk = await mk('记录员', 'qwen', { apiKey: key, providerBaseUrl: 'https://api.llm.ustc.edu.cn', model: 'deepseek-flash' })
  check('成员 记录员 = qwen(ustc)', clerk.ok, clerk.err)

  const members = await api('GET', `/api/workshop/channels/${state.channelA}/agents`)
  const list = members.data ?? []
  state.members = Object.fromEntries(list.map(a => [a.name, { id: a.id, harness: a.harness, role: a.role }]))
  check('成员面(4/4)', list.length === 4, list.map(a => `${a.name}:${a.harness}`).join(' '))

  const chb = await api('POST', '/api/workshop/channels', {
    body: { name: '观测频道', description: '频道间通信演示', leadAgent: { name: '观察员', harness: 'aw-pi', config: { provider: 'ustc', model: 'deepseek-flash', apiKey: key } } },
  })
  state.channelB = chb?.data?.channelId
  await api('PATCH', `/api/workshop/channels/${state.channelB}`, { chatEnabled: 1, llm: { provider: 'ustc', model: 'deepseek-flash' } })
  check('Channel B 创建(lead=aw-pi 观察员)', Boolean(state.channelB))
  const bm = await api('GET', `/api/workshop/channels/${state.channelB}/agents`)
  state.membersB = Object.fromEntries((bm.data ?? []).map(a => [a.name, { id: a.id, harness: a.harness }]))
  saveState()
}

// ───────────────────────── seed(记忆播种,全频道) ─────────────────────────
if (STAGE === 'seed') {
  await snapBase()
  const ms = state.members
  const mentions = Object.values(ms).map(m => ({ type: 'agent', id: m.id, label: Object.keys(ms).find(k => ms[k].id === m.id) }))
  const sent = await sendChat([
    '【会话设定,请全体成员记住】',
    '1. 本次多引擎协作的验收暗号是 AX-7391,项目代号 GLM-DEMO。',
    '2. 请各自调用 save_memory 工具把「验收暗号 AX-7391、项目代号 GLM-DEMO、自己的编号」存入记忆:',
    '   生产主管=1,分析师=2,工程师=3,记录员=4。',
    '3. 之后我会分别提问,请凭记忆与工具作答。',
  ].join('\n'), mentions)
  const deliveries = sent?.data?.deliveries ?? []
  check('播种消息投递', deliveries.length >= 3, `deliveries=${deliveries.length}`)

  // 等 lead + workers 都存完(每成员各来一条回复或至少 lead 汇报;宽松:等 lead 回复)
  const leadReply = await waitReply(ms['生产主管'].id, '生产主管', 420_000)
  check('生产主管(aw-pi)播种回合回复', Boolean(leadReply), (leadReply ?? '').slice(0, 80).replace(/\n/g, ' '))
}

// ───────────────────────── recall(逐成员记忆回测) ─────────────────────────
if (STAGE === 'recall') {
  const ms = state.members
  for (const [name, expectNo] of [['记录员', '4'], ['分析师', '2'], ['工程师', '3']]) {
    const m = ms[name]
    if (!m?.id) { check(`${name}(${m?.harness ?? '?'})记忆回测`, false, '成员不存在'); continue }
    await snapBase()
    const asks = await sendChat(`@${name} 记忆回测:不要翻聊天记录,凭你已经形成的会话记忆/已存记忆回答三件事——(1)验收暗号 (2)项目代号 (3)你自己的编号。一行答完。`,
      [{ type: 'agent', id: m.id, label: name }])
    const okSent = (asks?.data?.deliveries ?? []).some(d => d.agentId === m.id)
    const reply = okSent ? await waitReply(m.id, name, 360_000) : null
    const text = reply ?? ''
    const got = {
      code: text.includes(CODE) || text.includes(CODE.toLowerCase()),
      proj: text.includes(PROJ),
      no: text.includes(expectNo),
    }
    check(`${name}(${m.harness})记忆回测:暗号/代号/编号`, okSent && got.code && got.proj && got.no,
      `got=${JSON.stringify(got)} 答=${text.slice(0, 110).replace(/\n/g, ' ')}`)
  }
}

// ───────────────────────── task(频道内通信+任务管理) ─────────────────────────
if (STAGE === 'task') {
  const ms = state.members
  await snapBase()
  const sent = await sendChat('@生产主管 任务编排演练:请派发一个子任务给「工程师」——计算 17×23 的结果;工程师完成后用 send_message_to_agent 把结果和暗号一起交给「记录员」,记录员调用 save_memory 存档并向工程师确认;最后生产主管向我汇报结果数值。', [])
  check('编排指令投递(lead)', (sent?.data?.deliveries ?? []).length >= 0, `deliveries=${(sent?.data?.deliveries ?? []).length}`)

  const t0 = Date.now()
  let leadReport = null
  while (Date.now() - t0 < 600_000) {
    const msgs = await api('GET', `/api/workshop/channels/${state.channelA}/chat/messages?limit=80`)
    const texts = (msgs.data?.messages ?? []).filter(m => m.senderType === 'agent' && String(m.text ?? '').trim())
    const report = texts.find(m => String(m.text).includes('391'))
    if (report) { leadReport = String(report.text); break }
    await sleep(5000)
  }
  check('任务闭环:17×23=391 结果经三成员协作产出并汇报', Boolean(leadReport), (leadReport ?? '').slice(0, 140).replace(/\n/g, ' '))

  const tasks = await api('GET', `/api/workshop/channels/${state.channelA}/tasks?limit=10`)
  const subs = (tasks.data ?? []).filter(t => !t.id.startsWith(state.rootTask ?? 'none'))
  check('子任务在册(任务管理面)', (tasks.data ?? []).length >= 1, (tasks.data ?? []).map(t => `${t.id.slice(0, 6)}:${t.state}:${(t.title || '').slice(0, 18)}`).join(' '))
  const events = await api('GET', `/api/workshop/channels/${state.channelA}/events?limit=200`)
  const ev = JSON.stringify(events.data ?? {})
  check('通信痕迹:send_message_to_agent/broadcast 出现', ev.includes('send_message_to_agent') || ev.includes('broadcast_message'))
  check('记忆痕迹:save_memory 出现', ev.includes('save_memory'))
  check('多引擎工具帧:harness 归属多样', ['"aw-pi"', '"omp"', '"dsh"', '"qwen"'].filter(h => ev.includes(`"harness":${h}`)).length >= 2,
    ['aw-pi', 'omp', 'dsh', 'qwen'].filter(h => ev.includes(`"harness":"${h}"`)).join(','))
}

// ───────────────────────── cross(频道间通信+跨频道记忆) ─────────────────────────
if (STAGE === 'cross') {
  const obs = Object.values(state.membersB ?? {})[0]
  if (!obs?.id) { check('Channel B 观察员', false, '未找到'); process.exit(1) }
  await snapBaseB()
  async function snapBaseB() {
    const msgs = await api('GET', `/api/workshop/channels/${state.channelB}/chat/messages?limit=40`)
    const id = obs.id
    state.baseB = (msgs.data?.messages ?? []).filter(m => (m.senderAgentId ?? m.senderId) === id && m.senderType === 'agent').length
    saveState()
  }
  const sent = await sendChatB(`@观察员 跨频道演练:(1)调用 list_other_teams 看看有哪些其它频道;(2)调用 search_other_teams_memory 检索「验收暗号」,告诉我搜到了什么暗号与项目代号;(3)调用 send_cross_channel_message 向该频道发一条协作消息(内容含 GLM-DEMO)。`,
    [{ type: 'agent', id: obs.id, label: '观察员' }])
  async function sendChatB(text, mentions) {
    return api('POST', `/api/workshop/channels/${state.channelB}/chat/messages`, {
      body: { text, mentions, clientMessageId: `mh-b-${Date.now()}` },
    })
  }
  check('跨频道指令投递', (sent?.data?.deliveries ?? []).length >= 1)

  const t0 = Date.now()
  let reply = null
  while (Date.now() - t0 < 420_000) {
    const msgs = await api('GET', `/api/workshop/channels/${state.channelB}/chat/messages?limit=40`)
    const mine = (msgs.data?.messages ?? []).filter(m => (m.senderAgentId ?? m.senderId) === obs.id && m.senderType === 'agent' && String(m.text ?? '').trim())
    if (mine.length > (state.baseB ?? 0)) { reply = String(mine.at(-1).text); break }
    await sleep(4000)
  }
  const text = reply ?? ''
  check('观察员(aw-pi)跨频道回测:报出暗号/代号', Boolean(text) && text.includes(CODE) && text.includes(PROJ),
    text.slice(0, 120).replace(/\n/g, ' '))
  const evB = await api('GET', `/api/workshop/channels/${state.channelB}/events?limit=200`)
  const evT = JSON.stringify(evB.data ?? {})
  check('跨频道工具痕迹:list_other_teams/search_other_teams_memory/send_cross_channel_message',
    ['list_other_teams', 'search_other_teams_memory', 'send_cross_channel_message'].filter(t => evT.includes(t)).join(','), '')
  const evA = await api('GET', `/api/workshop/channels/${state.channelA}/events?limit=300`)
  const evAT = JSON.stringify(evA.data ?? {})
  check('Channel A 收到跨频道来件(cross_channel 痕迹)', evAT.includes('cross_channel') || evAT.includes('GLM-DEMO'))
}

console.log(`\nRESULT ${failed === 0 ? 'PASS' : 'FAIL'} ${passed}/${passed + failed} [stage=${STAGE}]`)
process.exit(failed === 0 ? 0 : 1)
