/**
 * 探查 AgentWorkShop 与孪生界面各页面的实际样子（出图前用，不入稿）。
 * 用法：node tools/explore-aw.mjs <输出目录>
 */
import { join } from 'node:path'
import { AW, TWIN, launch, openAwPage, shot, sleep } from './lib/browser.mjs'

const OUT = process.argv[2]
if (!OUT) throw new Error('用法: node tools/explore-aw.mjs <输出目录>')
const EMAIL = process.env.AW_EMAIL ?? 'admin@awshop.local'
const PASS = process.env.AW_PASS ?? 'admin123'

const PUMP = 'dw-45b69165'
const BAND = 'dw-81bdc688'
const DAQ_THICK = 'dn-9da1179e'

const pages = [
  ['aw-home', `${AW}/`],
  ['aw-dcw', `${AW}/dcw`],
  ['aw-dcw-pump', `${AW}/dcw/${PUMP}`],
  ['aw-daq', `${AW}/daq`],
  ['aw-daq-thick', `${AW}/daq/${DAQ_THICK}`],
  ['aw-operations', `${AW}/operations`],
  ['aw-monitor', `${AW}/monitor`],
  ['aw-workshop', `${AW}/workshop`],
]

const browser = await launch({ dpr: 1 })
const page = await openAwPage(browser, AW, EMAIL, PASS)
page.on('dialog', d => d.dismiss().catch(() => {}))
for (const [name, url] of pages) {
  try {
    await page.goto(url, { waitUntil: 'networkidle2', timeout: 45000 })
    await sleep(2500)
    const title = await page.title()
    const info = await shot(page, join(OUT, `${name}.png`), { settle: 300 })
    console.log(JSON.stringify({ name, title, ms: info.ms }))
  } catch (e) {
    console.log(JSON.stringify({ name, error: String(e.message).slice(0, 160) }))
  }
}
// 孪生界面各视图（无需登录）
const twin = await browser.newPage()
await twin.setViewport({ width: 1920, height: 1080, deviceScaleFactor: 1 })
for (const [name, hash] of [['twin-overview', '#/overview'], ['twin-quality', '#/quality'], ['twin-trend', '#/trend']]) {
  try {
    await twin.goto(`${TWIN}/${hash}`, { waitUntil: 'networkidle2', timeout: 30000 })
    await sleep(2500)
    await shot(twin, join(OUT, `${name}.png`), { settle: 300 })
    console.log(JSON.stringify({ name, url: twin.url() }))
  } catch (e) {
    console.log(JSON.stringify({ name, error: String(e.message).slice(0, 160) }))
  }
}
await browser.close()
