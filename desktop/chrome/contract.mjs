// Shared, Electron-free contract between the desktop shell, its titlebar, the
// boot splash and the test suite. Keeping the values here lets unit tests
// assert the IPC surface without importing electron (which cannot load outside
// the Electron runtime).

import { isIP } from 'node:net'

export const TITLEBAR_HEIGHT = 40

export const CHROME_ACTIONS = Object.freeze(['minimize', 'toggle-maximize', 'close'])

export const CHROME_CHANNELS = Object.freeze({
  action: 'aw-chrome:action',
  hello: 'aw-chrome:hello',
  state: 'aw-chrome:state',
  status: 'aw-chrome:status',
  theme: 'aw-chrome:theme',
  title: 'aw-chrome:title',
  brand: 'aw-chrome:brand',
  prefs: 'aw-chrome:prefs',
  update: 'aw-chrome:update',
  updateState: 'aw-chrome:update-state',
  serviceAction: 'aw-chrome:service-action',
})

/** 标题栏可触发的本机服务动作(窗口控制之外的白名单;当前只有重连探活)。 */
export const CHROME_SERVICE_ACTIONS = Object.freeze(['reconnect'])

export function isChromeServiceAction(value) {
  return typeof value === 'string' && CHROME_SERVICE_ACTIONS.includes(value)
}

export const UPDATE_CENTER_CHANNELS = Object.freeze({
  action: 'aw-update-center:action',
  hello: 'aw-update-center:hello',
  state: 'aw-update-center:state',
})

/**
 * 应用界面(本机 web UI)与桌面壳之间的最小桥。
 * 只有桌面端会注入 `window.awDesktop`;web 部署没有这个桥,前端据此隐藏桌面专属设置。
 * 通道固定、参数白名单校验,渲染进程拿不到 ipcRenderer。
 */
export const APP_CHANNELS = Object.freeze({
  get: 'aw-app:get',
  set: 'aw-app:set',
  action: 'aw-app:action',
  state: 'aw-app:state',
  backendStatus: 'aw-app:backend-status',
  backendState: 'aw-app:backend-state',
  backendReconnect: 'aw-app:backend-reconnect',
  backendRestart: 'aw-app:backend-restart',
  revealWorkspaceToken: 'aw-app:reveal-workspace-token',
  chooseDirectory: 'aw-app:choose-directory',
})

/** 一次性打开凭据：服务端签发的 32 字节 hex token。 */
export function isRevealToken(value) {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
}

/** 应用界面可写回的设置键(桌面专属;web 无入口)。 */
export const APP_SETTING_KEYS = Object.freeze(['autoUpdate'])

/** 应用界面可触发的动作;其余一律忽略。 */
export const APP_ACTIONS = Object.freeze(['check', 'open-center', 'restart-apply'])

export function isAppSetting(key, value) {
  return APP_SETTING_KEYS.includes(key) && typeof value === 'boolean'
}

export function isAppAction(value) {
  return typeof value === 'string' && APP_ACTIONS.includes(value)
}

export const MANUAL_PROXY_PROTOCOLS = Object.freeze(['http', 'https', 'socks5'])

const UPDATE_ACTIONS = new Set(['check', 'download', 'pause', 'cancel', 'restart-apply', 'test-connection'])

function normalizeProxyHost(value) {
  if (typeof value !== 'string' || !value || value.length > 253) return ''
  const host = value.startsWith('[') && value.endsWith(']') ? value.slice(1, -1) : value
  if (isIP(host) === 6) return new URL(`http://[${host}]`).hostname.slice(1, -1)
  if (isIP(value) === 4) return value
  if (!value.split('.').every(label => /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i.test(label))) return ''
  // Reject ambiguous numeric hosts that WHATWG/Chromium can reinterpret as IPs.
  if (/^(?:\d+|0x[a-f\d]+)$/i.test(value.split('.').at(-1))) return ''
  return value.toLowerCase()
}

export function normalizeManualProxy(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const protocol = MANUAL_PROXY_PROTOCOLS.includes(source.protocol) ? source.protocol : 'http'
  const host = normalizeProxyHost(source.host)
  const port = Number.isInteger(source.port) && source.port >= 1 && source.port <= 65_535 ? source.port : null
  return { protocol, host, port }
}

export function isManualProxyConfig(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === 3 && MANUAL_PROXY_PROTOCOLS.includes(value.protocol)
    && Boolean(normalizeProxyHost(value.host))
    && Number.isInteger(value.port) && value.port >= 1 && value.port <= 65_535
}

export function isProxyMode(value) {
  return value === 'system' || value === 'direct' || value === 'manual'
}

