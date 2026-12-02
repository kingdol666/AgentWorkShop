/**
 * 单页截图小工具（调试与取证都用）。
 * 用法：node tools/shoot-page.mjs <url> <out.png> [--full] [--dpr=2] [--aw] [--settle=3000]
 *   --aw    先用 API 登录 AgentWorkShop 再注入 cookie
 *   --full  整页截图（默认只截视口 1920×1080）
 */
import { launch, openAwPage, shot, sleep } from './lib/browser.mjs'

const [url, out, ...flags] = process.argv.slice(2)
if (!url || !out) throw new Error('用法: node tools/shoot-page.mjs <url> <out.png> [--full] [--dpr=2] [--aw]')
const num = (k, d) => { const f = flags.find(x => x.startsWith(`--${k}=`)); return f ? Number(f.split('=')[1]) : d }
const browser = await launch({ dpr: num('dpr', 1) })
const page = flags.includes('--aw') ? await openAwPage(browser, 'http://127.0.0.1:3991', process.env.AW_EMAIL ?? 'admin@awshop.local', process.env.AW_PASS ?? 'admin123') : await browser.newPage()
await page.goto(url, { waitUntil: 'networkidle2', timeout: 60000 })
await sleep(num('settle', 3000))
const info = await shot(page, out, { fullPage: flags.includes('--full') })
console.log(JSON.stringify(info))
await browser.close()
