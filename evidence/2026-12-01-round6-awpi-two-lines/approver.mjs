/* eslint-disable -- 归档的实机演示驱动(已执行;命令序列与真实回执保留,便于复现) */
/* 约束内自动操作员(演示守卫):只批准目标在工艺运行区间内的 dcw-approval 卡,其余留置并记录。
 * 用法: node approver.mjs <tag> <seconds>
 */
import { readFileSync, appendFileSync } from 'node:fs'

const BASE = process.env.AW_BASE ?? 'http://127.0.0.1:4406'
const RUN = 'D:/tmp/aw-round6-20261201/run'
const TOKEN = readFileSync(`${RUN}/token`, 'utf8').trim()
const TAG = process.argv[2] ?? 'approver'
const SECONDS = Number(process.argv[3] ?? 600)
const LOG = `${RUN}/${TAG}-hitl.jsonl`
const GUARDS = [
  { name: '阀开度SP', min: 0, max: 85 },
  { name: '泵频率SP', min: 25, max: 45 },
  { name: 'HS2', min: 200, max: 260 },
  { name: '线速', min: 0, max: 320 },
  { name: '膜厚', min: 20, max: 30 },
]
async function api(method, path, body) {
  const r = await fetch(`${BASE}${path}`, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` }, body: body === undefined ? undefined : JSON.stringify(body) })
  return r.json().catch(() => ({}))
}
const decided = new Set()
const sleep = ms => new Promise(r => setTimeout(r, ms))
const t0 = Date.now()
console.log(`approver ${TAG} 上线 ${SECONDS}s`)
while ((Date.now() - t0) / 1000 < SECONDS) {
  try {
    const p = await api('GET', '/api/workshop/hitl/pending')
    for (const it of p?.data?.items ?? []) {
      const id = String(it.id ?? '')
      const kind = String(it.kind ?? '')
      if (!id || decided.has(kind + id)) continue
      if (kind !== 'dcw-approval') { decided.add(kind + id); continue }
      const blob = JSON.stringify(it)
      const g = GUARDS.find(x => blob.includes(x.name))
      if (!g) { appendFileSync(LOG, JSON.stringify({ at: new Date().toISOString(), action: 'skip-target', id }) + '\n'); decided.add(kind + id); continue }
      let m = null
      for (const key of ['detail', 'title', 'blob']) {
        const src = key === 'blob' ? blob : String(it[key] ?? '')
        const idx = src.indexOf(g.name)
        if (idx < 0) continue
        m = src.slice(idx, idx + 160).match(/[→>-]\s*(-?[0-9]+(?:\.[0-9]+)?)/)
        if (m) break
      }
      if (!m) m = blob.match(/(?:目标值|"value"|value)[^0-9]{0,12}(-?[0-9]+(?:\.[0-9]+)?)/)
      const v = m ? Number(m[1]) : NaN
      if (!Number.isFinite(v) || v < g.min || v > g.max) {
        appendFileSync(LOG, JSON.stringify({ at: new Date().toISOString(), action: 'skip-value', id, value: v }) + '\n'); decided.add(kind + id); continue
      }
      const structured = blob.includes('整包方案') || blob.includes('方案审批')
      const r = await api('POST', '/api/workshop/hitl/respond', { kind, id, confirmed: true, ...(structured ? { choice: 0 } : {}), comment: `R6 操作员:约束内批准(${g.name}=${v},区间 ${g.min}~${g.max})` })
      appendFileSync(LOG, JSON.stringify({ at: new Date().toISOString(), action: r?.error ? 'platform-rejected' : 'approved', id, value: v }) + '\n')
      console.log(`  ${r?.error ? '拒' : '批'} ${g.name}=${v} ${id}`)
      decided.add(kind + id)
    }
  } catch {}
  await sleep(2500)
}
console.log('approver 结束')
