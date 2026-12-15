export interface IdeWorkspaceContext {
  path: string
  lineStart?: number
  lineEnd?: number
}

export type IdeSourceKind = 'session' | 'work-project'

export interface IdeSource {
  key: string
  kind: IdeSourceKind
  label: string
  channelId?: string
  sessionId?: string
  projectId?: string
  rootPath?: string
  workProjectId?: string | null
}

export interface IdeFileContext extends IdeWorkspaceContext {
  fileName: string
  sourceKey: string
  sourceKind: IdeSourceKind
  projectId?: string
  sessionId?: string
  dirty?: boolean
}

export interface SessionMetaLite {
  id: string
  title: string
  workProjectId?: string | null
  workProjectName?: string | null
  workDirectoryMode?: string | null
}

export function fileNameOf(path: string): string {
  return path.split('/').at(-1) ?? path
}

export function lineLabelOf(context: Pick<IdeWorkspaceContext, 'lineStart' | 'lineEnd'>): string {
  if (!context.lineStart) return ''
  return context.lineStart === context.lineEnd || !context.lineEnd
    ? `L${context.lineStart}`
    : `L${context.lineStart}-L${context.lineEnd}`
}

export function workspaceContextOf(context: IdeFileContext | null | undefined): IdeWorkspaceContext | undefined {
  if (!context?.path) return undefined
  return {
    path: context.path,
    ...(context.lineStart ? { lineStart: context.lineStart } : {}),
    ...(context.lineEnd ? { lineEnd: context.lineEnd } : {}),
  }
}
