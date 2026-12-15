/**
 * 后端连接监控/重连/性能优化回归测试。
 * 覆盖:探活分类与退避算法、WS 立即重连、MQTT/推送退避、桌面桥契约、onnxruntime 锁定与关键 UI/性能不变量。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  HEALTH_POLL_HIDDEN_MS,
  HEALTH_POLL_ONLINE_MS,
  HEALTH_RETRY_MAX_MS,
  HEALTH_STARTING_RETRY_MS,
  OFFLINE_FAILURE_THRESHOLD,
  backendStatusTone,
  classifyHealthResponse,
  healthRetryDelayMs,
  isBackendFailureSignal,
  isRequestCanceled,
  isTimeoutReason,
  jitteredDelay,
  nextHealthPollDelay,
  readHealthPayload,
  statusAfterProbeFailure,
  wsRetryDelayMs,
} from '../app/utils/backend-connectivity'
import { WorkshopWsSession } from '../app/stores/workshop/connection'

const root = join(import.meta.dirname, '..')
const read = (rel: string) => readFileSync(join(root, rel), 'utf8')

test('探活退避:单次失败 degraded、连续失败 offline;退避有界且带抖动', () => {
  assert.equal(OFFLINE_FAILURE_THRESHOLD, 2)
  assert.equal(statusAfterProbeFailure(0), 'degraded')
  assert.equal(statusAfterProbeFailure(1), 'degraded')
  assert.equal(statusAfterProbeFailure(2), 'offline')
  assert.equal(statusAfterProbeFailure(9), 'offline')

  assert.equal(jitteredDelay(1_000, () => 0, 0.2), 800)
  assert.equal(jitteredDelay(1_000, () => 0.5, 0.2), 1_000)
  assert.equal(jitteredDelay(1_000, () => 1, 0.2), 1_200)
  assert.equal(jitteredDelay(0, () => 0.5, 0.2), 1_000, '非法基数回落默认退避')

  const d1 = healthRetryDelayMs(1, () => 0.5)
  const d2 = healthRetryDelayMs(2, () => 0.5)
  const d3 = healthRetryDelayMs(3, () => 0.5)
  assert.ok(d1 < d2 && d2 < d3, '指数退避应递增')
  assert.equal(healthRetryDelayMs(20, () => 0.5), HEALTH_RETRY_MAX_MS, '退避封顶 10s')
  assert.ok(healthRetryDelayMs(5, () => 0) >= 8_000, '抖动有下限')
})

test('探活间隔:在线 15s / 隐藏 30s / workshop 启动中 1s / 失败走退避', () => {
  assert.equal(nextHealthPollDelay({ consecutiveFailures: 0, workshop: 'ready', random: () => 0.5 }), HEALTH_POLL_ONLINE_MS)
  assert.equal(nextHealthPollDelay({ consecutiveFailures: 0, workshop: 'ready', hidden: true, random: () => 0.5 }), HEALTH_POLL_HIDDEN_MS)
  assert.equal(nextHealthPollDelay({ consecutiveFailures: 0, workshop: 'not_ready', random: () => 0.5 }), HEALTH_STARTING_RETRY_MS)
  assert.equal(nextHealthPollDelay({ consecutiveFailures: 2, random: () => 0.5 }), 2_000)
})

test('健康响应分类:信封解包 / not_ready / 异常体 / HTTP 失败', () => {
  const ok = classifyHealthResponse(true, 200, readHealthPayload({ code: 0, data: { status: 'ok', workshop: 'ready', version: '0.30.5' } }))
  assert.equal(ok.ok, true)
  assert.equal(ok.payload?.version, '0.30.5')

  const starting = classifyHealthResponse(true, 200, readHealthPayload({ status: 'ok', workshop: 'not_ready' }))
  assert.equal(starting.ok, false)
  assert.equal(starting.errorCode, 'WORKSHOP_STARTING')

  const malformed = classifyHealthResponse(true, 200, readHealthPayload({ hello: 'world' }))
  assert.equal(malformed.ok, false)
  assert.equal(malformed.errorCode, 'MALFORMED')

  const http = classifyHealthResponse(false, 503, null)
  assert.equal(http.ok, false)
  assert.equal(http.errorCode, 'HTTP')
  assert.equal(http.status, 503)

  assert.equal(isBackendFailureSignal('NETWORK', 0), true)
  assert.equal(isBackendFailureSignal('TIMEOUT', 0), true)
  assert.equal(isBackendFailureSignal('HTTP_502', 502), true)
  assert.equal(isBackendFailureSignal('HTTP_504', 504), true)
  assert.equal(isBackendFailureSignal('HTTP_404', 404), false)
  assert.equal(isBackendFailureSignal('VALIDATION_ERROR', 400), false)
})

test('指示灯语义:正常绿色/波动与重启橙色/断开红色/检查中性;调用方取消不误报后端故障', () => {
  assert.equal(backendStatusTone('online'), 'success')
  assert.equal(backendStatusTone('degraded'), 'warning')
  assert.equal(backendStatusTone('restarting'), 'warning')
  assert.equal(backendStatusTone('offline'), 'error')
  assert.equal(backendStatusTone('checking'), 'neutral')

  assert.equal(isRequestCanceled({ name: 'CanceledError', code: 'ERR_CANCELED' }), true)
  assert.equal(isRequestCanceled({ name: 'AbortError' }), false, '无信号归属的裸 AbortError 不能当调用方取消')
  assert.equal(isRequestCanceled({ name: 'Error', config: { signal: { aborted: true } } }), true)
  assert.equal(isRequestCanceled({ code: 'CANCELED' }), true)
  assert.equal(isRequestCanceled({ name: 'TimeoutError' }), false)
  assert.equal(isRequestCanceled({ name: 'CanceledError', config: { signal: { aborted: true, reason: { name: 'TimeoutError' } } } }), false, 'AbortSignal.timeout 是超时不是取消')
  assert.equal(isRequestCanceled({ name: 'AxiosError', code: 'ECONNABORTED' }), false)
  assert.equal(isRequestCanceled({ name: 'TypeError', message: 'Failed to fetch' }), false)
  assert.equal(isRequestCanceled(null), false)
  assert.equal(isTimeoutReason({ name: 'TimeoutError' }), true)
  assert.equal(isTimeoutReason({ code: 'ECONNABORTED' }), true)
  assert.equal(isTimeoutReason({ name: 'AbortError' }), false)
  assert.equal(isTimeoutReason(null), false)
})

test('apiFetch 调用方取消:返回 CANCELED、不广播后端失败信号、不重试', async () => {
  const { createServer } = await import('node:http')
  const { apiFetch, ApiError } = await import('../app/composables/workshop/apiClient')
  const { subscribeBackendSignals } = await import('../app/utils/backend-connectivity')
  const signals: string[] = []
  const unsubscribe = subscribeBackendSignals(signal => signals.push(signal.type))
  let hits = 0
  const server = createServer((_req, _res) => {
    hits += 1
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as { port: number }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 80)
  try {
    await assert.rejects(
      apiFetch({ base: `http://127.0.0.1:${address.port}`, path: '/hang', init: { signal: controller.signal } }),
      (err: unknown) => err instanceof ApiError && err.code === 'CANCELED',
    )
    await new Promise(resolve => setTimeout(resolve, 350))
    assert.equal(hits, 1, 'GET 被调用方取消后不应重试')
    assert.deepEqual(signals, [], '调用方取消不应广播 request-failed')
  }
  finally {
    clearTimeout(timer)
    unsubscribe()
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})

test('apiFetch 超时(含调用方 AbortSignal.timeout + 默认重试)按 TIMEOUT 广播且不误判 CANCELED', async () => {
  const { createServer } = await import('node:http')
  const { apiFetch, ApiError } = await import('../app/composables/workshop/apiClient')
  const { subscribeBackendSignals } = await import('../app/utils/backend-connectivity')
  const signals: string[] = []
  const unsubscribe = subscribeBackendSignals(signal => signals.push(`${signal.type}:${signal.code ?? ''}`))
  let hits = 0
  const server = createServer((_req, _res) => {
    hits += 1
    /* never respond */
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as { port: number }
  try {
    await assert.rejects(
      apiFetch({
        base: `http://127.0.0.1:${address.port}`,
        path: '/hang',
        init: { signal: AbortSignal.timeout(60) },
      }),
      (err: unknown) => err instanceof ApiError && err.code === 'TIMEOUT',
    )
    await new Promise(resolve => setTimeout(resolve, 350))
    assert.equal(hits, 1, '调用方超时信号已中止后不应继续重试')
    assert.deepEqual(signals, ['request-failed:TIMEOUT'])
  }
  finally {
    unsubscribe()
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})

