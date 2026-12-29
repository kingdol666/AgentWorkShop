import { app, BrowserWindow, WebContentsView, dialog, ipcMain, Menu, net, screen, session, Tray, nativeImage, nativeTheme, Notification, shell as electronShell } from 'electron'
import { createWriteStream, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isAppUrl, startSidecar } from './sidecar.mjs'
import { recoveryDelayMs, shouldRebuildAfterFailures, shouldRecoverLoad } from './recovery.mjs'
import { checkForUpdate, discardUpdate, downloadUpdate, inspectUpdate, probeUpdateConnection, UPDATE_REPO } from './update.mjs'
import { createSystemUpdateTransport, manualProxyRules, pinnedFetch } from './update-network.mjs'
import { launchApplyHelper, launchVerifiedStageHelper, readApplyResult, readStageResult } from './install-update.mjs'
import { detectRunningInstaller } from './install-wait.mjs'
import { clearStageMarkers, clearStageState, INSTALL_REGISTRY_KEY, mainInstallDir, prevDirFor, readStageExitCode, readStageState, removeStageState, resolveStageRecovery, stageIsStale, stagingDirFor, UNINSTALL_REGISTRY_KEY, verifyStagedInstall, writeStageState } from './update-stage.mjs'
import {
  APP_CHANNELS,
  CHROME_CHANNELS,
  UPDATE_CENTER_CHANNELS,
  SPLASH_CHANNELS,
  TITLEBAR_HEIGHT,
  bootStage,
  cleanPageTitle,
  isAppAction,
  isAppSetting,
  isChromeAction,
  isChromeServiceAction,
  isDesktopPageSender,
  isRevealToken,
  isSplashAction,
  isUpdateCenterAction,
  normalizeTheme,
} from './chrome/contract.mjs'
import { loadSettings, saveSettings } from './chrome/settings.mjs'
import { MIN_WINDOW_HEIGHT, MIN_WINDOW_WIDTH, normalizeWindowState, resolveWindowBounds } from './chrome/window-bounds.mjs'
import { buildTrayMenuModel, TRAY_SETTING_KEYS, TRAY_SETTINGS } from './chrome/tray-menu.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const backend = app.isPackaged ? join(process.resourcesPath, 'backend') : resolve(here, '..')
const node = app.isPackaged
  ? join(process.resourcesPath, 'node', process.platform === 'win32' ? 'node.exe' : 'node')
  : process.env.AW_DESKTOP_NODE_BIN || 'node'
const { desktopHome } = await import(pathToFileURL(join(backend, 'shared', 'config', 'home.mjs')).href)
const home = desktopHome()
const profile = join(home, 'electron')
const settingsFile = join(profile, 'settings.json')
const updatesDir = join(profile, 'updates')
const titlebarFile = join(here, 'chrome', 'titlebar.html')
const updateCenterFile = join(here, 'chrome', 'update-center.html')
const statusFile = join(profile, 'desktop-status.json')
const windowBoundsFile = join(profile, 'window-bounds.json')
const logsDir = join(home, 'logs')
mkdirSync(profile, { recursive: true })
mkdirSync(logsDir, { recursive: true })
app.setPath('userData', profile)
app.setAppUserModelId('com.agentworkshop.desktop')

let settings = loadSettings(settingsFile)
let shell
let contentView
let contentOrigin = ''
let loadFailStreak = 0
let recoveryTimer
let unresponsiveTimer
let splashWindow
let startup
let sidecar
let sidecarGeneration = 0
let restarting = false
let autoRecovering = false
let stopping = false
let allowQuit = false
let log
let tray
let hideNoticeShown = false
let pageTitle = ''
/** 上次会话窗口是最大化状态：等主窗口真正 show 后再 maximize，避免隐藏窗口最大化触发异常布局 */
let pendingStartMaximized = false
let webBrandVisible = true
let theme = 'dark'
let serviceState = 'connecting'
let statusPhase = 'booting'
let backendHealth = {
  latencyMs: null,
  consecutiveFailures: 0,
  lastOkAt: 0,
  lastError: '',
  version: '',
  uptimeMs: 0,
  lagMs: null,
  checkedAt: 0,
}
let backendMonitorTimer
let backendMonitorGeneration = 0
let backendMonitorInFlight = false
let backendAutoRecoveryTimes = []
let backendRestartCount = 0
let lastStartupError = null
let bootStartedAt = Date.now()
let splashState = null
let themeTimer
const startedAt = new Date().toISOString()
const UPDATE_INTERVAL_MS = 30 * 60 * 1000
// A transient check failure keeps a light retry loop alive; the interval check stays the
// long-term source of truth. Delays are capped and reset after a successful check.
const UPDATE_CHECK_RETRY_MS = [15_000, 30_000, 60_000, 120_000, 300_000]
// 元数据检查必须有整体上限：网络半开/代理卡住时不能一直占着 updateJob 锁，
// 否则后续手动检查、下载都会被「已有任务」静默拒绝。
const UPDATE_CHECK_TIMEOUT_MS = 60_000
const MIN_SPLASH_MS = 2_000
let updateTimer
let updateStartTimer
let updateCheckRetryTimer
let updateCheckFailures = 0
let updateRelease = null
let updateInstaller = null
let updateJob = null
// 自动更新开启时发现新版本 → 检查任务收尾后补发起下载。检查任务仍持有 updateJob
// 槽位时直接 beginDownload 会被 startUpdateJob 静默拒绝（0.26.15 缺陷），必须延迟。
let pendingAutoDownload = false
let updateCenter
let systemUpdateTransport
let proxySettingError = null
let updateProbe = { status: 'idle', route: 'unknown' }
let stageState = null
let stageTimer
let updateState = { status: 'idle', version: null, progress: null, received: 0, total: null, speed: null, eta: null, error: null, errorStage: null, notice: null, notes: '', lastCheckedAt: null }

function sendToChrome(channel, payload) {
  if (!shell || shell.webContents.isDestroyed()) return
  shell.webContents.send(channel, payload)
}

function sendPrefs() {
  sendToChrome(CHROME_CHANNELS.prefs, { closeToTray: settings.closeToTray })
}

function windowState() {
  return {
    maximized: shell?.isMaximized() ?? false,
    focused: shell?.isFocused() ?? true,
    platform: process.platform,
  }
}

function layout() {
  if (!shell || !contentView) return
  const { width, height } = shell.getContentBounds()
  contentView.setBounds({
    x: 0,
    y: TITLEBAR_HEIGHT,
    width: Math.max(0, width),
    height: Math.max(0, height - TITLEBAR_HEIGHT),
  })
}

/**
 * 内容视图工厂（2026-11-29 桌面黑屏修复）：
 * - did-fail-load：主 frame、非 ERR_ABORTED、本实例 origin → 退避重载；
 * - render-process-gone：重建 WebContentsView（不是继续 loadURL）；
 * - unresponsive：10s 后 reload；
 * - 连续失败 3 次：直接重建视图，避免卡在 chrome-error://chromewebdata/。
 */
function buildContentView(origin) {
  const view = new WebContentsView({
    webPreferences: {
      // 桌面→应用界面的最小桥:只有它会向页面注入 window.awDesktop;
      // web 部署没有这个 preload,前端据此隐藏桌面专属设置。
      preload: join(here, 'chrome', 'app-preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      webviewTag: false,
      spellcheck: true,
    },
  })
  view.setBackgroundColor('#070c14')
  harden(view.webContents, { origin })
  // 最小权限桥：只放行「经用户手势的剪贴板写入」（复制会话/代码/路径按钮调用
  // navigator.clipboard.writeText）；其余设备/通知/读剪贴板等权限一律拒绝。
  // 全拒会让桌面端所有复制按钮稳定显示“复制失败”（R57 实机复现）。
  const appViewAllowPermission = permission => permission === 'clipboard-sanitized-write'
  view.webContents.session.setPermissionRequestHandler((_contents, permission, callback) => callback(appViewAllowPermission(permission)))
  view.webContents.session.setPermissionCheckHandler((_contents, permission) => appViewAllowPermission(permission))
  view.webContents.on('page-title-updated', (event, title) => {
    event.preventDefault()
    pageTitle = cleanPageTitle(title)
    sendToChrome(CHROME_CHANNELS.title, pageTitle)
  })
  view.webContents.on('did-finish-load', () => {
    loadFailStreak = 0
    void syncThemeFromPage()
    void syncBrandFromPage()
  })
  view.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!shouldRecoverLoad({ errorCode, isMainFrame, validatedURL, origin })) return
    console.error(`[desktop] content load failed code=${errorCode} ${errorDescription} url=${validatedURL}`)
    scheduleContentLoad(origin, `${errorCode} ${errorDescription}`)
  })
  view.webContents.on('render-process-gone', (_event, details) => {
    console.error(`[desktop] renderer process gone: ${details?.reason ?? 'unknown'} (${details?.exitCode ?? '?'})`)
    if (stopping) return
    setTimeout(() => rebuildContentView('render-process-gone'), 500).unref?.()
  })
  view.webContents.on('unresponsive', () => {
    console.error('[desktop] renderer unresponsive; reloading in 10s')
    clearTimeout(unresponsiveTimer)
    unresponsiveTimer = setTimeout(() => {
      if (stopping || !contentView || contentView.webContents.isDestroyed()) return
      contentView.webContents.reload()
    }, 10_000)
    unresponsiveTimer.unref?.()
  })
  return view
}

function attachContentView(browser, origin) {
  const view = buildContentView(origin)
  contentView = view
  contentOrigin = origin
  browser.contentView.addChildView(view)
  layout()
  return view
}

function scheduleContentLoad(origin, reason) {
  if (stopping) return
  clearTimeout(recoveryTimer)
  const attempt = loadFailStreak
  loadFailStreak += 1
  const delay = recoveryDelayMs(attempt)
  console.error(`[desktop] retry content load in ${delay}ms (${reason})`)
  recoveryTimer = setTimeout(() => {
    if (stopping) return
    if (shouldRebuildAfterFailures(loadFailStreak)) {
      rebuildContentView('repeated load failures')
      return
    }
    if (!contentView || contentView.webContents.isDestroyed()) {
      rebuildContentView('content view destroyed')
      return
    }
    void contentView.webContents.loadURL(origin).catch((err) => {
      console.error('[desktop] retry load failed:', err?.message ?? err)
    })
  }, delay)
  recoveryTimer.unref?.()
}

function rebuildContentView(reason) {
  if (stopping || !shell || shell.isDestroyed()) return
  console.error(`[desktop] rebuilding content view: ${reason}`)
  clearTimeout(recoveryTimer)
  clearTimeout(unresponsiveTimer)
  const old = contentView
  contentView = undefined
  if (old) {
    try {
      shell.contentView.removeChildView(old)
    }
    catch { /* view may already be detached */ }
    try {
      old.webContents.close()
    }
    catch { /* renderer may already be gone */ }
  }
  const origin = contentOrigin || sidecar?.origin
  if (!origin) return
  const next = attachContentView(shell, origin)
  loadFailStreak = 0
  void next.webContents.loadURL(origin).catch((err) => {
    console.error('[desktop] rebuilt view load failed:', err?.message ?? err)
  })
}

function applyTheme(value) {
  const next = normalizeTheme(value)
  if (next === theme) return
  theme = next
  sendToChrome(CHROME_CHANNELS.theme, theme)
  sendUpdateState()
}

// The web build keeps its theme on <html class="dark"> and mirrors it into the
// aw-theme cookie only after a preference change. Read the DOM on load and on a
// slow poll so a fresh profile (no cookie) still matches the actual page.
async function syncThemeFromPage() {
  if (!contentView || contentView.webContents.isDestroyed()) return
  try {
    const dark = await contentView.webContents.executeJavaScript('document.documentElement.classList.contains("dark")', true)
    applyTheme(dark ? 'dark' : 'light')
  }
  catch {
    // The page may still be navigating; the next tick will retry.
  }
}

async function syncBrandFromPage() {
  const contents = contentView?.webContents
  if (!contents || contents.isDestroyed()) return
  try {
    const visible = await contents.executeJavaScript(`(() => {
      const nodes = document.querySelectorAll('[data-aw-shell-brand]')
      return [...nodes].some(node => {
        if (node.closest('[inert], [aria-hidden="true"]')) return false
        const rect = node.getBoundingClientRect()
        return rect.width > 0 && rect.height > 0 && rect.right > 0 && rect.left < innerWidth
          && rect.bottom > 0 && rect.top < innerHeight && getComputedStyle(node).visibility === 'visible'
      })
    })()`)
    if (contents !== contentView?.webContents || webBrandVisible === visible) return
    webBrandVisible = visible === true
    sendToChrome(CHROME_CHANNELS.brand, webBrandVisible)
  }
  catch {
    // The page may still be navigating; the next tick will retry.
  }
}

