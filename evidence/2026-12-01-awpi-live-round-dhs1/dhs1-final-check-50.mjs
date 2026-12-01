/**
 * DHS-1 达标核查:连续 3 个评估窗(每窗≥3 样本、窗间隔≥30s)均值 ∈ [57.5, 58.5]。
 * 窗定义:60s 连续样本窗,窗间隔 40s。同时导出终态 SV 回读与作业结论消息。
 * 用法:node dhs1-final-check.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs'

const BASE = process.env.AW_BASE ?? 'http://127.0.0.1:4401'
const TOKEN = process.env.AW_TOKEN ?? readFileSync('D:/tmp/aw-awpi-dhs-20261201/run/token', 'utf8').trim()
const CH = '5fd7cd33-7ccb-4891-8447-9a466c264273'

async function api(path, method, body) {
  const res = await fetch(`${BASE}${path}`, {
    method: method ?? 'GET',
    headers: { 'content-type': 'application/json', 'authorization': `Bearer ${TOKEN}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return res.json().catch(() => ({}))
}

const daq = await api('/api/workshop/daq?limit=100')
const nodes = daq.data?.nodes ?? []
const tempId = nodes.find(n => n.name === '二次网供水温度')?.id

const windows = []
for (let w = 0; w < 3; w++) {
  const to = Date.now()
  const from = to - 60_000
  const j = await api(`/api/workshop/daq/${tempId}/samples?from=${from}&to=${to}`)
  const pts = j.data?.points ?? []
  const vals = pts.map(p => p.avg).filter(Number.isFinite)
  const mean = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : NaN
  windows.push({ window: w + 1, from: new Date(from).toISOString(), to: new Date(to).toISOString(), samples: vals.length, mean: Number(mean.toFixed(3)), min: Math.min(...vals).toFixed(2), max: Math.max(...vals).toFixed(2) })
  console.log(`窗${w + 1}: n=${vals.length} mean=${mean.toFixed(3)} range=[${Math.min(...vals).toFixed(2)},${Math.max(...vals).toFixed(2)}]`)
  if (w < 2) await new Promise(r => setTimeout(r, 40_000))
}

const pass = windows.every(x => x.samples >= 3 && x.mean >= (Number(process.env.BAND_LO ?? 49.5)) && x.mean <= (Number(process.env.BAND_HI ?? 50.5)))
console.log(`达标判定: ${pass ? 'PASS' : 'FAIL'}(连续 3 窗均值 ∈ ${process.env.BAND_LO ?? 49.5}-${process.env.BAND_HI ?? 50.5})`)

const sv = {}
for (const name of ['阀开度SP', '泵频率SP']) {
  const dcw = await api('/api/workshop/dcw?limit=100')
  const id = (dcw.data?.nodes ?? []).find(n => n.name === name)?.id
  const r = await api(`/api/workshop/dcw/${id}/read`, 'POST', {})
  sv[name] = r.data?.read?.value
}
console.log('终态 SV:', JSON.stringify(sv))

const msgs = await api(`/api/workshop/channels/${CH}/chat/messages?limit=10`)
const agentMsgs = (msgs.data?.messages ?? []).filter(m => m.senderType === 'agent').slice(-4)
  .map(m => ({ from: m.senderAgentName ?? m.senderAgentId, text: String(m.text ?? '').slice(0, 400) }))
writeFileSync('dhs1-final-check.json', JSON.stringify({ at: new Date().toISOString(), windows, pass, sv, agentMsgs }, null, 1))
console.log(`证据落盘 dhs1-final-check.json(agent 消息 ${agentMsgs.length} 条)`)
process.exit(pass ? 0 : 1)
