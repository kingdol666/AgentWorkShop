/**
 * Capture the four Fig. 7 equipment frames from the archived UI snapshots.
 *
 * The twin interface is started normally (its static server also serves
 * web/frames/*.json). Each capture opens ?frame=<fixture>#/segment/<seg>,
 * which renders the archived snapshot instead of the live feed, switches the
 * interface text to English with the same dictionary used for the recorded
 * run, freezes the motion animations so the two states differ only by the
 * process values, and clips the SVG drawing's content box at 4x.
 *
 * Usage: node tools/capture_fig7_frames.mjs <out-dir> [twin-base]
 */
import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { launch, sleep } from './lib/browser.mjs'
import { cjkLeft, installTranslator, setUiEnglish } from './lib/translate.mjs'

const OUT = resolve(process.argv[2] ?? 'figures/fig7_parts')
const BASE = process.argv[3] ?? 'http://127.0.0.1:4760'
const PAD = 6
mkdirSync(OUT, { recursive: true })

const JOBS = [
  { file: 's2-before.png', frame: 'fig7-before', seg: 'S2' },
  { file: 's5-before.png', frame: 'fig7-before', seg: 'S5', maxY: 218 },
  { file: 's2-after.png', frame: 'fig7-after', seg: 'S2' },
  { file: 's5-after.png', frame: 'fig7-after', seg: 'S5', maxY: 218 },
]

const browser = await launch({ dpr: 4 })
const page = await browser.newPage()
await installTranslator(page)
page.on('dialog', d => d.dismiss().catch(() => {}))

const rows = []
for (const job of JOBS) {
  const url = `${BASE}/?frame=${job.frame}#/segment/${job.seg}`
  await setUiEnglish(page, true)
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 })
  await page.waitForFunction(
    () => document.querySelector('.eq-wrap.eq-big svg.eq-svg') && document.querySelectorAll('.eq-svg text').length > 4,
    { timeout: 20000 },
  )
  await sleep(700)
  // freeze spin/travel animations at phase 0 so the two states are comparable;
  // the gauge head's traverse is frozen mid-scan (translateY 0) so it sits on the film
  await page.evaluate(() => {
    for (const a of document.getAnimations()) {
      try {
        const el = a.effect && a.effect.target
        a.currentTime = el && el.closest && el.closest('.traverse') ? 8000 : 0
        a.pause()
      } catch { /* ignore */ }
    }
  })
  await sleep(150)
  const box = await page.evaluate((maxY) => {
    const svg = document.querySelector('.eq-wrap.eq-big svg.eq-svg')
    if (!svg) return null
    const bb = svg.getBBox()
    const m = svg.getScreenCTM()
    const p1 = new DOMPoint(bb.x, bb.y).matrixTransform(m)
    const p2 = new DOMPoint(bb.x + bb.width, bb.y + bb.height).matrixTransform(m)
    const r = svg.getBoundingClientRect()
    // content outside the viewBox (the gauge's bottom rail sits at y=225..233)
    // must not pull page text into the crop
    const x1 = Math.max(p1.x, r.left)
    const y1 = Math.max(p1.y, r.top)
    const x2 = Math.min(p2.x, r.right)
    let y2 = Math.min(p2.y, r.bottom)
    if (maxY) y2 = Math.min(y2, new DOMPoint(165, maxY).matrixTransform(m).y)
    return { x: x1, y: y1, width: x2 - x1, height: y2 - y1, rect: { x: r.left, y: r.top, width: r.width, height: r.height } }
  }, job.maxY ?? null)
  if (!box) throw new Error(`drawing not found for ${job.file}`)
  const clip = {
    x: Math.max(box.rect.x, box.x - PAD),
    y: Math.max(box.rect.y, box.y - PAD),
    width: 0,
    height: 0,
  }
  clip.width = Math.min(box.rect.x + box.rect.width, box.x + box.width + PAD) - clip.x
  clip.height = Math.min(box.rect.y + box.rect.height, box.y + box.height + PAD) - clip.y
  const file = join(OUT, job.file)
  await page.screenshot({ path: file, clip })
  const left = await cjkLeft(page)
  rows.push({ file: job.file, frame: job.frame, seg: job.seg, box, clip, cjk_left: left })
  console.log(JSON.stringify({ file: job.file, clip, cjk_left: left?.length ?? null }))
}
await browser.close()
console.log(JSON.stringify({ captures: rows.length, out: OUT }))
