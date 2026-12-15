/**
 * 产线操作页分类必须与会话分析留痕一致(analysis kind → 分析分类)。
 * R50 桌面端巡检发现 kind=analysis 行被兜底成「系统」,点击系统筛选(EQ kind=system)返回空。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const feed = readFileSync(join(ROOT, 'app/pages/operations/composables/useOperationsFeed.ts'), 'utf-8')
const timeline = readFileSync(join(ROOT, 'app/components/operations/OperationsTimeline.vue'), 'utf-8')
const zh = readFileSync(join(ROOT, 'i18n/locales/zh-CN.ts'), 'utf-8')
const en = readFileSync(join(ROOT, 'i18n/locales/en.ts'), 'utf-8')

test('analysis 有独立分类、图标与筛选值', () => {
  assert.match(feed, /'manual' \| 'analysis' \| 'system'/)
  assert.match(feed, /row\.kind === 'analysis' \|\| row\.action\.startsWith\('analysis\.'\)\) return 'analysis'/)
  assert.match(feed, /OPERATION_KIND_FILTERS = \[[^\]]*'analysis'/)
  assert.match(feed, /analysis: 'i-tabler-/)
  assert.match(timeline, /CAT_ORDER[^\n]*'analysis'/)
})

test('analysis 分类有中英文文案', () => {
  assert.match(zh, /analysis: '分析'/)
  assert.match(en, /analysis: 'Analysis'/)
})