test('store.restartBackend:重启后强制探活期间保持 probing,并发重启/重连被拒绝', async () => {
  const { createPinia, setActivePinia } = await import('pinia')
  const { useBackendConnectionStore } = await import('../app/stores/workshop/backend')
  const globals = globalThis as typeof globalThis & { window?: unknown, fetch?: unknown }
  const previousWindow = globals.window
  const previousFetch = globals.fetch
  let restartCalls = 0
  let resolveHealth: ((response: Response) => void) | null = null
  const healthResponse = new Promise<Response>((resolve) => {
    resolveHealth = resolve
  })
  globals.window = {
    awDesktop: {
      restartBackend: async () => {
        restartCalls += 1
        return {
          ok: true, state: 'online', port: 4000, version: 'test',
          latencyMs: 5, consecutiveFailures: 0, restartCount: 1,
        }
      },
    },
    dispatchEvent: () => true,
    addEventListener: () => {},
    removeEventListener: () => {},
  }
  globals.fetch = (async () => await healthResponse) as unknown as typeof fetch
  setActivePinia(createPinia())
  const store = useBackendConnectionStore()
  try {
    const first = store.restartBackend()
    await new Promise(resolve => setTimeout(resolve, 30))
    assert.equal(store.restarting, false)
    assert.equal(store.probing, true, '重启后强制探活期间必须保持 probing')
    const second = await store.restartBackend()
    assert.equal(second.ok, false)
    assert.match(second.error ?? '', /正在检查/)
    assert.equal(restartCalls, 1, '并发重启不能再次调用桌面重启 IPC')
    resolveHealth?.(new Response(JSON.stringify({
      code: 0, data: { status: 'ok', workshop: 'ready', version: 'test', uptimeMs: 10, lagMs: 1 },
    }), { status: 200, headers: { 'content-type': 'application/json' } }))
    const result = await first
    assert.equal(result.ok, true)
    assert.equal(store.probing, false)
    assert.equal(store.status, 'online')
  }
  finally {
    store.stop()
    if (previousWindow === undefined) delete globals.window
    else globals.window = previousWindow
    if (previousFetch === undefined) delete globals.fetch
    else globals.fetch = previousFetch
  }
})

