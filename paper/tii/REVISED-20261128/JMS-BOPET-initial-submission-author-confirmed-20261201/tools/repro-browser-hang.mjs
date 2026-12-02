/**
 * 受控复现（诊断平台缺陷用，不是实验证据）：在真实浏览器里复现 run-capture.mjs 的加载顺序，
 * 记录每个请求的开始/结束时间；若平台卡死，最后一个"已开始未结束"的请求就是触发点。
 * 若平台保持正常：点选方案页签并截图审批卡（验证截图路径），然后经 API 拒绝该卡（不下发）。
 * 用法：node tools/repro-browser-hang.mjs <输出目录>
 */
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { AW, awLoginCookies, blockRealtimePush, launch, sleep } from './lib/browser.mjs'

const OUT = process.argv[2]
const LINE = 'ln-f6cbf6fc'
const RECIPE = 'rc-6d439338'
const PUMP = 'dw-45b69165'
const EMAIL = 'admin@awshop.local'
const PASS = 'admin123'
const RICH = process.env.RICH_TEXT === '1' // 用与失败那轮相同的中文长文本

const { token } = await awLoginCookies(AW, EMAIL, PASS, false)
const { cookies } = await awLoginCookies(AW, EMAIL, PASS, true)
const auth = { 'content-type': 'application/json', authorization: `Bearer ${token}` }
const now = () => new Date().toISOString()
const reqs = new Map()
const log = { startedAt: now(), events: [] }
const note = (kind, data) => { log.events.push({ at: now(), kind, ...data }) }

const browser = await launch({ dpr: 2 })
const page = await browser.newPage()
await page.setCookie(...cookies)
// BLOCK_WS=1：拦掉实时推送通道后再复现（验证"通知上行风暴"的判断与截图规避手段）
if (process.env.BLOCK_WS === '1') await blockRealtimePush(page)
page.on('request', r => { const id = `${r.method()} ${r.url()}`; if (!reqs.has(id)) reqs.set(id, []); reqs.get(id).push({ start: now(), end: null, failed: null }); note('request', { id }) })
page.on('requestfinished', async r => { const id = `${r.method()} ${r.url()}`; const e = (reqs.get(id) ?? []).findLast(x => !x.end); if (e) e.end = now(); note('finished', { id }) })
page.on('requestfailed', r => { const id = `${r.method()} ${r.url()}`; const e = (reqs.get(id) ?? []).findLast(x => !x.end); if (e) { e.end = now(); e.failed = r.failure()?.errorText ?? 'failed' }; note('failed', { id, err: r.failure()?.errorText }) })
page.on('console', m => { if (m.type() === 'error') note('console-error', { text: m.text().slice(0, 200) }) })
page.on('pageerror', e => note('pageerror', { text: String(e.message).slice(0, 200) }))

const alive = async () => { try { const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 4000); const r = await fetch(`${AW}/api/health`, { signal: ctl.signal }); clearTimeout(t); return r.ok } catch { return false } }

