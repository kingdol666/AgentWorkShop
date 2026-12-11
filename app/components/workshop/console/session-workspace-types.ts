export type WorkspaceEntryKind = 'file' | 'directory'

export interface WorkspaceEntry {
  name: string
  path: string
  kind: WorkspaceEntryKind
}

export interface WorkspaceListing {
  path: string
  entries: WorkspaceEntry[]
  truncated: boolean
  canEdit: boolean
}

export interface WorkspaceFileSnapshot {
  path: string
  content: string
  revision: string
  canEdit: boolean
}
