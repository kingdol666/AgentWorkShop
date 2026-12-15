/**
 * 全局后端连接监控 store。
 *
 * 单一探活源:/api/health(3s 超时、单飞、指数退避 + 抖动、页面可见性/online 事件即时探活)。
 * - 单次失败先 degraded(右上角提示卡),连续失败达到阈值才 offline;
 * - workspace 尚未就绪单独标 WORKSHOP_STARTING,1s 后重试;
 * - 恢复后立即唤醒 WebSocket、广播 BACKEND_RECONNECTED_EVENT,UI 给出恢复提示;
 * - 桌面端经 window.awDesktop 联动壳层的后端探活/重启能力,Web 端只提供立即重连。
 */
import { defineStore } from 'pinia'
import {
  BACKEND_RECONNECTED_EVENT,
  HEALTH_PROBE_TIMEOUT_MS,
  HEALTH_SLOW_LAG_MS,
  HEALTH_SLOW_LATENCY_MS,
  classifyHealthResponse,
  emitBackendSignal,
  nextHealthPollDelay,
  readHealthPayload,
  statusAfterProbeFailure,
  subscribeBackendSignals,
  type BackendDesktopState,
  type BackendSignal,
  type BackendStatus,
  type HealthPayloadLike,
  type HealthProbeResult,
} from '~/utils/backend-connectivity'

interface DesktopBackendStatePayload {
  state?: string
  port?: number | null
  pid?: number | null
  origin?: string | null
  latencyMs?: number | null
  version?: string | null
  consecutiveFailures?: number
  lastError?: string | null
  restartCount?: number
  updatedAt?: string
}

interface DesktopBackendResult extends DesktopBackendStatePayload {
  ok?: boolean
  error?: string
  code?: string
}

interface DesktopConnectionBridge {
  onBackendState?: (callback: (state: DesktopBackendStatePayload) => void) => (() => void) | undefined
  reconnectBackend?: () => Promise<DesktopBackendResult>
  restartBackend?: () => Promise<DesktopBackendResult>
}

const RECOVERED_NOTICE_MS = 5_000
let healthTimer: ReturnType<typeof setTimeout> | null = null
let inFlightProbe: Promise<HealthProbeResult> | null = null
let activeProbeAbort: AbortController | null = null
let probeGeneration = 0
let signalUnsubscribe: (() => void) | null = null
let desktopUnsubscribe: (() => void) | null = null
let windowListenersBound = false
let windowHandlers: { online: () => void, visibility: () => void } | null = null
let moduleStarted = false
let lastRequestFailureProbeAt = 0

function desktopBridge(): DesktopConnectionBridge | null {
  if (typeof window === 'undefined') return null
  const bridge = (window as unknown as { awDesktop?: DesktopConnectionBridge }).awDesktop
  return bridge && typeof bridge === 'object' ? bridge : null
}

function failedProbe(errorCode: HealthProbeResult['errorCode'], errorMessage: string, status = 0): HealthProbeResult {
  return { ok: false, status, latencyMs: null, payload: null, errorCode, errorMessage }
}

/** 作废仍在途的探活:中止 fetch、递增代次,确保旧结果不会回写状态或重新排定时器。 */
function invalidateProbe(): void {
  probeGeneration += 1
  activeProbeAbort?.abort()
  activeProbeAbort = null
  inFlightProbe = null
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | null = null
  try {
    return await Promise.race([
      promise,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs)
      }),
    ])
  }
  finally {
    if (timer) clearTimeout(timer)
  }
}

