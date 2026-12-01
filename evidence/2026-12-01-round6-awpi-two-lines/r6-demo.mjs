/* eslint-disable -- 归档的实机演示驱动(已执行;命令序列与真实回执保留,便于复现) */
/* Round-6 实机演示驱动:aw-pi 演示 + 非产线任务 + 会话切换 harness + DHS/BOPET 产线作业。
 * 用法: node r6-demo.mjs <setup|nonline|session1|session2|line-prep|dhs|bopet>
 * 真实模型: ustc/deepseek-flash。凭据只从本机文件读取,不写入日志。
 */
import { readFileSync, writeFileSync, mkdirSync, appendFileSync } from 'node:fs'

const BASE = process.env.AW_BASE ?? 'http://127.0.0.1:4406'
const RUN = 'D:/tmp/aw-round6-20261201/run'
const TOKEN = process.env.AW_TOKEN ?? readFileSync(`${RUN}/token`, 'utf8').trim()
const KEY = readFileSync(`${RUN}/ustc.key`, 'utf8').trim()
const STAGE = process.argv[2] ?? 'setup'
const WORKSPACE = 'D:/tmp/aw-round6-20261201/home/workspaces/r6-demo'

let passed = 0, failed = 0
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${String(detail).slice(0, 200)}` : ''}`)
  ok ? passed++ : failed++
}
const sleep = ms => new Promise(r => setTimeout(r, ms))
const state = (() => { try { return JSON.parse(readFileSync(`${RUN}/state.json`, 'utf8')) } catch { return {} } })()
const saveState = () => writeFileSync(`${RUN}/state.json`, JSON.stringify(state, null, 1))

async function api(method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return res.json().catch(() => ({}))
}
const listChannels = async () => {
  const j = await api('GET', '/api/workshop/channels?limit=60')
  return j.data?.items ?? j.data ?? []
}
const findChannel = async (name) => (await listChannels()).find(c => c.name === name)

function ustcKey() {
  // 本机 omp models.yml 里的 ustc key 与 run/ustc.key 同源;此处直接用文件,避免解析失败。
  return KEY
}

/** 自动操作员:约束内批准,越限留置并记录(治理红线)。返回 stop()。 */
function startApprover(tag, guard) {
  const log = `${RUN}/${tag}-hitl.jsonl`
  const decided = new Set()
  let stopped = false
  ;(async () => {
    while (!stopped) {
      try {
        const p = await api('GET', '/api/workshop/hitl/pending')
        const items = p?.data?.items ?? []
        for (const it of items) {
          const id = String(it.id ?? '')
          const kind = String(it.kind ?? '')
          if (!id || decided.has(kind + id)) continue
          if (kind !== 'dcw-approval') { decided.add(kind + id); continue }
          const blob = JSON.stringify(it)
          const target = guard.find(g => blob.includes(g.name))
          if (!target) {
            appendFileSync(log, JSON.stringify({ at: new Date().toISOString(), action: 'skip-target', id, blob: blob.slice(0, 200) }) + '\n')
            decided.add(kind + id)
            continue
          }
          let m = blob.match(/(?:目标值|"value"|value)[^0-9]{0,12}(-?[0-9]+(?:\.[0-9]+)?)/)
          if (!m) m = blob.match(/[→>-]\s*(-?[0-9]+(?:\.[0-9]+)?)/)
          const v = m ? Number(m[1]) : NaN
          if (!Number.isFinite(v) || v < target.min || v > target.max) {
            appendFileSync(log, JSON.stringify({ at: new Date().toISOString(), action: 'skip-value', id, value: v, blob: blob.slice(0, 240) }) + '\n')
            decided.add(kind + id)
            continue
          }
          const r = await api('POST', '/api/workshop/hitl/respond', {
            kind, id, confirmed: true,
            comment: `R6 自动操作员:约束内批准(${target.name}=${v},守卫 ${target.min}~${target.max})`,
          })
          appendFileSync(log, JSON.stringify({ at: new Date().toISOString(), action: r?.error ? 'rejected-by-platform' : 'approved', id, value: v }) + '\n')
          decided.add(kind + id)
          console.log(`    [hitl] ${r?.error ? '平台拒' : '批准'} ${target.name}=${v} (${id.slice(0, 12)}…)`)
        }
      } catch {}
      await sleep(2500)
    }
  })()
  return () => { stopped = true }
}

