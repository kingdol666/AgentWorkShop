import type { DatabaseSync } from 'node:sqlite'
import { DEFAULT_WORKSPACE_OVERVIEW_CHANNEL_ORDER, type WorkspaceDisplaySettings, type WorkspaceOverviewChannelOrder } from '@/shared/workspace-display-settings'

/** Additive storage, separate from Workspace rows that are listed elsewhere. */
export function ensureWorkspaceDisplaySettingsTable(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS workspace_display_settings (
      workspace_id TEXT NOT NULL PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
      overview_channel_order TEXT NOT NULL CHECK (overview_channel_order IN ('mount', 'name'))
    );
  `)
}

export function createWorkspaceDisplaySettingsRepo(db: DatabaseSync) {
  const read = db.prepare(`
    SELECT COALESCE(s.overview_channel_order, ?) AS overviewChannelOrder
    FROM workspaces w
    LEFT JOIN workspace_display_settings s ON s.workspace_id = w.id
    WHERE w.id = ? AND w.owner_user_id = ?
  `)
  // Keep authorization and the upsert in one SQL statement. No admin/channel-membership bypass.
  const write = db.prepare(`
    INSERT INTO workspace_display_settings (workspace_id, overview_channel_order)
    SELECT id, ? FROM workspaces WHERE id = ? AND owner_user_id = ?
    ON CONFLICT(workspace_id) DO UPDATE SET overview_channel_order = excluded.overview_channel_order
    RETURNING overview_channel_order AS overviewChannelOrder
  `)

  return {
    getOwned(workspaceId: string, userId: string): WorkspaceDisplaySettings | null {
      return toDisplaySettings(read.get(DEFAULT_WORKSPACE_OVERVIEW_CHANNEL_ORDER, workspaceId, userId))
    },
    updateOwned(workspaceId: string, userId: string, order: WorkspaceOverviewChannelOrder): WorkspaceDisplaySettings | null {
      return toDisplaySettings(write.get(order, workspaceId, userId))
    },
  }
}

function toDisplaySettings(row: Record<string, unknown> | undefined): WorkspaceDisplaySettings | null {
  const overviewChannelOrder = row?.overviewChannelOrder
  return overviewChannelOrder === 'mount' || overviewChannelOrder === 'name' ? { overviewChannelOrder } : null
}