async function refreshTheme() {
  let value
  try {
    const cookies = await session.defaultSession.cookies.get({ name: 'aw-theme' })
    value = cookies[0]?.value
  }
  catch {
    value = undefined
  }
  applyTheme(value)
}

let cachedBackendVersion = ''
function currentVersion() {
  // Source-only display override; a packaged build always compares its real version.
  const test = app.isPackaged ? undefined : process.env.AW_UPDATE_TEST_VERSION?.trim()
  if (test && /^\d+\.\d+\.\d+$/.test(test)) return test
  // 源码直启(electron desktop/main.mjs)时 app.getVersion() 回退到 Electron 运行时自身版本
  // (如 45.4.1),不是应用版本 —— 源码模式必须以 backend package.json 为准;打包版才是真版本。
  if (app.isPackaged) return app.getVersion()
  if (cachedBackendVersion) return cachedBackendVersion
  try {
    cachedBackendVersion = JSON.parse(readFileSync(join(backend, 'package.json'), 'utf8')).version || app.getVersion()
    return cachedBackendVersion
  }
  catch {
    return app.getVersion()
  }
}

function updateRepo() {
  if (app.isPackaged) return UPDATE_REPO
  return process.env.AW_UPDATE_REPO?.trim() || UPDATE_REPO
}

