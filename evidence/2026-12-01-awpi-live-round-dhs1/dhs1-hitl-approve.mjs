/**
 * DHS-1 自动操作员:轮询 HITL 待办,对**约束内**的 SP 写入审批卡批准,其余留置并记录。
 * 守卫:仅批准目标为「阀开度SP」(值≤85)或「泵频率SP」(值∈[25,45])的卡片;
 *       其余(未知节点/越限值)不批准,只记录 —— 治理红线,宁留不批。
 * 用法:DURATION_S=600 node dhs1-hitl-approve.mjs
 */
import { readFileSync, appendFileSync } from 'node:fs'

const BASE = process.env.AW_BASE ?? 'http://127.0.0.1:4401'
const TOKEN = process.env.AW_TOKEN ?? readFileSync('D:/tmp/aw-awpi-dhs-20261201/run/token', 'utf8').trim()
const DURATION_S = Number(process.env.DURATION_S ?? 600)
const LOG = 'dhs1-hitl-decisions.jsonl'

async function api(method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'content-type': 'application/json', 'authorization': `Bearer ${TOKEN}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return res.json().catch(() => ({}))
}

const decided = new Set()
const t0 = Date.now()
const sleep = ms => new Promise(r => setTimeout(r, ms))
console.log(`自动操作员上线:${DURATION_S}s 窗口,守卫=阀开度SP≤85 / 泵频率SP∈[25,45]`)

while ((Date.now() - t0) / 1000 < DURATION_S) {
  let items
  try {
    const p = await api('GET', '/api/workshop/hitl/pending')
    items = p?.data?.items ?? p?.data ?? []
  }
  catch { items = [] }
  if (!Array.isArray(items)) items = []
  for (const it of items) {
    const id = String(it.id ?? '')
    const kind = String(it.kind ?? '')
    const blob = JSON.stringify(it)
    if (decided.has(kind + id) || !id) continue
    if (kind !== 'dcw-approval') {
      appendFileSync(LOG, JSON.stringify({ at: new Date().toISOString(), action: 'skip-kind', kind, id, blob: blob.slice(0, 200) }) + '\n')
      decided.add(kind + id)
      continue
    }
    const isValve = blob.includes('阀开度SP')
    const isPump = blob.includes('泵频率SP')
    if (!isValve && !isPump) {
      appendFileSync(LOG, JSON.stringify({ at: new Date().toISOString(), action: 'skip-target', kind, id, blob: blob.slice(0, 240) }) + '\n')
      decided.add(kind + id)
      continue
    }
    // 值抽取:优先 "目标值:62"/"value":62;回退 "阀开度SP 45→54%" 箭头形态(取箭头后目标值)
    let m = blob.match(/(?:目标值|"value"|value)[^0-9]{0,12}([0-9]+(?:\.[0-9]+)?)/)
    if (!m) m = isValve ? blob.match(/阀开度SP\s*[0-9.]+(?:%|％)?\s*[→>-]\s*([0-9]+(?:\.[0-9]+)?)/) : blob.match(/泵频率SP\s*[0-9.]+(?:Hz|赫)?\s*[→>-]\s*([0-9]+(?:\.[0-9]+)?)/)
    const v = m ? Number(m[1]) : NaN
    const okVal = isValve ? Number.isFinite(v) && v >= 0 && v <= 85 : Number.isFinite(v) && v >= 25 && v <= 45
    if (!okVal) {
      appendFileSync(LOG, JSON.stringify({ at: new Date().toISOString(), action: 'skip-value', kind, id, value: v, blob: blob.slice(0, 240) }) + '\n')
      decided.add(kind + id)
      continue
    }
    const r = await api('POST', '/api/workshop/hitl/respond', {
      kind, id, confirmed: true,
      comment: `DHS-1 验收轮自动操作员:约束内批准(${isValve ? '阀开度SP' : '泵频率SP'}=${v};守卫 ${isValve ? '≤85%' : '25-45Hz'})`,
    })
    appendFileSync(LOG, JSON.stringify({ at: new Date().toISOString(), action: r?.error ? 'rejected-by-platform' : 'approved', kind, id, value: v, resp: JSON.stringify(r).slice(0, 160) }) + '\n')
    decided.add(kind + id)
    console.log(`  ${r?.error ? '✗平台拒' : '✓批准'} ${isValve ? '阀开度SP' : '泵频率SP'}=${v} (${id.slice(0, 18)}…${r?.error ? ` err=${r.error?.code ?? ''}` : ''})`)
  }
  await sleep(2500)
}
console.log(`自动操作员窗口结束,累计处理 ${decided.size} 项,明细见 ${LOG}`)
