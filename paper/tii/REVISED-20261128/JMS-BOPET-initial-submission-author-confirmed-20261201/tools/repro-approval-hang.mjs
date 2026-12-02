/**
 * 受控复现（诊断平台缺陷用，不是实验证据）：
 *   整包方案审批卡挂起期间，逐个探测平台请求，找出让事件循环卡死的那一个。
 *   任一探测超时即停止——此时平台已经卡死，需要重启；审批卡随重启消失，不会下发。
 *   若全部探测正常，则用 /hitl/respond 拒绝该卡（不下发），让提案收敛。
 * 用法：node tools/repro-approval-hang.mjs <输出 json>
 */
import { writeFileSync } from 'node:fs'
import { AW, awLoginCookies, sleep } from './lib/browser.mjs'

const OUT = process.argv[2]
const LINE = 'ln-f6cbf6fc'
const RECIPE = 'rc-6d439338'
const PUMP = 'dw-45b69165'
const EMAIL = 'admin@awshop.local'
const PASS = 'admin123'
const TIMEOUT_MS = 8000

const { token } = await awLoginCookies(AW, EMAIL, PASS, false)
const { cookies } = await awLoginCookies(AW, EMAIL, PASS, true)
if (!token || !cookies.length) throw new Error('登录失败')
const cookieHeader = cookies.map(c => `${c.name}=${c.value}`).join('; ')
const bearer = { authorization: `Bearer ${token}` }

const probe = async (label, url, headers) => {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS)
  const t0 = Date.now()
  try {
    const r = await fetch(url, { headers, signal: ctl.signal })
    const body = await r.text()
    return { label, ok: true, status: r.status, ms: Date.now() - t0, bytes: body.length, head: body.slice(0, 160).replace(/\s+/g, ' ') }
  } catch (err) {
    return { label, ok: false, ms: Date.now() - t0, error: err.name === 'AbortError' ? `TIMEOUT after ${TIMEOUT_MS} ms (server hung)` : String(err.message) }
  } finally { clearTimeout(timer) }
}

const log = { startedAt: new Date().toISOString(), probes: [] }
const run = async (label, url, headers) => {
  const r = await probe(label, url, headers)
  log.probes.push(r)
  console.log(JSON.stringify(r))
  return r.ok
}

await run('health-before', `${AW}/api/health`, {})

// 提交提案（不等待结果）
const bs = await (await fetch(`${AW}/api/workshop/agent-tools/bindings`, { headers: bearer })).json()
const workerId = (bs.data?.bindings ?? []).find(b => b.kind === 'recipe' && b.nodeId === RECIPE)?.agentId
const known = new Set(((await (await fetch(`${AW}/api/workshop/hitl/pending`, { headers: bearer })).json()).data?.items ?? []).map(x => x.id))
const marker = `RG-hang-repro(${Date.now().toString(36)})`
const propP = fetch(`${AW}/api/workshop/agent-tools/invoke`, {
  method: 'POST', headers: { 'content-type': 'application/json', ...bearer },
  body: JSON.stringify({ agentId: workerId, tool: 'recipe_propose', args: { recipe_id: RECIPE, packages: [{ name: marker, params: [{ node_id: PUMP, to: 261, basis: '受控复现，不会下发', exp_ref: 'repro' }] }] } }),
}).then(r => r.json()).catch(e => ({ error: String(e.message) }))
let card = null
for (let i = 0; i < 30 && !card; i++) {
  await sleep(1000)
  const items = ((await (await fetch(`${AW}/api/workshop/hitl/pending`, { headers: bearer })).json()).data?.items ?? [])
  card = items.find(x => !known.has(x.id) && String(x.detail ?? '').includes(marker)) ?? null
}
log.card = card ? { id: card.id, nodeId: card.nodeId, kind: card.kind, title: card.title, detailHead: String(card.detail).slice(0, 200) } : null
console.log(JSON.stringify({ card: log.card }))
if (!card) { log.invokeResult = await propP; writeFileSync(OUT, JSON.stringify(log, null, 1)); throw new Error('未出现审批卡') }

// 逐个探测：任一超时即停
const alive = await run('health-while-pending', `${AW}/api/health`, {})
if (alive) await run('hitl-pending (bearer)', `${AW}/api/workshop/hitl/pending`, bearer)
if (log.probes.at(-1).ok) await run('agent-tools/approvals?scope=pending (bearer)', `${AW}/api/workshop/agent-tools/approvals?scope=pending`, bearer)
if (log.probes.at(-1).ok) await run('agent-tools/approvals?scope=pending (cookie)', `${AW}/api/workshop/agent-tools/approvals?scope=pending`, { cookie: cookieHeader })
if (log.probes.at(-1).ok) await run('dcw aggregate (cookie)', `${AW}/api/workshop/dcw`, { cookie: cookieHeader })
if (log.probes.at(-1).ok) await run('da qs list (cookie)', `${AW}/api/workshop/daq`, { cookie: cookieHeader })
if (log.probes.at(-1).ok) await run('SSR page /dcw/<line> (cookie)', `${AW}/dcw/${LINE}`, { cookie: cookieHeader })
if (log.probes.at(-1).ok) await run('SSR page / (cookie)', `${AW}/`, { cookie: cookieHeader })

if (log.probes.at(-1).ok) {
  // 平台仍正常：拒绝该卡，提案收敛、产线不动
  const resp = await (await fetch(`${AW}/api/workshop/hitl/respond`, {
    method: 'POST', headers: { 'content-type': 'application/json', ...bearer },
    body: JSON.stringify({ kind: 'dcw-approval', id: card.id, confirmed: false, comment: '受控复现：拒绝，不下发', choice: 0 }),
  })).json()
  log.decline = resp
  log.invokeResult = await propP
  log.verdict = 'all probes responded; card declined'
} else {
  log.verdict = `server hung on: ${log.probes.at(-1).label}`
}
log.endedAt = new Date().toISOString()
writeFileSync(OUT, JSON.stringify(log, null, 1))
console.log(JSON.stringify({ verdict: log.verdict, invoke: String(log.invokeResult?.data?.result?.text ?? JSON.stringify(log.invokeResult)).slice(0, 200) }))