function writeStatus() {
  const diagnosticSettings = { ...settings }
  delete diagnosticSettings.updateProxy
  const snapshot = {
    schema: 1,
    product: 'AgentWorkShop',
    pid: process.pid,
    version: currentVersion(),
    phase: statusPhase,
    bootStage: splashState?.phase ?? null,
    service: serviceState,
    port: sidecar?.port ?? null,
    origin: sidecar?.origin ?? null,
    windowVisible: Boolean(shell && !shell.isDestroyed() && shell.isVisible()),
    windowFocused: Boolean(shell && !shell.isDestroyed() && shell.isFocused()),
    trayCreated: Boolean(tray && !tray.isDestroyed()),
    settings: diagnosticSettings,
    backend: {
      latencyMs: backendHealth.latencyMs,
      consecutiveFailures: backendHealth.consecutiveFailures,
      lastOkAt: backendHealth.lastOkAt || null,
      lastError: backendHealth.lastError || null,
      version: backendHealth.version || null,
      uptimeMs: backendHealth.uptimeMs || 0,
      lagMs: backendHealth.lagMs,
      checkedAt: backendHealth.checkedAt || null,
      restartCount: backendRestartCount,
    },
    startedAt,
    updatedAt: new Date().toISOString(),
    lastError: lastStartupError,
  }
  const temporary = `${statusFile}.${process.pid}.tmp`
  try {
    // 外部诊断/验收脚本可能随时读取状态文件:先写临时文件再原子替换,避免读到半截 JSON。
    writeFileSync(temporary, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8')
    renameSync(temporary, statusFile)
  }
  catch (err) {
    try {
      unlinkSync(temporary)
    }
    catch { /* ignore cleanup */ }
    console.error('[desktop] could not write status:', err.message)
  }
}

function backendSnapshot() {
  return {
    state: serviceState,
    port: sidecar?.port ?? null,
    pid: sidecar?.pid ?? null,
    latencyMs: backendHealth.latencyMs,
    version: backendHealth.version || currentVersion(),
    consecutiveFailures: backendHealth.consecutiveFailures,
    lastError: backendHealth.lastError || null,
    uptimeMs: backendHealth.uptimeMs,
    lagMs: backendHealth.lagMs,
    restartCount: backendRestartCount,
    updatedAt: new Date(backendHealth.checkedAt || Date.now()).toISOString(),
  }
}

function broadcastBackendState() {
  if (!contentView || contentView.webContents.isDestroyed()) return
  try {
    contentView.webContents.send(APP_CHANNELS.backendState, backendSnapshot())
  }
  catch {
    // 页面导航中:主进程会在下次就绪广播/页面拉取时补齐。
  }
}

function setServiceState(next) {
  const changed = serviceState !== next
  serviceState = next
  if (changed) {
    sendToChrome(CHROME_CHANNELS.status, serviceState)
    refreshTray()
    writeStatus()
  }
  broadcastBackendState()
}

function updateBackendHealth(patch, nextServiceState) {
  backendHealth = { ...backendHealth, ...patch, checkedAt: patch.checkedAt ?? Date.now() }
  // setServiceState 仅在状态切换时落盘;稳定态的周期探活也要刷新 desktop-status.json 的健康读数,
  // 否则外部观测/诊断读到的 latency/lastOkAt 会一直停在最后一次状态切换时刻。
  if (nextServiceState && nextServiceState !== serviceState) {
    setServiceState(nextServiceState)
    return
  }
  writeStatus()
  broadcastBackendState()
}

/**
 * 应用界面(设置页「桌面端」页签)读到的快照。
 * 只暴露状态与能力位,不暴露路径/代理凭据等本地细节。
 */
function appPayload() {
  const stage = stageState?.stage ?? null
  return {
    desktop: true,
    currentVersion: currentVersion(),
    autoUpdate: settings.autoUpdate === true,
    autoCheckUpdates: settings.autoCheckUpdates === true,
    update: {
      status: updateState.status,
      version: updateState.version,
      progress: updateState.progress,
      error: updateState.error,
      fetched: updateState.received,
      total: updateState.total,
      speed: updateState.speed,
      lastCheckedAt: updateState.lastCheckedAt,
      notice: updateState.notice,
      stage,
      stagedVersion: stageState?.version ?? null,
    },
    // In-app installer replacement (staging/apply helpers) is Windows-only.
    // macOS/Linux builds can still check/download and open the release page.
    canInstall: app.isPackaged && process.platform === 'win32',
    canDownload: app.isPackaged,
    platform: process.platform,
    busy: Boolean(updateJob),
    backend: backendSnapshot(),
  }
}

function sendToApp() {
  if (!contentView || contentView.webContents.isDestroyed()) return
  try {
    contentView.webContents.send(APP_CHANNELS.state, appPayload())
    contentView.webContents.send(APP_CHANNELS.backendState, backendSnapshot())
  }
  catch {
    // The page can be mid-navigation; the next state broadcast catches up.
  }
}

function updatePayload() {
  return {
    ...updateState,
    notice: updateState.notice,
    stage: stageState?.stage ?? null,
    stagedVersion: stageState?.version ?? null,
    currentVersion: currentVersion(),
    proxyMode: settings.updateProxyMode,
    manualProxy: settings.updateProxy,
    proxySettingError,
    autoCheckUpdates: settings.autoCheckUpdates,
    probe: updateProbe,
    theme,
    canInstall: app.isPackaged && process.platform === 'win32',
    canDownload: app.isPackaged,
    platform: process.platform,
    busy: Boolean(updateJob),
  }
}

function sendUpdateState() {
  sendToChrome(CHROME_CHANNELS.updateState, {
    status: updateState.status,
    version: updateState.version,
    progress: updateState.progress,
    error: updateState.error,
  })
  if (updateCenter && !updateCenter.isDestroyed()) {
    updateCenter.webContents.send(UPDATE_CENTER_CHANNELS.state, updatePayload())
  }
  sendToApp()
}

function setUpdateState(patch) {
  updateState = { ...updateState, ...patch }
  sendUpdateState()
  if ('status' in patch) refreshTray()
}

function startUpdateJob(kind) {
  if (updateJob || stopping) return null
  const job = { kind, controller: new AbortController(), interruption: null }
  updateJob = job
  return job
}

function finishUpdateJob(job) {
  if (updateJob !== job) return
  updateJob = null
  sendUpdateState()
}

async function updateNetwork(signal) {
  const mode = settings.updateProxyMode
  const proxy = mode === 'manual' ? settings.updateProxy : null
  if (mode === 'direct') return { signal, fetchImpl: pinnedFetch, route: 'direct' }
  systemUpdateTransport ??= (async () => {
    const isolated = session.fromPartition('aw-updater-network', { cache: false })
    const proxyConfig = mode === 'manual'
      ? { mode: 'fixed_servers', proxyRules: manualProxyRules(proxy), proxyBypassRules: '' }
      : { mode: 'system' }
    await isolated.setProxy(proxyConfig)
    await isolated.closeAllConnections()
    const { fetchImpl } = createSystemUpdateTransport({ net, session: isolated })
    return {
      fetchImpl: mode === 'manual'
        ? async (url, init) => {
          const rule = await isolated.resolveProxy(url)
          const scheme = { http: 'PROXY', https: 'HTTPS', socks5: 'SOCKS5' }[proxy.protocol]
          const endpoint = proxyConfig.proxyRules.split('://')[1]
          if (rule.trim().toLowerCase() !== `${scheme} ${endpoint}`.toLowerCase()) {
            throw Object.assign(new Error('manual proxy route unavailable'), { code: 'ERR_UPDATE_PROXY_ROUTE' })
          }
          init.signal?.throwIfAborted()
          return fetchImpl(url, init)
        }
        : fetchImpl,
      resolveProxy: mode === 'system' ? url => isolated.resolveProxy(url) : null,
      route: mode === 'manual' ? 'manual' : 'system',
    }
  })().catch((err) => {
    systemUpdateTransport = undefined
    throw err
  })
  return { signal, ...await systemUpdateTransport }
}

function updateError(err, fallback) {
  const code = String(err?.code ?? err?.cause?.code ?? '')
  if (code === 'UPDATE_RATE_LIMITED') {
    const wait = Number(err?.retryAfterMs)
    return Number.isFinite(wait) && wait > 0
      ? `GitHub 更新接口暂时限流，约 ${Math.ceil(wait / 1000)} 秒后自动重试。`
      : 'GitHub 更新接口暂时限流，请稍后再试。系统代理线路未被切换。'
  }
  if (code === 'UPDATE_RELEASE_INCOMPLETE') return '更新发布缺少安装包或校验清单，已保留当前版本；请稍后重试。'
  if (code === 'UPDATE_SUMS_INVALID') return '更新校验清单无效，已保留当前版本；请稍后重试。'
  if (code === 'UPDATE_DIGEST_MISMATCH') return '更新包完整性校验失败，已丢弃损坏文件；重试将重新下载。'
  if (code === 'UPDATE_CACHE_INVALID') return '本地更新缓存不可用，已清理；重试将重新下载。'
  if (code === 'UPDATE_PLATFORM_UNSUPPORTED') return process.platform === 'win32'
    ? '当前平台（Windows）没有匹配的安装包，请稍后重试或手动下载。'
    : '当前平台没有匹配的安装包；本平台暂不支持应用内替换安装，请从发布页手动下载。'
  if (/PROXY.*AUTH|407/.test(code)) return '系统代理需要认证，请检查系统代理设置。'
  if (/PROXY|TUNNEL/.test(code)) return '无法通过代理访问更新服务，请检查代理设置。'
  if (err?.name === 'TimeoutError' || /TIMED?OUT|TIMEOUT/.test(code)) return '更新连接超时，系统会自动重试，也可以现在重试或测试连接。'
  if (/ENOSPC/.test(code)) return '磁盘空间不足，请清理空间后重试。'
  return fallback
}

const emptyTransfer = { progress: null, received: 0, total: null, speed: null, eta: null }

function restoredTransfer(saved) {
  if (saved.status === 'ready') {
    updateInstaller = saved
    return { status: 'ready', received: saved.bytes, total: saved.bytes, progress: 100 }
  }
  if (saved.status === 'paused') {
    return { status: 'paused', received: saved.received, total: saved.total ?? null,
      progress: saved.total ? Math.min(99, Math.floor(100 * saved.received / saved.total)) : null }
  }
  return { status: 'available' }
}

function clearCheckRetry() {
  if (updateCheckRetryTimer) {
    clearTimeout(updateCheckRetryTimer)
    updateCheckRetryTimer = null
  }
}

/** Keep the remote state fresh after a transient failure without racing a running job. */
function scheduleCheckRetry() {
  if (stopping || updateCheckRetryTimer) return 0
  const index = Math.min(Math.max(0, updateCheckFailures - 1), UPDATE_CHECK_RETRY_MS.length - 1)
  const delay = UPDATE_CHECK_RETRY_MS[index]
  updateCheckRetryTimer = setTimeout(() => {
    updateCheckRetryTimer = null
    if (!updateJob && !stopping) void checkUpdate()
  }, delay)
  updateCheckRetryTimer.unref?.()
  return delay
}

async function checkUpdate({ manual = false } = {}) {
  if (!manual && ['available', 'paused', 'ready', 'error'].includes(updateState.status) && updateRelease) return
  const job = startUpdateJob('check')
  if (!job) return
  clearCheckRetry()
  const timeout = setTimeout(() => {
    const error = Object.assign(new Error('update check timed out'), { name: 'TimeoutError', code: 'UPDATE_CHECK_TIMEOUT' })
    job.controller.abort(error)
  }, UPDATE_CHECK_TIMEOUT_MS)
  timeout.unref?.()
  const previous = updateState
  setUpdateState({ status: 'checking', error: null, errorStage: null, notice: manual && previous.notice ? previous.notice : null })
  try {
    const network = await updateNetwork(job.controller.signal)
    const result = await checkForUpdate({ currentVersion: currentVersion(), repo: updateRepo(), ...network })
    job.controller.signal.throwIfAborted()
    updateCheckFailures = 0
    clearCheckRetry()
    if (result.status === 'available') {
      // A corrupt local cache is not an update failure: drop it and offer a fresh download.
      let saved
      let cacheNotice = null
      try {
        saved = await inspectUpdate(result.release, { dir: updatesDir, ...network })
      }
      catch {
        saved = { status: 'none' }
        cacheNotice = '本地更新缓存无法校验，已忽略；下载时会重新校验并补齐。'
      }
      job.controller.signal.throwIfAborted()
      const newlyAvailable = updateRelease?.version !== result.release.version
      updateRelease = result.release
      updateInstaller = null
      // 有新版本时丢弃指向旧版本的暂存，避免「重启并更新」把用户装回旧版。
      await discardStaleStage(result.release.version)
      setUpdateState({ ...emptyTransfer, version: result.release.version, notes: result.release.notes,
        lastCheckedAt: new Date().toISOString(), notice: cacheNotice, ...restoredTransfer(saved) })
      // 恢复出的已校验缓存同样自动进入后台暂存；startStaging 对 staging/staged 幂等。
      if (updateState.status === 'ready') void startStaging()
      // 自动更新（用户显式开启）：发现新版本即后台下载 + 静默暂存安装。
      // 仍然绝不自动重启——「重启并更新」永远由用户点击。
      // 此刻仍在本检查任务体内，beginDownload 的任务槽申请会被拒绝 → 先挂起，finally 冲刷。
      else if (settings.autoUpdate && ['available', 'paused'].includes(updateState.status)) {
        notify('发现新版本', `AgentWorkShop v${result.release.version}：正在后台下载并准备安装，完成后由你决定何时重启。`)
        pendingAutoDownload = true
      }
      else if (!manual && newlyAvailable && saved.status !== 'ready') notify('发现新版本', `AgentWorkShop v${result.release.version} 可在桌面更新中心下载。`)
    }
    else {
      updateRelease = null
      updateInstaller = null
      setUpdateState({ ...emptyTransfer, status: 'current', version: null, notes: '', lastCheckedAt: new Date().toISOString() })
    }
  }
  catch (err) {
    if (!stopping) {
      updateCheckFailures += 1
      const delay = scheduleCheckRetry()
      const message = updateError(err, '无法检查更新，请测试连接后重试。')
      const retryNotice = delay > 0 ? `${message}（${Math.round(delay / 1000)} 秒后自动重试）` : message
      // A failed metadata check must not hide a previously verified installer.
      if (updateRelease) {
        setUpdateState({ ...previous, error: null, errorStage: null, notice: retryNotice })
      }
      else {
        setUpdateState({ ...previous, status: 'error', errorStage: 'check', error: message, notice: delay > 0 ? retryNotice : null })
      }
    }
  }
  finally {
    clearTimeout(timeout)
    finishUpdateJob(job)
    if (pendingAutoDownload && !stopping) {
      pendingAutoDownload = false
      void beginDownload()
    }
  }
}

async function beginDownload() {
  if (!updateRelease || !['available', 'paused', 'error'].includes(updateState.status)) return
  const job = startUpdateJob('download')
  if (!job) return
  const release = updateRelease
  const began = Date.now()
  let last = began
  let lastBytes = updateState.received
  let speed = 0
  updateInstaller = null
  setUpdateState({ status: 'downloading', error: null, errorStage: null, notice: null, speed: null, eta: null })
  try {
    const network = await updateNetwork(job.controller.signal)
    const result = await downloadUpdate(release, {
      dir: updatesDir,
      ...network,
      onProgress: (received, total, detail) => {
        if (job.controller.signal.aborted) return
        const now = Date.now()
        const reset = received < lastBytes || detail?.restarted
        const elapsed = now - last
        if (!reset && elapsed < 250 && (!total || received !== total)) return
        const rate = elapsed > 0 ? Math.max(0, (received - lastBytes) * 1000 / elapsed) : 0
        speed = reset ? 0 : speed ? 0.75 * speed + 0.25 * rate : rate
        last = now
        lastBytes = received
        setUpdateState({ received, total: total || null, progress: total ? Math.min(99, Math.floor(received * 100 / total)) : null,
          speed: speed > 0 ? speed : null, eta: total && speed > 0 ? Math.max(0, (total - received) / speed) : null,
          ...(reset ? { notice: '服务器无法续传，已重新开始下载。' } : {}) })
      },
      onVerify: () => setUpdateState({ status: 'verifying', speed: null, eta: null }),
    })
    job.controller.signal.throwIfAborted()
    updateInstaller = result
    setUpdateState({ status: 'ready', received: result.bytes, total: result.bytes, progress: 100, speed: null, eta: null, notice: null })
    // 下载校验完成即自动转入后台暂存安装；staged 后更新中心才出现「重启并更新」。
    void startStaging()
  }
  catch (err) {
    if (job.interruption === 'cancel') {
      try {
        await discardUpdate(release, { dir: updatesDir })
        setUpdateState({ ...emptyTransfer, status: 'available', notice: '已取消下载。' })
      }
      catch {
        setUpdateState({ status: 'error', errorStage: 'download', error: '无法清理更新缓存，请重试。' })
      }
    }
    else if (!stopping) {
      const saved = await inspectUpdate(release, { dir: updatesDir }).catch(() => ({ status: 'none' }))
      const transfer = restoredTransfer(saved)
      if (job.interruption === 'pause') {
        setUpdateState({ ...emptyTransfer, ...transfer, notice: saved.status === 'none' ? '已暂停。此连接没有可续传的数据，下次将从头下载。' : '已暂停。' })
      }
      else {
        setUpdateState({ ...emptyTransfer, ...transfer, status: 'error', errorStage: 'download',
          error: updateError(err, '更新下载未完成，可以重试或测试连接。') })
      }
    }
  }
  finally {
    finishUpdateJob(job)
  }
}

async function interruptDownload(kind) {
  if (updateJob?.kind === 'download') {
    if (!updateJob.interruption) {
      updateJob.interruption = kind
      updateJob.controller.abort()
    }
    return
  }
  if (kind !== 'cancel' || !updateRelease || !['paused', 'error'].includes(updateState.status)) return
  const job = startUpdateJob('discard')
  if (!job) return
  sendUpdateState()
  try {
    await discardUpdate(updateRelease, { dir: updatesDir })
    setUpdateState({ ...emptyTransfer, status: 'available', notice: '已取消下载。', error: null, errorStage: null })
  }
  catch {
    setUpdateState({ status: 'error', errorStage: 'download', error: '无法清理更新缓存，请重试。' })
  }
  finally {
    finishUpdateJob(job)
  }
}

async function testUpdateConnection() {
  const job = startUpdateJob('probe')
  if (!job) return
  updateProbe = { status: 'testing', route: 'unknown' }
  sendUpdateState()
  try {
    const network = await updateNetwork(job.controller.signal)
    const routes = new Set()
    const { fetchImpl, resolveProxy } = network
    const probeFetch = resolveProxy
      ? async (url, options) => {
        const rule = await Promise.race([resolveProxy(url).catch(() => ''), wait(3_000, '', { ref: false })])
        for (const entry of rule.split(';').map(value => value.trim().toUpperCase())) {
          if (entry === 'DIRECT') routes.add('direct')
          else if (/^(?:PROXY|HTTPS?|SOCKS[45]?|QUIC)\s/.test(entry)) routes.add('proxy')
        }
        return fetchImpl(url, options)
      }
      : fetchImpl
    const result = await probeUpdateConnection({ repo: updateRepo(), ...network, fetchImpl: probeFetch })
    const route = routes.size > 1 ? 'mixed' : routes.values().next().value ?? network.route ?? 'unknown'
    updateProbe = { status: 'ok', route, elapsedMs: result.elapsedMs }
  }
  catch (err) {
    updateProbe = { status: 'error', route: 'unknown', error: updateError(err, '无法连接 GitHub 更新通道，请检查网络或代理。') }
  }
  finally {
    finishUpdateJob(job)
  }
}

/**
 * 分阶段更新（2026-12-04 重设计）：
 *   ready(下载校验完成) → 自动 startStaging()：分离助手把新版静默装进暂存目录，
 *   期间应用继续可用、可随时退出（助手续跑），重开后旧版照常服务；
 *   暂存树复检通过 → status 'staged'，更新中心出现「重启并更新」按钮；
 *   点击 restartToApply() → 分离助手等本进程退出后原子换名并修正注册表/快捷方式
 *   → 重启进新版。安装期间绝不触碰主目录，重启动作只在 staged 后可能出现。
 */
/**
 * 新版本出现后，指向旧版本的暂存必须作废：否则更新中心会显示旧版的「重启并更新」，
 * 点下去等于把用户装回旧版。正在解压中的暂存不动（无法安全打断），等它结束后
 * 下一次检查会再清理并暂存最新版。
 */
async function discardStaleStage(latestVersion) {
  const stage = readStageState(profile)
  if (!stage || stage.version === latestVersion) return
  if (stage.stage === 'staging') return
  if (await detectRunningInstaller()) return
  removeStageState(profile)
  stageState = null
  clearStageMarkers(profile)
  try {
    if (existsSync(stage.stagingDir)) rmSync(stage.stagingDir, { recursive: true, force: true })
  }
  catch (err) {
    console.warn('[update] 过期暂存清理失败，不影响当前版本:', err?.message ?? err)
  }
}

/** 清掉一份陈旧暂存的状态与目录（boot/poll/apply 三处共用；notice 提示语由调用方给出）。 */
function discardStaleStageRow(stage, notice) {
  removeStageState(profile)
  stageState = null
  clearStageMarkers(profile)
  try {
    if (existsSync(stage.stagingDir)) rmSync(stage.stagingDir, { recursive: true, force: true })
  }
  catch (err) {
    console.warn('[update] 旧暂存清理失败，不影响当前版本:', err?.message ?? err)
  }
  setUpdateState({ ...emptyTransfer, status: 'idle', notice })
}

async function startStaging() {
  if (!app.isPackaged || process.platform !== 'win32' || !updateInstaller || !updateRelease || stopping || restarting) return
  const existing = readStageState(profile)
  const release = updateRelease
  const installer = updateInstaller
  const version = release.version
  if (existing && ['staging', 'staged'].includes(existing.stage) && existing.version === version) {
    stageState = existing
    if (existing.stage === 'staged') setUpdateState({ status: 'staged', stagedVersion: existing.version })
    else setUpdateState({ status: 'staging', notice: '后台安装进行中，完成后可重启切换。' })
    return
  }
  if (existing && existing.stage === 'staging' && existing.version !== version) {
    // 旧版本正在解压：不能打断也不能叠第二个安装器（单实例互斥）。等它结束后，
    // 下一次检查会丢弃旧暂存并安装最新版。
    stageState = existing
    setUpdateState({ status: 'staging', notice: `正在后台安装 v${existing.version}，完成后请再次检查更新以获取 v${version}。` })
    return
  }
  await discardStaleStage(version)
  const stagingDir = stagingDirFor(process.execPath)
  const mainDir = mainInstallDir(process.execPath)
  let prepared = false
  try {
    // 上一轮可能因旧退出标记误判失败，而安装器其实还在解压：此时直接接管现有
    // 安装进程，绝不再拉起第二个（NSIS 单实例互斥会让新进程立刻退出）。
    if (await detectRunningInstaller()) {
      // 进程名只能证明存在安装器，不能为来源不明的旧树补造阶段记录。
      if (existing?.stage !== 'staging-failed' || existing.version !== version || existing.installerPath !== installer.path
        || !Number.isFinite(Date.parse(existing.startedAt)) || existing.exitCode) {
        setUpdateState({ status: 'error', errorStage: 'staging', error: '检测到其他安装器正在运行，已保留暂存目录。请在安装结束后重新检查更新。' })
        return
      }
      stageState = writeStageState(profile, {
        stage: 'staging',
        version,
        stagingDir,
        installerPath: installer.path,
        startedAt: new Date().toISOString(),
        exitCode: null,
        error: null,
        // 新一轮暂存必须重置心跳预算/检查时间：同版本 staging-failed 重试时
        // 继承旧 respawnCount 会让 heartbeat 立即放弃（R21 审查 R4）。
        respawnCount: 0,
        checkedAt: null,
      })
      setUpdateState({
        status: 'staging', error: null, errorStage: null, notice: null,
        ...emptyTransfer, progress: 100, received: updateState.received, total: updateState.total,
      })
      return
    }
    await launchVerifiedStageHelper({
      profile,
      release,
      installer,
      onPrepared({ isolatedDir }) {
        if (isolatedDir) console.info('[update] 旧暂存已隔离:', isolatedDir)
        clearStageMarkers(profile)
        stageState = writeStageState(profile, {
          stage: 'staging',
          version,
          stagingDir,
          installerPath: installer.path,
          startedAt: new Date().toISOString(),
          exitCode: null,
          error: null,
          respawnCount: 0,
          checkedAt: null,
        })
        prepared = true
      },
      stagingDir,
      mainDir,
      registryInstallKey: INSTALL_REGISTRY_KEY,
      registryUninstallKey: UNINSTALL_REGISTRY_KEY,
    })
    setUpdateState({
      status: 'staging', error: null, errorStage: null, notice: null,
      ...emptyTransfer, progress: 100, received: updateState.received, total: updateState.total,
    })
    notify('正在后台安装更新', `AgentWorkShop v${version} 下载校验完成，正在后台安装。完成后会提示重启切换，期间可正常使用或关闭应用。`)
  }
  catch (err) {
    if (prepared) stageState = writeStageState(profile, { stage: 'staging-failed', exitCode: -1, error: err.message })
    const error = err.code === 'STAGE_TARGET_UNSAFE' ? err.message : '无法启动后台安装，当前版本未受影响，可稍后重试。'
    setUpdateState({ status: 'error', errorStage: 'staging', error })
  }
}

function promoteStageExit(exitCode) {
  const stage = readStageState(profile)
  if (!stage || stage.stage !== 'staging') return
  const verdict = exitCode === 0
    ? verifyStagedInstall(stage.stagingDir, stage.version)
    : { ok: false, reason: `安装器退出码 ${exitCode}` }
  if (verdict.ok) {
    stageState = writeStageState(profile, { stage: 'staged', exitCode, verifiedAt: new Date().toISOString() })
    setUpdateState({ status: 'staged', stagedVersion: stage.version, error: null, errorStage: null, notice: null })
    notify('更新已就绪', `AgentWorkShop v${stage.version} 已在后台安装完成，可在更新中心重启切换。`)
  }
  else {
    stageState = writeStageState(profile, { stage: 'staging-failed', exitCode, error: verdict.reason })
    setUpdateState({ status: 'error', errorStage: 'staging', error: `后台安装未完成：${verdict.reason}。当前版本未受影响，可重试。` })
  }
}

async function pollStage() {
  if (!app.isPackaged || process.platform !== 'win32' || stopping) return
  const stage = readStageState(profile)
  stageState = stage
  if (!stage) return
  if (stage.stage === 'staging') {
    const exit = readStageExitCode(profile, { since: Date.parse(stage.startedAt ?? 0) })
    if (exit !== null) {
      promoteStageExit(exit)
      return
    }
    // 心跳（≥60s 一次）：助手死亡且安装器也不在 → 就地续跑，不等重启；
    // 刚拉起的 30s 内不探测（安装器进程尚未出现属正常）。
    const startedAge = Date.now() - Date.parse(stage.startedAt ?? 0)
    const checkedAge = Date.now() - Date.parse(stage.checkedAt ?? 0)
    if (startedAge > 30_000 && (!Number.isFinite(checkedAge) || checkedAge > 60_000)) {
      writeStageState(profile, { checkedAt: new Date().toISOString() })
      const running = await detectRunningInstaller()
      if (!running) {
        const verdict = verifyStagedInstall(stage.stagingDir, stage.version)
        if (verdict.ok) {
          promoteStageExit(0)
          return
        }
        if ((stage.respawnCount ?? 0) < 3 && updateRelease?.version === stage.version && updateInstaller?.sha256) {
          stageState = writeStageState(profile, { respawnCount: (stage.respawnCount ?? 0) + 1 })
          try {
            await launchVerifiedStageHelper({
              profile,
              release: updateRelease,
              installer: updateInstaller,
              stagingDir: stage.stagingDir,
              mainDir: mainInstallDir(process.execPath),
              registryInstallKey: INSTALL_REGISTRY_KEY,
              registryUninstallKey: UNINSTALL_REGISTRY_KEY,
            })
            return
          }
          catch (err) {
            console.warn('[update] 无法校验或重启暂存助手:', err?.message ?? err)
            stageState = writeStageState(profile, { stage: 'staging-failed', exitCode: -1, error: err.message })
            const error = err.code === 'STAGE_TARGET_UNSAFE' ? err.message : '暂存重试失败，请重新检查更新。当前版本未受影响。'
            setUpdateState({ status: 'error', errorStage: 'staging', error })
            return
          }
        }
        stageState = writeStageState(profile, { stage: 'staging-failed', error: verdict.reason })
        setUpdateState({ status: 'error', errorStage: 'staging', error: `后台安装中断：${verdict.reason}。当前版本未受影响，可重试。` })
      }
    }
    return
  }
  // 误判「失败」自愈：安装器其实还在解压，或解压已悄悄完成 —— 不把用户困在错误页。
  if (stage.stage === 'staging-failed') {
    // 明确的安装/校验失败不能被同版本旧树覆盖。只恢复丢失的退出标记或延迟的文件。
    if (stage.exitCode !== null && stage.exitCode !== 0) return
    const verdict = verifyStagedInstall(stage.stagingDir, stage.version)
    if (verdict.ok) {
      stageState = writeStageState(profile, { stage: 'staged', exitCode: 0, verifiedAt: new Date().toISOString(), error: null })
      setUpdateState({ status: 'staged', stagedVersion: stage.version, error: null, errorStage: null, notice: null })
      return
    }
    const checkedAge = Date.now() - Date.parse(stage.checkedAt ?? 0)
    if (!Number.isFinite(checkedAge) || checkedAge > 30_000) {
      writeStageState(profile, { checkedAt: new Date().toISOString() })
      if (await detectRunningInstaller()) {
        stageState = writeStageState(profile, { stage: 'staging', startedAt: new Date().toISOString(), exitCode: null, error: null })
        setUpdateState({ status: 'staging', error: null, errorStage: null, notice: '后台安装进行中，完成后可重启切换。' })
      }
    }
    return
  }
  // 陈旧暂存防护（运行版本已 ≥ 暂存版本）+ apply-requested 兜底恢复：切换助手在
  // 应用仍存活时死亡等场景。铁律同启动恢复 —— 只回到「用户可点击」状态，绝不自动应用。
  const recovery = resolveStageRecovery({ stage, currentVersion: currentVersion(), verifyStaged: verifyStagedInstall })
  if (recovery?.action === 'discard-stale' && stage.stage !== 'applied') {
    discardStaleStageRow(stage, `当前已是 v${currentVersion()}，已忽略指向 v${stage.version} 的旧暂存。`)
    return
  }
  if (stage.stage === 'apply-requested') {
    // 切换刚发起的 60s 内不打扰（助手等本进程退出是正常流程）；超时仍在 → 助手已死，恢复到可点击。
    const requestedAge = Date.now() - Date.parse(stage.requestedAt ?? 0)
    if (Number.isFinite(requestedAge) && requestedAge <= 60_000) return
    if (recovery?.action === 'restore-staged') {
      stageState = writeStageState(profile, { stage: 'staged', error: null, exitCode: null })
      setUpdateState({ status: 'staged', stagedVersion: stage.version, error: null, errorStage: null, notice: null })
      notify('上次切换未完成', `v${stage.version} 已暂存但未完成切换，请在更新中心再次点击重启更新。`)
    }
    else if (recovery?.action === 'mark-failed') {
      stageState = writeStageState(profile, { stage: 'staging-failed', error: recovery.reason })
      setUpdateState({ status: 'error', errorStage: 'staging', error: `上次更新切换未完成：${recovery.reason}。当前版本未受影响，可重试。` })
    }
    return
  }
  if (stage.stage === 'staged' && updateState.status !== 'staged') {
    if (recovery?.action === 'keep-staged') setUpdateState({ status: 'staged', stagedVersion: stage.version, error: null, errorStage: null })
    else if (recovery?.action === 'mark-failed') {
      stageState = writeStageState(profile, { stage: 'staging-failed', error: recovery.reason })
      setUpdateState({ status: 'error', errorStage: 'staging', error: `暂存更新校验失败：${recovery.reason}。当前版本未受影响。` })
    }
    return
  }
  if (stage.stage === 'applied' && !['idle', 'current'].includes(updateState.status)) {
    clearStageState(profile)
    stageState = null
    setUpdateState({ ...emptyTransfer, status: 'idle', notice: `已更新到 v${currentVersion()}。` })
  }
}

function startStageWatcher() {
  if (stageTimer || !app.isPackaged || process.platform !== 'win32') return
  stageTimer = setInterval(() => void pollStage(), 5_000)
  stageTimer.unref()
}

/** 启动恢复：暂存完成但未晋升→复检；助手死亡→等待重新校验；staged→直接出重启按钮；applied→清状态。 */
async function resumeStageAtBoot() {
  if (!app.isPackaged || process.platform !== 'win32') return
  const stage = readStageState(profile)
  stageState = stage
  if (!stage) {
    if (await readApplyResult(profile) === 'applied') {
      setUpdateState({ ...emptyTransfer, notice: `已更新到 v${currentVersion()}。` })
    }
    return
  }
  // 陈旧暂存防护 + 中断切换恢复（纯决策在 update-stage.mjs，可单测）。
  // 铁律：恢复只回到「用户可点击」状态，绝不自动应用/自动重启。
  const recovery = resolveStageRecovery({ stage, currentVersion: currentVersion(), verifyStaged: verifyStagedInstall })
  if (recovery?.action === 'discard-stale') {
    discardStaleStageRow(stage, `当前已是 v${currentVersion()}，已忽略指向 v${stage.version} 的旧暂存。`)
    return
  }
  if (recovery?.action === 'restore-staged') {
    stageState = writeStageState(profile, { stage: 'staged', error: null, exitCode: null })
    setUpdateState({ status: 'staged', stagedVersion: stage.version, error: null, errorStage: null, notice: null })
    notify('上次切换未完成', `v${stage.version} 已暂存但未完成切换，请在更新中心再次点击重启更新。`)
    return
  }
  if (recovery?.action === 'mark-failed') {
    stageState = writeStageState(profile, { stage: 'staging-failed', error: recovery.reason })
    setUpdateState({ status: 'error', errorStage: 'staging', error: `上次更新切换未完成：${recovery.reason}。当前版本未受影响，可重试。` })
    return
  }
  if (stage.stage === 'staging') {
    const exit = readStageExitCode(profile, { since: Date.parse(stage.startedAt ?? 0) })
    if (exit !== null) {
      promoteStageExit(exit)
      return
    }
    const installerRunning = await detectRunningInstaller()
    if (installerRunning) {
      setUpdateState({ status: 'staging', notice: '后台安装进行中，完成后可重启切换。' })
      return
    }
    const verdict = verifyStagedInstall(stage.stagingDir, stage.version)
    if (verdict.ok) {
      stageState = writeStageState(profile, { stage: 'staged', verifiedAt: new Date().toISOString() })
      setUpdateState({ status: 'staged', stagedVersion: stage.version })
      return
    }
    // 启动恢复时还没有可信的摘要。下一次检查更新会重新校验下载缓存。
    stageState = writeStageState(profile, { stage: 'staging-failed', error: verdict.reason })
    setUpdateState({ status: 'error', errorStage: 'staging', error: '后台安装中断，请重新检查更新以验证下载包。当前版本未受影响。' })
    return
  }
  if (stage.stage === 'staged') {
    // keep-staged：更新中心的「重启并更新」保持可见（与轮询路径同语义）。
    if (recovery?.action === 'keep-staged') setUpdateState({ status: 'staged', stagedVersion: stage.version })
  }
}

function restartToApply() {
  if (!app.isPackaged || process.platform !== 'win32' || restarting || stopping) return
  const stage = readStageState(profile)
  if (!stage || stage.stage !== 'staged') return
  // 陈旧暂存防护（防御纵深）：当前版本已 ≥ 暂存版本时拒绝把用户装回旧版；
  // 轮询/启动恢复本应已清理，这里兜底并立即清掉状态。
  if (stageIsStale(stage, currentVersion())) {
    discardStaleStageRow(stage, `当前已是 v${currentVersion()}，无需安装旧暂存。`)
    return
  }
  const verdict = verifyStagedInstall(stage.stagingDir, stage.version)
  if (!verdict.ok) {
    stageState = writeStageState(profile, { stage: 'staging-failed', error: verdict.reason })
    setUpdateState({ status: 'error', errorStage: 'staging', error: `暂存更新校验失败：${verdict.reason}。当前版本未受影响。` })
    return
  }
  writeStageState(profile, { stage: 'apply-requested', requestedAt: new Date().toISOString() })
  launchApplyHelper({
    profile,
    stagingDir: stage.stagingDir,
    mainDir: mainInstallDir(process.execPath),
    prevDir: prevDirFor(process.execPath),
    version: stage.version,
    parentPid: process.pid,
    registryInstallKey: INSTALL_REGISTRY_KEY,
    registryUninstallKey: UNINSTALL_REGISTRY_KEY,
  }).then(() => quit()).catch(() => {
    stageState = writeStageState(profile, { stage: 'staged' })
    setUpdateState({ status: 'staged', error: '无法启动切换助手，请重试。', errorStage: 'apply' })
  })
}

function scheduleUpdates() {
  if (process.env.AW_UPDATE_CHECK === '0' || updateTimer || !settings.autoCheckUpdates) return
  updateStartTimer = setTimeout(() => void checkUpdate(), 4_000)
  updateStartTimer.unref()
  updateTimer = setInterval(() => void checkUpdate(), UPDATE_INTERVAL_MS)
  updateTimer.unref()
}

function stopUpdates() {
  clearTimeout(updateStartTimer)
  clearInterval(updateTimer)
  clearCheckRetry()
  updateStartTimer = undefined
  updateTimer = undefined
}

function showMessageBox(options) {
  const parent = shell && !shell.isDestroyed() && shell.isVisible() ? shell : undefined
  return parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options)
}