test('WebSocket 重连退避 1s→10s 封顶并带抖动', () => {
  assert.equal(wsRetryDelayMs(0, () => 0.5), 1_000)
  assert.equal(wsRetryDelayMs(1, () => 0.5), 2_000)
  assert.equal(wsRetryDelayMs(2, () => 0.5), 4_000)
  assert.equal(wsRetryDelayMs(3, () => 0.5), 8_000)
  assert.equal(wsRetryDelayMs(4, () => 0.5), 10_000)
  assert.equal(wsRetryDelayMs(99, () => 0.5), 10_000)
  assert.ok(wsRetryDelayMs(0, () => 0) >= 800)
})

test('WS reconnectNow 跳过退避立即重连并作废旧取票', async (t) => {
  class FakeWebSocket {
    static OPEN = 1
    static instances: FakeWebSocket[] = []
    readyState = 0
    sent: string[] = []
    onopen: (() => void) | null = null
    onmessage: ((ev: { data: string }) => void) | null = null
    onclose: (() => void) | null = null
    onerror: (() => void) | null = null
    constructor(public url: string) { FakeWebSocket.instances.push(this) }
    send(data: string): void { this.sent.push(data) }
    close(): void {
      this.readyState = 3
      this.onclose?.()
    }
  }
  const g = globalThis as Record<string, unknown>
  const saved = { window: g.window, location: g.location, WebSocket: g.WebSocket }
  t.after(() => {
    g.window = saved.window
    g.location = saved.location
    g.WebSocket = saved.WebSocket
    FakeWebSocket.instances = []
  })
  g.window = {}
  g.location = { protocol: 'http:', host: '127.0.0.1:4094' }
  g.WebSocket = FakeWebSocket

  let ticketCalls = 0
  const session = new WorkshopWsSession(() => {}, () => {})
  session.setTicketProvider(async () => `t-${++ticketCalls}`)
  session.ensureConnected()
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(FakeWebSocket.instances.length, 1)

  const first = FakeWebSocket.instances[0]!
  first.onclose?.() // 模拟断线 → 进入退避定时器
  session.reconnectNow()
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(FakeWebSocket.instances.length, 2, 'reconnectNow 应立即建立新连接')
  assert.notEqual(FakeWebSocket.instances[1], first)
  session.close()
})

