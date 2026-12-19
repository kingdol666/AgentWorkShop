export type WorkspaceMentionKind = 'file' | 'directory'

export interface WorkspaceMentionRef {
  path: string
  kind: WorkspaceMentionKind
}

export interface WorkspaceMentionEntry extends WorkspaceMentionRef {
  name: string
}

export type WorkspaceMentionSource
  = | { kind: 'session', channelId: string, sessionId: string }
    | { kind: 'work-project', projectId: string }

export const MAX_WORKSPACE_MENTIONS = 10

export function workspaceMentionName(path: string): string {
  return path.split('/').at(-1) ?? path
}

export function workspaceMentionParent(path: string): string {
  const parts = path.split('/')
  return parts.length > 1 ? parts.slice(0, -1).join('/') : ''
}

export function workspaceMentionEntriesPath(source: WorkspaceMentionSource): string {
  if (source.kind === 'session') {
    return `/api/workshop/channels/${encodeURIComponent(source.channelId)}/sessions/${encodeURIComponent(source.sessionId)}/workspace/entries?recursive=1`
  }
  return `/api/workshop/work-projects/${encodeURIComponent(source.projectId)}/workspace/entries?recursive=1`
}

export function filterWorkspaceMentionEntries(entries: WorkspaceMentionEntry[], query: string, limit = 120): WorkspaceMentionEntry[] {
  const needle = query.trim().toLowerCase()
  const matched = needle
    ? entries.filter(entry => entry.name.toLowerCase().includes(needle) || entry.path.toLowerCase().includes(needle))
    : entries
  if (!needle) return matched.slice(0, limit)
  return [...matched]
    .sort((a, b) => {
      const rank = (entry: WorkspaceMentionEntry) => {
        const name = entry.name.toLowerCase()
        return name.startsWith(needle) ? 0 : name.includes(needle) ? 1 : 2
      }
      return rank(a) - rank(b) || a.path.localeCompare(b.path)
    })
    .slice(0, limit)
}

export function mergeWorkspaceMention(
  current: WorkspaceMentionRef[],
  next: WorkspaceMentionRef,
  max = MAX_WORKSPACE_MENTIONS,
): { list: WorkspaceMentionRef[], added: boolean, limitReached: boolean } {
  if (current.some(item => item.path === next.path && item.kind === next.kind)) {
    return { list: current, added: false, limitReached: false }
  }
  if (current.length >= max) {
    return { list: current, added: false, limitReached: true }
  }
  return { list: [...current, { path: next.path, kind: next.kind }], added: true, limitReached: false }
}

export function withoutWorkspaceMention(current: WorkspaceMentionRef[], path: string): WorkspaceMentionRef[] {
  return current.filter(item => item.path !== path)
}

export function findWorkspaceMentionToken(text: string, caret: number): { start: number, query: string } | undefined {
  const before = text.slice(0, caret)
  const match = before.match(/(?:^|[\s(])@([^\s@]*)$/)
  if (!match) return undefined
  const query = match[1] ?? ''
  return { start: caret - query.length - 1, query }
}

export function removeWorkspaceMentionToken(text: string, start: number, caret: number): { text: string, caret: number } {
  const safeStart = Math.max(0, Math.min(start, text.length))
  const safeCaret = Math.max(safeStart, Math.min(caret, text.length))
  return { text: `${text.slice(0, safeStart)}${text.slice(safeCaret)}`, caret: safeStart }
}

export function parseWorkspaceMentionsMeta(value: unknown): WorkspaceMentionRef[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_WORKSPACE_MENTIONS) return []
  const out: WorkspaceMentionRef[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const row = item as Record<string, unknown>
    if (row.kind !== 'file' && row.kind !== 'directory') continue
    if (typeof row.path !== 'string' || !row.path || row.path.length > 1024 || row.path.startsWith('/') || row.path.includes('\\') || row.path.includes('..')) continue
    if (seen.has(row.path)) continue
    seen.add(row.path)
    out.push({ path: row.path, kind: row.kind })
  }
  return out
}