function notify(title, content) {
  if (!settings.trayNotifications) return
  try {
    if (Notification.isSupported()) {
      const notification = new Notification({
        title,
        body: content,
        icon: join(here, 'build', 'icon.png'),
        silent: true,
      })
      notification.on('click', () => showMain())
      notification.show()
      return
    }
  }
  catch {
    // Fall through to the tray balloon on systems without toast support.
  }
  if (tray && !tray.isDestroyed()) {
    try {
      tray.displayBalloon({ title, content, iconType: 'info', noSound: true })
    }
    catch {
      // Notifications are best-effort; never break the shell for a balloon.
    }
  }
}

function applyPendingStartMaximize() {
  if (!pendingStartMaximized || !shell || shell.isDestroyed()) return
  pendingStartMaximized = false
  if (!shell.isMaximized()) shell.maximize()
  // 兜底：个别 Windows 会话从最小化/托盘恢复时只发一次状态变更，
  // 显式补一次内容视图 bounds 同步，避免页面停留在旧尺寸（R62 桌面实测）。
  setTimeout(() => {
    if (!shell || shell.isDestroyed()) return
    layout()
    sendToChrome(CHROME_CHANNELS.state, windowState())
  }, 80)
}

function loadWindowState() {
  try {
    return normalizeWindowState(JSON.parse(readFileSync(windowBoundsFile, 'utf8')))
  }
  catch {
    return null
  }
}