export function isUpdateCenterAction(action, value) {
  if (action === 'set-proxy') {
    if (value === 'system' || value === 'direct') return true
    return value?.mode === 'manual' && isManualProxyConfig(value.config)
  }
  if (action === 'set-auto-check') return typeof value === 'boolean'
  return value === undefined && UPDATE_ACTIONS.has(action)
}

/** Privileged update commands only come from the exact local top-level document. */
export function isDesktopPageSender(event, contents, url) {
  return Boolean(contents && event.sender === contents && event.senderFrame
    && event.senderFrame === contents.mainFrame && event.senderFrame.url === url)
}

export const SPLASH_CHANNELS = Object.freeze({
  action: 'aw-splash:action',
  hello: 'aw-splash:hello',
  state: 'aw-splash:state',
})

export const SPLASH_ACTIONS = Object.freeze(['retry', 'open-logs', 'quit'])

export const CHROME_THEMES = Object.freeze(['dark', 'light'])

/** True for the three window-control actions; everything else is ignored. */
export function isChromeAction(value) {
  return typeof value === 'string' && CHROME_ACTIONS.includes(value)
}

/** True for the fixed splash actions; no other message reaches the main process. */
export function isSplashAction(value) {
  return typeof value === 'string' && SPLASH_ACTIONS.includes(value)
}

/** Normalize a document title for the rail: drop the product suffix, clamp length.
 *  A bare product title carries no page information, so it is treated as empty. */
export function cleanPageTitle(raw) {
  if (typeof raw !== 'string') return ''
  const title = raw.replace(/\s+[·|-]\s+AgentWorkShop\s*$/i, '').replace(/\s+/g, ' ').trim()
  if (!title || /^AgentWorkShop$/i.test(title)) return ''
  return title.length > 48 ? `${title.slice(0, 47)}…` : title
}

/** The app mirrors its theme into an `aw-theme` cookie; anything else means dark. */
export function normalizeTheme(value) {
  return value === 'light' ? 'light' : 'dark'
}

// Boot stages drive both the splash copy and the real boot order. Progress is
// monotonic; the splash never invents a percentage the backend has not reached.
export const BOOT_STAGES = Object.freeze([
  Object.freeze({ id: 'prepare', title: '准备运行环境', detail: '校验安装载荷与用户数据目录', progress: 10 }),
  Object.freeze({ id: 'data', title: '初始化工作区', detail: '创建数据目录并检查数据库结构', progress: 28 }),
  Object.freeze({ id: 'service', title: '启动本机服务', detail: '启动 Nitro、API 与插件宿主', progress: 52 }),
  Object.freeze({ id: 'workshop', title: '装配智能体工作台', detail: '恢复 Channel、Session 与任务状态', progress: 78 }),
  Object.freeze({ id: 'ready', title: '工作台已就绪', detail: '正在进入主界面', progress: 100 }),
])

export function bootStage(id) {
  return BOOT_STAGES.find(stage => stage.id === id) ?? BOOT_STAGES[0]
}

/** Ids of the four steps rendered as a checklist (ready is the completed rail). */
export const SPLASH_STEPS = Object.freeze(BOOT_STAGES.filter(stage => stage.id !== 'ready').map(stage => stage.id))

// Tray settings. Defaults are the safe, least-surprising behavior for a
// desktop app that owns a local backend: closing hides instead of killing the
// running workshop, and updates keep checking in the background.
export const DEFAULT_SETTINGS = Object.freeze({
  closeToTray: true,
  launchAtLogin: false,
  startHidden: false,
  trayNotifications: true,
  autoCheckUpdates: true,
  // 自动更新(默认关):开启后自动检查 + 后台下载 + 静默暂存安装;
  // 切换动作永远要用户自己点「重启并更新」,下载完成绝不自动重启。
  autoUpdate: false,
  updateProxyMode: 'system',
  updateProxy: Object.freeze({ protocol: 'http', host: '', port: null }),
})

export const SETTINGS_KEYS = Object.freeze(Object.keys(DEFAULT_SETTINGS))

/** Normalize the fixed settings surface. Unknown keys never grant behavior. */
export function normalizeSettings(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const settings = {}
  for (const key of SETTINGS_KEYS) {
    if (key === 'updateProxyMode') settings[key] = isProxyMode(source[key]) ? source[key] : DEFAULT_SETTINGS[key]
    else if (key === 'updateProxy') settings[key] = normalizeManualProxy(source[key])
    else settings[key] = typeof source[key] === 'boolean' ? source[key] : DEFAULT_SETTINGS[key]
  }
  return settings
}
