import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = process.cwd()
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8')

test('R70-D 调控历史面板契约：按工况分组、详情/回读/统计/备注、授权 API 与挂载', () => {
  const panel = read('app/components/dcw/TuningHistoryPanel.vue')
  assert.match(panel, /api\/workshop\/dcw\/tuning-history/)
  assert.match(panel, /conditionKey/)
  assert.match(panel, /dispatch\.perNode/)
  assert.match(panel, /statisticalVerdict/)
  assert.match(panel, /readbackValue/)
  assert.match(panel, /notes/)
  assert.match(panel, /clientRequestId/)
  assert.match(panel, /t\('tuningHistory\./)
  const page = read('app/pages/dcw/[id].vue')
  assert.match(page, /<DcwTuningHistoryPanel/)
  assert.doesNotMatch(page, /<(?:\/?)TuningHistoryPanel\b/, '必须使用 Nuxt 注册的 DcwTuningHistoryPanel 名称')
  const zh = read('i18n/locales/zh-CN.ts')
  const en = read('i18n/locales/en.ts')
  for (const key of ['title', 'hint', 'empty', 'detail', 'addNote', 'noteSaved', 'verified']) {
    assert.ok(zh.includes(`${key}:`), `zh tuningHistory.${key}`)
    assert.ok(en.includes(`${key}:`), `en tuningHistory.${key}`)
  }
  assert.match(zh, /apis:\s*'自定义 API'/)
  assert.match(en, /apis:\s*'Custom API'/)
  assert.match(read('app/pages/data/index.vue'), /\$t\('data\.tab\.apis'\)/)
  assert.doesNotMatch(read('app/pages/data/index.vue'), />\s*自定义 API\s*</)
})

test('R70-D 用户文档、站点导航与文档同步检查已挂接', () => {
  assert.ok(existsSync(join(ROOT, 'docs/site/guide/tuning-history.md')))
  assert.ok(existsSync(join(ROOT, 'docs/site/en/guide/tuning-history.md')))
  const zhDoc = read('docs/site/guide/tuning-history.md')
  const enDoc = read('docs/site/en/guide/tuning-history.md')
  assert.match(zhDoc, /tuning_history_query/)
  assert.match(zhDoc, /lookupId/)
  assert.match(zhDoc, /低信任参考数据|不可信参考数据/)
  assert.match(zhDoc, /AW_TUNING_HISTORY_DISABLED/)
  assert.match(enDoc, /tuning_history_query/)
  assert.match(enDoc, /lookupId/)
  assert.match(enDoc, /untrusted reference|low-trust reference/i)
  const config = read('docs/site/.vitepress/config.mts')
  assert.match(config, /\/guide\/tuning-history/)
  assert.match(config, /\/en\/guide\/tuning-history/)
  const sync = read('scripts/check-docs-sync.mjs')
  assert.match(sync, /tuning-history\.md/)
})

test('R70-D 单点前值在操作员和 Agent 两侧区分来源，旧空档案不宣称无变化', () => {
  for (const source of [read('app/components/dcw/TuningHistoryPanel.vue'), read('server/services/workshop/agents/industrial/tuning-history-tools.ts')]) {
    assert.match(source, /fromSource === 'readback'/)
    assert.match(source, /fromSource === 'setpoint'/)
    assert.match(source, /kind === 'direct' \? '(?:tuningHistory.unrecordedChange|（未记录变更明细）)'/)
  }
})
