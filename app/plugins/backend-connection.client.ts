/**
 * 后端连接监控启动点:客户端挂载后立刻开始 /api/health 探活,并订阅全局请求/WS 信号。
 * 单例由 store 内部守卫,重复执行不会创建第二条轮询定时器。
 */
import { defineNuxtPlugin } from '#app'
import { useBackendConnectionStore } from '~/stores/workshop/backend'

export default defineNuxtPlugin(() => {
  const store = useBackendConnectionStore()
  store.start()
})