function persistWindowState(browser = shell) {
  if (!browser || browser.isDestroyed()) return
  try {
    const bounds = browser.getNormalBounds()
    const state = normalizeWindowState({ ...bounds, maximized: browser.isMaximized() })
    if (!state) return
    const temporary = `${windowBoundsFile}.tmp`
    writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
    renameSync(temporary, windowBoundsFile)
  }
  catch {
    // Window geometry persistence is best-effort and must never break the shell.
  }
}

function showMain() {
  if (splashWindow && !splashWindow.isDestroyed()) {
    splashWindow.show()
    splashWindow.focus()
    return
  }
  if (!shell || shell.isDestroyed()) return
  if (shell.isMinimized()) shell.restore()
  shell.show()
  shell.focus()
  layout()
  applyPendingStartMaximize()
  statusPhase = 'ready'
  writeStatus()
  refreshTray()
}

function hideToTray() {
  if (!shell || shell.isDestroyed()) return
  shell.hide()
  statusPhase = 'hidden'
  writeStatus()
  refreshTray()
  if (!hideNoticeShown) {
    hideNoticeShown = true
    notify('AgentWorkShop 仍在运行', '已最小化到托盘，本机服务继续运行。双击托盘图标可恢复窗口。')
  }
}

function trayImage() {
  // 托盘用裸字标(无铭牌底板):深色任务栏给信号绿,浅色任务栏给深玉绿。
  // 32 px 源图由 Windows 按 DPI 缩放,16/24 px 槽位仍保持笔画清晰。
  const file = nativeTheme.shouldUseDarkColors ? 'tray-dark.png' : 'tray-light.png'
  const image = nativeImage.createFromPath(join(here, 'build', file))
  if (image.isEmpty()) return nativeImage.createEmpty()
  return image
}

let trayThemeBound = false

function bindTrayTheme() {
  if (trayThemeBound) return
  trayThemeBound = true
  nativeTheme.on('updated', () => {
    if (tray && !tray.isDestroyed()) tray.setImage(trayImage())
  })
}

function trayMenuItem(descriptor) {
  if (descriptor.type === 'separator') return { type: 'separator' }
  const item = { label: descriptor.label, enabled: descriptor.enabled !== false }
  if (descriptor.type === 'checkbox') {
    item.type = 'checkbox'
    item.checked = Boolean(descriptor.checked)
    item.click = () => handleTrayAction(descriptor.id)
  }
  else if (Array.isArray(descriptor.submenu)) {
    item.submenu = descriptor.submenu.map(trayMenuItem)
  }
  else {
    item.click = () => handleTrayAction(descriptor.id)
  }
  return item
}

function refreshTray() {
  if (!tray || tray.isDestroyed()) return
  const model = buildTrayMenuModel({
    settings,
    service: serviceState,
    port: sidecar?.port,
    version: currentVersion(),
    windowVisible: Boolean(shell && !shell.isDestroyed() && shell.isVisible()),
    update: updateState,
  })
  tray.setContextMenu(Menu.buildFromTemplate(model.map(trayMenuItem)))
  const service = serviceState === 'online'
    ? '本机服务运行中'
    : serviceState === 'offline' ? '本机服务已断开' : '正在启动本机服务'
  tray.setToolTip(`AgentWorkShop v${currentVersion()} · ${service}`)
}

function createTray() {
  if (tray && !tray.isDestroyed()) return
  tray = new Tray(trayImage())
  tray.on('click', () => showMain())
  tray.on('double-click', () => showMain())
  bindTrayTheme()
  refreshTray()
  writeStatus()
}

function openHome() {
  void electronShell.openPath(home).catch(err => console.error('[desktop] open home:', err.message))
}

function openLogs() {
  mkdirSync(logsDir, { recursive: true })
  void electronShell.openPath(logsDir).catch(err => console.error('[desktop] open logs:', err.message))
}

function reloadContent() {
  if (!contentView || contentView.webContents.isDestroyed()) return
  contentView.webContents.reload()
}

async function showDiagnostics() {
  const serviceText = serviceState === 'online'
    ? `运行中 · 127.0.0.1:${sidecar?.port ?? '?'}`
    : serviceState === 'degraded'
      ? `响应缓慢 · 127.0.0.1:${sidecar?.port ?? '?'}`
      : serviceState === 'offline' ? '已断开' : '启动中'
  const text = [
    `版本：v${currentVersion()}`,
    `本机服务：${serviceText}`,
    `后端健康：${backendHealth.lastOkAt ? `最近正常 ${new Date(backendHealth.lastOkAt).toLocaleTimeString()} · 延迟 ${backendHealth.latencyMs ?? '—'}ms` : '尚无成功探活'}`,
    `数据目录：${home}`,
    `日志目录：${logsDir}`,
    `运行状态：${statusPhase}`,
    `关闭行为：${settings.closeToTray ? '最小化到托盘' : '退出应用'}`,
    `开机自动启动：${settings.launchAtLogin ? '开启' : '关闭'}${app.isPackaged ? '' : '（源码模式不写入系统）'}`,
    `启动后最小化：${settings.startHidden ? '开启' : '关闭'}`,
    `自动检查更新：${settings.autoCheckUpdates ? '开启' : '关闭'}`,
  ].join('\n')
  const result = await showMessageBox({
    type: 'info',
    title: 'AgentWorkShop 诊断',
    message: '桌面运行诊断',
    detail: text,
    buttons: ['打开数据目录', '打开日志目录', '关闭'],
    defaultId: 2,
    cancelId: 2,
  })
  if (result.response === 0) openHome()
  if (result.response === 1) openLogs()
}

function applyLoginItem() {
  if (!app.isPackaged) return false
  try {
    app.setLoginItemSettings({ openAtLogin: settings.launchAtLogin, path: process.execPath, args: [] })
    return true
  }
  catch (err) {
    console.error('[desktop] login item:', err.message)
    return false
  }
}

function toggleSetting(key) {
  if (!TRAY_SETTING_KEYS.includes(key)) return
  const next = { ...settings, [key]: !settings[key] }
  try {
    settings = saveSettings(settingsFile, next)
  }
  catch (err) {
    console.error('[desktop] save settings:', err.message)
    notify('设置未保存', err.message)
    return
  }
  if (key === 'launchAtLogin') {
    const applied = applyLoginItem()
    if (!applied && settings.launchAtLogin) {
      notify('开机自启动', '源码模式不写入系统登录项；安装版会立即生效。')
    }
  }
  if (key === 'autoCheckUpdates') {
    if (settings.autoCheckUpdates) scheduleUpdates()
    else stopUpdates()
  }
  sendPrefs()
  sendUpdateState()
  refreshTray()
  writeStatus()
  const label = TRAY_SETTINGS.find(item => item.key === key)?.label ?? key
  notify('设置已更新', `${label}：${settings[key] ? '开启' : '关闭'}`)
}

function openUpdateCenter() {
  if (stopping) return
  if (updateCenter && !updateCenter.isDestroyed()) {
    updateCenter.show()
    updateCenter.focus()
    return
  }
  const browser = new BrowserWindow({
    title: 'AgentWorkShop · 桌面设置与更新',
    width: 870, height: 700, minWidth: 390, minHeight: 490,
    backgroundColor: theme === 'dark' ? '#070c14' : '#f5f5f5',
    show: false,
    autoHideMenuBar: true,
    icon: join(here, 'build', 'icon.png'),
    webPreferences: {
      preload: join(here, 'chrome', 'update-center-preload.cjs'),
      partition: 'aw-update-ui',
      sandbox: true, contextIsolation: true, nodeIntegration: false,
      webSecurity: true, webviewTag: false, devTools: false,
    },
  })
  updateCenter = browser
  harden(browser.webContents, { chrome: true })
  browser.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  browser.webContents.session.setPermissionCheckHandler(() => false)
  browser.once('ready-to-show', () => {
    if (!stopping && !browser.isDestroyed()) browser.show()
  })
  browser.on('closed', () => {
    if (updateCenter === browser) updateCenter = undefined
  })
  void browser.loadFile(updateCenterFile).catch(() => {
    if (!browser.isDestroyed()) browser.destroy()
    notify('桌面更新', '无法打开更新界面。')
  })
}

