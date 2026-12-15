/**
 * 事件循环延迟观测(健康端点/运维排障用)。
 * 用 Node 内置 monitorEventLoopDelay 采样,读取后重置直方图 —— 每次 health 返回的是
 * 上一次探活窗口内的平均阻塞延迟;事件循环一旦被同步长任务卡住,监控端会直接看到飙升值。
 */
import { monitorEventLoopDelay } from 'node:perf_hooks'

const RESOLUTION_MS = 20
const g = globalThis as typeof globalThis & {
  __awEventLoopDelay?: { monitor: ReturnType<typeof monitorEventLoopDelay>, enabled: boolean }
}

function state(): { monitor: ReturnType<typeof monitorEventLoopDelay>, enabled: boolean } {
  if (!g.__awEventLoopDelay) {
    g.__awEventLoopDelay = { monitor: monitorEventLoopDelay({ resolution: RESOLUTION_MS }), enabled: false }
  }
  if (!g.__awEventLoopDelay.enabled) {
    g.__awEventLoopDelay.monitor.enable()
    g.__awEventLoopDelay.enabled = true
  }
  return g.__awEventLoopDelay
}

/** 读取并重置窗口内的平均事件循环延迟(ms),失败返回 0(监控不得拖垮健康端点)。 */
export function readEventLoopLagMs(): number {
  try {
    const { monitor } = state()
    const meanMs = Number(monitor.mean) / 1e6
    monitor.reset()
    if (!Number.isFinite(meanMs)) return 0
    return Math.max(0, Math.round(meanMs - RESOLUTION_MS))
  }
  catch {
    return 0
  }
}
