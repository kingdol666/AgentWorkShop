/**
 * 打印孪生界面若干子树的 DOM 骨架（tag.class + 文本前缀 + 包围盒），用来确定截图裁切的选择器。只读。
 * 用法：node tools/dom-skeleton.mjs <视图:overview|s2|s5|quality> <选择器> [最大深度=5] [首个匹配序号=0]
 */
import { TWIN, launch, sleep } from './lib/browser.mjs'

const [view, selector, depthArg, indexArg] = process.argv.slice(2)
if (!view || !selector) throw new Error('用法: node tools/dom-skeleton.mjs <视图> <选择器> [深度] [序号]')
const VIEWS = { overview: ['#/overview', '辅机温控'], s2: ['#/segment/S2', '回路面板'], s5: ['#/segment/S5', '回路面板'], quality: ['#/quality', '规格达成'] }
const maxDepth = Number(depthArg ?? 5)
const index = Number(indexArg ?? 0)
const browser = await launch({ dpr: 1 })
const page = await browser.newPage()
const [hash, wait] = VIEWS[view]
await page.goto(`${TWIN}/${hash}`, { waitUntil: 'domcontentloaded', timeout: 45000 })
for (let i = 0; i < 200; i++) { if (await page.evaluate(t => (document.body?.innerText ?? '').includes(t), wait).catch(() => false)) break; await sleep(150) }
await sleep(1200)
const lines = await page.evaluate(({ selector, maxDepth, index }) => {
  const el = document.querySelectorAll(selector)[index]
  if (!el) return [`no match for ${selector}[${index}]`]
  const out = []
  const walk = (n, depth) => {
    if (depth > maxDepth) return
    const r = n.getBoundingClientRect()
    const cls = typeof n.className === 'string' && n.className.trim() ? '.' + n.className.trim().split(/\s+/).join('.') : (typeof n.className === 'object' && n.className.baseVal ? '.' + n.className.baseVal.trim().split(/\s+/).join('.') : '')
    const own = [...n.childNodes].filter(c => c.nodeType === 3).map(c => c.nodeValue.trim()).filter(Boolean).join('|')
    out.push(`${'  '.repeat(depth)}${n.tagName.toLowerCase()}${cls} [${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}] ${own.slice(0, 40)}`)
    for (const c of n.children) walk(c, depth + 1)
  }
  walk(el, 0)
  return out
}, { selector, maxDepth, index })
console.log(lines.join('\n'))
await browser.close()
