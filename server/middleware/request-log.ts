import { defineEventHandler } from 'h3'

/**
 * 全局请求日志中间件（Nitro 自动注册，作用于所有请求）。
 *
 * 高频率健康探活/插件清单轮询不再逐条落盘(否则 15s 轮询一天就刷出数千行、放大日志 IO);
 * 默认只记录慢请求(>= AW_SLOW_REQUEST_MS, 缺省 800ms)与 5xx,便于直接定位后端瓶颈。
 * 排查全量链路时设 AW_API_LOG_ALL=1 恢复逐条记录。
 */
const SLOW_REQUEST_MS = (() => {
  const raw = Number(process.env.AW_SLOW_REQUEST_MS)
  return Number.isFinite(raw) && raw >= 100 ? raw : 800
})()
const LOG_ALL = process.env.AW_API_LOG_ALL === '1'
const NOISY_PATHS = new Set(['/api/health', '/api/plugins/manifest'])

export default defineEventHandler((event) => {
  if (!event.path.startsWith('/api')) return
  const route = event.path.split('?')[0] ?? event.path
  if (!LOG_ALL && (NOISY_PATHS.has(route) || route.startsWith('/api/system/settings/events'))) return
  const start = performance.now()
  event.node?.res?.once('close', () => {
    const ms = Math.round(performance.now() - start)
    const status = event.node?.res?.statusCode ?? 0
    if (!LOG_ALL && ms < SLOW_REQUEST_MS && status < 500) return
    const flag = ms >= SLOW_REQUEST_MS ? 'slow' : 'err'
    console.log(`[api-${flag}] ${event.method} ${event.path} - ${ms}ms${status >= 500 ? ` status=${status}` : ''}`)
  })
})