function changeUpdateProxy(value) {
  if (updateJob) {
    sendUpdateState()
    return
  }
  const next = value === 'system' || value === 'direct'
    ? { ...settings, updateProxyMode: value }
    : { ...settings, updateProxyMode: 'manual', updateProxy: value.config }
  try {
    settings = saveSettings(settingsFile, next)
    updateProbe = { status: 'idle', route: 'unknown' }
    systemUpdateTransport = undefined
    proxySettingError = null
    sendUpdateState()
    writeStatus()
  }
  catch {
    proxySettingError = '桌面设置未保存，请检查本机目录权限。'
    sendUpdateState()
  }
}

function changeUpdateSetting(key, value) {
  try {
    settings = saveSettings(settingsFile, { ...settings, [key]: value })
    // autoUpdate 隐含自动检查：开启任一项都要保持轮询，全关才停。
    if (settings.autoCheckUpdates || settings.autoUpdate) scheduleUpdates()
    else stopUpdates()
    setUpdateState({ notice: null })
    // 打开自动更新时，若本轮已经发现待装版本，立刻补上后台下载。
    if (key === 'autoUpdate' && value === true && updateRelease && ['available', 'paused'].includes(updateState.status)) {
      void beginDownload()
    }
    writeStatus()
    refreshTray()
  }
  catch {
    setUpdateState({ notice: '桌面设置未保存，请检查本机目录权限。' })
  }
}

function handleUpdateCenterAction(action, value) {
  if (stopping) return
  if (!isUpdateCenterAction(action, value)) {
    if (action === 'set-proxy') {
      proxySettingError = '请输入有效的主机和端口，不要填入网址或凭据。'
      sendUpdateState()
    }
    return
  }
  switch (action) {
    case 'check':
      void checkUpdate({ manual: true })
      break
    case 'download':
      void beginDownload()
      break
    case 'pause':
      void interruptDownload('pause')
      break
    case 'cancel':
      void interruptDownload('cancel')
      break
    case 'restart-apply':
      void restartToApply()
      break
    case 'test-connection':
      void testUpdateConnection()
      break
    case 'set-proxy':
      changeUpdateProxy(value)
      break
    case 'set-auto-check':
      changeUpdateSetting('autoCheckUpdates', value)
      break
  }
}

function handleTrayAction(id) {
  if (typeof id !== 'string') return
  if (id.startsWith('setting:')) {
    toggleSetting(id.slice('setting:'.length))
    return
  }
  switch (id) {
    case 'open':
      showMain()
      break
    case 'reload':
      reloadContent()
      break
    case 'reconnect-service':
      void reconnectBackend({ source: 'tray' })
      break
    case 'restart-service':
      void restartBackend()
      break
    case 'check-update':
    case 'open-update-center':
      openUpdateCenter()
      break
    case 'open-home':
      openHome()
      break
    case 'open-logs':
      openLogs()
      break
    case 'diagnostics':
      void showDiagnostics()
      break
    case 'quit':
      quit()
      break
    default:
      break
  }
}

/**
 * 桌面桥仅接受内容视图主 frame 且当前 origin 必须与本机实例完全一致。
 */
function isAppSender(event) {
  const contents = contentView?.webContents
  if (!contents || contents.isDestroyed() || event.sender !== contents) return false
  const frame = event.senderFrame
  if (!frame || frame !== contents.mainFrame) return false
  return URL.canParse(frame.url) && Boolean(contentOrigin) && new URL(frame.url).origin === contentOrigin
}

/**
 * 消费服务端签发的一次性 token：只打开 token 文件里记录的已授权根，
 * 读取后立即删除；60s 过期/路径被替换成链接/不是目录一律拒绝。
 */
async function revealWorkspaceFromToken(token) {
  const file = join(home, 'data', 'session-reveal', `${token}.json`)
  try {
    const tokenEntry = lstatSync(file)
    if (!tokenEntry.isFile() || tokenEntry.nlink !== 1 || tokenEntry.size > 8192 || realpathSync.native(file) !== join(realpathSync.native(dirname(file)), `${token}.json`)) return false
    const contents = readFileSync(file, 'utf8')
    unlinkSync(file)
    const payload = JSON.parse(contents)
    if (!payload || typeof payload.path !== 'string' || !Number.isSafeInteger(payload.expiresAt)) return false
    if (Date.now() >= payload.expiresAt || payload.expiresAt > Date.now() + 60_000) return false
    if (!isAbsolute(payload.path)) return false
    const real = realpathSync.native(payload.path)
    if (real !== payload.path) return false
    const stats = lstatSync(real, { bigint: true })
    if (!stats.isDirectory() || String(stats.dev) !== payload.dev || String(stats.ino) !== payload.ino) return false
    const error = await electronShell.openPath(real)
    return !error
  }
  catch {
    return false
  }
}

function registerAppIpc() {
  ipcMain.handle(APP_CHANNELS.get, event => (isAppSender(event) ? appPayload() : null))
  ipcMain.handle(APP_CHANNELS.backendStatus, event => (isAppSender(event) ? backendSnapshot() : null))
  ipcMain.handle(APP_CHANNELS.backendReconnect, async (event) => {
    if (!isAppSender(event)) return { ok: false, error: 'forbidden' }
    return reconnectBackend({ source: 'app' })
  })
  ipcMain.handle(APP_CHANNELS.backendRestart, async (event) => {
    if (!isAppSender(event)) return { ok: false, error: 'forbidden' }
    return restartBackend({ confirm: false, fromApp: true })
  })
  ipcMain.handle(APP_CHANNELS.revealWorkspaceToken, async (event, token) => {
    if (!isAppSender(event) || !isRevealToken(token)) return false
    return revealWorkspaceFromToken(token)
  })
  ipcMain.handle(APP_CHANNELS.chooseDirectory, async (event) => {
    if (!isAppSender(event)) return null
    const parent = shell && !shell.isDestroyed() ? shell : undefined
    const result = await dialog.showOpenDialog(parent, { properties: ['openDirectory', 'createDirectory'] })
    return result.canceled ? null : result.filePaths[0] ?? null
  })
  ipcMain.handle(APP_CHANNELS.set, (event, key, value) => {
    if (!isAppSender(event) || !isAppSetting(key, value)) return false
    changeUpdateSetting(key, value)
    return true
  })
  ipcMain.handle(APP_CHANNELS.action, (event, name) => {
    if (!isAppSender(event) || !isAppAction(name)) return false
    if (name === 'check') void checkUpdate({ manual: true })
    else if (name === 'restart-apply') void restartToApply()
    else if (name === 'open-center') openUpdateCenter()
    return true
  })
}

function registerChromeIpc() {
  const isTitlebarSender = event => isDesktopPageSender(event, shell?.webContents, pathToFileURL(titlebarFile).href)
  ipcMain.on(CHROME_CHANNELS.action, (event, action) => {
    if (!shell || !isTitlebarSender(event) || !isChromeAction(action)) return
    if (action === 'minimize') shell.minimize()
    else if (action === 'toggle-maximize') {
      if (shell.isMaximized()) shell.unmaximize()
      else shell.maximize()
    }
    else if (settings.closeToTray) hideToTray()
    else shell.close()
  })
  ipcMain.on(CHROME_CHANNELS.hello, (event) => {
    if (!isTitlebarSender(event)) return
    sendToChrome(CHROME_CHANNELS.state, windowState())
    sendToChrome(CHROME_CHANNELS.status, serviceState)
    sendToChrome(CHROME_CHANNELS.theme, theme)
    sendToChrome(CHROME_CHANNELS.title, pageTitle)
    sendToChrome(CHROME_CHANNELS.brand, webBrandVisible)
    sendPrefs()
    sendUpdateState()
  })
  ipcMain.on(CHROME_CHANNELS.update, (event, action) => {
    if (action === 'open-center' && isTitlebarSender(event)) {
      openUpdateCenter()
    }
  })
  ipcMain.on(CHROME_CHANNELS.serviceAction, (event, action) => {
    if (!shell || !isTitlebarSender(event) || !isChromeServiceAction(action)) return
    if (action === 'reconnect') void reconnectBackend({ source: 'titlebar' })
  })
  ipcMain.on(UPDATE_CENTER_CHANNELS.hello, (event) => {
    if (isDesktopPageSender(event, updateCenter?.webContents, pathToFileURL(updateCenterFile).href)) sendUpdateState()
  })
  ipcMain.on(UPDATE_CENTER_CHANNELS.action, (event, action, value) => {
    if (isDesktopPageSender(event, updateCenter?.webContents, pathToFileURL(updateCenterFile).href)) handleUpdateCenterAction(action, value)
  })
}

function watchTheme() {
  void refreshTheme()
  session.defaultSession.cookies.on('changed', (_event, cookie) => {
    if (cookie.name === 'aw-theme') void refreshTheme()
  })
}

function quit() {
  if (stopping) return
  stopping = true
  stopBackendMonitor()
  stopUpdates()
  updateJob?.controller.abort()
  statusPhase = 'quitting'
  writeStatus()
  void (async () => {
    try {
      await startup?.catch(() => {})
      await sidecar?.stop()
    }
    catch (err) {
      console.error(err)
      dialog.showErrorBox('AgentWorkShop', '后台服务未确认停止。请查看桌面服务日志。')
    }
    finally {
      log?.end()
      allowQuit = true
      app.quit()
    }
  })()
}

function isChromeLocalUrl(url) {
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'file:') return false
    const target = resolve(fileURLToPath(parsed))
    const root = resolve(here, 'chrome')
    return target === root || target.startsWith(root + sep)
  }
  catch {
    return false
  }
}

function harden(contents, { origin, chrome = false }) {
  // chrome 窗口(标题栏/启动页/更新中心)也只允许本地 chrome 目录文件,
  // 不再对任意导航放行(preload 桥接存在时,放开导航等于放开桥)。
  const restrict = (event, url) => {
    const allowed = chrome ? isChromeLocalUrl(url) : isAppUrl(url, origin)
    if (!allowed) event.preventDefault()
  }
  contents.on('will-navigate', restrict)
  contents.on('will-redirect', restrict)
  contents.on('will-attach-webview', event => event.preventDefault())
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
}

function splashPayload() {
  return {
    ...splashState,
    version: currentVersion(),
    logPath: logsDir,
  }
}

function sendSplashState() {
  if (!splashWindow || splashWindow.isDestroyed() || !splashState) return
  splashWindow.webContents.send(SPLASH_CHANNELS.state, splashPayload())
}

function resetSplashState() {
  bootStartedAt = Date.now()
  splashState = {
    phase: 'prepare',
    title: bootStage('prepare').title,
    detail: bootStage('prepare').detail,
    progress: bootStage('prepare').progress,
    startedAt: bootStartedAt,
    trace: [],
    error: null,
    leaving: false,
  }
}

function setBootStage(id) {
  const stage = bootStage(id)
  const at = Date.now() - bootStartedAt
  splashState = {
    ...(splashState ?? {}),
    phase: stage.id,
    title: stage.title,
    detail: stage.detail,
    progress: Math.max(splashState?.progress ?? 0, stage.progress),
    startedAt: bootStartedAt,
    error: null,
    leaving: false,
    trace: [...(splashState?.trace ?? []), { at, text: stage.title }].slice(-6),
  }
  sendSplashState()
  writeStatus()
}

function setSplashError(err) {
  const message = String(err?.message || err || '未知错误').slice(0, 800)
  lastStartupError = message
  splashState = {
    ...(splashState ?? {}),
    phase: 'error',
    title: '启动失败',
    detail: '本机服务未能就绪',
    error: message,
    startedAt: bootStartedAt,
    leaving: false,
    trace: [...(splashState?.trace ?? []), { at: Date.now() - bootStartedAt, text: '启动失败' }].slice(-6),
  }
  statusPhase = 'error'
  sendSplashState()
  writeStatus()
  refreshTray()
}

