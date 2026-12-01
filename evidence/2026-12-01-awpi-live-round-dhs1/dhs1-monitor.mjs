/**
 * DHS-1 作业监控(单次快照):被控变量最新样本 / SP 当前值 / lead 队列 / HITL 待办 / 最新频道消息。
 * 用法:node dhs1-monitor.mjs
 */
import { readFileSync } from 'node:fs'

const BASE = process.env.AW_BASE ?? 'http://127.0.0.1:4401'
const TOKEN = process.env.AW_TOKEN ?? readFileSync('D:/tmp/aw-awpi-dhs-20261201/run/token', 'utf8').trim()
const CH = '5fd7cd33-7ccb-4891-8447-9a466c264273'

async function api(path) {
  const res = await fetch(`${BASE}${path}`, { headers: { authorization: `Bearer ${TOKEN}` } })
  return res.json().catch(() => ({}))
}

const daq = await api('/api/workshop/daq?limit=100')
const nodes = daq.data?.nodes ?? []
const byName = Object.fromEntries(nodes.map(n => [n.name, n.id]))
const to = Date.now()
const from = to - 120_000

async function lastSample(name) {
  const id = byName[name]
  if (!id) return `${name}:节点不在`
  const j = await api(`/api/workshop/daq/${id}/samples?from=${from}&to=${to}`)
  const arr = j.data?.points ?? []
  const last = Array.isArray(arr) ? arr.at(-1) : null
  return `${name}: ${last ? `${(last.avg ?? last.v ?? last.value)?.toFixed?.(2) ?? last.avg}°@${new Date(last.at ?? last.t ?? last.ts).toTimeString().slice(3, 8)}` : '无样本'} (${Array.isArray(arr) ? arr.length : '?'}桶/2min)`
}

for (const n of ['二次网供水温度', '二次网回水温度', '一次网流量', '换热功率']) console.log(await lastSample(n))

const dcw = await api('/api/workshop/dcw?limit=100')
const dnodes = (dcw.data?.nodes ?? []).filter(n => n.name.includes('SP'))
for (const n of dnodes) {
  const j = await fetch(`${BASE}/api/workshop/dcw/${n.id}/read`, { method: 'POST', headers: { 'content-type': 'application/json', 'authorization': `Bearer ${TOKEN}` }, body: '{}' }).then(r => r.json()).catch(() => ({}))
  const sv = j.data?.value ?? j.data?.sv ?? j.data?.current
  console.log(`${n.name}(写控): SV=${JSON.stringify(sv ?? j.data ?? '?').slice(0, 60)}`)
}

const q = await api(`/api/workshop/channels/${CH}/queue`)
const lead = (q.data ?? [])[0]
console.log(`lead: state=${lead?.state} queued=${lead?.queuedCount} done=${lead?.completedCount} tokens=${lead?.context?.usedTokens ?? '?'}(${lead?.context?.percent ?? 0}%)`)

const h = await api('/api/workshop/hitl/pending')
const pend = Array.isArray(h.data) ? h.data : (h.data?.items ?? [])
console.log(`HITL 待办: ${pend.length}${pend.length ? ' ' + pend.map(x => `${x.kind}:${String(x.id).slice(0, 10)}…`).join(' ') : ''}`)

const msgs = await api(`/api/workshop/channels/${CH}/chat/messages?limit=5`)
for (const m of (msgs.data?.messages ?? []).slice(-5)) {
  console.log(`msg[${(m.senderType ?? '?')}/${(m.senderAgentName ?? m.senderName ?? '?')}] ${String(m.text ?? '').slice(0, 130).replace(/\n/g, ' ⏎ ')}`)
}
const tasks = await api(`/api/workshop/channels/${CH}/tasks?limit=5`)
for (const t of (tasks.data ?? []).slice(-2)) console.log(`task ${t.id.slice(0, 8)} assignee=${t.assigneeId?.slice(0, 8)} title=${(t.title ?? '').slice(0, 30)}`)
