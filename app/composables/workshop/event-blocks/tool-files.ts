import type { AgentToolBlock } from '#shared/agent-blocks'
import type { ToolCallRow } from './tool-calls'

export type ToolCategory = 'read' | 'edit' | 'exec' | 'search' | 'other'

const READ_TOOLS = new Set(['read', 'read_file', 'readfile', 'view_file', 'open_file', 'file_read'])
const EDIT_TOOLS = new Set(['edit', 'edit_file', 'editfile', 'write', 'write_file', 'writefile', 'create_file', 'file_write', 'fs_write', 'str_replace', 'str_replace_editor', 'replace', 'replace_file', 'apply_patch', 'patch'])
const EXEC_TOOLS = new Set(['bash', 'shell', 'sh', 'run_command', 'runcommand', 'command', 'command_execution', 'exec', 'terminal', 'powershell', 'cmd'])
const SEARCH_TOOLS = new Set(['grep', 'glob', 'search', 'find', 'file_search', 'repo_search', 'code_search'])
const PRIVATE_DIRS = new Set(['.git', '.ssh', '.aws', '.kube', '.docker', '.gnupg'])
const PRIVATE_FILES = new Set(['.npmrc', '.yarnrc', '.pypirc', '.netrc', '.git-credentials', '.htpasswd'])
const PRIVATE_WORDS = ['credential', 'secret', 'token', 'password', 'passwd']
const PRIVATE_EXTS = ['.key', '.pem', '.p12', '.pfx', '.keystore', '.kdbx']

export function toolCategoryOf(call: Pick<ToolCallRow, 'tool' | 'fileOp'>): ToolCategory {
  if (call.fileOp === 'read') return 'read'
  if (call.fileOp === 'edit' || call.fileOp === 'write') return 'edit'
  const name = call.tool.trim().toLowerCase()
  if (READ_TOOLS.has(name)) return 'read'
  if (EDIT_TOOLS.has(name)) return 'edit'
  if (EXEC_TOOLS.has(name)) return 'exec'
  if (SEARCH_TOOLS.has(name)) return 'search'
  return 'other'
}

function sensitiveSegment(segment: string): boolean {
  const lower = segment.toLowerCase()
  if (PRIVATE_DIRS.has(lower) || PRIVATE_FILES.has(lower)) return true
  if (lower === '.env' || lower.startsWith('.env.')) return true
  if (lower.startsWith('id_') && (lower.includes('rsa') || lower.includes('dsa') || lower.includes('ecdsa') || lower.includes('ed25519'))) return true
  if (PRIVATE_WORDS.some(word => lower === word || lower.startsWith(`${word}.`) || lower.startsWith(`${word}_`)
    || lower.startsWith(`${word}-`) || lower === `${word}s` || lower.startsWith(`${word}s.`) || lower.startsWith(`${word}s_`)
    || lower.startsWith(`${word}s-`) || lower.startsWith(`${word}s`))) {
    // Conservative: skip obvious credential/secret basenames, keep ordinary prose files.
    if (!lower.includes('test') && !lower.includes('fixture')) return true
  }
  return PRIVATE_EXTS.some(ext => lower.endsWith(ext))
}

function forbiddenPathChar(ch: string): boolean {
  const code = ch.charCodeAt(0)
  return code < 32 || code === 127 || '<>:"|?*'.includes(ch)
}

function safePreviewPath(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  let path = value.trim()
  if (!path || path.includes('\0') || path.includes('…')) return undefined
  const quote = path.charCodeAt(0)
  if ((quote === 34 || quote === 39) && path.charCodeAt(path.length - 1) === quote) path = path.slice(1, -1)
  path = path.split('\\').join('/')
  while (path.startsWith('./')) path = path.slice(2)
  if (!path || path.length > 1024 || path.startsWith('/')) return undefined
  if (path.length >= 2 && path[1] === ':') {
    const first = path.charCodeAt(0)
    if ((first >= 65 && first <= 90) || (first >= 97 && first <= 122)) return undefined
  }
  const segments = path.split('/')
  if (segments.length > 32) return undefined
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..' || sensitiveSegment(segment)) return undefined
    for (const ch of segment) {
      if (forbiddenPathChar(ch)) return undefined
    }
  }
  return segments.join('/')
}

function pathFromObject(raw: string): string | undefined {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    for (const key of ['path', 'file_path', 'filePath', 'file', 'filename', 'target_file', 'targetPath']) {
      const candidate = safePreviewPath(parsed[key])
      if (candidate) return candidate
    }
  }
  catch { /* not JSON */ }
  return undefined
}

