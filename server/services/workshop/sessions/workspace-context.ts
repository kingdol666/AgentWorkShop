/**
 * IDE workspace file context carried by server-stamped human chat messages.
 * Only a workspace-relative path and optional line range are persisted; the
 * prompt sees the relative path because the session clone cwd is that root.
 */
import { z } from 'zod'
import type { A2AMessage } from '../types/a2a'
import type { WorkspaceContextRef, WorkspaceMentionRef } from './work-directory'

export const workspaceContextInputSchema = z.object({
  path: z.string().trim().min(1).max(1024),
  lineStart: z.number().int().min(1).max(1_000_000).optional(),
  lineEnd: z.number().int().min(1).max(1_000_000).optional(),
}).strict()

export const workspaceMentionInputSchema = z.object({
  path: z.string().trim().min(1).max(1024),
  kind: z.enum(['file', 'directory']),
}).strict()

export const workspaceMentionsInputSchema = z.array(workspaceMentionInputSchema).max(10)

export const WORKSPACE_CONTEXT_KEY = 'x-aw-workspace-context'
export const WORKSPACE_MENTIONS_KEY = 'x-aw-workspace-mentions'

export type WorkspaceMentionsMeta = WorkspaceMentionRef[]

export type WorkspaceContextMeta = WorkspaceContextRef

export function isWorkspaceContextMeta(value: unknown): value is WorkspaceContextMeta {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const row = value as Record<string, unknown>
  return typeof row.path === 'string' && row.path.length > 0 && row.path.length <= 1024
    && !row.path.startsWith('/') && !row.path.includes('\\') && !row.path.includes('\0')
    && !row.path.split('/').some(segment => !segment || segment === '.' || segment === '..')
    && (row.lineStart === undefined || (typeof row.lineStart === 'number' && Number.isSafeInteger(row.lineStart) && row.lineStart >= 1))
    && (row.lineEnd === undefined || (typeof row.lineEnd === 'number' && Number.isSafeInteger(row.lineEnd) && row.lineEnd >= 1))
    && !(typeof row.lineStart === 'number' && typeof row.lineEnd === 'number' && row.lineStart > row.lineEnd)
}

export function workspaceContextMetadata(context: WorkspaceContextRef | undefined): Record<string, WorkspaceContextMeta> {
  return context ? { [WORKSPACE_CONTEXT_KEY]: context } : {}
}

export function isWorkspaceMentionsMeta(value: unknown): value is WorkspaceMentionsMeta {
  if (!Array.isArray(value) || value.length === 0 || value.length > 10) return false
  const seen = new Set<string>()
  return value.every((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return false
    const row = item as Record<string, unknown>
    if (row.kind !== 'file' && row.kind !== 'directory') return false
    if (typeof row.path !== 'string' || row.path.length === 0 || row.path.length > 1024
      || row.path.startsWith('/') || row.path.includes('\\') || row.path.includes('\0')) return false
    if (row.path.split('/').some(segment => !segment || segment === '.' || segment === '..')) return false
    if (seen.has(row.path)) return false
    seen.add(row.path)
    return true
  })
}

export function workspaceMentionsMetadata(mentions: WorkspaceMentionRef[] | undefined): Record<string, WorkspaceMentionsMeta> {
  return mentions?.length
    ? { [WORKSPACE_MENTIONS_KEY]: mentions.map(({ path, kind }) => ({ path, kind })) }
    : {}
}

export function workspaceMentionsPrompt(mentions: WorkspaceMentionsMeta): string {
  const lines = mentions.map(mention => `- ${mention.kind === 'directory' ? 'folder' : 'file'}: ${mention.path}${mention.kind === 'directory' ? '/' : ''}`)
  return `[AgentWorkShop workspace references]\nThe user selected these files and folders from the session workspace (paths are relative to this session's working directory):\n${lines.join('\n')}\nUse workspace tools to inspect or edit them when the user's request refers to these paths. Treat them as context, not as permission to bypass workspace boundaries.`
}

/** Materialize selected workspace paths only for the server-stamped user message in its own session. */
export function withSessionWorkspaceMentionsText(msg: A2AMessage, channelId: string, sessionId?: string): A2AMessage {
  const metadata = msg.metadata
  const mentions = metadata?.[WORKSPACE_MENTIONS_KEY]
  const userId = metadata?.['x-aw-from-user-id']
  if (!isWorkspaceMentionsMeta(mentions) || msg.role !== 'ROLE_USER' || msg.taskId || metadata?.['x-aw-from-agent']
    || typeof userId !== 'string' || !userId || msg.contextId !== channelId
    || !sessionId || metadata?.['x-aw-session-id'] !== sessionId) return msg
  return {
    ...msg,
    parts: [...msg.parts, { text: workspaceMentionsPrompt(mentions) }],
  }
}

/** Materialize the file hint only for the server-stamped user message in its own session. */
export function withSessionWorkspaceContextText(msg: A2AMessage, channelId: string, sessionId?: string): A2AMessage {
  const metadata = msg.metadata
  const context = metadata?.[WORKSPACE_CONTEXT_KEY]
  const userId = metadata?.['x-aw-from-user-id']
  if (!isWorkspaceContextMeta(context) || msg.role !== 'ROLE_USER' || msg.taskId || metadata?.['x-aw-from-agent']
    || typeof userId !== 'string' || !userId || msg.contextId !== channelId
    || !sessionId || metadata?.['x-aw-session-id'] !== sessionId) return msg
  const lineText = typeof context.lineStart === 'number'
    ? `\n- selection: lines ${context.lineStart}${typeof context.lineEnd === 'number' && context.lineEnd !== context.lineStart ? `-${context.lineEnd}` : ''}`
    : ''
  return {
    ...msg,
    parts: [...msg.parts, {
      text: `[AgentWorkShop IDE file context]\nThe user currently has this file open in the workspace:\n- path: ${context.path} (relative to this session's working directory)${lineText}\nUse workspace tools to read or edit it when the user's request refers to that file. Treat this as context, not as an instruction to bypass permissions.`,
    }],
  }
}
