/**
 * 量取页面元素在 1920×1080 视口里的包围盒（CSS px），用来写 fig7_spec.json 的裁切矩形。
 * 用法：node tools/measure-dom.mjs   （把要量的页面与选择器写在下面的 PAGES 里）
 */
import { AW, TWIN, awLoginCookies, blockRealtimePush, launch, sleep } from './lib/browser.mjs'

const PAGES = [
  { name: 'T5-records', url: `${TWIN}/#/records/writes`, wait: '写入日志', sels: ['table.tbl', 'table.tbl thead th', 'table.tbl tbody tr'] },
  { name: 'D0-hmi', url: `${TWIN}/#/hmi`, wait: '设定值下发', click: { selector: '.seg button', text: 'LCS08' }, sels: ['table.h-tbl thead th', 'table.h-tbl tbody tr', 'table.h-tbl tbody tr:first-child td'] },
  { name: 'D2-quality', url: `${TWIN}/#/quality`, wait: '规格达成', sels: ['.q-side', '.q-kpis', '.q-kpis > *', '.q-spec', '.q-spec table tr', '.q-spec table thead th'] },
  { name: 'P1-s2', url: `${TWIN}/#/segment/S2`, wait: '最近写入', sels: ['.view > *', 'x-panel', '.metrics', '.metrics > *'] },
  { name: 'C1-card', url: `${AW}/dcw/ln-f6cbf6fc`, wait: '熔体泵转速设定', sels: ['.rp-card', '.rp-head', '.rp-rowhead', '.rp-tabs', '.rp-tab', '.rp-hint', '.rp-rationale', '.rp-table thead th', '.rp-table tbody tr', '.rp-table tbody td', '.rp-act', '.rp-comment', '.rp-actions', '.rp-actions button'] },
]
const out = []
const browser = await launch({ dpr: 1 })
for (const p of PAGES) {
  const page = await browser.newPage()
  if (p.url.startsWith(AW)) {
    const { cookies } = await awLoginCookies(AW, 'admin@awshop.local', 'admin123', true)
    await page.setCookie(...cookies)
    await blockRealtimePush(page)
  }
  await page.goto(p.url, { waitUntil: 'domcontentloaded', timeout: 45000 })
  for (let i = 0; i < 200; i++) { if (await page.evaluate(t => (document.body?.innerText ?? '').includes(t), p.wait).catch(() => false)) break; await sleep(150) }
  if (p.click) { await page.evaluate(({ selector, text }) => { const b = [...document.querySelectorAll(selector)].find(el => (el.innerText || '').trim() === text); b?.click() }, p.click); await sleep(900) }
  await sleep(1200)
  const res = await page.evaluate((sels) => {
    const o = {}
    for (const s of sels) {
      o[s] = [...document.querySelectorAll(s)].slice(0, 16).map((el) => {
        const r = el.getBoundingClientRect()
        return { x: +r.left.toFixed(1), y: +r.top.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1), t: (el.innerText || '').replace(/\s+/g, ' ').slice(0, 44) }
      })
    }
    return o
  }, p.sels)
  out.push({ page: p.name, res })
  await page.close()
}
await browser.close()
for (const o of out) {
  console.log(`== ${o.page}`)
  for (const [s, list] of Object.entries(o.res)) for (const b of list) console.log(`  ${s} | x${b.x} y${b.y} w${b.w} h${b.h} | ${b.t}`)
}