/** Legacy blocks may carry a file path only in argsPreview (or mock fixtures). */
export function filePathFromToolArgs(args: string | null): string | undefined {
  if (!args) return undefined
  const raw = args.trim()
  if (!raw) return undefined
  if (raw.startsWith('{')) {
    const fromJson = pathFromObject(raw)
    if (fromJson) return fromJson
  }
  for (const marker of ['\n', '\r', '{', '}', ',']) {
    if (raw.includes(marker)) return undefined
  }
  let cleaned = raw
  while (cleaned.endsWith(')')) cleaned = cleaned.slice(0, -1).trim()
  if (!cleaned) return undefined
  let hasPathChar = false
  for (const ch of cleaned) {
    const code = ch.charCodeAt(0)
    if ((code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
      || ch === '.' || ch === '_' || ch === '-' || ch === '/' || ch === ' ' || code >= 0x4e00) {
      if (ch !== ' ' || hasPathChar) hasPathChar = true
    }
    else return undefined
  }
  if (!hasPathChar || cleaned.includes(' ')) return undefined
  return safePreviewPath(cleaned)
}

export interface ToolView {
  category: ToolCategory
  filePath?: string
  fileName?: string
  fileOp?: AgentToolBlock['fileOp']
  add: number
  del: number
  hasDiff: boolean
}

export function toolViewOf(call: ToolCallRow): ToolView {
  const category = toolCategoryOf(call)
  const candidate = call.filePath ?? ((category === 'read' || category === 'edit') ? filePathFromToolArgs(call.args) : undefined)
  const filePath = candidate ? safePreviewPath(candidate) : undefined
  const diff = call.diff ?? ''
  const computed = diffStats(diff)
  return {
    category,
    filePath,
    fileName: filePath?.split('/').at(-1),
    fileOp: call.fileOp ?? (category === 'read' ? 'read' : category === 'edit' ? 'edit' : undefined),
    add: call.additions ?? computed.additions,
    del: call.deletions ?? computed.deletions,
    hasDiff: !!diff.trim(),
  }
}

function diffLinesOf(diff: string): string[] {
  return diff.split('\n').map(line => line.endsWith('\r') ? line.slice(0, -1) : line)
}

export function diffStats(diff: string): { additions: number, deletions: number } {
  let additions = 0
  let deletions = 0
  if (!diff) return { additions, deletions }
  for (const line of diffLinesOf(diff)) {
    if (line.startsWith('+++') || line.startsWith('---')) continue
    if (line.startsWith('+')) additions++
    else if (line.startsWith('-')) deletions++
  }
  return { additions, deletions }
}

export interface ToolSummary {
  readCount: number
  commandCount: number
  editedFileCount: number
  searchCount: number
  errorCount: number
  runningCount: number
  unknownCount: number
  otherCount: number
  total: number
}

export function summarizeToolCalls(calls: ToolCallRow[]): ToolSummary {
  let readCount = 0
  let commandCount = 0
  let searchCount = 0
  let errorCount = 0
  let runningCount = 0
  let unknownCount = 0
  let otherCount = 0
  const editedFiles = new Set<string>()
  for (const call of calls) {
    if (call.state !== 'ok') {
      if (call.state === 'running') runningCount++
      else if (call.state === 'error') errorCount++
      else unknownCount++
      continue
    }
    const category = toolCategoryOf(call)
    if (category === 'read') readCount++
    else if (category === 'exec') commandCount++
    else if (category === 'search') searchCount++
    else if (category === 'edit') {
      const path = toolViewOf(call).filePath
      editedFiles.add(path ?? `call:${call.seq}`)
    }
    else otherCount++
  }
  return {
    readCount,
    commandCount,
    editedFileCount: editedFiles.size,
    searchCount,
    errorCount,
    runningCount,
    unknownCount,
    otherCount,
    total: calls.length,
  }
}

export interface DiffLine {
  kind: 'add' | 'del' | 'ctx' | 'hunk' | 'meta'
  text: string
  oldNo?: number
  newNo?: number
}

function parseHunkStart(line: string): { oldNo: number, newNo: number } | null {
  const oldAt = line.indexOf('-')
  const newAt = line.indexOf('+')
  if (oldAt < 0 || newAt < 0) return null
  const readNumber = (from: number): number | null => {
    let digits = ''
    for (let i = from; i < line.length; i++) {
      const ch = line[i]!
      if (ch >= '0' && ch <= '9') digits += ch
      else break
    }
    return digits ? Number(digits) : null
  }
  const oldNo = readNumber(oldAt + 1)
  const newNo = readNumber(newAt + 1)
  return oldNo !== null && newNo !== null ? { oldNo, newNo } : null
}

/** Parse unified diff (or the server's edit-snippet diff) for the preview dialog. */
export function parseDiffLines(diff: string): DiffLine[] {
  const out: DiffLine[] = []
  let oldNo = 1
  let newNo = 1
  for (const raw of diffLinesOf(diff)) {
    if (raw.startsWith('---') || raw.startsWith('+++')) {
      out.push({ kind: 'meta', text: raw })
      continue
    }
    if (raw.startsWith('@@')) {
      const start = parseHunkStart(raw)
      if (start) {
        oldNo = start.oldNo
        newNo = start.newNo
      }
      out.push({ kind: 'hunk', text: raw })
      continue
    }
    if (raw.startsWith('+')) {
      out.push({ kind: 'add', text: raw.slice(1), newNo: newNo++ })
    }
    else if (raw.startsWith('-')) {
      out.push({ kind: 'del', text: raw.slice(1), oldNo: oldNo++ })
    }
    else if (raw.startsWith('\\')) {
      out.push({ kind: 'meta', text: raw })
    }
    else {
      const text = raw.startsWith(' ') ? raw.slice(1) : raw
      out.push({ kind: 'ctx', text, oldNo: oldNo++, newNo: newNo++ })
    }
  }
  return out
}
