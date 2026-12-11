export const settingsGroups = {
  basic: ['appearance', 'runtime', 'desktop'],
  agent: ['prefabs', 'skills', 'mcp'],
  data: ['archives', 'system'],
} as const

export type SettingsTab = (typeof settingsGroups)[keyof typeof settingsGroups][number]
export type SettingsGroup = keyof typeof settingsGroups

// Both languages should work even when Nuxt has loaded only the current locale.
const searchTerms: Record<SettingsTab | SettingsGroup, string> = {
  basic: 'basic settings 基础设置',
  agent: 'agent capabilities Agent 能力',
  data: 'data and statistics 数据与统计',
  appearance: 'appearance theme dark light language 主题设置 外观 深色 浅色 语言',
  runtime: 'runtime config model provider plugin 运行配置 模型 供应商 插件',
  desktop: 'desktop auto-update electron 桌面端 自动更新',
  prefabs: 'agent prefabs template Agent 预制件 模板',
  skills: 'skills 技能管理',
  mcp: 'external mcp server 外部 MCP 服务器',
  archives: 'archived sessions history 归档对话 会话 历史',
  system: 'system statistics usage 系统 统计 用量',
}

export function resolveSettingsTab(value: unknown, available: readonly SettingsTab[]): SettingsTab {
  return available.find(key => key === value) ?? 'appearance'
}

function normalizeSearch(value: string) {
  return value.normalize('NFKC').toLowerCase().trim()
}

export function matchesSettingsSearch(query: string, group: SettingsGroup, tab: SettingsTab, labels: readonly string[]): boolean {
  const text = normalizeSearch([searchTerms[group], searchTerms[tab], ...labels].join(' '))
  return normalizeSearch(query).split(/\s+/u).every(word => text.includes(word))
}

export function getSettingsTabFocus(
  tabs: readonly SettingsTab[],
  current: SettingsTab,
  key: string,
  horizontal: boolean,
): SettingsTab | undefined {
  const index = tabs.indexOf(current)
  if (index === -1) return
  if (key === 'Home') return tabs[0]
  if (key === 'End') return tabs[tabs.length - 1]
  if (key === (horizontal ? 'ArrowLeft' : 'ArrowUp')) return tabs[(index - 1 + tabs.length) % tabs.length]
  if (key === (horizontal ? 'ArrowRight' : 'ArrowDown')) return tabs[(index + 1) % tabs.length]
}

export function hasDesktopSettingsBridge(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  const bridge = value as Record<string, unknown>
  return bridge.available === true && ['get', 'set', 'action', 'onState'].every(key => typeof bridge[key] === 'function')
}

type RouteFields = Record<string, unknown>

function isRouteId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9_-]{1,128}$/i.test(value)
}

export function readWorkbenchReturn(query: RouteFields) {
  const { returnWorkspace, returnChannel, returnSession } = query
  if (!isRouteId(returnWorkspace)) return
  if (returnChannel !== undefined && !isRouteId(returnChannel)) return
  if (returnSession !== undefined && (!isRouteId(returnSession) || !returnChannel)) return
  return { returnWorkspace, returnChannel, returnSession }
}

export function workbenchReturnFromRoute(toQuery: RouteFields, from: { path: string, params: RouteFields, query: RouteFields }) {
  // Explicit fields take precedence, including malformed ones (which fall back to the index).
  if (['returnWorkspace', 'returnChannel', 'returnSession'].some(key => key in toQuery)) return
  const wsId = from.params.wsId
  if (!isRouteId(wsId) || from.path.replace(/\/$/u, '') !== `/workshop/w/${wsId}`) return
  return readWorkbenchReturn({ returnWorkspace: wsId, returnChannel: from.query.channel, returnSession: from.query.session })
}

export function buildWorkbenchReturn(query: RouteFields) {
  const target = readWorkbenchReturn(query)
  if (!target) return { path: '/workshop' }
  return {
    path: `/workshop/w/${target.returnWorkspace}`,
    query: { channel: target.returnChannel, session: target.returnSession },
  }
}