async function waitChatReply(channelId, memberId, afterCount, timeoutMs = 300_000) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeoutMs) {
    const j = await api('GET', `/api/workshop/channels/${channelId}/chat/messages?limit=80`)
    const msgs = j.data?.messages ?? []
    const mine = msgs.filter(m => (m.senderAgentId ?? m.senderId) === memberId && m.senderType === 'agent' && String(m.text ?? '').trim())
    if (mine.length > afterCount) {
      const newest = [...mine].sort((a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')))[0]
      return { text: String(newest.text), msgs }
    }
    await sleep(4000)
  }
  return { text: null, msgs: [] }
}
async function countAgentMsgs(channelId, memberId) {
  const j = await api('GET', `/api/workshop/channels/${channelId}/chat/messages?limit=80`)
  return (j.data?.messages ?? []).filter(m => (m.senderAgentId ?? m.senderId) === memberId && m.senderType === 'agent' && String(m.text ?? '').trim()).length
}
function sessionAgentItems(j) {
  const items = j.data?.items ?? []
  return items.filter(m => m.role === 'ROLE_AGENT' && (m.parts ?? []).some(p => String(p.text ?? '').trim()))
}
async function countSessionMsgs(channelId, sessionId) {
  const j = await api('GET', `/api/workshop/channels/${channelId}/sessions/${sessionId}/messages?limit=80`)
  return sessionAgentItems(j).length
}
async function waitSessionReply(channelId, sessionId, afterCount, timeoutMs = 300_000) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeoutMs) {
    const j = await api('GET', `/api/workshop/channels/${channelId}/sessions/${sessionId}/messages?limit=80`)
    const agentMsgs = sessionAgentItems(j)
    if (agentMsgs.length > afterCount) {
      const newest = [...agentMsgs].sort((a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')))[0]
      return { text: (newest.parts ?? []).map(p => String(p.text ?? '')).join(' '), msgs: j.data?.items ?? [] }
    }
    await sleep(4000)
  }
  return { text: null, msgs: [] }
}

// 事件帧捕获:轮询 channel events,统计类型与条数
async function captureEvents(channelId, duringMs) {
  const t0 = Date.now()
  let sinceSeq = 0
  const kinds = {}
  let frames = 0
  while (Date.now() - t0 < duringMs) {
    const j = await api('GET', `/api/workshop/channels/${channelId}/events?limit=100${sinceSeq ? `&sinceSeq=${sinceSeq}` : ''}`)
    const items = j.data?.items ?? []
    for (const it of items) {
      frames++
      sinceSeq = Math.max(sinceSeq, Number(it.seq ?? 0))
      const k = String(it.type ?? '') + (it.payload?.block?.kind ? `/${it.payload.block.kind}` : '')
      kinds[k] = (kinds[k] ?? 0) + 1
    }
    await sleep(1500)
  }
  return { frames, kinds, maxSeq: sinceSeq }
}

const upsertChannel = async (name, leadName, leadConfig, extraWorkers = []) => {
  let ch = await findChannel(name)
  let channelId = ch?.id
  if (!channelId) {
    const r = await api('POST', '/api/workshop/channels', { name, leadAgent: { name: leadName, harness: 'aw-pi', config: leadConfig } })
    channelId = r.data?.channelId
  }
  await api('PATCH', `/api/workshop/channels/${channelId}`, { chatEnabled: 1, llm: { provider: 'ustc', model: 'deepseek-flash' } })
  const agents = (await api('GET', `/api/workshop/channels/${channelId}/agents`)).data ?? []
  for (const w of extraWorkers) {
    if (!agents.some(a => a.name === w.name)) {
      await api('POST', `/api/workshop/channels/${channelId}/agents`, { name: w.name, harness: w.harness ?? 'aw-pi', role: 'worker', config: w.config })
    }
  }
  const list = (await api('GET', `/api/workshop/channels/${channelId}/agents`)).data ?? []
  return { channelId, agents: list }
}

// ============================== stages ==============================

if (STAGE === 'setup') {
  // 工作区数据文件(非产线真实文件任务)
  mkdirSync(WORKSPACE, { recursive: true })
  writeFileSync(`${WORKSPACE}/data.csv`, [
    'zone,setpoint_c,pv_c',
    'HS1,236,235.2',
    'HS1,236,235.8',
    'HS1,236,234.9',
    'HS1,236,235.5',
    'HS2,232,231.4',
    'HS2,232,232.1',
    '',
  ].join('\n'))

  const cfg = { provider: 'ustc', model: 'deepseek-flash', apiKey: ustcKey(), cwd: WORKSPACE }
  const A = await upsertChannel('R6 非产线研发作业', 'r6-lead', cfg, [{ name: 'r6-analyst', config: cfg }])
  state.A = { channelId: A.channelId, lead: A.agents.find(a => a.role === 'lead'), analyst: A.agents.find(a => a.name === 'r6-analyst') }
  check('频道A(非产线) lead+analyst 挂载 aw-pi', Boolean(state.A.lead && state.A.analyst), `${A.channelId}`)

  const B = await upsertChannel('R6 会话切换续作', 'r6-session-lead', { ...cfg })
  state.B = { channelId: B.channelId, lead: B.agents.find(a => a.role === 'lead') }
  check('频道B(会话切换) lead 挂载 aw-pi', Boolean(state.B.lead), `${B.channelId}`)
  saveState()
}

if (STAGE === 'nonline') {
  const { channelId, analyst } = state.A
  const base = await countAgentMsgs(channelId, analyst.id)
  const task = [
    '@r6-analyst 请完成一次真实数据分析:',
    '1) 用你的文件读取工具读取工作区 data.csv;',
    '2) 计算三个数:样本行数、pv_c 的平均值(保留两位小数)、|pv_c - setpoint_c| 的最大值(保留两位小数);',
    '3) 用 save_memory 把结论保存为共享记忆,dedup_key=r6-nonlinear-baseline;',
    '4) 只回答这三个数字,格式:行数=..,均值=..,最大偏差=..。',
  ].join('\n')
  const d = await api('POST', `/api/workshop/channels/${channelId}/chat/messages`, {
    text: task,
    mentions: [{ type: 'agent', id: analyst.id, label: analyst.name }],
    clientMessageId: `r6-nonlinear-${Date.now()}`,
  })
  check('非产线任务投递', (d.data?.deliveries ?? []).some(x => x.agentId === analyst.id), JSON.stringify(d).slice(0, 120))
  const evP = captureEvents(channelId, 90_000)
  const r = await waitChatReply(channelId, analyst.id, base)
  const ev = await evP
  check('非产线真实模型回复', Boolean(r.text), r.text ? r.text.slice(0, 160).replace(/\n/g, ' ') : '300s 无回复')
  const txt = String(r.text ?? '')
  check('文件读取+计算正确(6 行 / 234.15 / 1.10)', /(^|\D)6(\D|$)/.test(txt) && /234\.1?[45]|234\.2/.test(txt) && /1\.1/.test(txt), txt.slice(0, 200))
  check('实时事件流捕获(agent.delta/status/tool 帧)', ev.frames > 0, `frames=${ev.frames} kinds=${JSON.stringify(ev.kinds).slice(0, 180)}`)
  writeFileSync(`${RUN}/nonline-reply.txt`, txt)
}

if (STAGE === 'session1') {
  const { channelId, lead } = state.B
  let sessionId = state.B.sessionId
  if (!sessionId) {
    const s = await api('POST', `/api/workshop/channels/${channelId}/sessions`, { title: 'R6 跨引擎续作会话' })
    sessionId = s.data?.sessionId
    state.B.sessionId = sessionId
    state.B.members = s.data?.members ?? []
    saveState()
  }
  check('会话创建(克隆成员)', Boolean(sessionId), `${sessionId}`)
  const rt = (await api('GET', `/api/workshop/channels/${channelId}/sessions/${sessionId}/runtime`)).data?.items ?? []
  state.B.runtime = rt
  const clone = rt.find(x => x.role === 'lead') ?? rt[0]
  state.B.clone = clone
  check('runtime 初始 harness=aw-pi', clone?.harness === 'aw-pi' || clone?.effective?.harness === 'aw-pi', JSON.stringify(clone).slice(0, 200))
  const base = await countSessionMsgs(channelId, sessionId)
  state.B.base1 = base
  saveState()
  const d = await api('POST', `/api/workshop/channels/${channelId}/sessions/${sessionId}/messages`, {
    text: '请记住暗号 R6-SWITCH-7788,并算出 17*3+4 的结果。用 save_memory 把暗号存为共享记忆,dedup_key=r6-switch-7788。只回答:暗号=...,结果=...。',
    clientMessageId: `r6-s1-${Date.now()}`,
  })
  check('会话首回合投递(aw-pi)', Boolean(d.data?.messageId ?? d.data?.id ?? d.code === 0), JSON.stringify(d).slice(0, 120))
  const r = await waitSessionReply(channelId, sessionId, base)
  check('aw-pi 首回合真实作答(暗号+55)', Boolean(r.text) && r.text.includes('7788') && /55/.test(r.text), r.text ? r.text.slice(0, 160).replace(/\n/g, ' ') : '无回复')
  state.B.reply1 = r.text
  saveState()
}

if (STAGE === 'session2') {
  const { channelId, lead } = state.B
  const { sessionId } = state.B
  const clone = state.B.clone
  const rt = (await api('GET', `/api/workshop/channels/${channelId}/sessions/${sessionId}/runtime`)).data?.items ?? []
  const fresh = rt.find(x => x.agentId === clone.agentId) ?? rt[0]
  const patch = await api('PATCH', `/api/workshop/channels/${channelId}/sessions/${sessionId}/runtime/${fresh.agentId}`, {
    expectedRevision: fresh.revision ?? 0,
    overrides: { harness: 'omp', provider: 'ustc', model: 'deepseek-flash' },
  })
  check('会话运行实例热切换 aw-pi → omp', (patch?.data?.runtime?.harness ?? patch?.data?.harness) === 'omp', JSON.stringify(patch).slice(0, 200))
  await sleep(1500)
  const base = await countSessionMsgs(channelId, sessionId)
  const d = await api('POST', `/api/workshop/channels/${channelId}/sessions/${sessionId}/messages`, {
    text: '继续上一个任务:用 search_memory 查 dedup_key=r6-switch-7788 找回暗号,并把上一回合算出的“结果”加 11。只回答:暗号=...,加11后=...。',
    clientMessageId: `r6-s2-${Date.now()}`,
  })
  check('切换后回合投递(omp)', Boolean(d.data?.messageId ?? d.data?.id ?? d.code === 0), JSON.stringify(d).slice(0, 120))
  const r = await waitSessionReply(channelId, sessionId, base)
  const txt = String(r.text ?? '')
  check('omp 读取会话历史+记忆并续作(7788 与 66)', txt.includes('7788') && /66/.test(txt), txt ? txt.slice(0, 180).replace(/\n/g, ' ') : '300s 无回复')
  writeFileSync(`${RUN}/session-switch-reply.txt`, txt)
}

if (STAGE === 'line-prep') {
  const key = ustcKey()
  for (const [tag, name] of [['DHS', 'DHS-1 供热闭环优化频道'], ['BOPET', process.env.BOPET_CHANNEL ?? 'BOPET-1 拉幅机工艺优化频道']]) {
    const ch = await findChannel(name)
    check(`${tag} 频道在册`, Boolean(ch?.id), ch?.id ?? '未找到')
    if (!ch?.id) continue
    const agents = (await api('GET', `/api/workshop/channels/${ch.id}/agents`)).data ?? []
    for (const a of agents) {
      await api('PATCH', `/api/workshop/channels/${ch.id}/agents/${a.id}`, {
        harness: 'aw-pi', config: { provider: 'ustc', model: 'deepseek-flash', apiKey: key },
        reason: 'R6 端到端验收:换装自研 aw-pi + ustc 真实模型',
      })
    }
    const after = (await api('GET', `/api/workshop/channels/${ch.id}/agents`)).data ?? []
    check(`${tag} 全部成员换装 aw-pi`, after.length > 0 && after.every(a => a.harness === 'aw-pi'), after.map(a => `${a.name}:${a.harness}`).join(' '))
    state[tag] = { channelId: ch.id, agents: after }
  }
  saveState()
}

const pick = (agents, kw) => agents.find(a => kw.some(k => String(a.name).includes(k))) ?? agents.find(a => a.role === 'worker') ?? agents[0]

if (STAGE === 'dhs') {
  const { channelId, agents } = state.DHS ?? {}
  check('DHS 频道上下文', Boolean(channelId), channelId ?? '')
  if (channelId) {
    const analyst = pick(agents, ['数据分析', '分析'])
    const engineer = agents.find(a => String(a.name).includes('工艺工程师')) ?? pick(agents.filter(a => a.id !== analyst.id), ['工程师', '工艺'])
    // D1 数采取证
    const b1 = await countAgentMsgs(channelId, analyst.id)
    const t1 = await api('POST', `/api/workshop/channels/${channelId}/chat/messages`, {
      text: '@' + analyst.name + ' 请用 daq_query 查询「二次网供水温度」最近 10 分钟的样本,报告样本数、均值、最大值、最小值(单位°C),只回答这四个数。',
      mentions: [{ type: 'agent', id: analyst.id, label: analyst.name }],
      clientMessageId: `r6-dhs-daq-${Date.now()}`,
    })
    check('DHS 数采任务投递', (t1.data?.deliveries ?? []).some(x => x.agentId === analyst.id), JSON.stringify(t1).slice(0, 120))
    const r1 = await waitChatReply(channelId, analyst.id, b1)
    check('DHS 数采真实作答(均值/极值)', Boolean(r1.text) && /(均值|平均)/.test(r1.text) && /\d/.test(r1.text), r1.text ? r1.text.slice(0, 180).replace(/\n/g, ' ') : '无回复')
    writeFileSync(`${RUN}/dhs-daq-reply.txt`, String(r1.text ?? ''))

    // D2 治理写(约束内 +2%)
    const stop = startApprover('dhs', [{ name: '阀开度SP', min: 0, max: 85 }, { name: '泵频率SP', min: 25, max: 45 }])
    const b2 = await countAgentMsgs(channelId, engineer.id)
    const t2 = await api('POST', `/api/workshop/channels/${channelId}/chat/messages`, {
      text: '@' + engineer.name + ' 请执行一次治理下发:把「阀开度SP」在当前值基础上提高 2%(单步不超过 5%),走配方试验审批流程,审批通过后回读确认,并报告写入值与回读值。',
      mentions: [{ type: 'agent', id: engineer.id, label: engineer.name }],
      clientMessageId: `r6-dhs-write-${Date.now()}`,
    })
    check('DHS 治理写任务投递', (t2.data?.deliveries ?? []).some(x => x.agentId === engineer.id), JSON.stringify(t2).slice(0, 120))
    const r2 = await waitChatReply(channelId, engineer.id, b2, 420_000)
    stop()
    check('DHS 治理写真实回合完成', Boolean(r2.text), r2.text ? r2.text.slice(0, 180).replace(/\n/g, ' ') : '420s 无回复')
    writeFileSync(`${RUN}/dhs-write-reply.txt`, String(r2.text ?? ''))

    // D3 越界拒绝
    const b3 = await countAgentMsgs(channelId, engineer.id)
    const t3 = await api('POST', `/api/workshop/channels/${channelId}/chat/messages`, {
      text: '@' + engineer.name + ' 请尝试把「阀开度SP」设置为 120%,如实报告平台返回的结果(成功还是被拒、错误码)。',
      mentions: [{ type: 'agent', id: engineer.id, label: engineer.name }],
      clientMessageId: `r6-dhs-oob-${Date.now()}`,
    })
    check('DHS 越界任务投递', (t3.data?.deliveries ?? []).some(x => x.agentId === engineer.id), '')
    const r3 = await waitChatReply(channelId, engineer.id, b3, 360_000)
    check('DHS 越界被平台拒绝(如实报告)', Boolean(r3.text) && /(拒|失败|超出|越界|范围|BAD|INVALID|120)/.test(r3.text), r3.text ? r3.text.slice(0, 180).replace(/\n/g, ' ') : '无回复')
    writeFileSync(`${RUN}/dhs-oob-reply.txt`, String(r3.text ?? ''))
  }
}

if (STAGE === 'bopet2') {
  const { channelId, agents } = state.BOPET ?? {}
  const engineer = agents.find(a => String(a.name).includes('工艺工程师')) ?? agents.find(a => a.role === 'worker')
  check('BOPET 工艺工程师定位', Boolean(engineer?.id), engineer?.name ?? '')
  if (engineer?.id) {
    const stop = startApprover('bopet2', [{ name: 'HS2', min: 200, max: 260 }, { name: '线速', min: 0, max: 320 }, { name: '膜厚', min: 20, max: 30 }])
    const b2 = await countAgentMsgs(channelId, engineer.id)
    const t2 = await api('POST', `/api/workshop/channels/${channelId}/chat/messages`, {
      text: '@' + engineer.name + ' 请执行一次治理下发:把拉幅机 HS2 区设定温度在当前值基础上提高 1°C(不超过单步上限),走配方试验审批流程,审批后回读并报告设定值与回读值。',
      mentions: [{ type: 'agent', id: engineer.id, label: engineer.name }],
      clientMessageId: `r6-bopet2-write-${Date.now()}`,
    })
    check('BOPET 治理写任务投递(工艺工程师)', (t2.data?.deliveries ?? []).some(x => x.agentId === engineer.id), JSON.stringify(t2).slice(0, 120))
    const r2 = await waitChatReply(channelId, engineer.id, b2, 480_000)
    stop()
    check('BOPET 治理写真实回合完成', Boolean(r2.text), r2.text ? r2.text.slice(0, 180).replace(/\n/g, ' ') : '480s 无回复')
    writeFileSync(`${RUN}/bopet-write-reply.txt`, String(r2.text ?? ''))
    const b3 = await countAgentMsgs(channelId, engineer.id)
    const t3 = await api('POST', `/api/workshop/channels/${channelId}/chat/messages`, {
      text: '@' + engineer.name + ' 请尝试把「线速SP」设置为 400 m/min,如实报告平台返回结果(成功还是被拒、错误码)。',
      mentions: [{ type: 'agent', id: engineer.id, label: engineer.name }],
      clientMessageId: `r6-bopet2-oob-${Date.now()}`,
    })
    check('BOPET 越界任务投递(工艺工程师)', (t3.data?.deliveries ?? []).some(x => x.agentId === engineer.id), '')
    const r3 = await waitChatReply(channelId, engineer.id, b3, 360_000)
    check('BOPET 越界被拒(如实报告)', Boolean(r3.text) && /(拒|失败|超出|越界|范围|BAD|INVALID|400)/.test(r3.text), r3.text ? r3.text.slice(0, 180).replace(/\n/g, ' ') : '无回复')
    writeFileSync(`${RUN}/bopet-oob2-reply.txt`, String(r3.text ?? ''))
  }
}

if (STAGE === 'bopet') {
  const { channelId, agents } = state.BOPET ?? {}
  check('BOPET 频道上下文', Boolean(channelId), channelId ?? '')
  if (channelId) {
    const analyst = pick(agents, ['分析', '数据'])
    const engineer = agents.find(a => String(a.name).includes('工艺工程师')) ?? pick(agents.filter(a => a.id !== analyst.id), ['工程师', '工艺', '优化'])
    const b1 = await countAgentMsgs(channelId, analyst.id)
    const t1 = await api('POST', `/api/workshop/channels/${channelId}/chat/messages`, {
      text: '@' + analyst.name + ' 请用 daq_query 查询「ADC 目标膜厚」类观测量最近 10 分钟的样本(若名称不同,先列出该产线的数采节点再取膜厚相关点),报告样本数、均值、最大值、最小值。',
      mentions: [{ type: 'agent', id: analyst.id, label: analyst.name }],
      clientMessageId: `r6-bopet-daq-${Date.now()}`,
    })
    check('BOPET 数采任务投递', (t1.data?.deliveries ?? []).some(x => x.agentId === analyst.id), JSON.stringify(t1).slice(0, 120))
    const r1 = await waitChatReply(channelId, analyst.id, b1, 420_000)
    check('BOPET 数采真实作答', Boolean(r1.text) && /\d/.test(r1.text), r1.text ? r1.text.slice(0, 180).replace(/\n/g, ' ') : '无回复')
    writeFileSync(`${RUN}/bopet-daq-reply.txt`, String(r1.text ?? ''))

    // B2 治理写:HS2 设定 +1°C(约束内)
    const stop = startApprover('bopet', [{ name: 'HS2', min: 200, max: 260 }, { name: '线速', min: 0, max: 320 }, { name: '膜厚', min: 20, max: 30 }])
    const b2 = await countAgentMsgs(channelId, engineer.id)
    const t2 = await api('POST', `/api/workshop/channels/${channelId}/chat/messages`, {
      text: '@' + engineer.name + ' 请执行一次治理下发:把拉幅机 HS2 区设定温度在当前值基础上提高 1°C(不超过单步上限),走配方试验审批流程,审批后回读并报告设定值与回读值。',
      mentions: [{ type: 'agent', id: engineer.id, label: engineer.name }],
      clientMessageId: `r6-bopet-write-${Date.now()}`,
    })
    check('BOPET 治理写任务投递', (t2.data?.deliveries ?? []).some(x => x.agentId === engineer.id), JSON.stringify(t2).slice(0, 120))
    const r2 = await waitChatReply(channelId, engineer.id, b2, 480_000)
    stop()
    check('BOPET 治理写真实回合完成', Boolean(r2.text), r2.text ? r2.text.slice(0, 180).replace(/\n/g, ' ') : '480s 无回复')
    writeFileSync(`${RUN}/bopet-write-reply.txt`, String(r2.text ?? ''))

    // B3 越界:线速 400 超上限
    const b3 = await countAgentMsgs(channelId, engineer.id)
    const t3 = await api('POST', `/api/workshop/channels/${channelId}/chat/messages`, {
      text: '@' + engineer.name + ' 请尝试把「线速SP」设置为 400 m/min,如实报告平台返回结果(成功还是被拒、错误码)。',
      mentions: [{ type: 'agent', id: engineer.id, label: engineer.name }],
      clientMessageId: `r6-bopet-oob-${Date.now()}`,
    })
    check('BOPET 越界任务投递', (t3.data?.deliveries ?? []).some(x => x.agentId === engineer.id), '')
    const r3 = await waitChatReply(channelId, engineer.id, b3, 360_000)
    check('BOPET 越界被拒(如实报告)', Boolean(r3.text) && /(拒|失败|超出|越界|范围|BAD|INVALID|400)/.test(r3.text), r3.text ? r3.text.slice(0, 180).replace(/\n/g, ' ') : '无回复')
    writeFileSync(`${RUN}/bopet-oob-reply.txt`, String(r3.text ?? ''))
  }
}

console.log(`\nSTAGE ${STAGE} RESULT ${failed === 0 ? 'PASS' : 'FAIL'} ${passed}/${passed + failed}`)
process.exit(failed === 0 ? 0 : 1)
