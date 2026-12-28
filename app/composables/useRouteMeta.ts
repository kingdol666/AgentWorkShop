// @unocss-include
/**
 * 路径 → 航迹元数据(标题/图标):
 *  - 静态路由按菜单表;i18n 响应式派生,语言切换即时生效
 *  - 动态路由 /workshop/w/:id 用 workspace 名称(异步加载后 reactive 刷新)
 */
import { useWorkspacesStore } from '@/app/stores/workshop/workspaces'

export interface RouteMeta {
  title: string
  icon: string
}

export function useRouteMeta() {
  const { t } = useI18n()
  const workspaces = useWorkspacesStore()

  /** 静态路由表:标题存 i18n key(metaFor 求值时才 t(),语言切换即时生效) */
  const staticMap: Record<string, { key: string, icon: string }> = {
    '/': { key: 'menu.dashboard', icon: 'i-tabler-layout-dashboard' },
    '/workshop': { key: 'menu.workshop', icon: 'i-tabler-box' },
    '/projects': { key: 'menu.projects', icon: 'i-tabler-briefcase' },

    '/workshop/agents': { key: 'meta.agents', icon: 'i-tabler-users' },

    '/workshop/teams': { key: 'meta.teams', icon: 'i-tabler-users-group' },

    '/workshop/channel-templates': { key: 'meta.ctpl', icon: 'i-tabler-layout-grid-add' },
    '/workshop/schedules': { key: 'titles.schedules', icon: 'i-tabler-calendar-time' },
    '/operations': { key: 'menu.operations', icon: 'i-tabler-broadcast' },
    '/town': { key: 'menu.town', icon: 'i-tabler-map-2' },
    '/tokens': { key: 'menu.tokens', icon: 'i-tabler-key' },
    '/daq': { key: 'menu.daq', icon: 'i-tabler-activity' },
    '/dcw': { key: 'menu.dcw', icon: 'i-tabler-settings-automation' },
    // ⚠️ 漏了这条时 /aml 会落到 slug 兜底,顶栏标题显示成「Aml」—— 实测破相。
    // 新增路由必须同时登记进这张表,否则标题就是"路径首字母大写"。
    '/aml': { key: 'menu.aml', icon: 'i-tabler-flask' },
    // 2026-11-24 补齐:这 7 条漏登记时,顶栏航迹会把 /tools、/data、/studio…
    // 显示成「Tools / Data / Studio」这类英文 slug,与中文界面和侧栏菜单不一致。
    '/data': { key: 'menu.dataManagement', icon: 'i-tabler-database-export' },
    '/studio': { key: 'menu.studio', icon: 'i-tabler-chart-dots' },
    '/studio/board': { key: 'board.title', icon: 'i-tabler-layout-dashboard' },
    '/studio/pipeline': { key: 'studio.pipeline.title', icon: 'i-tabler-route' },
    '/optimizer': { key: 'menu.optimizer', icon: 'i-tabler-math-function' },
    '/ontology': { key: 'menu.ontology', icon: 'i-tabler-sitemap' },
    '/memory': { key: 'menu.memory', icon: 'i-tabler-brain' },
    '/spaces': { key: 'menu.spaces', icon: 'i-tabler-stack-2' },
    '/tools': { key: 'menu.tools', icon: 'i-tabler-tools' },
    '/logs': { key: 'menu.logs', icon: 'i-tabler-list-details' },
    '/analysis': { key: 'menu.analysis', icon: 'i-tabler-report-analytics' },
    '/permissions': { key: 'menu.permissions', icon: 'i-tabler-shield-lock' },
    '/plugins': { key: 'menu.plugins', icon: 'i-tabler-puzzle' },
    '/users': { key: 'menu.users', icon: 'i-tabler-users-group' },
    '/monitor': { key: 'menu.monitor', icon: 'i-tabler-cpu' },
    '/settings': { key: 'menu.settings', icon: 'i-tabler-settings' },
  }

  const metaFor = (path: string): RouteMeta => {
    const direct = staticMap[path]
    if (direct) return { title: t(direct.key), icon: direct.icon }

    // 动态:/workshop/w/<id> → workspace 名称(未加载时用短 id 占位)
    const wsMatch = path.match(/^\/workshop\/w\/([^/]+)$/)
    if (wsMatch) {
      const id = wsMatch[1]!
      const name = workspaces.workspaces.find(w => w.id === id)?.name
      return { title: name ?? t('header.workspace'), icon: 'i-tabler-terminal-2' }
    }

    // 动态详情页:标题用"短类型 + 短 id",不把裸 id 直接塞进顶栏页签
    const projectMatch = path.match(/^\/projects\/([^/]+)$/)
    if (projectMatch) {
      return { title: `${t('menu.projects')} ${projectMatch[1]!.slice(0, 8)}`, icon: 'i-tabler-briefcase' }
    }
    const spacesMatch = path.match(/^\/spaces\/([^/]+)$/)
    if (spacesMatch) {
      return { title: `${t('menu.spaces')} ${spacesMatch[1]!.slice(0, 8)}`, icon: 'i-tabler-stack-2' }
    }
    const daqMatch = path.match(/^\/daq\/([^/]+)$/)
    if (daqMatch) {
      return { title: `${t('header.nodeDetail')} ${daqMatch[1]!.slice(0, 8)}`, icon: 'i-tabler-activity' }
    }
    const dcwMatch = path.match(/^\/dcw\/([^/]+)$/)
    if (dcwMatch) {
      return { title: `${t('header.lineDetail')} ${dcwMatch[1]!.slice(0, 8)}`, icon: 'i-tabler-settings-automation' }
    }

    // 单段动态路径(daqs/dcws 等)取末段;纯 slug 至少首字母大写,不再裸显示
    const last = path.split('/').filter(Boolean).pop() ?? '·'
    return { title: last.charAt(0).toUpperCase() + last.slice(1), icon: 'i-tabler-point' }
  }

  return { metaFor }
}