try {
  // 前置页面：默认用数采中心列表页；PRELOAD_DETAIL=1 时才加载数采节点详情页（复现事件循环被占住的路径）
  const preload = process.env.PRELOAD_DETAIL === '1' ? `${AW}/daq/dn-9da1179e` : `${AW}/daq`
  for (let i = 0; i < 2; i++) { await page.goto(preload, { waitUntil: 'domcontentloaded', timeout: 30000 }); await sleep(2000) }
  note('precondition', { ok: `page loaded twice: ${preload}` })

  const bs = await (await fetch(`${AW}/api/workshop/agent-tools/bindings`, { headers: auth })).json()
  const workerId = (bs.data?.bindings ?? []).find(b => b.kind === 'recipe' && b.nodeId === RECIPE)?.agentId
  const known = new Set(((await (await fetch(`${AW}/api/workshop/hitl/pending`, { headers: auth })).json()).data?.items ?? []).map(x => x.id))
  const marker = RICH ? `RG-提产纠正(${new Date().toISOString().slice(11, 19).replace(/:/g, '')})` : `RG-hang-repro(${Date.now().toString(36)})`
  const pkg = RICH
    ? { name: marker, rationale: '线速 300→320 m/min 后平均膜厚 24.41 µm 低于下限 24.5；按质量守恒把熔体泵同比例上调', params: [{ node_id: PUMP, to: 261, basis: '质量守恒：泵速按线速同比例上调（320/300≈1.067），恢复 25 µm', exp_ref: 'drill/experiment 2026-11-28 运行：泵 261 rpm 时膜厚回 25.00 µm' }] }
    : { name: marker, params: [{ node_id: PUMP, to: 261, basis: '受控复现，不会下发', exp_ref: 'repro' }] }
  const propP = fetch(`${AW}/api/workshop/agent-tools/invoke`, { method: 'POST', headers: auth, body: JSON.stringify({ agentId: workerId, tool: 'recipe_propose', args: { recipe_id: RECIPE, packages: [pkg] } }) }).then(r => r.json()).catch(e => ({ error: String(e.message) }))
  let card = null
  for (let i = 0; i < 30 && !card; i++) {
    await sleep(1000)
    const items = ((await (await fetch(`${AW}/api/workshop/hitl/pending`, { headers: auth })).json()).data?.items ?? [])
    card = items.find(x => !known.has(x.id) && String(x.detail ?? '').includes(marker)) ?? null
  }
  if (!card) throw new Error('未出现审批卡')
  note('card-pending', { id: card.id })

  let navError = null
  try { await page.goto(`${AW}/dcw/${LINE}`, { waitUntil: 'domcontentloaded', timeout: 25000 }) } catch (e) { navError = String(e.message) }
  note('navigation', { navError })
  await sleep(4000)
  log.serverAliveAfterNavigation = await alive()
  note('alive', { ok: log.serverAliveAfterNavigation })

  if (log.serverAliveAfterNavigation) {
    // 验证截图路径：等卡片出现 → 点选方案页签 → 截图
    let shown = false
    for (let i = 0; i < 20 && !shown; i++) { shown = await page.evaluate(m => (document.body?.innerText ?? '').includes(m), marker).catch(() => false); if (!shown) await sleep(1000) }
    note('card-text-visible', { shown })
    if (shown) {
      await page.evaluate(() => { const b = document.querySelector('.rp-card .rp-tab'); b?.click() })
      await sleep(1000)
      const info = await page.evaluate(() => { const r = document.querySelector('.rp-card')?.getBoundingClientRect(); return r ? { x: r.left, y: r.top, width: r.width, height: r.height, text: (document.querySelector('.rp-card')?.innerText ?? '').slice(0, 400) } : null })
      note('card-box', { info })
      await page.screenshot({ path: join(OUT, 'repro-approval-card.png') })
    }
    const resp = await (await fetch(`${AW}/api/workshop/hitl/respond`, { method: 'POST', headers: auth, body: JSON.stringify({ kind: 'dcw-approval', id: card.id, confirmed: false, comment: '受控复现：拒绝，不下发', choice: 0 }) })).json()
    log.decline = resp
    log.invokeResult = await propP
    log.verdict = 'server alive with card pending and line console loaded in browser'
  } else {
    log.verdict = 'SERVER HUNG'
  }
} catch (err) {
  log.error = String(err?.message ?? err)
} finally {
  log.inflightAtEnd = [...reqs.entries()].flatMap(([id, list]) => list.filter(x => !x.end).map(x => ({ id, start: x.start })))
  log.endedAt = now()
  writeFileSync(join(OUT, 'repro-browser.json'), JSON.stringify(log, null, 1))
  await browser.close().catch(() => {})
  const last = log.events.filter(e => e.kind === 'request').slice(-6).map(e => e.id.replace(AW, ''))
  console.log(JSON.stringify({ verdict: log.verdict, error: log.error ?? null, inflight: log.inflightAtEnd.map(x => x.id.replace(AW, '')), lastRequests: last, navError: log.events.find(e => e.kind === 'navigation')?.navError ?? null, events: log.events.length }, null, 1))
}
