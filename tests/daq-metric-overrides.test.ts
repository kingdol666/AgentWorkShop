/**
 * PR6: 数采节点级 metric 阈值覆盖。
 *
 * 复现（2026-11-29）：thickness-scan 模板 max.alarmHigh=0.62mm 是流延膜语义；
 * 瓶坯壁厚节点量程 0.8–3mm、值 1.98mm，被模板阈值永久判 alarm。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-daq-metric-'))
delete process.env.AW_BENCH_MODE

const { getDaqController } = await import('../server/services/workshop/daq/daq-controller/index')
const { findDaqTemplate } = await import('../server/services/workshop/daq/daq-templates')

const ctrl = getDaqController()
const tpl = findDaqTemplate('thickness-scan')!
const override = {
  max: { alarmHigh: 2.824 },
  avg: { warnLow: 0.976, warnHigh: 2.824 },
}
const make = (metricRules?: Record<string, unknown>) => ctrl.create({
  name: 'P5壁厚截面PV', templateRef: 'thickness-scan', driver: 'mock',
  unit: 'mm', min: 0.8, max: 3, decimals: 3, warnLow: 0.976, warnHigh: 2.824, intervalMs: 5000,
  ...(metricRules !== undefined ? { metricRules } : {}),
})

test('无覆盖且节点量程不含模板阈值：越量程模板阈值被忽略，不误报', () => {
  const node = make() // 节点量程 0.8–3mm，模板 alarmHigh 0.62mm 在量程之外
  ctrl.evaluateMetricAlarms(node, tpl, { avg: 1.98, max: 1.981 })
  assert.notEqual(node.state, 'alarm')
  // 若节点量程确实包含模板阈值（0.4–3mm），模板语义继续生效，1.98 仍判 alarm（需要 metricRules 覆盖）
  const wide = ctrl.create({
    name: 'P5宽量程壁厚', templateRef: 'thickness-scan', driver: 'mock',
    unit: 'mm', min: 0.4, max: 3, decimals: 3, intervalMs: 5000,
  })
  ctrl.evaluateMetricAlarms(wide, tpl, { avg: 1.98, max: 1.981 })
  assert.equal(wide.state, 'alarm')
})

test('有覆盖：1.981 不 alarm；2.9 才 alarm', () => {
  const node = make(override)
  assert.deepEqual(node.metricRules, override)
  ctrl.evaluateMetricAlarms(node, tpl, { avg: 1.98, max: 1.981 })
  assert.notEqual(node.state, 'alarm')
  ctrl.evaluateMetricAlarms(node, tpl, { avg: 2.9, max: 2.9 })
  assert.equal(node.state, 'alarm')
})

test('阈值越界/未知指标/非法顺序 → 400', () => {
  assert.throws(() => make({ max: { alarmHigh: 5 } }), /不在节点量程/)
  assert.throws(() => make({ nope: { alarmHigh: 1 } }), /未知指标/)
  assert.throws(() => make({ avg: { warnLow: 3, warnHigh: 1 } }), /warnLow.*不能大于/)
  assert.throws(() => make({ max: { alarmHigh: 'x' } }), /有限数字/)
})

test('PATCH 可覆盖/清空；视图回显 metricRules', () => {
  const node = make()
  const patched = ctrl.patch(node.id, { metricRules: override })
  assert.deepEqual(patched.metricRules, override)
  assert.deepEqual(patched.toView().metricRules, override)
  const cleared = ctrl.patch(node.id, { metricRules: {} })
  assert.equal(cleared.metricRules, undefined)
})
