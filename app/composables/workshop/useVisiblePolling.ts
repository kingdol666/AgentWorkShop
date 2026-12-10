/**
 * useVisiblePolling —— 可见窗口定时刷新：API/脚本可在当前窗口之外新建会话等实体，
 * 已打开页面需要定期静默同步；页签隐藏时跳过，重新可见时立即刷一次。
 * 调用方在 refresh 内自带频道/加载守卫；仅在客户端挂载（onMounted 注册）。
 */
import { onBeforeUnmount, onMounted } from 'vue'

export function useVisiblePolling(refresh: () => void, options: { intervalMs?: number } = {}): void {
  const onVisibility = () => {
    if (!document.hidden) refresh()
  }
  let timer: ReturnType<typeof setInterval> | null = null
  onMounted(() => {
    timer = setInterval(() => {
      if (!document.hidden) refresh()
    }, options.intervalMs ?? 30_000)
    document.addEventListener('visibilitychange', onVisibility)
  })
  onBeforeUnmount(() => {
    if (timer) clearInterval(timer)
    document.removeEventListener('visibilitychange', onVisibility)
  })
}
