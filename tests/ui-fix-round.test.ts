/**
 * 第二轮 UI 收口（P0-1/P2/P5 的可操作面）：
 * - 任务 composer 的根预算输入（budget_minutes 真正随提交下发）；
 * - 产线操作流的写后验证 ACK 分级徽标（readback-verified / echo-ack / transport-ack / unverified）；
 * - DAQ 节点详情页的派生指标阈值覆盖编辑器（metricRules，空值=继承模板）。
 *
 * 只做接线级回归：真实渲染验收在 Web/Electron 实机轮（截图+交互）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

test('任务 composer：预算输入 + budget_minutes 随 submitTask 下发', () => {
  const composer = read('../app/components/workshop/Composer.vue')
  assert.match(composer, /budgetMinutes/)
  assert.match(composer, /budget_minutes: budgetMinutes\.value \?\? undefined/)
  const toolbar = read('../app/components/workshop/composer/ComposerToolbar.vue')
  assert.match(toolbar, /budgetMinutesModel/)
  assert.match(toolbar, /composer\.budget/)
  const api = read('../app/composables/workshop/useWorkshopApi.ts')
  assert.match(api, /budget_minutes\?: number/)
})

test('产线操作流：写控 ACK 分级徽标', () => {
  const feed = read('../app/pages/operations/composables/useOperationsFeed.ts')
  assert.match(feed, /export function ackOf/)
  for (const ack of ['readback-verified', 'echo-ack', 'transport-ack', 'unverified']) {
    assert.match(feed, new RegExp(ack))
  }
  const timeline = read('../app/components/operations/OperationsTimeline.vue')
  assert.match(timeline, /ackOf\(row\)/)
  assert.match(timeline, /operations\.ack\./)
  const audit = read('../server/services/workshop/dcw/dcw-controller/write-audit.ts')
  assert.match(audit, /ack: args\.outcome\.ack \?\? null/)
})

test('DAQ 详情：metricRules 编辑器接到 PATCH', () => {
  const form = read('../app/components/daq/DaqDetailParamForm.vue')
  assert.match(form, /templateMetrics/)
  assert.match(form, /daqDetail\.metricRules/)
  assert.match(form, /metricRows/)
  assert.match(form, /metricAlarmHigh|metricAlarmLow/)
  const params = read('../app/pages/daq/composables/useDaqDetailParams.ts')
  assert.match(params, /metricRules: Record<string, DaqMetricRuleOverride>/)
  assert.match(params, /metricRules: effectiveMetricRules\(\)/)
  assert.match(params, /templateMetrics/)
  const page = read('../app/pages/daq/[id].vue')
  assert.match(page, /:template-metrics="templateMetrics"/)
})
