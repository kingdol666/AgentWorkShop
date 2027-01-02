/**
 * aw-pi 内核运行参数（纯函数，便于单测）：
 *  - 压缩参数按模型上下文窗口缩放。pi 默认 reserveTokens=16384 / keepRecentTokens=20000 面向
 *    128k+ 窗口；在 64k 窗口上，本平台"消息条数少、工具结果大"的会话消息总量常低于 20k，
 *    prepareCompaction 找不到切点 → 压缩恒为空操作 → pi 的 length 自恢复必然失败
 *    （2027-01-02 OpenPLC SIL 实机：会话 Lead 首次调用 45.3k token，一个规划回合后 62.9k。
 *    该轮受管 models.json 把窗口配成 65536，pi 的 clampMaxTokensToContext 随即把 max_tokens 夹到 1；
 *    模型真实窗口 ≥345k，但这套保护对真实的小窗口模型同样必要）。
 *  - 重试耐心覆盖供应商按分钟的限流窗口。pi 默认 3 次、2s 起步（本适配器此前 10s）共 70s，
 *    不足以等出 30 请求/分钟的窗口；默认 5 次、15s 起步、40s 封顶共约 165s。
 */

export interface KernelCompactionSettings {
  enabled: boolean
  reserveTokens?: number
  keepRecentTokens?: number
}

export interface KernelRetrySettings {
  maxRetries: number
  baseDelayMs: number
}

/** pi 上限；超过该窗口直接沿用 pi 默认值。 */
const PI_DEFAULT_RESERVE_TOKENS = 16384
const PI_DEFAULT_KEEP_RECENT_TOKENS = 20000
/** 供应商重试的最大 agent 侧延迟（与 pi 默认 maxAgentDelayMs 同量级）。 */
export const AWPI_RETRY_MAX_AGENT_DELAY_MS = 40_000

export function boundedRetrySetting(value: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number(value)
  return value?.trim() && Number.isSafeInteger(n) ? Math.min(max, Math.max(min, n)) : fallback
}

/**
 * 窗口未知（0/缺省）时只开启压缩、沿用 pi 默认；已知窗口时预留 ~20%、保留近期 ~12%，
 * 并夹在 [2000, pi 默认] / [8000, pi 默认] 之间，保证切点落在消息区内。
 */
export function scaledCompactionSettings(contextWindow: number | null | undefined): KernelCompactionSettings {
  const window = typeof contextWindow === 'number' && Number.isFinite(contextWindow) && contextWindow > 0 ? contextWindow : 0
  if (!window) return { enabled: true }
  return {
    enabled: true,
    reserveTokens: clamp(Math.round(window * 0.2), 8000, PI_DEFAULT_RESERVE_TOKENS),
    keepRecentTokens: clamp(Math.round(window * 0.12), 2000, PI_DEFAULT_KEEP_RECENT_TOKENS),
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/** 环境变量可覆盖（范围夹紧）：AW_AWPI_RETRY_MAX_RETRIES ∈ [0,5]，AW_AWPI_RETRY_BASE_DELAY_MS ∈ [1000,15000]。 */
export function retrySettingsFromEnv(env: Record<string, string | undefined>): KernelRetrySettings {
  return {
    maxRetries: boundedRetrySetting(env.AW_AWPI_RETRY_MAX_RETRIES, 5, 0, 5),
    baseDelayMs: boundedRetrySetting(env.AW_AWPI_RETRY_BASE_DELAY_MS, 15_000, 1000, 15_000),
  }
}