function createSplash() {
  resetSplashState()
  const browser = new BrowserWindow({
    width: 660,
    height: 440,
    center: true,
    show: false,
    frame: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: true,
    roundedCorners: true,
    backgroundColor: '#070c14',
    title: 'AgentWorkShop',
    icon: join(here, 'build', 'icon.png'),
    webPreferences: {
      preload: join(here, 'chrome', 'preload-splash.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
      devTools: false,
    },
  })
  splashWindow = browser
  harden(browser.webContents, { chrome: true })
  browser.webContents.on('did-finish-load', () => sendSplashState())
  browser.once('ready-to-show', () => {
    if (!stopping) browser.show()
  })
  browser.on('closed', () => {
    if (splashWindow === browser) splashWindow = undefined
    if (!stopping && !shell) quit()
  })
  void browser.loadFile(join(here, 'chrome', 'splash.html')).catch((err) => {
    console.error('[desktop] splash:', err.message)
    const fallback = splashWindow
    splashWindow = undefined
    if (fallback && !fallback.isDestroyed()) fallback.destroy()
  })
}

function registerSplashIpc() {
  const isSplashSender = event => isDesktopPageSender(event, splashWindow?.webContents, pathToFileURL(join(here, 'chrome', 'splash.html')).href)
  ipcMain.on(SPLASH_CHANNELS.hello, (event) => {
    if (!isSplashSender(event)) return
    sendSplashState()
  })
  ipcMain.on(SPLASH_CHANNELS.action, (event, action) => {
    if (!isSplashSender(event) || !isSplashAction(action)) return
    if (action === 'retry') void retryStartup()
    else if (action === 'open-logs') openLogs()
    else quit()
  })
}

async function settleSplash() {
  const remaining = MIN_SPLASH_MS - (Date.now() - bootStartedAt)
  if (remaining > 0) await wait(remaining)
}

function destroySplash() {
  const browser = splashWindow
  splashWindow = undefined
  if (browser && !browser.isDestroyed()) browser.destroy()
}

async function revealMain() {
  setBootStage('ready')
  await settleSplash()
  if (stopping) return
  if (settings.startHidden) {
    statusPhase = 'hidden'
    destroySplash()
    notify('AgentWorkShop 已在托盘运行', '本机服务已就绪。双击托盘图标打开主窗口。')
    writeStatus()
    refreshTray()
  }
  else {
    if (shell && !shell.isDestroyed()) {
      shell.show()
      shell.focus()
      contentView?.webContents.focus()
      layout()
      applyPendingStartMaximize()
    }
    statusPhase = 'ready'
    splashState = { ...splashState, leaving: true }
    sendSplashState()
    await wait(300)
    destroySplash()
    writeStatus()
    refreshTray()
  }
  void readStageResult(profile).then((result) => {
    if (result && result !== 'staged-exit' && !stopping) {
      setUpdateState({ notice: '上次后台安装未报告成功。当前版本未受影响，可在更新中心重试。' })
    }
  })
  void resumeStageAtBoot()
  startStageWatcher()
  scheduleUpdates()
  scheduleTestAutoquit()
  scheduleTestTrayMenu()
}

function scheduleTestAutoquit() {
  const raw = Number(process.env.AW_DESKTOP_TEST_AUTOQUIT_MS)
  if (!Number.isFinite(raw) || raw <= 0) return
  const timer = setTimeout(() => {
    console.log(`[desktop:test] auto quit after ${raw}ms`)
    quit()
  }, raw)
  timer.unref()
}

function scheduleTestTrayMenu() {
  const raw = Number(process.env.AW_DESKTOP_TEST_TRAY_MENU_MS)
  if (!Number.isFinite(raw) || raw <= 0) return
  const timer = setTimeout(() => {
    if (tray && !tray.isDestroyed()) tray.popUpContextMenu()
  }, raw)
  timer.unref()
}

async function createShell(origin) {
  // 初始窗口跟随显示器工作区，并沿用上次关闭时的位置/大小/最大化状态。
  const savedState = loadWindowState()
  const display = savedState
    ? screen.getDisplayMatching({ x: savedState.x, y: savedState.y, width: savedState.width, height: savedState.height })
    : screen.getPrimaryDisplay()
  const initialBounds = resolveWindowBounds({ saved: savedState, workArea: display.workArea })
  pendingStartMaximized = initialBounds.maximized
  const browser = new BrowserWindow({
    x: initialBounds.x,
    y: initialBounds.y,
    width: initialBounds.width,
    height: initialBounds.height,
    minWidth: MIN_WINDOW_WIDTH,
    minHeight: MIN_WINDOW_HEIGHT,
    show: false,
    frame: false,
    backgroundColor: '#070c14',
    title: 'AgentWorkShop',
    icon: join(here, 'build', 'icon.png'),
    webPreferences: {
      preload: join(here, 'chrome', 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
      devTools: false,
    },
  })
  shell = browser
  harden(browser.webContents, { origin, chrome: true })

  contentView = attachContentView(browser, origin)
  await contentView.webContents.session.setProxy({ mode: 'direct' })
  loadFailStreak = 0

  let boundsTimer
  const schedulePersistBounds = () => {
    clearTimeout(boundsTimer)
    boundsTimer = setTimeout(() => {
      boundsTimer = undefined
      persistWindowState(browser)
    }, 350)
    boundsTimer.unref?.()
  }
  const syncWindowGeometry = () => {
    layout()
    sendToChrome(CHROME_CHANNELS.state, windowState())
    if (!browser.isMinimized() && !browser.isFullScreen()) schedulePersistBounds()
  }
  for (const event of ['resize', 'maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen', 'restore', 'show']) {
    browser.on(event, syncWindowGeometry)
  }
  browser.on('focus', () => sendToChrome(CHROME_CHANNELS.state, windowState()))
  browser.on('blur', () => sendToChrome(CHROME_CHANNELS.state, windowState()))
  browser.on('close', (event) => {
    persistWindowState(browser)
    if (allowQuit) return
    event.preventDefault()
    if (settings.closeToTray) hideToTray()
    else quit()
  })
  browser.on('show', () => {
    if (statusPhase === 'hidden') statusPhase = 'ready'
    writeStatus()
    refreshTray()
  })
  browser.on('hide', () => {
    if (!stopping && statusPhase === 'ready') statusPhase = 'hidden'
    writeStatus()
    refreshTray()
  })
  browser.on('closed', () => {
    clearTimeout(boundsTimer)
    boundsTimer = undefined
    clearInterval(themeTimer)
    themeTimer = undefined
    clearTimeout(recoveryTimer)
    clearTimeout(unresponsiveTimer)
    recoveryTimer = undefined
    unresponsiveTimer = undefined
    stopUpdates()
    shell = undefined
    contentView = undefined
    contentOrigin = ''
    loadFailStreak = 0
    pendingStartMaximized = false
    webBrandVisible = true
    writeStatus()
    refreshTray()
  })

  await browser.loadFile(join(here, 'chrome', 'titlebar.html'))
  await contentView.webContents.loadURL(origin).catch((err) => {
    console.error('[desktop] initial content load failed:', err?.message ?? err)
    scheduleContentLoad(origin, 'initial load')
  })
  await refreshTheme()
  await syncThemeFromPage()
  await syncBrandFromPage()
  layout()
  themeTimer = setInterval(() => {
    void syncThemeFromPage()
    void syncBrandFromPage()
  }, 2_000)
  themeTimer.unref()
}

function ensureLog() {
  if (log) return log
  log = createWriteStream(join(logsDir, 'desktop-server.log'), { flags: 'a' })
  log.on('error', err => console.error('Desktop log:', err.message))
  return log
}

const BACKEND_MONITOR_ONLINE_MS = 10_000
const BACKEND_MONITOR_RETRY_MS = [1_500, 3_000, 5_000]
const BACKEND_MONITOR_PROBE_TIMEOUT_MS = 3_000
// 慢阈值必须严格低于探活超时,否则“成功但缓慢”的响应永远来不及被判定为警告。
const BACKEND_MONITOR_SLOW_MS = 2_000
const BACKEND_MONITOR_SLOW_LAG_MS = 1_000
const BACKEND_STARTING_RETRY_MS = 1_000

function slowHealthInfo(result) {
  const latency = typeof result?.latencyMs === 'number' && Number.isFinite(result.latencyMs) ? result.latencyMs : null
  const lagValue = result?.lagMs
  const lagMs = typeof lagValue === 'number' && Number.isFinite(lagValue) ? lagValue : null
  const lagSlow = lagMs !== null && lagMs >= BACKEND_MONITOR_SLOW_LAG_MS
  const latencySlow = latency !== null && latency >= BACKEND_MONITOR_SLOW_MS
  return {
    slow: lagSlow || latencySlow,
    lagMs,
    error: lagSlow ? `事件循环延迟 ${lagMs} ms` : latencySlow ? `健康检查耗时 ${latency} ms` : '',
  }
}
const BACKEND_OFFLINE_FAILURES = 2
const BACKEND_AUTO_RECOVERY_MAX = 3
const BACKEND_AUTO_RECOVERY_WINDOW_MS = 120_000

function stopBackendMonitor() {
  if (backendMonitorTimer) {
    clearTimeout(backendMonitorTimer)
    backendMonitorTimer = undefined
  }
  backendMonitorGeneration += 1
}

function scheduleBackendMonitor(delayMs, generation) {
  if (stopping || generation !== backendMonitorGeneration) return
  if (backendMonitorTimer) clearTimeout(backendMonitorTimer)
  backendMonitorTimer = setTimeout(() => {
    backendMonitorTimer = undefined
    void runBackendMonitorProbe(generation)
  }, delayMs)
  backendMonitorTimer.unref?.()
}

async function runBackendMonitorProbe(generation) {
  if (stopping || generation !== backendMonitorGeneration) return
  if (restarting || autoRecovering) {
    scheduleBackendMonitor(BACKEND_STARTING_RETRY_MS, generation)
    return
  }
  if (backendMonitorInFlight) {
    scheduleBackendMonitor(250, generation)
    return
  }
  const current = sidecar
  if (!current) {
    updateBackendHealth({
      consecutiveFailures: Math.max(BACKEND_OFFLINE_FAILURES, (backendHealth.consecutiveFailures || 0) + 1),
      lastError: '本机服务进程已退出',
      latencyMs: null,
      lagMs: null,
    }, 'offline')
    scheduleBackendMonitor(BACKEND_MONITOR_RETRY_MS[1], generation)
    return
  }
  backendMonitorInFlight = true
  let result
  try {
    if (typeof current.checkHealth === 'function') {
      result = await current.checkHealth({ timeoutMs: BACKEND_MONITOR_PROBE_TIMEOUT_MS })
    }
    else {
      let ok = false
      try {
        ok = Boolean(await current.ready?.())
      }
      catch { /* ready() 失败按不可用 */ }
      result = { ok, latencyMs: null, workshop: ok ? 'ready' : '', version: '', uptimeMs: null, lagMs: null, error: ok ? '' : 'unhealthy' }
    }
  }
  catch (err) {
    result = { ok: false, latencyMs: null, workshop: '', version: '', uptimeMs: null, lagMs: null, error: String(err?.message || err) }
  }
  finally {
    backendMonitorInFlight = false
  }
  if (stopping || generation !== backendMonitorGeneration) return

  if (result.ok && result.workshop === 'ready') {
    const slow = slowHealthInfo(result)
    if (slow.slow) {
      updateBackendHealth({
        latencyMs: result.latencyMs,
        lagMs: slow.lagMs,
        consecutiveFailures: 0,
        lastOkAt: Date.now(),
        lastError: slow.error,
        version: result.version || '',
        uptimeMs: result.uptimeMs || 0,
      }, 'degraded')
      scheduleBackendMonitor(2_000, generation)
      return
    }
    const hadIssue = serviceState !== 'online' || (backendHealth.consecutiveFailures || 0) > 0
    updateBackendHealth({
      latencyMs: result.latencyMs,
      lagMs: slow.lagMs,
      consecutiveFailures: 0,
      lastOkAt: Date.now(),
      lastError: '',
      version: result.version || '',
      uptimeMs: result.uptimeMs || 0,
    }, 'online')
    if (hadIssue) reloadContentIfNotAtOrigin(current.origin)
    scheduleBackendMonitor(BACKEND_MONITOR_ONLINE_MS, generation)
    return
  }
  if (result.ok && result.workshop !== 'ready') {
    updateBackendHealth({
      latencyMs: result.latencyMs,
      lagMs: slowHealthInfo(result).lagMs,
      consecutiveFailures: 0,
      lastError: `workshop:${result.workshop || 'starting'}`,
      version: result.version || '',
      uptimeMs: result.uptimeMs || 0,
    }, 'degraded')
    scheduleBackendMonitor(BACKEND_STARTING_RETRY_MS, generation)
    return
  }
  const failures = (backendHealth.consecutiveFailures || 0) + 1
  updateBackendHealth({
    latencyMs: result.latencyMs ?? null,
    lagMs: result.lagMs ?? null,
    consecutiveFailures: failures,
    lastError: result.error || 'unhealthy',
    version: result.version || backendHealth.version || '',
  }, failures >= BACKEND_OFFLINE_FAILURES ? 'offline' : 'degraded')
  const retryMs = BACKEND_MONITOR_RETRY_MS[Math.min(failures - 1, BACKEND_MONITOR_RETRY_MS.length - 1)]
  scheduleBackendMonitor(retryMs, generation)
}

function startBackendMonitor() {
  if (backendMonitorTimer) {
    clearTimeout(backendMonitorTimer)
    backendMonitorTimer = undefined
  }
  const generation = ++backendMonitorGeneration
  backendMonitorTimer = setTimeout(() => {
    backendMonitorTimer = undefined
    void runBackendMonitorProbe(generation)
  }, 250)
  backendMonitorTimer.unref?.()
}

function reloadContentIfNotAtOrigin(origin) {
  const contents = contentView?.webContents
  if (!contents || contents.isDestroyed() || contents.isCrashed() || !origin) return
  if (isAppUrl(contents.getURL(), origin)) return
  contentOrigin = origin
  void contents.loadURL(origin).catch((err) => {
    console.error('[desktop] backend recovered reload failed:', err?.message ?? err)
    scheduleContentLoad(origin, 'backend recovered')
  })
}

async function loadContentViewOrigin(origin, reason) {
  contentOrigin = origin
  if (!contentView || contentView.webContents.isDestroyed() || contentView.webContents.isCrashed()) {
    rebuildContentView(reason)
    return
  }
  await contentView.webContents.loadURL(origin).catch((err) => {
    console.error(`[desktop] ${reason} reload failed:`, err?.message ?? err)
    scheduleContentLoad(origin, reason)
  })
}

function showBackendStoppedDialog() {
  if (splashWindow) {
    setSplashError(new Error('本机服务在初始化后意外停止。'))
    return
  }
  void showMessageBox({
    type: 'error',
    title: '本机服务已停止',
    message: '本地服务多次自动恢复失败。',
    detail: '可以手动重启本地服务，或退出应用。数据已保存在本机。',
    buttons: ['重启本地服务', '退出应用'],
    defaultId: 0,
    cancelId: 1,
  }).then((choice) => {
    if (choice.response === 0) {
      backendAutoRecoveryTimes = []
      void restartBackend({ confirm: false })
    }
    else quit()
  })
}

async function autoRecoverBackend() {
  if (stopping || autoRecovering) return
  autoRecovering = true
  try {
    while (!stopping) {
      if (restarting) {
        await wait(300)
        continue
      }
      if (sidecar) {
        startBackendMonitor()
        return
      }
      const now = Date.now()
      backendAutoRecoveryTimes = backendAutoRecoveryTimes.filter(t => now - t < BACKEND_AUTO_RECOVERY_WINDOW_MS)
      if (backendAutoRecoveryTimes.length >= BACKEND_AUTO_RECOVERY_MAX) {
        console.error('[desktop] backend auto-recovery limit reached')
        showBackendStoppedDialog()
        return
      }
      backendAutoRecoveryTimes.push(now)
      const delay = 800 * backendAutoRecoveryTimes.length
      console.error(`[desktop] backend auto-recover attempt ${backendAutoRecoveryTimes.length} in ${delay}ms`)
      updateBackendHealth({ consecutiveFailures: Math.max(BACKEND_OFFLINE_FAILURES, backendHealth.consecutiveFailures || 0), lastError: '本机服务意外退出，正在自动恢复' }, 'connecting')
      await wait(delay)
      if (stopping) return
      const result = await restartBackend({ confirm: false, auto: true })
      console.error(`[desktop] backend auto-recover result ok=${result.ok}${result.ok ? '' : ` error=${result.error || 'unknown'}`}`)
      // 若刚启动的侧车立即又退出,watchSidecarClosed 会把 sidecar 清空;此时继续循环重试,
      // 直到达到 2 分钟窗口上限,不能把一次瞬态成功当成已恢复。
      if (result.ok && sidecar) return
    }
  }
  catch (err) {
    console.error('[desktop] backend auto-recover loop error:', err)
  }
  finally {
    autoRecovering = false
  }
}

function watchSidecarClosed(generation, instance) {
  void instance.closed.then(() => {
    if (stopping || generation !== sidecarGeneration) return
    sidecar = undefined
    stopBackendMonitor()
    updateBackendHealth({
      consecutiveFailures: Math.max(BACKEND_OFFLINE_FAILURES, (backendHealth.consecutiveFailures || 0) + 1),
      lastError: '本机服务进程意外退出',
      latencyMs: null,
    }, 'offline')
    console.error(`Desktop server supervisor stopped (generation=${generation}, autoRecovering=${autoRecovering}, restarting=${restarting})`)
    if (splashWindow) {
      setSplashError(new Error('本机服务在初始化后意外停止。'))
      return
    }
    void autoRecoverBackend()
  })
}

async function reconnectBackend({ source = 'manual' } = {}) {
  if (stopping) return { ok: false, error: '应用正在退出', ...backendSnapshot() }
  if (restarting) return { ok: false, error: '后端正在重启中', ...backendSnapshot() }
  const current = sidecar
  if (!current) {
    if (autoRecovering) return { ok: false, error: '后端正在自动恢复中', ...backendSnapshot() }
    return restartBackend({ confirm: false, auto: true, fromApp: source === 'app' })
  }
  let result
  try {
    result = typeof current.checkHealth === 'function'
      ? await current.checkHealth({ timeoutMs: BACKEND_MONITOR_PROBE_TIMEOUT_MS })
      : { ok: Boolean(await current.ready?.()), latencyMs: null, lagMs: null, workshop: 'ready', version: '', uptimeMs: null, error: '' }
  }
  catch (err) {
    result = { ok: false, latencyMs: null, lagMs: null, workshop: '', version: '', uptimeMs: null, error: String(err?.message || err) }
  }
  if (result.ok && result.workshop === 'ready') {
    const slow = slowHealthInfo(result)
    updateBackendHealth({
      latencyMs: result.latencyMs,
      lagMs: slow.lagMs,
      consecutiveFailures: 0,
      lastOkAt: Date.now(),
      lastError: slow.slow ? slow.error : '',
      version: result.version || '',
      uptimeMs: result.uptimeMs || 0,
    }, slow.slow ? 'degraded' : 'online')
    reloadContentIfNotAtOrigin(current.origin)
    startBackendMonitor()
    return { ok: true, ...backendSnapshot() }
  }
  if (result.ok && result.workshop !== 'ready') {
    updateBackendHealth({
      latencyMs: result.latencyMs,
      lagMs: slowHealthInfo(result).lagMs,
      consecutiveFailures: 0,
      lastError: `workshop:${result.workshop || 'starting'}`,
      version: result.version || '',
      uptimeMs: result.uptimeMs || 0,
    }, 'degraded')
    startBackendMonitor()
    return { ok: false, error: '工作台尚未就绪', ...backendSnapshot() }
  }
  const failures = Math.max(1, (backendHealth.consecutiveFailures || 0) + 1)
  updateBackendHealth({
    latencyMs: result.latencyMs ?? null,
    lagMs: result.lagMs ?? null,
    consecutiveFailures: failures,
    lastError: result.error || 'unhealthy',
  }, failures >= BACKEND_OFFLINE_FAILURES ? 'offline' : 'degraded')
  startBackendMonitor()
  return { ok: false, error: result.error || '后端服务不可达', ...backendSnapshot() }
}

async function open() {
  ensureLog()
  resetSplashState()
  try {
    setBootStage('prepare')
    sidecarGeneration += 1
    const generation = sidecarGeneration
    sidecar = await startSidecar({
      node,
      backend,
      home,
      log,
      onStage: (stage) => {
        if (!stopping && generation === sidecarGeneration) setBootStage(stage)
      },
    })
    if (stopping) return
    watchSidecarClosed(generation, sidecar)
    updateBackendHealth({ latencyMs: null, lagMs: null, consecutiveFailures: 0, lastOkAt: Date.now(), lastError: '', version: '', uptimeMs: 0 }, 'online')
    startBackendMonitor()
    setBootStage('workshop')
    await createShell(sidecar.origin)
    if (stopping) return
    await revealMain()
  }
  catch (err) {
    lastStartupError = String(err?.message || err)
    console.error(err)
    stopBackendMonitor()
    try {
      await sidecar?.stop()
    }
    catch (stopError) {
      console.error(stopError)
    }
    sidecar = undefined
    if (shell && !shell.isDestroyed()) shell.destroy()
    setSplashError(err)
    throw err
  }
}

async function retryStartup() {
  if (stopping || restarting) return
  restarting = true
  stopBackendMonitor()
  backendAutoRecoveryTimes = []
  try {
    await startup?.catch(() => {})
    if (sidecar) {
      const previous = sidecar
      sidecar = undefined
      sidecarGeneration += 1
      await previous.stop().catch(() => {})
    }
    if (shell && !shell.isDestroyed()) shell.destroy()
    resetSplashState()
    sendSplashState()
    startup = open()
    await startup.catch(() => {})
  }
  finally {
    restarting = false
  }
}

async function restartBackend({ confirm = true, fromApp = false, auto = false } = {}) {
  const resultOf = (ok, extra = {}) => ({ ok, ...backendSnapshot(), ...extra })
  if (restarting || stopping) return resultOf(false, { error: '后端正在重启中' })
  if (confirm) {
    const choice = await showMessageBox({
      type: 'question',
      title: '重启本地服务',
      message: '重启本机服务会短暂中断当前任务，确定继续？',
      detail: 'Channel、Session 与已保存的数据不会丢失。',
      buttons: ['重启服务', '取消'],
      defaultId: 0,
      cancelId: 1,
    })
    if (choice.response !== 0) return resultOf(false, { canceled: true, error: '' })
  }
  if (restarting || stopping) return resultOf(false, { error: '后端正在重启中' })
  restarting = true
  const previous = sidecar
  sidecarGeneration += 1
  const generation = sidecarGeneration
  stopBackendMonitor()
  setServiceState('connecting')
  updateBackendHealth({ lastError: '', consecutiveFailures: 0, latencyMs: null, lagMs: null })
  try {
    if (previous) await previous.stop()
    sidecar = undefined
    ensureLog()
    const next = await startSidecar({ node, backend, home, log })
    if (stopping) {
      await next.stop()
      return resultOf(false, { error: '应用正在退出' })
    }
    sidecar = next
    contentOrigin = next.origin
    await loadContentViewOrigin(next.origin, auto ? 'backend auto recover' : 'backend restart')
    watchSidecarClosed(generation, next)
    backendRestartCount += 1
    updateBackendHealth({
      latencyMs: null,
      lagMs: null,
      consecutiveFailures: 0,
      lastOkAt: Date.now(),
      lastError: '',
      version: '',
      uptimeMs: 0,
    }, 'online')
    statusPhase = shell?.isVisible() ? 'ready' : 'hidden'
    startBackendMonitor()
    writeStatus()
    refreshTray()
    if (!fromApp) notify(auto ? '本机服务已自动恢复' : '本机服务已重启', `监听 127.0.0.1:${next.port}`)
    return resultOf(true)
  }
  catch (err) {
    console.error(err)
    sidecar = undefined
    updateBackendHealth({
      consecutiveFailures: Math.max(BACKEND_OFFLINE_FAILURES, (backendHealth.consecutiveFailures || 0) + 1),
      lastError: String(err?.message || err || '本地服务未能重新启动'),
      latencyMs: null,
      lagMs: null,
    }, 'offline')
    if (!fromApp && !auto) {
      await showMessageBox({
        type: 'error',
        title: '重启失败',
        message: '本地服务未能重新启动。',
        detail: `${err.message}\n日志目录：${logsDir}`,
        buttons: ['确定'],
      })
    }
    startBackendMonitor()
    return resultOf(false, { error: String(err?.message || err || '本地服务未能重新启动') })
  }
  finally {
    restarting = false
    writeStatus()
    refreshTray()
  }
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => {
    showMain()
  })
  app.on('activate', () => showMain())
  app.on('window-all-closed', quit)
  app.on('before-quit', (event) => {
    if (allowQuit) return
    event.preventDefault()
    quit()
  })
  app.on('will-quit', () => {
    if (tray && !tray.isDestroyed()) tray.destroy()
    tray = undefined
  })
  void app.whenReady().then(() => {
    Menu.setApplicationMenu(null)
    applyLoginItem()
    registerChromeIpc()
    registerAppIpc()
    registerSplashIpc()
    watchTheme()
    createTray()
    writeStatus()
    createSplash()
    if (stopping) return
    startup = open()
    void startup.catch(() => {
      // The splash already shows the error and offers retry/open-logs/quit.
    })
  })
}
