/**
 * 调试：复现 run-capture.mjs 的多标签页打开顺序（孪生总览 → 数采节点 → 目标页），
 * 打印目标页的文本片段，验证登录态与等待文本。
 * 用法：node tools/debug-page.mjs <url> [text]
 */
import { AW, TWIN, awLoginCookies, launch, sleep } from './lib/browser.mjs'

const [url, text] = process.argv.slice(2)
const { cookies } = await awLoginCookies(AW, 'admin@awshop.local', 'admin123', true)
const browser = await launch({ dpr: 2 })
const mk = async () => { const c = await browser.createBrowserContext(); const p = await c.newPage(); await p.setCookie(...cookies); return p }
const twin = await browser.newPage()
await twin.setViewport({ width: 1920, height: 1080, deviceScaleFactor: 2 })
const awDaq = await mk()
const target = await mk()
const opened = async (page, u, t) => {
  await page.bringToFront()
  await page.goto(u, { waitUntil: 'domcontentloaded', timeout: 30000 })
  for (let i = 0; i < 10; i++) {
    const ok = await page.evaluate(x => (document.body?.innerText ?? '').includes(x), t).catch(() => false)
    if (ok) return i
    await sleep(1000)
  }
  return -1
}
console.log(JSON.stringify({ step: 'twin', tries: await opened(twin, `${TWIN}/#/overview`, '辅机温控') }))
console.log(JSON.stringify({ step: 'daq', tries: await opened(awDaq, `${AW}/daq/dn-9da1179e`, '平均膜厚') }))
const r = await opened(target, url, text)
console.log(JSON.stringify({ step: 'target', tries: r }))
for (let i = 0; i < 6; i++) {
  await sleep(1500)
  const info = await target.evaluate((t) => {
    const tx = document.body?.innerText ?? ''
    return { len: tx.length, has: tx.includes(t), visibility: document.visibilityState, url: location.href, head: tx.replace(/\s+/g, ' ').slice(200, 620) }
  }, text ?? '')
  console.log(JSON.stringify(info))
  if (info.has) break
}
await target.screenshot({ path: 'D:/tmp/bopet-capture-20261129/debug-target.png' })
await browser.close()