test('推送订阅与 MQTT 连接冷却退避有界且可被配置变更重置', async () => {
  process.env.AGENTWORKSHOP_TEST = '1'
  process.env.AW_MODE = 'home'
  process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-conn-test-'))
  const push = await import('../server/services/workshop/daq/daq-controller/push')
  const mqtt = await import('../server/services/workshop/daq/drivers/mqtt')
  assert.equal(push.pushRetryDelayMs(1, () => 0.5), push.PUSH_RETRY_BASE_MS)
  assert.equal(push.pushRetryDelayMs(2, () => 0.5), 10_000)
  assert.equal(push.pushRetryDelayMs(10, () => 0.5), push.PUSH_RETRY_MAX_MS)
  assert.ok(push.pushRetryDelayMs(1, () => 0) >= 4_000)
  assert.equal(mqtt.mqttFailureCooldownMs(1, () => 0.5), mqtt.MQTT_FAILURE_BASE_MS)
  assert.equal(mqtt.mqttFailureCooldownMs(2, () => 0.5), 10_000)
  assert.equal(mqtt.mqttFailureCooldownMs(99, () => 0.5), mqtt.MQTT_FAILURE_MAX_MS)
})

test('onnxruntime-node 精确锁定 1.20.1(防止 npm 解析到崩溃的 1.31.1)', () => {
  const pkg = JSON.parse(read('package.json'))
  assert.equal(pkg.optionalDependencies['onnxruntime-node'], '1.20.1')
  const lock = read('pnpm-lock.yaml')
  assert.match(lock, /onnxruntime-node:\r?\n\s+specifier: 1\.20\.1\r?\n\s+version: 1\.20\.1/)
})

