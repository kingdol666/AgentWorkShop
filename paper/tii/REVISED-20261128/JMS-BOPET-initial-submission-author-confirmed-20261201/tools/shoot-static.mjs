/**
 * 实验结束后的补充截图（只截"持续存在的状态"，不制造任何新操作）：
 *   - 运行中截到的熔体泵节点卡（C2）是在下发后 0.5 s 内拍的，卡上的周期回读还是下发前的 245；
 *     这里在同一状态（261 / 261）稳定后再截一张，时间戳写入 supplementary-captures.json。
 * 全程拦掉实时推送通道（见 lib/browser.mjs 的 blockRealtimePush）。
 * 用法：node tools/shoot-static.mjs <截图输出目录> <记录 json>
 */
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { AW, awLoginCookies, blockRealtimePush, launch, sleep } from './lib/browser.mjs'

const [OUT, LOG] = process.argv.slice(2)
if (!OUT || !LOG) throw new Error('用法: node tools/shoot-static.mjs <截图输出目录> <记录 json>')
const LINE = 'ln-f6cbf6fc'
const SHOTS = [
  { name: 'S1-aw-pump-card-settled', url: `${AW}/dcw/${LINE}`, wait: '熔体泵转速设定', focus: { selector: '.node-card', text: '熔体泵转速设定' },
    note: 'control-node card of the melt pump after the run (setpoint 261 rpm, PLC readback 261 rpm)' },
]
const { cookies } = await awLoginCookies(AW, 'admin@awshop.local', 'admin123', true)
const browser = await launch({ dpr: 2 })
const page = await browser.newPage()
await page.setCookie(...cookies)
await blockRealtimePush(page)
const log = []
for (const s of SHOTS) {
  await page.goto(s.url, { waitUntil: 'domcontentloaded', timeout: 45000 })
  for (let i = 0; i < 200; i++) { if (await page.evaluate(t => (document.body?.innerText ?? '').includes(t), s.wait).catch(() => false)) break; await sleep(150) }
  await sleep(800)
  const box = await page.evaluate(({ selector, text }) => {
    const els = [...document.querySelectorAll(selector)].filter(el => (el.innerText || '').includes(text))
    if (!els.length) return null
    const el = els[0]
    el.scrollIntoView({ block: 'center' })
    const r = el.getBoundingClientRect()
    return { x: r.left, y: r.top, width: r.width, height: r.height, text: (el.innerText || '').replace(/\s+/g, ' ').slice(0, 160) }
  }, s.focus)
  await sleep(1200)
  const file = join(OUT, `${s.name}.png`)
  await page.screenshot({ path: file })
  log.push({ name: s.name, file, at: new Date().toISOString(), url: page.url(), box, note: s.note })
  console.log(JSON.stringify({ name: s.name, at: log.at(-1).at, box }))
}
await browser.close()
writeFileSync(LOG, JSON.stringify(log, null, 1))