function desktopStatePayload(state: DesktopBackendStatePayload): DesktopBackendStatePayload {
  const allowed = new Set(['connecting', 'online', 'degraded', 'offline'])
  return {
    state: allowed.has(String(state.state)) ? String(state.state) : '',
    port: Number.isInteger(state.port) ? Number(state.port) : null,
    pid: Number.isInteger(state.pid) ? Number(state.pid) : null,
    origin: typeof state.origin === 'string' ? state.origin : null,
    latencyMs: typeof state.latencyMs === 'number' ? state.latencyMs : null,
    version: typeof state.version === 'string' ? state.version : null,
    consecutiveFailures: Number.isFinite(Number(state.consecutiveFailures)) ? Number(state.consecutiveFailures) : 0,
    lastError: typeof state.lastError === 'string' ? state.lastError : null,
    restartCount: Number.isFinite(Number(state.restartCount)) ? Number(state.restartCount) : 0,
    updatedAt: typeof state.updatedAt === 'string' ? state.updatedAt : new Date().toISOString(),
  }
}

export const useBackendConnectionStore = defineStore('workshop.backendConnection', {
  state: () => ({
    status: 'checking' as BackendStatus,
    lastError: '',
    lastErrorCode: '' as '' | HealthProbeResult['errorCode'] | 'SLOW' | 'RESTART_FAILED' | 'DESKTOP_OFFLINE',
    lastOkAt: 0,
    lastCheckAt: 0,
    latencyMs: null as number | null,
    consecutiveFailures: 0,
    retryCount: 0,
    nextRetryAt: 0,
    probing: false,
    panelOpen: false,
    recoveredAt: 0,
    recoveredFrom: '' as '' | 'degraded' | 'offline' | 'restart',
    version: '',
    workshop: '',
    uptimeMs: 0,
    lagMs: 0,
    heapRatio: 0,
    desktopAvailable: false,
    desktop: desktopStatePayload({}),
    restarting: false,
  }),

  getters: {
    online: state => state.status === 'online',
    degraded: state => state.status === 'degraded',
    offline: state => state.status === 'offline',
    hasIssue: state => state.status === 'degraded' || state.status === 'offline' || state.status === 'restarting',
    canRestartBackend: state => state.desktopAvailable,
    summary: (state) => {
      if (state.status === 'online') return 'online'
      if (state.status === 'restarting') return 'restarting'
      if (state.status === 'offline') return 'offline'
      if (state.status === 'degraded') return 'degraded'
      return 'checking'
    },
  },

  actions: {
    start(): void {
      if (typeof window === 'undefined' || moduleStarted) return
      moduleStarted = true
      this.status = 'checking'
      this.detectDesktopBridge()
      signalUnsubscribe = subscribeBackendSignals(signal => this.handleSignal(signal))
      this.bindWindowEvents()
      void this.probe('startup')
    },

    stop(): void {
      moduleStarted = false
      if (healthTimer) {
        clearTimeout(healthTimer)
        healthTimer = null
      }
      signalUnsubscribe?.()
      signalUnsubscribe = null
      desktopUnsubscribe?.()
      desktopUnsubscribe = null
      this.unbindWindowEvents()
      invalidateProbe()
      this.probing = false
      this.panelOpen = false
    },

    detectDesktopBridge(): void {
      const bridge = desktopBridge()
      this.desktopAvailable = Boolean(bridge && typeof bridge.restartBackend === 'function')
      if (bridge?.onBackendState) {
        try {
          const unsub = bridge.onBackendState(state => this.applyDesktopState(state))
          desktopUnsubscribe = typeof unsub === 'function' ? unsub : null
        }
        catch { /* preload 版本不匹配时保持本地探活 */ }
      }
    },

    bindWindowEvents(): void {
      if (windowListenersBound || typeof window === 'undefined') return
      const online = () => {
        void this.probe('network-online')
      }
      const visibility = () => {
        if (!document.hidden) void this.probe('visible')
        else this.scheduleNext(nextHealthPollDelay({
          consecutiveFailures: this.consecutiveFailures,
          workshop: this.workshop,
          hidden: true,
        }))
      }
      window.addEventListener('online', online)
      document.addEventListener('visibilitychange', visibility)
      windowHandlers = { online, visibility }
      windowListenersBound = true
    },

    unbindWindowEvents(): void {
      if (!windowListenersBound || !windowHandlers || typeof window === 'undefined') return
      window.removeEventListener('online', windowHandlers.online)
      document.removeEventListener('visibilitychange', windowHandlers.visibility)
      windowHandlers = null
      windowListenersBound = false
    },

    clearHealthTimer(): void {
      if (healthTimer) {
        clearTimeout(healthTimer)
        healthTimer = null
      }
      this.nextRetryAt = 0
    },

    scheduleNext(delayMs: number): void {
      if (typeof window === 'undefined' || this.restarting) return
      this.clearHealthTimer()
      this.nextRetryAt = Date.now() + delayMs
      healthTimer = setTimeout(() => {
        healthTimer = null
        void this.probe('timer')
      }, delayMs)
    },

    handleSignal(signal: BackendSignal): void {
      if (!moduleStarted || this.restarting) return
      if (signal.type === 'request-failed' || signal.type === 'ws-closed') {
        // 请求/WS 失败是早期信号:立刻用 /api/health 裁决,避免一次业务 5xx 直接误判离线。
        const now = Date.now()
        if (now - lastRequestFailureProbeAt < 350) return
        lastRequestFailureProbeAt = now
        void this.probe(signal.type === 'ws-closed' ? 'ws-closed' : 'request-failed')
        return
      }
      if ((signal.type === 'request-ok' || signal.type === 'ws-open') && this.status !== 'online') {
        void this.probe(signal.type === 'ws-open' ? 'ws-open' : 'request-ok')
      }
    },

    applyDesktopState(raw: DesktopBackendStatePayload): void {
      this.desktop = desktopStatePayload(raw)
      this.desktopAvailable = true
      const state = this.desktop.state as BackendDesktopState
      if (state === 'online' && this.status !== 'online' && !this.restarting) {
        void this.probe('desktop-online')
      }
      else if ((state === 'offline' || state === 'degraded') && this.status === 'online') {
        void this.probe('desktop-issue')
      }
    },

    async probe(reason = 'auto', options: { manual?: boolean, force?: boolean } = {}): Promise<HealthProbeResult> {
      if (typeof window === 'undefined') return failedProbe('NETWORK', '仅浏览器端可探活')
      if (this.restarting) return failedProbe('NETWORK', '后端重启中')
      if (options.manual) this.probing = true
      if (inFlightProbe && !options.force) {
        try {
          return await inFlightProbe
        }
        finally {
          if (options.manual) this.probing = false
        }
      }
      this.clearHealthTimer()
      if (options.force) activeProbeAbort?.abort()
      const generation = ++probeGeneration
      const controller = new AbortController()
      activeProbeAbort = controller
      const task = this.runProbe(reason, generation, controller.signal)
      inFlightProbe = task
      try {
        return await task
      }
      finally {
        if (inFlightProbe === task) {
          inFlightProbe = null
          if (activeProbeAbort === controller) activeProbeAbort = null
        }
        if (options.manual && generation === probeGeneration) this.probing = false
      }
    },

    async runProbe(_reason: string, generation = probeGeneration, abortSignal?: AbortSignal): Promise<HealthProbeResult> {
      const startedAt = Date.now()
      const timeoutSignal = AbortSignal.timeout(HEALTH_PROBE_TIMEOUT_MS)
      const signal = abortSignal ? AbortSignal.any([abortSignal, timeoutSignal]) : timeoutSignal
      let result: HealthProbeResult
      try {
        const res = await fetch('/api/health', {
          cache: 'no-store',
          headers: { accept: 'application/json' },
          signal,
        })
        const latencyMs = Math.max(0, Date.now() - startedAt)
        let raw: unknown = null
        try {
          raw = await res.json()
        }
        catch { /* 非 JSON 按 MALFORMED/HTTP 归类 */ }
        const payload = readHealthPayload(raw)
        result = classifyHealthResponse(res.ok, res.status, payload)
        result.latencyMs = latencyMs
      }
      catch (err) {
        const error = err as { name?: string }
        const timeout = timeoutSignal.aborted || error?.name === 'TimeoutError'
          || (error?.name === 'AbortError' && !abortSignal?.aborted)
        result = failedProbe(
          timeout ? 'TIMEOUT' : 'NETWORK',
          timeout ? '健康检查超时' : abortSignal?.aborted ? '探活已被新请求替代' : '无法连接后端服务',
        )
      }
      // 手动重连可以作废仍在途的旧探活:旧结果返回后不得覆盖新状态或重新排定时器。
      if (this.restarting || generation !== probeGeneration) return result
      const priorStatus = this.status
      this.lastCheckAt = Date.now()

      if (result.ok && result.payload) {
        const payload = result.payload
        this.applyHealthPayload(payload, result.latencyMs)
        // 探活成功但延迟过高或事件循环明显阻塞:保持 degraded 告警并缩短下一次探活,
        // 不直接判离线(进程还活着,只是慢),让用户看到"后端响应缓慢"而非误报断连。
        const slow = (result.latencyMs ?? 0) >= HEALTH_SLOW_LATENCY_MS || (payload.lagMs ?? 0) >= HEALTH_SLOW_LAG_MS
        if (slow) {
          this.status = 'degraded'
          this.lastErrorCode = 'SLOW'
          this.lastError = payload.lagMs && payload.lagMs >= HEALTH_SLOW_LAG_MS
            ? `事件循环延迟 ${payload.lagMs} ms`
            : `健康检查耗时 ${result.latencyMs ?? 0} ms`
          this.consecutiveFailures = 0
          this.retryCount = 0
          this.nextRetryAt = 0
          this.scheduleNext(2_000)
          return result
        }
        const hadIssue = priorStatus === 'degraded' || priorStatus === 'offline' || this.consecutiveFailures > 0
        this.status = 'online'
        this.lastOkAt = Date.now()
        this.lastError = ''
        this.lastErrorCode = ''
        this.consecutiveFailures = 0
        this.retryCount = 0
        this.nextRetryAt = 0
        if (hadIssue) this.markRecovered(priorStatus)
        this.scheduleNext(nextHealthPollDelay({
          consecutiveFailures: 0,
          workshop: payload.workshop,
          hidden: typeof document !== 'undefined' && document.hidden,
        }))
        return result
      }

      // 服务进程活着但工作台尚未装配完成:不按断网累计失败,1s 后重试。
      if (result.errorCode === 'WORKSHOP_STARTING' && result.payload) {
        this.applyHealthPayload(result.payload, result.latencyMs)
        this.status = 'degraded'
        this.lastErrorCode = 'WORKSHOP_STARTING'
        this.lastError = result.errorMessage
        this.consecutiveFailures = 0
        this.retryCount = 0
        this.scheduleNext(nextHealthPollDelay({
          consecutiveFailures: 0,
          workshop: result.payload?.workshop,
          hidden: typeof document !== 'undefined' && document.hidden,
        }))
        return result
      }

      this.consecutiveFailures += 1
      this.retryCount += 1
      this.latencyMs = result.latencyMs
      this.lastErrorCode = result.errorCode
      this.lastError = result.errorMessage
      this.status = statusAfterProbeFailure(this.consecutiveFailures)
      const delay = nextHealthPollDelay({
        consecutiveFailures: this.consecutiveFailures,
        hidden: typeof document !== 'undefined' && document.hidden,
      })
      this.scheduleNext(delay)
      return result
    },

    applyHealthPayload(payload: HealthPayloadLike, latencyMs: number | null): void {
      this.latencyMs = latencyMs
      this.version = payload.version ?? ''
      this.workshop = payload.workshop ?? ''
      this.uptimeMs = typeof payload.uptimeMs === 'number' ? payload.uptimeMs : 0
      this.lagMs = typeof payload.lagMs === 'number' ? payload.lagMs : 0
      this.heapRatio = typeof payload.memory?.heapRatio === 'number' ? payload.memory.heapRatio : 0
    },

    markRecovered(priorStatus: BackendStatus): void {
      this.recoveredAt = Date.now()
      this.recoveredFrom = priorStatus === 'offline'
        ? 'offline'
        : priorStatus === 'restarting' ? 'restart' : 'degraded'
      try {
        // useWorkshopWs 把单例挂 globalThis;后端恢复时跳过退避立即重连(已 OPEN 时只发 ping)。
        const active = (globalThis as typeof globalThis & { __workshopWs?: { reconnectNow?: () => void } }).__workshopWs
        active?.reconnectNow?.()
      }
      catch { /* WS 尚未创建时由订阅方自行建连 */ }
      try {
        window.dispatchEvent(new CustomEvent(BACKEND_RECONNECTED_EVENT, {
          detail: { from: this.recoveredFrom, latencyMs: this.latencyMs, at: this.recoveredAt },
        }))
      }
      catch { /* 仅浏览器事件,不可用时忽略 */ }
      setTimeout(() => {
        if (Date.now() - this.recoveredAt >= RECOVERED_NOTICE_MS - 50) this.recoveredAt = 0
      }, RECOVERED_NOTICE_MS)
    },

    async reconnectNow(): Promise<boolean> {
      if (typeof window === 'undefined' || this.restarting || this.probing) return false
      this.clearHealthTimer()
      this.probing = true
      try {
        const bridge = desktopBridge()
        if (bridge?.reconnectBackend) {
          try {
            const desktopResult = await withTimeout(bridge.reconnectBackend(), 4_500)
            if (desktopResult) this.applyDesktopState(desktopResult)
          }
          catch { /* 桌面桥不可用时退回纯 HTTP 探活 */ }
        }
        const result = await this.probe('manual', { manual: true, force: true })
        return result.ok
      }
      finally {
        this.probing = false
      }
    },

    async restartBackend(): Promise<{ ok: boolean, error?: string }> {
      if (typeof window === 'undefined') return { ok: false, error: 'desktop_only' }
      const bridge = desktopBridge()
      if (!bridge || typeof bridge.restartBackend !== 'function') {
        return { ok: false, error: '仅桌面端支持重启后端服务' }
      }
      if (this.restarting) return { ok: false, error: '后端正在重启中' }
      if (this.probing) return { ok: false, error: '正在检查后端连接，请稍候' }
      // 重启会替换整个 backend host:必须先作废旧探活,重启后的探活才不会被旧 in-flight 请求劫持。
      invalidateProbe()
      this.restarting = true
      this.status = 'restarting'
      this.lastError = ''
      this.lastErrorCode = ''
      this.consecutiveFailures = 0
      this.retryCount = 0
      this.clearHealthTimer()
      try {
        const result = await withTimeout(bridge.restartBackend(), 90_000)
        if (result?.ok) {
          this.applyDesktopState(result)
          this.restarting = false
          this.status = 'degraded'
          this.lastErrorCode = 'WORKSHOP_STARTING'
          // manual 让 probing 在整个重启后探活期间保持 true,防止并发再次重启作废这一次探活。
          const probe = await this.probe('restart-complete', { force: true, manual: true })
          return probe.ok ? { ok: true } : { ok: false, error: probe.errorMessage || '后端重启后尚未就绪' }
        }
        this.restarting = false
        this.status = 'offline'
        this.consecutiveFailures = Math.max(2, this.consecutiveFailures)
        this.lastErrorCode = 'RESTART_FAILED'
        this.lastError = result?.error || '后端重启失败'
        this.scheduleNext(nextHealthPollDelay({ consecutiveFailures: this.consecutiveFailures }))
        return { ok: false, error: this.lastError }
      }
      catch (err) {
        // 成功重启会刷新页面导致 IPC 调用被销毁;若页面仍活着且调用确实失败,再显式回落为离线。
        this.restarting = false
        if (this.status === 'restarting') {
          this.status = 'offline'
          this.consecutiveFailures = Math.max(2, this.consecutiveFailures)
          this.lastErrorCode = 'RESTART_FAILED'
          this.lastError = err instanceof Error ? err.message : String(err)
          this.scheduleNext(nextHealthPollDelay({ consecutiveFailures: this.consecutiveFailures }))
        }
        return { ok: false, error: this.lastError || '后端重启失败' }
      }
    },
  },
})

export { emitBackendSignal }
