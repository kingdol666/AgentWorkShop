export const settingsGroups = {
  personal: ['appearance', 'notifications', 'archives'],
  capabilities: ['prefabs', 'agents', 'memory', 'skills', 'mcp'],
  admin: ['runtime', 'system', 'desktop'],
} as const

export type SettingsTab = (typeof settingsGroups)[keyof typeof settingsGroups][number]
export type SettingsGroup = keyof typeof settingsGroups

// Both languages should work even when Nuxt has loaded only the current locale.
const searchTerms: Record<SettingsTab | SettingsGroup, string> = {
  personal: 'on this browser personal preferences basic settings history archived chats 此浏览器 个人 偏好 基础设置 历史 归档对话',
  capabilities: 'agent capabilities 工作区 Agent 能力',
  admin: 'administration system admin 管理 系统',
  appearance: 'appearance theme dark light accent language reading density compact comfortable 外观 主题 深色 浅色 主题色 语言 阅读密度 紧凑 舒适',
  runtime: 'runtime config model provider plugin 运行配置 模型 供应商 插件',
  desktop: 'desktop auto-update electron 桌面端 自动更新',
  prefabs: 'agent prefabs template Agent 预制件 模板',
  agents: 'agent personalization custom instructions capabilities tools memory knowledge switches Agent 个性化 自定义指令 能力 工具 记忆 知识 开关',
  notifications: 'notifications push webhook test schedule reminder in-app always on 通知 推送 webhook 测试 定时 提醒 站内',
  memory: 'memory recall knowledge retrieval on off 记忆 回忆 知识 检索 开关',
  skills: 'skills 技能管理',
  mcp: 'external mcp server 外部 MCP 服务器',
  archives: 'archived sessions history data 归档对话 会话 历史 数据',
  system: 'system information statistics usage data 系统信息 统计 用量 数据',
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
): SettingsTab | undefined {
  const index = tabs.indexOf(current)
  if (index === -1) return
  if (key === 'Home') return tabs[0]
  if (key === 'End') return tabs[tabs.length - 1]
  if (key === 'ArrowUp') return tabs[(index - 1 + tabs.length) % tabs.length]
  if (key === 'ArrowDown') return tabs[(index + 1) % tabs.length]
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
