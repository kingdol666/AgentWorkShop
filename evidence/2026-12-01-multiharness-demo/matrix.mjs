/* eslint-disable @stylistic/max-statements-per-line -- 归档的实机演示/矩阵脚本(已执行完毕,保留复现能力;
   压缩语句便于现场快速编写,未按产品代码规范排版) */
/**
 * harness 兼容矩阵实机验证:对每个引擎创建频道成员并 @ 提问,真实模型应答即通过。
 * 覆盖:aw-pi(进程内原生)/omp/dsh/goose/qwen(ustc);claude 等锁原生凭据的引擎只核可用性面。
 * 用法:AW_BASE=http://127.0.0.1:4403 node matrix.mjs
 */
import { readFileSync } from 'node:fs'

const BASE = process.env.AW_BASE ?? 'http://127.0.0.1:4403'
const TOK = readFileSync('D:/tmp/aw-multiharness-20261201/run/token', 'utf8').trim()
const KEY = readFileSync('D:/tmp/aw-multiharness-20261201/run/ustc.key', 'utf8').trim()

let pass = 0, fail = 0
const ok = (n, c, d = '') => { console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${d ? ` — ${d}` : ''}`); c ? pass++ : fail++ }
const sleep = ms => new Promise(r => setTimeout(r, ms))
const api = async (m, p, b) => (await fetch(`${BASE}${p}`, { method: m, headers: { 'content-type': 'application/json', 'authorization': `Bearer ${TOK}` }, body: b === undefined ? undefined : JSON.stringify(b) })).json().catch(() => ({}))

// 可用性面
const hs = await api('GET', '/api/workshop/harnesses')
const avail = (hs.data?.harnesses ?? []).filter(h => h.available).map(h => h.id)
ok('可用性面:15 引擎全部 available', avail.length === 15, avail.join(','))

// 实机回合:每引擎一个成员
const ENGINES = [
  { id: 'aw-pi', cfg: { provider: 'ustc', model: 'deepseek-flash', apiKey: KEY } },
  { id: 'omp', cfg: { provider: 'ustc', model: 'deepseek-flash' } },
  { id: 'dsh', cfg: { apiKey: KEY, baseUrl: 'https://api.llm.ustc.edu.cn', model: 'deepseek-flash' } },
  { id: 'goose', cfg: { provider: 'openai', model: 'deepseek-flash', apiKey: KEY, providerHost: 'https://api.llm.ustc.edu.cn', providerBasePath: '/v1/chat/completions' } },
  { id: 'qwen', cfg: { apiKey: KEY, providerBaseUrl: 'https://api.llm.ustc.edu.cn', model: 'deepseek-flash' } },
]

const ch = await api('POST', '/api/workshop/channels', { name: `matrix-${Date.now()}`, leadAgent: { name: 'm-lead', harness: 'mock', config: { delayMs: 50 } } })
const CA = ch.data?.channelId
await api('PATCH', `/api/workshop/channels/${CA}`, { chatEnabled: 1 })

for (const eng of ENGINES) {
  const m = await api('POST', `/api/workshop/channels/${CA}/agents`, { name: `${eng.id}-w`, harness: eng.id, role: 'worker', config: eng.cfg })
  ok(`${eng.id} 成员挂载`, Boolean(m.data?.id), m.error?.code ?? '')
}
// 回读 harness 面
const list = (await api('GET', `/api/workshop/channels/${CA}/agents`)).data ?? []
ok('成员回读 harness 一致', ENGINES.every(e => list.some(a => a.name === `${e.id}-w` && a.harness === e.id)), list.map(a => `${a.name}:${a.harness}`).join(' '))

// 逐引擎 @ 提问(串行,避免限速)
for (const eng of ENGINES) {
  const member = list.find(a => a.name === `${eng.id}-w`)
  const ask = await api('POST', `/api/workshop/channels/${CA}/chat/messages`, {
    text: `@${eng.id}-w 只回答一个数字:${eng.id === 'aw-pi' ? '1' : eng.id === 'omp' ? '2' : eng.id === 'dsh' ? '3' : eng.id === 'goose' ? '4' : '5'} 加 10 等于多少?`,
    mentions: [{ type: 'agent', id: member.id, label: `${eng.id}-w` }],
    clientMessageId: `mx-${eng.id}-${Date.now()}`,
  })
  if (!(ask.data?.deliveries ?? []).some(d => d.agentId === member.id)) { ok(`${eng.id} 真实回合`, false, '投递失败'); continue }
  const t0 = Date.now()
  let reply = null
  while (Date.now() - t0 < 180_000) {
    await sleep(4000)
    const msgs = (await api('GET', `/api/workshop/channels/${CA}/chat/messages?limit=20`)).data?.messages ?? []
    const mine = msgs.filter(x => (x.senderAgentId ?? x.senderId) === member.id && x.senderType === 'agent' && String(x.text ?? '').trim())
    if (mine.length) { reply = String(mine.at(-1).text); break }
  }
  ok(`${eng.id} 真实回合作答`, Boolean(reply), reply ? `${Math.round((Date.now() - t0) / 1000)}s: ${reply.slice(0, 60).replace(/\n/g, ' ')}` : '180s 无回复')
}

console.log(`\nMATRIX RESULT ${fail === 0 ? 'PASS' : 'FAIL'} ${pass}/${pass + fail}`)
process.exit(fail === 0 ? 0 : 1)
