import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  DEFAULT_WINDOW_HEIGHT,
  DEFAULT_WINDOW_WIDTH,
  MIN_WINDOW_HEIGHT,
  MIN_WINDOW_WIDTH,
  normalizeWindowState,
  resolveWindowBounds,
} from '../desktop/chrome/window-bounds.mjs'

test('window state normalization rejects unusable geometry', () => {
  assert.equal(normalizeWindowState(null), null)
  assert.equal(normalizeWindowState({}), null)
  assert.equal(normalizeWindowState({ x: 10, y: 10, width: 100, height: 100 }), null)
  assert.equal(normalizeWindowState({ x: 'oops', y: 10, width: 1280, height: 800 }), null)
  assert.equal(normalizeWindowState({ x: 10, y: 10, width: 99999, height: 800 }), null)
  assert.deepEqual(
    normalizeWindowState({ x: 12.4, y: 8.6, width: 1280, height: 800, maximized: 1 }),
    { x: 12, y: 9, width: 1280, height: 800, maximized: false },
  )
  assert.deepEqual(
    normalizeWindowState({ x: 12, y: 9, width: 1280, height: 800, maximized: true }),
    { x: 12, y: 9, width: 1280, height: 800, maximized: true },
  )
})

test('default bounds adapt to the work area and stay centered', () => {
  // 小屏/高缩放：默认尺寸被工作区裁住，但四周留白且不超出工作区
  const small = resolveWindowBounds({ saved: null, workArea: { x: 0, y: 0, width: 1366, height: 728 } })
  assert.equal(small.width, 1318)
  assert.equal(small.height, 680)
  assert.equal(small.x, 24)
  assert.equal(small.y, 24)
  assert.equal(small.maximized, false)
  assert.ok(small.width >= MIN_WINDOW_WIDTH && small.height >= MIN_WINDOW_HEIGHT)

  // 常见桌面：保持 1440×950 并在工作区居中
  const desktop = resolveWindowBounds({ saved: null, workArea: { x: 0, y: 0, width: 1707, height: 1027 } })
  assert.equal(desktop.width, DEFAULT_WINDOW_WIDTH)
  assert.equal(desktop.height, DEFAULT_WINDOW_HEIGHT)
  assert.equal(desktop.x, Math.floor((1707 - DEFAULT_WINDOW_WIDTH) / 2))
  assert.equal(desktop.y, Math.floor((1027 - DEFAULT_WINDOW_HEIGHT) / 2))

  // 极小工作区也不能产生负尺寸（窗口至少 1px，避免 Electron 抛错）
  const tiny = resolveWindowBounds({ saved: null, workArea: { x: 0, y: 0, width: 500, height: 400 } })
  assert.equal(tiny.width, 500)
  assert.equal(tiny.height, 400)
})

test('saved bounds are reused, clamped into the work area and keep maximized', () => {
  const workArea = { x: 100, y: 50, width: 1280, height: 800 }
  const saved = resolveWindowBounds({ saved: { x: 140, y: 90, width: 1000, height: 700, maximized: true }, workArea })
  assert.deepEqual(saved, { x: 140, y: 90, width: 1000, height: 700, maximized: true })

  // 历史值在屏幕外 / 比工作区大：夹回可见区域并缩小到工作区
  const clamped = resolveWindowBounds({ saved: { x: 5000, y: -4000, width: 3000, height: 2200 }, workArea })
  assert.deepEqual(clamped, { x: 100, y: 50, width: 1280, height: 800, maximized: false })

  // 不合法保存值回退默认
  const fallback = resolveWindowBounds({ saved: { x: 1, y: 2, width: 10, height: 10 }, workArea })
  assert.equal(fallback.width, Math.min(DEFAULT_WINDOW_WIDTH, workArea.width - 48))
  assert.equal(fallback.maximized, false)
})

test('desktop shell wires persisted bounds, adaptive sizing and relayout on restore', () => {
  const main = readFileSync(new URL('../desktop/main.mjs', import.meta.url), 'utf8')
  assert.match(main, /resolveWindowBounds/)
  assert.match(main, /MIN_WINDOW_WIDTH/)
  assert.match(main, /getNormalBounds\(\)/)
  assert.match(main, /window-bounds\.json/)
  for (const ev of ['restore', 'show']) assert.match(main, new RegExp(`'${ev}'`))
  assert.match(main, /getDisplayMatching/)
})

test('titlebar keeps its controls inside a narrow persisted window', () => {
  const html = readFileSync(new URL('../desktop/chrome/titlebar.html', import.meta.url), 'utf8')
  // 窄窗标题栏隐藏页面标题（已存在）并保持拖拽/窗口控制可用
  assert.match(html, /@media \(max-width: 720px\)/)
  assert.match(html, /-webkit-app-region: drag/)
})

test('npm package files include the desktop chrome modules imported by main', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { files?: string[] }
  for (const file of ['desktop/chrome/window-bounds.mjs', 'desktop/chrome/app-preload.cjs']) {
    assert.ok(pkg.files?.includes(file), `package.json files 缺 ${file}`)
  }
})
