/**
 * 桌面 sidecar 健康探针策略（可单测的纯函数）。
 *
 * 2026-11-29 实机：start.mjs 每 30s 探一次、10s 超时、连续 3 次失败即 SIGKILL；
 * 负载高时健康端点 4.5s 才回，仍可能连续超时，导致 6 次重启 + 换端口 + 黑屏。
 * 新策略：30s 超时；3 次失败进入 degraded；从**进入 degraded** 起算再观察 60s
 * 仍失败才重启（2026-11-30 评审:从首次失败起算时,30s 一拍的第 3 次失败恰好
 * 满 60s,宽限窗从未生效过）。
 */
export const HEALTH_PROBE_TIMEOUT_MS = 30_000
export const HEALTH_FAIL_STREAK_LIMIT = 3
export const HEALTH_DEGRADED_GRACE_MS = 60_000
/** 有在跑任务/待审批时延长观察窗：重启会丢掉工具结果、HITL 卡片与回合续作。 */
export const HEALTH_BUSY_GRACE_MS = 10 * 60_000

export function shouldRestartAfterHealthFailures(input) {
  if (!Number.isFinite(input.failStreak) || input.failStreak < HEALTH_FAIL_STREAK_LIMIT) return false
  if (!Number.isFinite(input.degradedAt) || input.degradedAt <= 0) return false
  const now = input.now ?? Date.now()
  const grace = input.busyWork === true ? HEALTH_BUSY_GRACE_MS : HEALTH_DEGRADED_GRACE_MS
  return now - input.degradedAt >= grace
}
