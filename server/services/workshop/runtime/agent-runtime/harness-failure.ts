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

export type HarnessFailureClass = 'budget' | 'auth' | 'model' | 'network' | 'other'

/** 人工干预才可能恢复的类别(预算/凭据/模型配置)——重试无意义,触发熔断 */
export const HARNESS_TERMINAL_CLASSES: ReadonlySet<HarnessFailureClass> = new Set(['budget', 'auth', 'model'])

/** 连续同类终态失败达到该次数 → 熔断 */
export const HARNESS_FAIL_STREAK_LIMIT = 3

/** 熔断后半开冷却:距最后一次失败超过该时长,放行探测回合(成功复位/再失败立即重新熔断) */
export const HARNESS_FAIL_COOLDOWN_MS = 5 * 60_000

/**
 * 供应商预算墙的跨 Agent 冷却(2026-11-29 修复)。
 * 预算窗口通常是小时级(USTC $30/3h);per-agent 5min 半开只会让 4 个 agent
 * 每 5 分钟各打死一次供应商,形成日志/请求风暴。默认 3h,可用
 * AW_PROVIDER_BUDGET_COOLDOWN_MS 覆盖。
 */
export const PROVIDER_BUDGET_COOLDOWN_MS = (() => {
  const raw = Number(process.env.AW_PROVIDER_BUDGET_COOLDOWN_MS)
  return Number.isFinite(raw) && raw > 0 ? raw : 3 * 3_600_000
})()

export interface ProviderBudgetCooldown {
  until: number
  reason: string
  spend?: string
  limit?: string
}

const providerCooldowns = new Map<string, ProviderBudgetCooldown>()

/** 供应商冷却键:provider/model(缺省 unknown;同 key 的所有 Agent 共享冷却)。 */
export function providerKeyOf(provider?: unknown, model?: unknown): string {
  const p = String(provider ?? '').trim() || 'unknown'
  const m = String(model ?? '').trim() || 'unknown'
  return `${p}/${m}`
}

/** 记录一次预算墙:所有同 provider/model 的 Agent 在此窗口内不再发回合。 */
export function recordProviderBudgetBlock(key: string, message: string, now = Date.now()): ProviderBudgetCooldown {
  const spend = message.match(/spend=\$?([\d.]+)/i)?.[1]
  const limit = message.match(/limit=\$?([\d.]+)/i)?.[1]
  const entry: ProviderBudgetCooldown = {
    until: now + PROVIDER_BUDGET_COOLDOWN_MS,
    reason: message.slice(0, 300),
    ...(spend ? { spend } : {}),
    ...(limit ? { limit } : {}),
  }
  providerCooldowns.set(key, entry)
  return entry
}

/** 当前生效的冷却;过期自动清除。 */
export function providerBudgetCooldown(key: string, now = Date.now()): ProviderBudgetCooldown | null {
  const entry = providerCooldowns.get(key)
  if (!entry) return null
  if (entry.until <= now) {
    providerCooldowns.delete(key)
    return null
  }
  return entry
}

/** 测试/运维复位:不传 key = 清空全部。 */
export function clearProviderBudgetCooldown(key?: string): void {
  if (key) providerCooldowns.delete(key)
  else providerCooldowns.clear()
}

/** 回合失败分类:code+message 合并小写后按特征归类(network 允许重试,不参与熔断) */
export function classifyHarnessFailure(code: string, message: string): HarnessFailureClass {
  const m = `${code} ${message}`.toLowerCase()
  // 422 也可能是参数错误;只有同时出现预算/配额特征才归 budget(2026-11-29 修复)
  if (/422/.test(m) && /budget|quota|exceeded|spend=|limit=/.test(m)) return 'budget'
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
