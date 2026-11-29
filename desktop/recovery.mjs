/**
 * 桌面渲染恢复策略（可单测的纯函数）。
 *
 * 2026-11-29 实机：sidecar 重启后换 origin，渲染层停在 chrome-error://chromewebdata/；
 * desktop/main.mjs 只有 did-finish-load，没有失败/崩溃/无响应处理。
 * 这里只放策略；main.mjs 负责事件接线与 WebContentsView 重建。
 */
import { isAppUrl } from './sidecar.mjs'

/** 首次 1s，逐次退避，封顶 30s。 */
export const RECOVERY_DELAYS_MS = [1_000, 2_000, 5_000, 10_000, 30_000]

export function recoveryDelayMs(attempt) {
  const i = Math.max(0, Math.min(Math.floor(Number(attempt) || 0), RECOVERY_DELAYS_MS.length - 1))
  return RECOVERY_DELAYS_MS[i]
}

/** 连续失败到该次数后重建 WebContentsView（不是继续 loadURL）。 */
export const REBUILD_AFTER_FAILURES = 3

export function shouldRebuildAfterFailures(failStreak) {
  return Number(failStreak) >= REBUILD_AFTER_FAILURES
}

/**
 * 是否应接管一次 did-fail-load：
 * - 只看主 frame；
 * - 忽略 -3（ERR_ABORTED，导航被新请求取代是正常现象）；
 * - 只接管本实例 origin 的 URL（外链/错误页不重试）。
 */
export function shouldRecoverLoad(input) {
  if (!input.isMainFrame) return false
  if (Number(input.errorCode) === -3) return false
  return isAppUrl(input.validatedURL, input.origin)
}
