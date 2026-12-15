import {
  AGENT_TOOL_DIFF_MAX,
  isAgentToolFilePath,
  type AgentToolBlock,
  type AgentToolFileOp,
} from '@/shared/agent-blocks'

type FileFields = Pick<AgentToolBlock, 'filePath' | 'fileOp' | 'diff' | 'diffTruncated' | 'additions' | 'deletions'>

const READ_TOOLS = new Set(['read', 'read_file', 'readfile', 'view_file', 'open_file', 'file_read'])
const EDIT_TOOLS = new Set(['edit', 'edit_file', 'editfile', 'str_replace', 'str_replace_editor', 'replace', 'replace_file', 'apply_patch', 'patch'])
const WRITE_TOOLS = new Set(['write', 'write_file', 'writefile', 'create_file', 'file_write', 'fs_write'])

function objectOf(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

export function toolFileOpOf(tool: unknown): AgentToolFileOp | undefined {
  if (typeof tool !== 'string') return undefined
  const name = tool.trim().toLowerCase()
  if (READ_TOOLS.has(name)) return 'read'
  if (EDIT_TOOLS.has(name)) return 'edit'
  if (WRITE_TOOLS.has(name)) return 'write'
  return undefined
}

const PRIVATE_NAMES = new Set(['.git', '.ssh', '.aws', '.kube', '.docker', '.gnupg'])
const PRIVATE_EXACT = /^\.(?:npmrc|yarnrc|pypirc|netrc|git-credentials|htpasswd)$/
const PRIVATE_EXT = /\.(?:key|pem|p12|pfx|keystore|kdbx)$/i
const PRIVATE_LABEL = /^(?:credentials?|secrets?|tokens?|passwd|passwords?)(?:[._-]|$)/i
const PRIVATE_KEY = /^id_(?:rsa|dsa|ecdsa|ed25519)/i

function sensitiveSegment(segment: string): boolean {
  const lower = segment.toLowerCase()
  return PRIVATE_NAMES.has(lower)
    || /^\.env(?:\.|$)/.test(lower)
    || PRIVATE_EXACT.test(lower)
    || PRIVATE_EXT.test(lower)
    || PRIVATE_LABEL.test(lower)
    || PRIVATE_KEY.test(lower)
}

/** Only keep a workspace-relative, non-sensitive POSIX path in tool events. */
export function safeToolFilePath(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  let path = value.trim().replace(/\\/g, '/')
  if (!path || path.includes('\0') || path.startsWith('/') || /^[A-Za-z]:/.test(path)) return undefined
  while (path.startsWith('./')) path = path.slice(2)
  if (!path || path.length > 1024) return undefined
  const segments = path.split('/')
  if (segments.length > 32 || !segments.every(segment => segment.length > 0 && segment !== '.' && segment !== '..' && !sensitiveSegment(segment))) {
    return undefined
  }
  // Reuse the shared block validator so emitted blocks always pass isAgentToolBlock().
  const normalized = segments.join('/')
  return isAgentToolFilePath(normalized) ? normalized : undefined
}

function pathFromArgs(args: unknown): string | undefined {
  const row = objectOf(args)
  if (!row) return undefined
  for (const key of ['path', 'file_path', 'filePath', 'file', 'filename', 'target_file', 'targetPath']) {
    const candidate = row[key]
    if (typeof candidate === 'string') {
      const safe = safeToolFilePath(candidate)
      if (safe) return safe
    }
  }
  return undefined
}

interface EditPair { oldText: string, newText: string }

function editPairs(args: unknown): EditPair[] {
  const row = objectOf(args)
  if (!row) return []
  const out: EditPair[] = []
  const push = (oldText: unknown, newText: unknown) => {
    if (typeof oldText === 'string' && typeof newText === 'string') out.push({ oldText, newText })
  }
  if (Array.isArray(row.edits)) {
    for (const edit of row.edits) {
      const item = objectOf(edit)
      if (!item) continue
      push(item.oldText ?? item.old_string ?? item.oldStr ?? item.old, item.newText ?? item.new_string ?? item.newStr ?? item.new)
    }
  }
  push(row.oldText ?? row.old_string ?? row.oldStr ?? row.old, row.newText ?? row.new_string ?? row.newStr ?? row.new)
  return out.slice(0, 8)
}

function clipDiff(diff: string): Pick<FileFields, 'diff' | 'diffTruncated' | 'additions' | 'deletions'> {
  const lines = diff.split(/\r?\n/)
  let additions = 0
  let deletions = 0
  for (const line of lines) {
    if (line.startsWith('+++') || line.startsWith('---')) continue
    if (line.startsWith('+')) additions++
    else if (line.startsWith('-')) deletions++
  }
  if (diff.length <= AGENT_TOOL_DIFF_MAX) return { diff, additions, deletions }
  return { diff: diff.slice(0, AGENT_TOOL_DIFF_MAX), diffTruncated: true, additions, deletions }
}

function editSnippetDiff(path: string, pairs: EditPair[]): string | undefined {
  if (!pairs.length) return undefined
  const body: string[] = [`--- a/${path}`, `+++ b/${path}`]
  let hasChange = false
  for (const pair of pairs) {
    const oldLines = pair.oldText.split(/\r?\n/)
    const newLines = pair.newText.split(/\r?\n/)
    let start = 0
    while (start < oldLines.length && start < newLines.length && oldLines[start] === newLines[start]) start++
    let endOld = oldLines.length
    let endNew = newLines.length
    while (endOld > start && endNew > start && oldLines[endOld - 1] === newLines[endNew - 1]) {
      endOld--
      endNew--
    }
    const removed = oldLines.slice(start, endOld)
    const added = newLines.slice(start, endNew)
    if (!removed.length && !added.length) continue
    hasChange = true
    body.push(`@@ -${start + 1},${removed.length} +${start + 1},${added.length} @@`)
    for (const line of removed) body.push(`-${line}`)
    for (const line of added) body.push(`+${line}`)
  }
  return hasChange ? body.join('\n') : undefined
}

function resultDiff(result: unknown): string | undefined {
  const row = objectOf(result)
  const details = objectOf(row?.details)
  for (const value of [details?.diff, details?.patch]) {
    if (typeof value === 'string' && value.trim()) return value
  }
  return undefined
}

export function toolFileFields(
  tool: unknown,
  args: unknown,
  result: unknown,
  isError: boolean,
): FileFields {
  const fileOp = toolFileOpOf(tool)
  if (!fileOp) return {}
  const filePath = pathFromArgs(args)
  const fields: FileFields = { fileOp, ...(filePath ? { filePath } : {}) }
  if (isError || (fileOp !== 'edit' && fileOp !== 'write')) return fields
  const rawDiff = resultDiff(result) ?? (fileOp === 'edit' && filePath
    ? editSnippetDiff(filePath, editPairs(args))
    : undefined)
  if (!rawDiff) return fields
  return { ...fields, ...clipDiff(rawDiff) }
}

export function toolFileStartFields(tool: unknown, args: unknown): FileFields {
  const fields = toolFileFields(tool, args, undefined, true)
  if (fields.fileOp === 'edit' && fields.filePath) {
    const diff = editSnippetDiff(fields.filePath, editPairs(args))
    if (diff) return { ...fields, ...clipDiff(diff) }
  }
  return fields
}

export function toolFileEndFields(tool: unknown, args: unknown, result: unknown, isError: boolean): FileFields {
  return toolFileFields(tool, args, result, isError)
}
