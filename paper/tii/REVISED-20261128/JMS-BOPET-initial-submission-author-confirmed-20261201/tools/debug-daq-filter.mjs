/**
 * 调试：数采中心列表页的名称过滤（定位搜索框、输入、回车后的表格行）。
 * 用法：node tools/debug-daq-filter.mjs <输出 png>
 */
import { AW, awLoginCookies, launch, sleep } from './lib/browser.mjs'

const OUT = process.argv[2]
const { cookies } = await awLoginCookies(AW, 'admin@awshop.local', 'admin123', true)
const browser = await launch({ dpr: 1 })
const page = await browser.newPage()
await page.setCookie(...cookies)
await page.goto(`${AW}/daq`, { waitUntil: 'domcontentloaded', timeout: 30000 })
await sleep(4000)
const inputs = await page.evaluate(() => [...document.querySelectorAll('input')].map((el, i) => ({ i, type: el.type, placeholder: el.placeholder, value: el.value, visible: el.getBoundingClientRect().width > 0 })))
console.log(JSON.stringify({ inputs }))
const target = await page.$('input[placeholder*="节点名称"]')
console.log(JSON.stringify({ found: !!target }))
if (target) {
  await target.click({ clickCount: 3 })
  await target.type('膜厚', { delay: 30 })
  await sleep(500)
  console.log(JSON.stringify({ typed: await page.evaluate(() => document.querySelector('input[placeholder*="节点名称"]')?.value) }))
  await page.keyboard.press('Enter')
  await sleep(3000)
  const rows = await page.evaluate(() => [...document.querySelectorAll('tr')].map(tr => (tr.innerText || '').replace(/\s+/g, ' ').slice(0, 90)).filter(t => t.includes('膜厚')).slice(0, 8))
  console.log(JSON.stringify({ rowsAfterEnter: rows }))
  const btn = await page.evaluate(() => [...document.querySelectorAll('button')].map(b => (b.innerText || '').trim()).filter(t => t && t.length <= 4).slice(0, 30))
  console.log(JSON.stringify({ buttons: btn }))
}
await page.screenshot({ path: OUT })
await browser.close()
