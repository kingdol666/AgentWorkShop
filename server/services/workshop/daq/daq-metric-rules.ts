/**
 * 节点级 metric 阈值覆盖（2026-11-29 实机修复）。
 *
 * 背景：`thickness-scan` 模板的 metrics 阈值是流延膜语义（max.alarmHigh=0.62mm），
 * 被瓶坯壁厚节点（量程 0.8–3mm、值 1.98mm）复用时永久误报。节点需要能覆盖阈值，
 * 且覆盖值必须在节点量程内、键必须在模板 metrics 内，避免拼写错误静默失效。
 */

import type { DaqMetricRule, DaqMetricRuleOverride } from '../../../../shared/daq-protocol'
import { AppError, ErrorCodes } from '../../../utils/errors'

const ALLOWED = ['warnLow', 'warnHigh', 'alarmLow', 'alarmHigh'] as const

function bad(message: string): AppError {
  return new AppError(400, ErrorCodes.VALIDATION_ERROR, message)
}

/**
 * 归一 + 校验节点级阈值覆盖。
 * @returns undefined = 未配置；否则只含显式给出的阈值键。
 */
export function normalizeMetricRuleOverrides(
  input: unknown,
  opts: { min: number, max: number, templateMetrics?: DaqMetricRule[] },
): Record<string, DaqMetricRuleOverride> | undefined {
  if (input == null) return undefined
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw bad('metricRules 必须是对象：{ "<metricKey>": { alarmHigh?, warnLow?, ... } }')
  }
  const known = new Map((opts.templateMetrics ?? []).map(m => [m.key, m]))
  const out: Record<string, DaqMetricRuleOverride> = {}
  for (const [key, raw] of Object.entries(input as Record<string, unknown>)) {
    const tpl = known.get(key)
    if (!tpl) {
      const keys = [...known.keys()]
      throw bad(`metricRules 含未知指标「${key}」；模板可用指标：${keys.length ? keys.join('、') : '(无 metrics)'}`)
    }
    if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) {
      throw bad(`metricRules.${key} 必须是阈值对象`)
    }
    const rule: DaqMetricRuleOverride = {}
    for (const k of ALLOWED) {
      const v = (raw as Record<string, unknown>)[k]
      if (v == null) continue
      const n = Number(v)
      if (!Number.isFinite(n)) throw bad(`metricRules.${key}.${k} 必须是有限数字`)
      if (n < opts.min || n > opts.max) {
        throw bad(`metricRules.${key}.${k}=${n} 不在节点量程 [${opts.min}, ${opts.max}] 内；越界阈值永远不会正确触发`)
      }
      rule[k] = n
    }
    if (Object.keys(rule).length === 0) {
      throw bad(`metricRules.${key} 至少提供一个阈值（warnLow/warnHigh/alarmLow/alarmHigh）`)
    }
    if (rule.warnLow != null && rule.warnHigh != null && rule.warnLow > rule.warnHigh) {
      throw bad(`metricRules.${key}.warnLow(${rule.warnLow}) 不能大于 warnHigh(${rule.warnHigh})`)
    }
    if (rule.alarmLow != null && rule.alarmHigh != null && rule.alarmLow > rule.alarmHigh) {
      throw bad(`metricRules.${key}.alarmLow(${rule.alarmLow}) 不能大于 alarmHigh(${rule.alarmHigh})`)
    }
    // 预警带必须落在告警带内侧(2026-11-30 评审:warnHigh 2.9 > alarmHigh 2.1 曾被接受)
    if (rule.warnHigh != null && rule.alarmHigh != null && rule.warnHigh > rule.alarmHigh) {
      throw bad(`metricRules.${key}.warnHigh(${rule.warnHigh}) 不能大于 alarmHigh(${rule.alarmHigh})；预警阈值必须先于告警触发`)
    }
    if (rule.warnLow != null && rule.alarmLow != null && rule.warnLow < rule.alarmLow) {
      throw bad(`metricRules.${key}.warnLow(${rule.warnLow}) 不能小于 alarmLow(${rule.alarmLow})；预警阈值必须先于告警触发`)
    }
    out[key] = rule
  }
  return Object.keys(out).length ? out : undefined
}
