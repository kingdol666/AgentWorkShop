/**
 * 资产类管理面守卫(2026-10-30 安全审计 P2-6)。
 *
 * 设备孪生(control/patch/delete)与 3D 模型上传此前只要求"已登录",
 * 任何 `user` 角色都能操控/删除平台设备、往 public/ 上传文件。
 * 这些是场景/资产的管理动作,收口到 editor 及以上(admin 越权放行)。
 */
import { AppError } from './errors'

export interface AssetActor { id: string, role: string }

export function assertAssetManager(user: AssetActor, what: string): void {
  if (user.role === 'admin' || user.role === 'editor') return
  throw new AppError(403, 'FORBIDDEN', `${what}需要编辑者(editor)或管理员(admin)权限`)
}

interface TwinWorkspaceManager {
  deps: {
    repos: {
      users: {
        getWorkspace(id: string): { id: string, ownerUserId: string } | null
        listWorkspaces(userId: string): Array<{ id: string }>
      }
    }
  }
}

function twinWorkspaceManager(): TwinWorkspaceManager {
  const manager = (globalThis as { __workshopManager?: TwinWorkspaceManager }).__workshopManager
  if (!manager) throw new AppError(503, 'WORKSHOP_NOT_READY', 'workshop 未就绪')
  return manager
}

/**
 * 设备孪生 workspace 归属守卫:workspaceId='' 为全局共享场景(保持共享语义),
 * 非空 workspace 只能由其所有者或 admin 读写(避免跨工作区列出/改删他人设备)。
 */
export function assertTwinWorkspaceAccess(user: AssetActor, workspaceId: string | undefined): void {
  if (!workspaceId) return
  const ws = twinWorkspaceManager().deps.repos.users.getWorkspace(workspaceId)
  if (!ws) throw new AppError(404, 'WORKSPACE_NOT_FOUND', `workspace 不存在: ${workspaceId}`)
  if (user.role === 'admin' || ws.ownerUserId === user.id) return
  throw new AppError(403, 'SCOPE_VIOLATION', 'workspace 不属于当前用户')
}

/** 可见孪生 workspace 集合:null 表示不额外过滤(admin);否则包含全局 '' 与本人 workspace。 */
export function visibleTwinWorkspaceIds(user: AssetActor, requestedWorkspaceId: string | undefined): Set<string> | null {
  if (user.role === 'admin') return null
  if (requestedWorkspaceId) {
    assertTwinWorkspaceAccess(user, requestedWorkspaceId)
    return new Set([requestedWorkspaceId, ''])
  }
  const owned = twinWorkspaceManager().deps.repos.users.listWorkspaces(user.id).map(w => w.id)
  return new Set(['', ...owned])
}