test('桌面桥暴露后端状态/重连/重启 IPC 且保持发送者校验', () => {
  const contract = read('desktop/chrome/contract.mjs')
  const preload = read('desktop/chrome/app-preload.cjs')
  const main = read('desktop/main.mjs')
  for (const channel of ['aw-app:backend-status', 'aw-app:backend-state', 'aw-app:backend-reconnect', 'aw-app:backend-restart']) {
    assert.ok(preload.includes(channel), `preload 缺少通道 ${channel}`)
    assert.ok(contract.includes(channel), `contract 缺少通道 ${channel}`)
  }
  assert.match(preload, /onBackendState:/)
  assert.match(preload, /restartBackend:/)
  assert.match(preload, /reconnectBackend:/)
  assert.match(main, /ipcMain\.handle\(APP_CHANNELS\.backendRestart[\s\S]{0,120}isAppSender\(event\)/)
  assert.match(main, /ipcMain\.handle\(APP_CHANNELS\.backendReconnect[\s\S]{0,120}isAppSender\(event\)/)
  assert.match(main, /CHROME_CHANNELS\.serviceAction/)
  assert.match(main, /isChromeServiceAction\(action\)/)
  assert.match(main, /function startBackendMonitor\(\)/)
  assert.match(main, /function autoRecoverBackend\(\)/)
  assert.match(main, /let autoRecovering = false/)
  assert.match(main, /checkHealth\(\{ timeoutMs: BACKEND_MONITOR_PROBE_TIMEOUT_MS \}\)/)
  assert.match(main, /BACKEND_AUTO_RECOVERY_MAX = 3/)
  assert.match(main, /if \(stopping \|\| generation !== sidecarGeneration\) return/)
  // 稳定态周期探活也要刷新状态文件的健康读数(否则 latency/lastOkAt 停在状态切换时刻)
  assert.match(main, /function updateBackendHealth[\s\S]{0,600}writeStatus\(\)[\s\S]{0,120}broadcastBackendState\(\)/)
  assert.match(main, /checkedAt: backendHealth\.checkedAt \|\| null/)
  assert.match(main, /BACKEND_MONITOR_PROBE_TIMEOUT_MS = 3_000/)
  assert.match(main, /BACKEND_MONITOR_SLOW_MS = 2_000/)
  assert.match(main, /function slowHealthInfo\(result\)/)
  assert.match(main, /renameSync\(temporary, statusFile\)/)
  assert.match(read('desktop/sidecar.mjs'), /lagMs: Number\.isFinite\(data\?\.lagMs\) \? data\.lagMs : null/)
})

test('前端监控/横幅/内联确认接入且取消重启零请求', () => {
  const app = read('app/app.vue')
  const header = read('app/components/AppHeader.vue')
  const topbar = read('app/components/workshop/console/Topbar.vue')
  const panel = read('app/components/backend/BackendConnectionPanel.vue')
  const banner = read('app/components/backend/BackendConnectionBanner.vue')
  const plugin = read('app/plugins/backend-connection.client.ts')
  assert.match(app, /<BackendConnectionBanner \/>/)
  assert.match(header, /<BackendStatusButton \/>/)
  assert.match(topbar, /<BackendStatusButton compact \/>/)
  assert.match(plugin, /store\.start\(\)/)
  assert.match(panel, /data-testid="backend-reconnect-btn"/)
  assert.match(panel, /data-testid="backend-restart-btn"/)
  assert.match(panel, /data-testid="backend-restart-confirm"/)
  assert.match(panel, /data-testid="backend-restart-cancel-btn"/)
  assert.match(panel, /function cancelRestart\(\): void \{[\s\S]{0,160}confirmingRestart\.value = false[\s\S]{0,80}\}/)
  assert.doesNotMatch(panel.slice(panel.indexOf('function cancelRestart'), panel.indexOf('function confirmRestart')), /restartBackend|reconnectBackend/)
  assert.match(banner, /data-testid="backend-connection-banner"/)
  assert.match(panel, /store\.canRestartBackend/)
  // 右上角自然提示:不再顶部居中横幅,绿/橙/红语义与可收起提示
  assert.doesNotMatch(banner, /left:\s*50%/)
  assert.doesNotMatch(banner, /translateX\(-50%\)/)
  assert.match(banner, /right:\s*16px/)
  assert.match(banner, /top: calc\(var\(--app-header-h, 56px\) \+ 10px\)/)
  assert.match(banner, /backendStatusTone/)
  assert.match(panel, /data-testid="backend-notice-dismiss"/)
  assert.match(panel, /is-restarting \.panel-dot \{\s*background: var\(--tone-warning-dot\)/)
  assert.match(panel, /is-offline \.panel-dot \{\s*background: var\(--tone-danger-dot\)/)
  const statusButton = read('app/components/backend/BackendStatusButton.vue')
  assert.match(statusButton, /data-tone="tone"/)
  assert.match(statusButton, /is-restarting \.status-dot::after/)
  assert.match(statusButton, /position = reactive\(\{ top: 56, right: 16 \}\)/)
  // 恢复后页面数据立即补拍,不等下一个轮询周期;不再弹居中大 toast 抢焦点
  assert.match(read('app/composables/workshop/useVisibleInterval.ts'), /BACKEND_RECONNECTED_EVENT/)
  assert.match(read('app/composables/workshop/useVisiblePolling.ts'), /BACKEND_RECONNECTED_EVENT/)
  assert.doesNotMatch(read('app/plugins/http.ts'), /toastBackendIssue|message\.error\(friendly\)/)
  // 探活生命周期:重启/强制探活作废旧代次;恢复时清空重启确认;弹层与提示卡互斥
  const store = read('app/stores/workshop/backend.ts')
  assert.match(store, /function invalidateProbe\(\)/)
  assert.match(store, /invalidateProbe\(\)[\s\S]{0,200}this\.restarting = true/)
  assert.match(store, /probe\('restart-complete', \{ force: true, manual: true \}\)/)
  assert.match(panel, /restartActionAvailable/)
  assert.match(panel, /watch\(\(\) => store\.status[\s\S]{0,180}confirmingRestart\.value = false/)
  assert.match(banner, /store\.panelOpen/)
  assert.match(statusButton, /\.backend-status-btn\.is-online/)
})

test('后端性能关键路径:健康观测、备份异步化、加载期让出事件循环、日志降噪', () => {
  const health = read('server/api/health.get.ts')
  const backup = read('server/plugins/backup.ts')
  const envManager = read('server/services/workshop/aml/env-manager.ts')
  const workshop = read('server/plugins/workshop.ts')
  const schedules = read('server/services/workshop/runtime/manager/schedules.ts')
  const requestLog = read('server/middleware/request-log.ts')
  const rag = read('server/plugins-builtin/rag-bridge/index.mjs')
  const apiClient = read('app/composables/workshop/apiClient.ts')
  const httpPlugin = read('app/plugins/http.ts')
  assert.match(health, /lagMs: readEventLoopLagMs\(\)/)
  assert.match(backup, /await cpAsync\(src, resolve\(bundleDir, dirName\)/)
  assert.match(backup, /await rmAsync\(resolve\(backupDir, stale\), \{ recursive: true, force: true \}\)/)
  assert.match(backup, /AW_BACKUP_FIRST_DELAY_MS \?\? 120_000/)
  assert.doesNotMatch(backup, /cpSync\(src/)
  assert.match(envManager, /await readdir\(d, \{ withFileTypes: true \}\)/)
  assert.doesNotMatch(envManager, /readdirSync|statSync/)
  assert.match(workshop, /AW_AML_WARMUP_DELAY_MS \?\? 5_000/)
  assert.match(schedules, /setImmediate\(resolve\)/)
  assert.match(requestLog, /AW_SLOW_REQUEST_MS/)
  assert.match(requestLog, /NOISY_PATHS\.has\(route\)/)
  assert.match(rag, /ctx\.timer\.setTimeout\(\(\) => \{[\s\S]{0,200}ensureKbByName/)
  assert.match(apiClient, /emitBackendSignal\(\{ type: 'request-failed', code: 'NETWORK' \}\)/)
  assert.match(apiClient, /opts\.retries \?\? 2/)
  assert.match(apiClient, /callerSignal\?\.aborted \|\| isRequestCanceled/)
  assert.match(apiClient, /function abortError\(signal\?: AbortSignal\)/)
  assert.match(apiClient, /throw abortError\(callerSignal\)/)
  assert.match(apiClient, /isTimeoutReason\(callerSignal\?\.reason\)/)
  assert.match(httpPlugin, /emitBackendSignal\(\{[\s\S]{0,120}type: 'request-failed'/)
  assert.match(httpPlugin, /if \(isRequestCanceled\(error\) && !isTimeout\) \{\s*return Promise\.reject\(error\)/)
})
