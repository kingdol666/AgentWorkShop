/**
 * 监控页的数据面:快照轮询、自动刷新定时器、终止动作。
 *
 * 副作用只在这里注册一次 —— 快照(ref)与 5s 定时器都是**唯一副本**,页面调一次、
 * 子组件只消费 props,所以拆组件不会多出第二份实时数据或第二个定时器;
 * onMounted 建定时器与 onBeforeUnmount 拆定时器仍成对出现在同一个 composable 里
 * (子组件不碰任何订阅/清理,调用方也无须再造一遍清理逻辑)。
 */
import { message } from 'ant-design-vue'
import type { AgentView, ApiEnvelope, MonitorSnapshot, ProcessView } from '../types'
import { narrowFetch } from '../../../stores/workshop/narrow-fetch'
import { useUserStore } from '../../../stores/workshop/user'
import { formatLocalClock } from '@/app/composables/workshop/useLocalTime'
import { apiErrorMessage } from '@/app/utils/api-error'

export interface MonitorDataHooks {
  /** 首次拉取完成后的回调(?agentId=&channelId= 深链自动开终端;只有 onMounted 那次拉取会触发) */
  onInitialPoll?: () => void
}

export function useMonitorData(hooks: MonitorDataHooks = {}) {
  const { t } = useI18n()
  const userStore = useUserStore()

  const snapshot = ref<MonitorSnapshot | null>(null)
  const loading = ref(false)
  const autoRefresh = ref(true)
  const lastUpdated = ref('')
  const pollError = ref('')
  let sequence = 0
  let disposed = false

  const poll = async (): Promise<void> => {
    if (disposed || !userStore.isLoggedIn) return
    const request = ++sequence
    loading.value = true
    try {
      const res = await narrowFetch<ApiEnvelope<MonitorSnapshot>>('/api/system/monitor', {
        headers: userStore.authHeaders(),
        signal: AbortSignal.timeout(15000),
        retry: 0,
      })
      if (request !== sequence) return
      if (!res.data) throw new Error(res.message || t('monitor.loadFailed'))
      snapshot.value = res.data
      lastUpdated.value = formatLocalClock(new Date().toISOString())
      pollError.value = ''
    }
    catch (e) {
      // Keep the last successful snapshot visible with a persistent warning.
      if (request === sequence) pollError.value = apiErrorMessage(e, t('monitor.loadFailed'))
    }
    finally {
      if (request === sequence) loading.value = false
    }
  }

  // 自动刷新(默认 5s;仅在已登录且有 token 时轮询)
  let timer: ReturnType<typeof setInterval> | null = null
  const applyTimer = (): void => {
    if (timer) {
      clearInterval(timer)
      timer = null
    }
    if (autoRefresh.value && userStore.isLoggedIn) {
      timer = setInterval(() => {
        if (!loading.value) void poll()
      }, 5000)
    }
  }
  watch(autoRefresh, () => applyTimer())
  watch(() => userStore.isLoggedIn, () => {
    if (userStore.isLoggedIn) void poll()
    else {
      sequence++
      snapshot.value = null
      loading.value = false
      lastUpdated.value = ''
      pollError.value = ''
    }
    applyTimer()
  })

  onMounted(() => {
    if (userStore.isLoggedIn) {
      void poll().then(() => {
        if (!disposed && userStore.isLoggedIn) hooks.onInitialPoll?.()
      })
    }
    applyTimer()
  })
  onBeforeUnmount(() => {
    disposed = true
    sequence++
    if (timer) clearInterval(timer)
  })

  // ===== 终止动作 =====
  const terminating = ref(false)
  type TerminateBody = Pick<AgentView, 'channelId' | 'agentId'> | Pick<ProcessView, 'pid'>
  async function terminate(body: TerminateBody, target: string): Promise<void> {
    if (terminating.value || disposed || !userStore.isLoggedIn) return
    terminating.value = true
    try {
      const res = await narrowFetch<ApiEnvelope<{ stopped?: boolean, killed?: boolean }>>('/api/system/monitor/terminate', {
        method: 'POST',
        headers: userStore.authHeaders(),
        body,
      })
      const accepted = 'pid' in body ? res.data?.killed : res.data?.stopped
      if (res.code !== 0) message.error(res.message || t('monitor.failed'))
      else if (accepted === true) message.info(`${target} · ${t('monitor.terminateAccepted')}`)
      else message.warning(`${target} · ${t('monitor.terminateUnconfirmed')}`)
    }
    catch (e) {
      message.error(apiErrorMessage(e, t('monitor.failed')))
    }
    finally {
      // The OS may have accepted the request while the process is still running.
      await poll()
      terminating.value = false
    }
  }
  const doTerminateAgent = (a: AgentView) => terminate({ channelId: a.channelId, agentId: a.agentId }, a.name)
  const doTerminatePid = (p: ProcessView) => terminate({ pid: p.pid }, `PID ${p.pid}`)

  return {
    snapshot,
    loading,
    autoRefresh,
    lastUpdated,
    pollError,
    terminating,
    poll,
    doTerminateAgent,
    doTerminatePid,
  }
}
