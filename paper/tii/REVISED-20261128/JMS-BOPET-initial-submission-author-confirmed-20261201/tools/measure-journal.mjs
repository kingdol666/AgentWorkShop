/**
 * 量取写入日志表（孪生 #/records/writes）前几行每个单元格与其内部徽标/文本的包围盒，用于 fig7_spec.json 的列裁切。
 * 用法：node tools/measure-journal.mjs
 */
import { TWIN, launch, sleep } from './lib/browser.mjs'

const browser = await launch({ dpr: 1 })
const page = await browser.newPage()
await page.goto(`${TWIN}/#/records/writes`, { waitUntil: 'domcontentloaded', timeout: 45000 })
for (let i = 0; i < 200; i++) { if (await page.evaluate(() => (document.body?.innerText ?? '').includes('写入日志')).catch(() => false)) break; await sleep(150) }
await sleep(1500)
const res = await page.evaluate(() => {
  const box = (el) => { const r = el.getBoundingClientRect(); return { x: +r.left.toFixed(1), y: +r.top.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1), t: (el.innerText || '').replace(/\s+/g, ' ').slice(0, 40) } }
  const out = { th: [], rows: [] }
  out.th = [...document.querySelectorAll('table.tbl thead th')].map(box)
  for (const tr of [...document.querySelectorAll('table.tbl tbody tr')].slice(0, 5)) {
    const cells = [...tr.querySelectorAll('td')].map((td) => ({ ...box(td), kids: [...td.querySelectorAll('*')].filter((k) => k.children.length === 0 && (k.innerText || '').trim()).slice(0, 6).map(box) }))
    out.rows.push(cells)
  }
  return out
})
await browser.close()
console.log(JSON.stringify(res, null, 0).replace(/\},\{/g, '},\n{'))
