/**
 * 截图浏览器的界面中译英（只作用于截图浏览器，不修改孪生或平台的任何文件）。
 *
 * 做法：在页面脚本运行前注入一个观察器，把含中文的文字节点按词典替换成英文；placeholder / title /
 * aria-label 同样处理。数值、单位、协议名、地址不碰。Vue 重渲染写回中文时，观察器再替换一次。
 * 是否启用由 window.name 是否含 'ui-en' 决定（setUiEnglish 切换），所以同一个页面可以先截原始中文，
 * 再切英文重新加载截第二张；原始中文截图作为证据保留，英文截图只用于论文配图。
 *
 * 词典：tools/ui-zh-en.json
 */

/** 页面内执行的翻译器。作为 evaluateOnNewDocument 的函数传入，参数为词典。 */
function pageTranslator(dict) {
  if (!window.name.includes('ui-en')) return
  const CJK = /[\u3400-\u9fff]/
  // 只在仍含中文的串上做的全角标点归一
  const PUNCT = [['（', ' ('], ['）', ')'], ['，', ', '], ['：', ': '], ['；', '; '], ['。', '.'], ['、', ', ']]
  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k)
  const KEYS = Object.keys(dict).filter(k => !k.startsWith('_') && k.length >= 2 && dict[k]).sort((a, b) => b.length - a.length)
  // 单字词条只在其前后是空白或串首尾时替换（如 "Limit 高 120.0" 里的 "高"），避免误伤其他词
  const SINGLES = Object.keys(dict).filter(k => !k.startsWith('_') && k.length === 1 && dict[k]).map(k => [new RegExp(`(^|\\s)${k}(?=\\s|$)`, 'g'), `$1${dict[k]}`])
  function tr(s) {
    if (!CJK.test(s)) return s
    const t = s.trim()
    if (has(dict, t)) return s.replace(t, dict[t])
    let out = s
    for (const k of KEYS) if (out.includes(k)) out = out.split(k).join(dict[k])
    if (out !== s) for (const [a, b] of PUNCT) out = out.split(a).join(b)
    for (const [re, rep] of SINGLES) if (CJK.test(out)) out = out.replace(re, rep)
    const t2 = out.trim()
    if (CJK.test(t2) && has(dict, t2)) out = out.replace(t2, dict[t2])
    return out
  }
  function text(node) {
    if (node.nodeType !== 3) return
    const p = node.parentElement
    if (!p || p.closest('script,style,noscript')) return
    const v = node.nodeValue
    if (!v || !CJK.test(v)) return
    const v2 = tr(v)
    if (v2 !== v) node.nodeValue = v2
  }
  function attrs(el) {
    if (!el.getAttribute) return
    for (const a of ['placeholder', 'title', 'aria-label']) {
      const v = el.getAttribute(a)
      if (v && CJK.test(v)) {
        const v2 = tr(v)
        if (v2 !== v) el.setAttribute(a, v2)
      }
    }
  }
  function walk(root) {
    if (!root) return
    if (root.nodeType === 3) { text(root); return }
    if (root.nodeType !== 1 && root.nodeType !== 9 && root.nodeType !== 11) return
    if (root.nodeType === 1 && root.closest?.('script,style')) return
    if (root.nodeType === 1) attrs(root)
    if (root.querySelectorAll) for (const el of root.querySelectorAll('*')) attrs(el)
    const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    for (let n = tw.nextNode(); n; n = tw.nextNode()) text(n)
  }
  const mo = new MutationObserver(muts => {
    for (const m of muts) {
      if (m.type === 'characterData') text(m.target)
      else if (m.type === 'attributes') attrs(m.target)
      else for (const n of m.addedNodes) walk(n)
    }
  })
  mo.observe(document, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['placeholder', 'title', 'aria-label'] })
  walk(document)
  // 供截图脚本核对：页面里还剩哪些含中文的可见文字
  window.__cjkLeft = () => {
    const out = new Map()
    const tw = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    for (let n = tw.nextNode(); n; n = tw.nextNode()) {
      const p = n.parentElement
      if (!p || p.closest('script,style,noscript')) continue
      const v = n.nodeValue.trim()
      if (v && CJK.test(v)) out.set(v, (out.get(v) ?? 0) + 1)
    }
    return [...out.entries()].sort((a, b) => b[1] - a[1])
  }
}

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const DICT_PATH = join(dirname(dirname(fileURLToPath(import.meta.url))), 'ui-zh-en.json')
const DICT = JSON.parse(readFileSync(DICT_PATH, 'utf8'))

/** 在页面的所有后续导航中安装翻译器（启用与否见 setUiEnglish）。 */
export async function installTranslator(page) {
  await page.evaluateOnNewDocument(pageTranslator, DICT)
}

/** 切换英文界面：on=true 时之后加载的页面按词典显示英文；on=false 恢复原始中文。 */
export async function setUiEnglish(page, on) {
  await page.evaluate(v => { window.name = v ? 'ui-en' : '' }, !!on)
}

/** 当前页面里仍含中文的可见文字（核对词典覆盖面）。 */
export async function cjkLeft(page) {
  return page.evaluate(() => (typeof window.__cjkLeft === 'function' ? window.__cjkLeft() : null)).catch(() => null)
}
