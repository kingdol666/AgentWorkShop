/**
 * R69（2026-12-28）：仪表盘「累计采集样本」量规并排显示本次运行新增数。
 * 0.38.2 把累计值改为时序库真实行数（跨重启保持）后，用户看到的大数字不再随重启变化，
 * 但「本次运行采了多少」只能悬停才看得到；并排一个小读数（+N 本次运行）让两个口径一眼可分，
 * 也避免把重启后累计值不变误读成“没在采集”。源码契约：组件声明并渲染 samplesStoredSession、
 * 页面把 daq.meta.samplesStoredSession 传下去、两个语言包都有对应文案。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (rel: string) => readFileSync(rel, 'utf8')
const gauge = read('app/components/dashboard/DashboardGaugeBand.vue')
const page = read('app/pages/index.vue')
const zh = read('i18n/locales/zh-CN.ts')
const en = read('i18n/locales/en.ts')

test('R69 量规带声明 samplesStoredSession 并与累计值并排渲染', () => {
  assert.match(gauge, /samplesStoredSession\?: number \| null/)
  // 累计读数后面紧跟同一个 aw-readout 里的 <small v-if="samplesStoredSession != null">
  assert.match(gauge, /\{\{ samplesStored \?\? [^}]+\}\}<small\s+v-if="samplesStoredSession != null"/)
  assert.match(gauge, />\s*\+\{\{ samplesStoredSession \}\} \{\{ t\('home\.kpi\.samplesSession'\) \}\}<\/small>/)
  // 累计值与本次运行各自有口径提示
  assert.match(gauge, /t\('home\.kpi\.samplesTip'\)/)
  assert.match(gauge, /t\('home\.kpi\.samplesSessionTip'\)/)
})

test('R69 仪表盘页面把 daq.meta.samplesStoredSession 传给量规带', () => {
  assert.match(page, /daq\.meta\.samplesStoredSession \?\? null/)
  assert.match(page, /:samples-stored-session="samplesStoredSession"/)
})

test('R69 中英文案齐备（i18n 对等）', () => {
  for (const key of ['samplesTip', 'samplesSession', 'samplesSessionTip']) {
    assert.match(zh, new RegExp(`${key}: '`), `zh-CN 缺少 home.kpi.${key}`)
    assert.match(en, new RegExp(`${key}: '`), `en 缺少 home.kpi.${key}`)
  }
  assert.match(zh, /samplesSession: '本次运行'/)
  assert.match(en, /samplesSession: 'this run'/)
})
