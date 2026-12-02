// Debug helper: load one twin view with the translator and report whether it is active, what is left untranslated,
// and dump the recorded element boxes. Read-only.  Usage: node tools/debug-translate.mjs <view> [out-dir]
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { TWIN, launch, sleep } from './lib/browser.mjs'
import { cjkLeft, installTranslator, setUiEnglish } from './lib/translate.mjs'

const [view = 'overview', outDir = 'D:/tmp/bopet-capture-20261129/debug'] = process.argv.slice(2)
mkdirSync(outDir, { recursive: true })
const VIEWS = { overview: '#/overview', s2: '#/segment/S2', s5: '#/segment/S5', quality: '#/quality', writes: '#/records/writes' }
const browser = await launch({ dpr: 2 })
const page = await browser.newPage()
page.on('pageerror', e => console.log('pageerror', String(e).slice(0, 200)))
await installTranslator(page)
await setUiEnglish(page, true)
console.log('name before nav', JSON.stringify(await page.evaluate(() => window.name)))
await page.goto(`${TWIN}/${VIEWS[view] ?? VIEWS.overview}`, { waitUntil: 'domcontentloaded', timeout: 45000 })
await sleep(2500)
const info = await page.evaluate(() => ({ name: window.name, hasFn: typeof window.__cjkLeft, title: document.title }))
console.log(JSON.stringify(info))
const left = await cjkLeft(page)
console.log('left', JSON.stringify(left))
const text = await page.evaluate(() => (document.body?.innerText ?? '').split('\n').map(s => s.trim()).filter(Boolean).slice(0, 140))
console.log(JSON.stringify(text))
await page.screenshot({ path: join(outDir, `${view}-en.png`) })
await browser.close()
writeFileSync(join(outDir, `${view}-en.left.json`), JSON.stringify(left, null, 1), 'utf8')
