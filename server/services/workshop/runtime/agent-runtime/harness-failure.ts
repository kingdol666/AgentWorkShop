/**
 * harness 回合失败分类与熔断(2026-10-30 缺陷修复:LLM 预算耗尽任务假活)。
 *
 * 问题:预算耗尽/凭据失效这类"重试不可能成功"的回合失败,此前走既有重投链
 * (每消息 ≤2 次)后任务虽会落 FAILED,但新派发/监督回合继续打死供应商,
 * 任务反复假活,运维只能翻日志发现"预算墙"。
 *
 * 机制(纯函数,无状态;状态由 AgentRuntime 持有):
 *   分类 → 连败串(同类累加/异类重置) → 终态类达阈值即熔断:
 *   当前 WORKING 任务按 HARNESS_UNAVAILABLE_* 收口 + 停止重投;
 *   冷却窗(默认 5min)过后自动半开,允许一次探测回合——成功即复位,再失败立即重新熔断。
 */

import { HARNESS_INSUFFICIENT_QUOTA, isRateLimitFailure } from '../../types/task'

export type HarnessFailureClass = 'budget' | 'auth' | 'model' | 'network' | 'ratelimit' | 'other'

/** 硬额度错误只停止本次执行。普通 429、并发限制或短期流量配额仍按原策略重试。 */
export function quotaFailure(code: string, message: string) {
  const source = code + ' ' + message
  const status = /(?:^|\D)429(?!\d)/.test(source)
  const balance = source.match(/余额不足(?:或无可用资源包)?[，,]?\s*(?:请充值)?[。.]?/)?.[0]
  const insufficient = /(?:^|[^a-z0-9])insufficient_quota\b/i.test(source)
  const billingCode = /\bcode["']?\s*[:=]\s*["']?1113\b/i.test(source) || code === '1113'
  if (!insufficient && !(status && (billingCode || balance)) && !(billingCode && balance)) return
  // SDK 异常文本可能夹带请求头、URL 或密钥。仅保留可核对的错误码和供应商额度原文。
  const parts = [
    /^(?:[A-Z][A-Z0-9]*_){1,4}(?:ERROR|429)$/.test(code) ? code : '',
    status && !code.endsWith('_429') ? '429' : '',
    balance, insufficient ? 'insufficient_quota' : '', billingCode ? '(code=1113)' : '',
  ]
  return {
    code: HARNESS_INSUFFICIENT_QUOTA,
    message: parts.filter(Boolean).join(' ') + '。模型供应商可用额度不足，已停止本次自动重试。请核对账户余额或资源包，额度恢复后手动重试。',
  }
}

/** SDK 异常的 HTTP 状态和业务码常不在 message 里。只取已知标量，不序列化请求或响应。 */
export function quotaFailureFromError(err: unknown) {
  const obj = err && typeof err === 'object' ? err as Record<string, unknown> : {}
  const nested = obj.error && typeof obj.error === 'object' ? obj.error as Record<string, unknown> : {}
  const scalar = (v: unknown) => typeof v === 'string' || typeof v === 'number' ? String(v) : ''
  const status = [obj.status, obj.statusCode].some(v => scalar(v) === '429') ? '429' : ''
  const codes = [obj.code, nested.code].map(v => 'code=' + scalar(v)).join(' ')
  return quotaFailure('RUN_ERROR', [status, codes, scalar(obj.message), scalar(nested.message), scalar(err)].join(' '))
}

/** 人工干预才可能恢复的类别(预算/凭据/模型配置)——重试无意义,触发熔断 */
export const HARNESS_TERMINAL_CLASSES: ReadonlySet<HarnessFailureClass> = new Set(['budget', 'auth', 'model'])

/** 连续同类终态失败达到该次数 → 熔断 */
export const HARNESS_FAIL_STREAK_LIMIT = 3

/** 熔断后半开冷却:距最后一次失败超过该时长,放行探测回合(成功复位/再失败立即重新熔断) */
export const HARNESS_FAIL_COOLDOWN_MS = 5 * 60_000

/**
 * 回合失败分类:code+message 合并小写后按特征归类(network 允许重试,不参与熔断)。
 *
 * 2026-11-29 口径修正：供应商预算墙是外部配额，平台不代用户做跨 Agent 长冷却；
 * 只保留“错误原文进入任务 history → 前端可见”这一条，恢复后用户直接重发即可。
 */
export function classifyHarnessFailure(code: string, message: string): HarnessFailureClass {
  if (code === HARNESS_INSUFFICIENT_QUOTA || quotaFailure(code, message)) return 'budget'
  const m = `${code} ${message}`.toLowerCase()
  // 422 也可能是参数错误;只有同时出现预算/配额特征才归 budget(2026-11-29 修复)
  if (/422/.test(m) && /budget|quota|exceeded|spend=|limit=/.test(m)) return 'budget'
  // 普通限流可退避重试，不是终态类：必须先于 auth 判定——供应商限流原文常回显
  // "api_key: <标识>"，此前被 auth 正则命中，连续三次即熔断 5 分钟（2027-01-02 实机）。
  // 错误码自带 HTTP 状态时以状态为准（401/403 仍是 auth），只有 429 或无状态时按原文判别。
  const codedStatus = code.match(/_(\d{3})$/)?.[1]
  if (codedStatus ? codedStatus === '429' : isRateLimitFailure(null, message)) return 'ratelimit'
  if (/401|403|unauthorized|forbidden|invalid[ _-]?api[ _-]?key|api[ _-]?key/.test(m)) return 'auth'
  if (/404|model not found|no such model|not_found/.test(m)) return 'model'
  if (/econn|etimedout|timeout|rpc_broken|spawn|fetch failed|network/.test(m)) return 'network'
  return 'other'
}

export interface HarnessFailStreak {
  cls: HarnessFailureClass
  count: number
  lastAt: number
}

/** 更新连败串:同类累加,异类重置为 1(全新问题重新计数) */
export function recordHarnessFailure(prev: HarnessFailStreak | null, cls: HarnessFailureClass, now = Date.now()): HarnessFailStreak {
  return prev && prev.cls === cls
    ? { cls, count: prev.count + 1, lastAt: now }
    : { cls, count: 1, lastAt: now }
}

/**
 * 熔断是否生效:终态类 + 达阈值 + 处于冷却窗内。
 * 冷却窗外(超过 HARNESS_FAIL_COOLDOWN_MS 未失败)自动半开放行探测,
 * 探测失败会经 recordHarnessFailure 刷新 lastAt 立即重新生效。
 */
export function harnessBreakerActive(streak: HarnessFailStreak | null, now = Date.now()): boolean {
  if (!streak) return false
  if (!HARNESS_TERMINAL_CLASSES.has(streak.cls)) return false
  if (streak.count < HARNESS_FAIL_STREAK_LIMIT) return false
  return now - streak.lastAt < HARNESS_FAIL_COOLDOWN_MS
}
