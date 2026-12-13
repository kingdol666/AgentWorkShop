/**
 * 会话侧栏「workspace(工作目录)」分组纯函数(2026-12-13)。
 *
 * 侧栏先按选中频道过滤,再把这些会话按其 workspace 归组:
 *  - workProjectId → 每个登记项目一组(相同工作目录的会话放在一起);
 *  - projectId(平台项目/任务实例) → 每个项目实例一组;
 *  - 其余(managed/legacy/未知) → 全部归入单个「频道工作目录」组。
 *    旧行为按 `managed:${channelId}` / `legacy:${channelId}` 拆组是本次返修根因:
 *    受管目录的会话被按频道分割,而非按目录聚合。
 * 组序:置顶 → work-project → 频道目录 → project → other;同 kind 内按标签排序。
 * 折叠/置顶状态按 `${workspaceId}:${channelId}` 持久化在 localStorage。
 */
import type { ChannelSessionSummaryDto } from '@/app/composables/workshop/useWorkshopApi'

/** 会话行(分组输入;channelLabel 已含同名频道去重后缀) */
export interface SessionListRow {
  s: ChannelSessionSummaryDto
  channelId: string
  channelLabel: string
  meta: string
}

export interface WorkspaceSessionGroup {
  id: string
  kind: 'work-project' | 'channel-directory' | 'project'
  label: string
  /** 新建会话要绑定的登记项目 id;频道目录组为 null(随频道默认目录) */
  workProjectId: string | null
  projectId?: string
  /** 复制路径用:登记项目 rootPath 或频道工作目录路径;拿不到为 undefined */
  copyPath?: string
  /** 组内会话行,保持传入顺序(调用方已按最近活跃排序) */
  rows: SessionListRow[]
}

export interface WorkspaceGroupLabels {
  workProjectFallback: (id: string) => string
  projectGroup: (id: string) => string
  channelDirectory: (name: string) => string
}

const KIND_ORDER: Record<WorkspaceSessionGroup['kind'], number> = {
  'work-project': 0,
  'channel-directory': 1,
  'project': 2,
}

export function groupSessionsByWorkspace(
  rows: SessionListRow[],
  labels: WorkspaceGroupLabels,
  paths: { workProjectPathById?: Map<string, string>, workProjectNameById?: Map<string, string>, channelDirectoryPath?: string } = {},
  pinnedIds: readonly string[] = [],
): WorkspaceSessionGroup[] {
  const groups = new Map<string, WorkspaceSessionGroup>()
  const ensure = (id: string, kind: WorkspaceSessionGroup['kind'], label: string, extra: Partial<WorkspaceSessionGroup> = {}): WorkspaceSessionGroup => {
    let group = groups.get(id)
    if (!group) {
      group = { id, kind, label, workProjectId: null, rows: [], ...extra }
      groups.set(id, group)
    }
    return group
  }
  for (const row of rows) {
    const { s } = row
    if (s.workProjectId) {
      // 登记表名单优先(重命名即时生效),回退会话行缓存名,再回退 i18n 标签
      const label = paths.workProjectNameById?.get(s.workProjectId)
        ?? s.workProjectName
        ?? labels.workProjectFallback(s.workProjectId)
      const group = ensure(`work-project:${s.workProjectId}`, 'work-project', label,
        { workProjectId: s.workProjectId, copyPath: paths.workProjectPathById?.get(s.workProjectId) })
      group.rows.push(row)
    }
    else if (s.projectId) {
      const group = ensure(`project:${s.projectId}`, 'project', labels.projectGroup(s.projectId), { projectId: s.projectId })
      group.rows.push(row)
    }
    else {
      // managed/legacy/未登记目录的会话统一聚合:同一频道的工作目录只有一个,
      // 不按目录模式拆分(旧根因:managed:${channelId}/legacy:${channelId} 按频道割裂)
      const group = ensure('channel-directory', 'channel-directory', labels.channelDirectory(row.channelLabel),
        { copyPath: paths.channelDirectoryPath })
      group.rows.push(row)
    }
  }
  const pinned = new Set(pinnedIds)
  const pinRank = (id: string): number => pinned.has(id) ? 0 : 1
  return [...groups.values()].sort((a, b) =>
    pinRank(a.id) - pinRank(b.id)
    || KIND_ORDER[a.kind] - KIND_ORDER[b.kind]
    || a.label.localeCompare(b.label))
}

/** 每组折叠/置顶状态的持久化(SSR 无 window 时安全降级为不读写) */
export interface WorkspaceGroupUiState { collapsed: string[], pinned: string[] }

const groupStateStorageKey = (scope: string): string => `aw:ws-session-groups:${scope}`

export function loadWorkspaceGroupUiState(scope: string): WorkspaceGroupUiState {
  if (typeof window === 'undefined') return { collapsed: [], pinned: [] }
  try {
    const raw = window.localStorage.getItem(groupStateStorageKey(scope))
    if (!raw) return { collapsed: [], pinned: [] }
    const parsed = JSON.parse(raw) as Partial<WorkspaceGroupUiState>
    return {
      collapsed: Array.isArray(parsed.collapsed) ? parsed.collapsed.filter(x => typeof x === 'string') : [],
      pinned: Array.isArray(parsed.pinned) ? parsed.pinned.filter(x => typeof x === 'string') : [],
    }
  }
  catch {
    return { collapsed: [], pinned: [] }
  }
}

export function saveWorkspaceGroupUiState(scope: string, state: WorkspaceGroupUiState): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(groupStateStorageKey(scope), JSON.stringify(state))
  }
  catch {
    // 配额/隐私模式失败不致命:折叠态退化为会话内记忆
  }
}
