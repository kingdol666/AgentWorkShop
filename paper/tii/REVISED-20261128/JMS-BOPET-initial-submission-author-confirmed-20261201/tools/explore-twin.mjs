/**
 * 孪生界面探查（只读，不写任何设定值）：整页截图 + 导出界面里的中文串与主要面板的包围盒/类名。
 * 用来确定图 7 的裁切目标和界面中译英词典的范围。
 * 用法：node tools/explore-twin.mjs <输出目录> [视图,...]   视图：overview,s2,s5,quality,writes,hmi
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { TWIN, launch, sleep } from './lib/browser.mjs'

const [OUT, viewArg] = process.argv.slice(2)
if (!OUT) throw new Error('用法: node tools/explore-twin.mjs <输出目录> [视图]')
mkdirSync(OUT, { recursive: true })
const VIEWS = {
  overview: ['#/overview', '辅机温控'],
  s2: ['#/segment/S2', '回路面板'],
  s5: ['#/segment/S5', '回路面板'],
  quality: ['#/quality', '规格达成'],
  writes: ['#/records/writes', '写入日志'],
  hmi: ['#/hmi', '设定值下发'],
}
const views = (viewArg ?? Object.keys(VIEWS).join(',')).split(',').filter(v => VIEWS[v])
const browser = await launch({ dpr: 1 })
const page = await browser.newPage()
const report = {}
for (const v of views) {
  const [hash, wait] = VIEWS[v]
  await page.goto(`${TWIN}/${hash}`, { waitUntil: 'domcontentloaded', timeout: 45000 })
  for (let i = 0; i < 200; i++) { if (await page.evaluate(t => (document.body?.innerText ?? '').includes(t), wait).catch(() => false)) break; await sleep(150) }
  await sleep(1500)
  const file = join(OUT, `${v}.png`)
  await page.screenshot({ path: file, fullPage: true })
  const info = await page.evaluate(() => {
    const CJK = /[\u3400-\u9fff]/
    const strings = new Map()
    const tw = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    let n
    while ((n = tw.nextNode())) {
      if (n.parentElement?.closest('script,style')) continue
      const v = n.nodeValue.trim()
      if (v && CJK.test(v)) strings.set(v, (strings.get(v) ?? 0) + 1)
    }
    const attrs = []
    for (const el of document.querySelectorAll('[placeholder],[title],[aria-label]')) {
      for (const a of ['placeholder', 'title', 'aria-label']) {
        const val = el.getAttribute(a)
        if (val && CJK.test(val)) attrs.push(`${a}=${val}`)
      }
    }
    // 主要面板：带 class 且面积够大的直接子块
    const panels = []
    for (const el of document.querySelectorAll('main *, .kpis, .topbar *')) {
      const r = el.getBoundingClientRect()
      if (r.width < 120 || r.height < 40) continue
      const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).join('.') : ''
      if (!cls) continue
      const depth = (() => { let d = 0, p = el; while (p && p !== document.body) { d++; p = p.parentElement } return d })()
      panels.push({ tag: el.tagName.toLowerCase(), cls: `.${cls}`, x: Math.round(r.left + scrollX), y: Math.round(r.top + scrollY), w: Math.round(r.width), h: Math.round(r.height), depth, text: (el.innerText || '').replace(/\s+/g, ' ').slice(0, 60) })
    }
    return { scrollW: document.documentElement.scrollWidth, scrollH: document.documentElement.scrollHeight, strings: [...strings.entries()].sort((a, b) => b[1] - a[1]), attrs: [...new Set(attrs)], panels }
  })
  report[v] = info
  writeFileSync(join(OUT, `${v}.dom.json`), JSON.stringify(info, null, 1), 'utf8')
  console.log(JSON.stringify({ view: v, scroll: [info.scrollW, info.scrollH], cjkStrings: info.strings.length, attrs: info.attrs.length, panels: info.panels.length }))
}
await browser.close()
