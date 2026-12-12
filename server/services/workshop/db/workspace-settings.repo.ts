/**
 * Workspace 运行时设置(R33 工作区作用域,B1)。
 *
 * 与展示设置(workspace-display-settings)同构:owner-scoped SQL、无 admin 旁路、
 * 非属主一律 404。区别是这里的值**参与服务端运行时强制**(memory/knowledge/instructions),
 * 因此除 owner 路由面之外还提供两个免用户校验的内部读取面:
 *  - byWorkspaceId:运行期按 workspace 读(装配/插件服务);
 *  - ofSession:按会话反查绑定的工作区(B2 的 channel_sessions.workspace_id)。
 * 任何查找失败都回退 legacy(与 memoryAccessMode 的 fail-open 口径一致),绝不抛出。
 */
import type { DatabaseSync } from 'node:sqlite'
import {
  DEFAULT_WORKSPACE_SETTINGS,
  workspaceKnowledgeLibraryName,
  parseWorkspaceSettings,
  parseWorkspaceSettingsJson,
  type WorkspaceKnowledgeMode,
  type WorkspaceSettings,
} from '@/shared/workspace-settings'

export function ensureWorkspaceSettingsTable(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS workspace_settings (
      workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
      settings_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `)
}

export interface WorkspaceSettingsRow {
  workspaceId: string
  settings: WorkspaceSettings
  updatedAt: string
}

/** 会话绑定 → 工作区记忆作用域(B3 各站点共用;null = 未绑定/查找失败 = legacy 口径)。 */
export interface WorkspaceMemoryScope {
  workspaceId: string
  mode: WorkspaceSettings['memory']['mode']
  /** 工作区挂载的频道集合(workspace_channels;绑定保证当前频道在其中)。 */
  channelIds: string[]
}

/** 插件知识作用域(B5;workspace.knowledge 服务返回值)。null = 未绑定/knowledge 未启用。 */
export interface WorkspaceKnowledgeScope {
  workspaceId: string
  mode: WorkspaceKnowledgeMode
  libraryName: string
}

export function createWorkspaceSettingsRepo(db: DatabaseSync) {
  // LEFT JOIN:无设置行时仍按默认值返回(null 只表示 workspace 不存在/非属主)。
  const read = db.prepare(`
    SELECT s.settings_json AS settingsJson, s.updated_at AS updatedAt
    FROM workspaces w
    LEFT JOIN workspace_settings s ON s.workspace_id = w.id
    WHERE w.id = ? AND w.owner_user_id = ?
  `)
  // 授权与 upsert 合一;无 admin/成员旁路(与 display-settings 同口径)。
  const write = db.prepare(`
    INSERT INTO workspace_settings (workspace_id, settings_json, updated_at)
    SELECT id, ?, ? FROM workspaces WHERE id = ? AND owner_user_id = ?
    ON CONFLICT(workspace_id) DO UPDATE SET settings_json = excluded.settings_json, updated_at = excluded.updated_at
    RETURNING settings_json AS settingsJson, updated_at AS updatedAt
  `)
  const byId = db.prepare(`
    SELECT s.settings_json AS settingsJson
    FROM workspaces w
    LEFT JOIN workspace_settings s ON s.workspace_id = w.id
    WHERE w.id = ?
  `)
  const ofSessionStmt = db.prepare(`
    SELECT cs.workspace_id AS workspaceId, s.settings_json AS settingsJson
    FROM channel_sessions cs
    JOIN workspaces w ON w.id = cs.workspace_id
    LEFT JOIN workspace_settings s ON s.workspace_id = w.id
    WHERE cs.id = ?
  `)
  const mountedStmt = db.prepare('SELECT channel_id AS channelId FROM workspace_channels WHERE workspace_id = ?')

  function settingsOf(json: unknown): WorkspaceSettings {
    return typeof json === 'string' ? parseWorkspaceSettingsJson(json) : parseWorkspaceSettings(null)
  }

  return {
    /** null = workspace 不存在或非属主(404);无设置行 → 默认值。 */
    getOwned(workspaceId: string, userId: string): WorkspaceSettings | null {
      const row = read.get(workspaceId, userId) as { settingsJson?: string | null, updatedAt?: string } | undefined
      if (!row) return null
      return settingsOf(row.settingsJson)
    },

    /** 返回合并持久化后的完整设置;null = workspace 不存在或非属主。 */
    updateOwned(workspaceId: string, userId: string, settings: WorkspaceSettings): WorkspaceSettings | null {
      const row = write.get(JSON.stringify(parseWorkspaceSettings(settings)), new Date().toISOString(), workspaceId, userId) as { settingsJson?: string | null, updatedAt?: string } | undefined
      if (!row) return null
      return settingsOf(row.settingsJson)
    },

    /** 运行期内部读取(无用户校验);null = workspace 行不存在(级联删除后视为未绑定)。 */
    byWorkspaceId(workspaceId: string): WorkspaceSettings | null {
      const row = byId.get(workspaceId) as { settingsJson?: string | null } | undefined
      if (!row) return null
      return settingsOf(row.settingsJson)
    },

    /** 会话 → 绑定工作区 + 设置(null = 未绑定/会话不存在/workspace 行已删)。 */
    ofSession(sessionId: string): { workspaceId: string, settings: WorkspaceSettings } | null {
      const row = ofSessionStmt.get(sessionId) as { workspaceId?: string | null, settingsJson?: string | null } | undefined
      if (!row?.workspaceId) return null
      return { workspaceId: row.workspaceId, settings: settingsOf(row.settingsJson) }
    },

    /** 工作区挂载频道集合(内部读取;B3 记忆作用域过滤用)。 */
    mountedChannelIds(workspaceId: string): string[] {
      return (mountedStmt.all(workspaceId) as Array<{ channelId: string }>).map(r => r.channelId)
    },
  }
}

export type WorkspaceSettingsRepo = ReturnType<typeof createWorkspaceSettingsRepo>

/**
 * B3 单一助手:会话绑定工作区 + memory.mode + 挂载频道集合。
 * 未绑定 / 会话不存在 / workspace 行已删 / 任何查找失败 → null(legacy 口径)。
 * 各强制站点(recall L2、a2a.searchSharedExperience、memory-fabric、memoryAccessMode)
 * 统一走本助手,不重复推导。
 */
export function workspaceMemoryScopeOf(db: DatabaseSync, sessionId: string | null | undefined): WorkspaceMemoryScope | null {
  if (!sessionId) return null
  try {
    const repo = createWorkspaceSettingsRepo(db)
    const bound = repo.ofSession(sessionId)
    if (!bound) return null
    return {
      workspaceId: bound.workspaceId,
      mode: bound.settings.memory.mode,
      channelIds: repo.mountedChannelIds(bound.workspaceId),
    }
  }
  catch {
    return null
  }
}

/**
 * B5:服务端会话绑定 → 知识作用域(workspace.knowledge 服务)。
 * 未绑定 / knowledge 未启用 / 库名为空(异常 id)/ channel 与会话不符 / 查找失败 → null(legacy)。
 * 绝不接受工具参数或请求头推导。
 */
export function workspaceKnowledgeScopeFor(
  db: DatabaseSync,
  channelId: string | null | undefined,
  sessionId: string | null | undefined,
): WorkspaceKnowledgeScope | null {
  if (!sessionId || !channelId) return null
  try {
    const sessionRow = db.prepare('SELECT channel_id AS cid, workspace_id AS wid FROM channel_sessions WHERE id = ?')
      .get(sessionId) as { cid?: string, wid?: string | null } | undefined
    if (!sessionRow?.wid || sessionRow.cid !== channelId) return null
    const settings = createWorkspaceSettingsRepo(db).byWorkspaceId(sessionRow.wid)
    if (!settings || !settings.knowledge.enabled) return null
    const libraryName = workspaceKnowledgeLibraryName(sessionRow.wid)
    if (!libraryName) return null
    return { workspaceId: sessionRow.wid, mode: settings.knowledge.mode, libraryName }
  }
  catch {
    return null
  }
}

export { DEFAULT_WORKSPACE_SETTINGS }
