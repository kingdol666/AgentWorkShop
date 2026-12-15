export type WorkspaceEntryKind = 'file' | 'directory'

export type WorkspaceDocumentKind = 'pdf' | 'docx' | 'pptx' | 'xlsx' | 'image'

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
  /** 文档二进制接口：base64 传输；纯文本快照保持旧字段不变 */
  encoding?: 'utf8' | 'base64'
  kind?: WorkspaceDocumentKind
  mime?: string
  size?: number
}
