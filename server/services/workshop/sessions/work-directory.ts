import { createHash, randomUUID } from 'node:crypto'
import { closeSync, constants, fchmodSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, opendirSync, readSync, realpathSync, renameSync, unlinkSync, writeFileSync, type Stats } from 'node:fs'
import { dirname, extname, isAbsolute, join, resolve } from 'node:path'
import { AppError } from '../../../utils/errors'
import type { ChannelSessionRow } from '../db/channel-session.repo'

export const MAX_WORKSPACE_FILE_BYTES = 256 * 1024
const MAX_ENTRIES = 200
const MAX_SCANNED_ENTRIES = 1000
const EDITABLE_EXTENSIONS = new Set([
  '.txt', '.md', '.markdown', '.csv', '.tsv', '.json', '.jsonc', '.yaml', '.yml', '.toml',
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py', '.rb', '.go', '.rs', '.java', '.kt', '.kts',
  '.c', '.h', '.cc', '.cpp', '.hpp', '.cs', '.php', '.lua', '.r', '.sql', '.sh', '.bash', '.ps1',
  '.bat', '.cmd', '.vue', '.svelte', '.astro', '.html', '.htm', '.css', '.scss', '.less', '.styl',
  '.xml', '.ini', '.conf', '.cfg', '.properties', '.gradle', '.gitignore', '.dockerignore', '.editorconfig',
])
const EDITABLE_BASENAMES = new Set(['dockerfile', 'makefile', 'license', 'readme', 'procfile', 'gemfile', 'rakefile', 'cmakelists.txt', '.gitignore', '.dockerignore', '.editorconfig'])
const PREVIEW_EXTENSIONS = new Set([...EDITABLE_EXTENSIONS, '.log', '.xml', '.svg', '.mmd', '.tex', '.latex'])

function editableName(name: string): boolean {
  const lower = name.toLowerCase()
  return EDITABLE_EXTENSIONS.has(extname(lower)) || EDITABLE_BASENAMES.has(lower)
}
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const noFollow = constants.O_NOFOLLOW ?? 0
const nonBlocking = constants.O_NONBLOCK ?? 0

function unavailable() {
  return new AppError(503, 'SESSION_WORKSPACE_UNAVAILABLE', 'Managed session directory is unavailable')
}

function unsupported() {
  return new AppError(415, 'SESSION_WORKSPACE_UNSUPPORTED', 'This workspace entry or content type is unsupported')
}

function stale() {
  return new AppError(409, 'SESSION_WORKSPACE_STALE', 'The file changed on disk. Reload it before saving.')
}

function invalidPath() {
  return new AppError(400, 'SESSION_WORKSPACE_INVALID_PATH', 'Use a workspace-relative path')
}

function missingEntry() {
  return new AppError(404, 'SESSION_WORKSPACE_ENTRY_NOT_FOUND', 'Workspace entry was not found')
}

function filesystemCode(error: unknown) {
  return (error as NodeJS.ErrnoException | undefined)?.code
}

export function isDefaultSessionChannelWorkspace(workspace: string, channelId: string): boolean {
  return !workspace || (isAbsolute(workspace) && resolve(workspace) === resolve('data', 'workspaces', channelId))
}

export function resolveSessionWorkDirectory(dataDir: string, channelId: string, sessionId: string): string {
  const identifier = /^[a-z0-9][a-z0-9-]{0,79}$/
  if (!isAbsolute(dataDir) || !identifier.test(channelId) || !identifier.test(sessionId)) throw unavailable()
  return join(dataDir, 'session-workspaces', `channel-${channelId}`, `session-${sessionId}`)
}

function inspectDirectory(path: string): Stats {
  const stats = lstatSync(path)
  if (!stats.isDirectory() || stats.isSymbolicLink() || realpathSync.native(path) !== path) throw unsupported()
  return stats
}

function managedDirectory(dataDir: string, channelId: string, sessionId: string, provision: boolean): string {
  try {
    const root = resolveSessionWorkDirectory(realpathSync.native(dataDir), channelId, sessionId)
    const channelDir = dirname(root)
    for (const path of [dirname(channelDir), channelDir, root]) {
      if (provision) {
        try {
          mkdirSync(path, { mode: 0o700 })
        }
        catch (error) {
          if (filesystemCode(error) !== 'EEXIST') throw error
        }
      }
      inspectDirectory(path)
    }
    return root
  }
  catch {
    throw unavailable()
  }
}

export function provisionSessionWorkDirectory(dataDir: string, channelId: string, sessionId: string): string {
  return managedDirectory(dataDir, channelId, sessionId, true)
}

export function requireManagedSessionWorkDirectory(dataDir: string | undefined, session: Pick<ChannelSessionRow, 'id' | 'channelId' | 'workDirectoryMode'>): string {
  if (session.workDirectoryMode !== 'managed') {
    throw new AppError(409, 'SESSION_WORKSPACE_NOT_MANAGED', 'This session uses a legacy channel workspace')
  }
  if (!dataDir) throw unavailable()
  return managedDirectory(dataDir, session.channelId, session.id, false)
}

/**
 * 用户选择的工作目录：写入时 canonicalize，读取时再次校验。
 * 目录被移动、替换成符号链接或不再是目录时 fail-closed，绝不回退到频道目录。
 */
export function canonicalWorkProjectRoot(input: string): string {
  if (typeof input !== 'string' || !input.trim() || input.length > 1024 || input.includes('\0')) {
    throw new AppError(400, 'WORK_PROJECT_PATH_INVALID', 'Choose an absolute directory path')
  }
  if (!isAbsolute(input)) throw new AppError(400, 'WORK_PROJECT_PATH_INVALID', 'Choose an absolute directory path')
  let real: string
  try {
    real = realpathSync.native(resolve(input))
  }
  catch {
    throw new AppError(400, 'WORK_PROJECT_PATH_INVALID', 'The chosen directory does not exist')
  }
  const stats = lstatSync(real, { throwIfNoEntry: false })
  if (!stats?.isDirectory() || stats.isSymbolicLink()) {
    throw new AppError(400, 'WORK_PROJECT_PATH_INVALID', 'The chosen path must be a directory')
  }
  // 不对整盘根目录开放文件浏览（本地单租户部署下仍避免误选磁盘根）。
  if (process.platform === 'win32' ? /^[a-z]:\\?$/i.test(real) : real === '/') {
    throw new AppError(400, 'WORK_PROJECT_PATH_INVALID', 'Choose a project folder, not a filesystem root')
  }
  return real
}

export function requireSessionWorkProjectRoot(storedRoot: string | null | undefined): string {
  if (!storedRoot || !isAbsolute(storedRoot)) throw unavailable()
  try {
    const real = realpathSync.native(storedRoot)
    if (real !== storedRoot) throw unavailable()
    const stats = lstatSync(real)
    if (!stats.isDirectory() || stats.isSymbolicLink()) throw unavailable()
    return real
  }
  catch {
    throw unavailable()
  }
}

function validName(name: string): boolean {
  // eslint-disable-next-line no-control-regex -- Windows forbids control characters in filenames.
  return !!name && Buffer.byteLength(name) <= 255 && !/[\\/:*?"<>|\u0000-\u001F\u007F]/u.test(name)
    && name !== '.' && name !== '..' && !/[. ]$/.test(name)
    && !/^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(name)
}

function visibleName(name: string): boolean {
  const lower = name.toLowerCase()
  // 允许 IDE 常用点文件（.gitignore/.editorconfig/.github/.vscode），但保留敏感面屏蔽。
  if (['.git', '.ssh', '.aws', '.kube', '.docker', '.gnupg'].includes(lower)) return false
  if (/^\.env(?:\.|$)/.test(lower)) return false
  if (/^\.(?:npmrc|yarnrc|pypirc|netrc|git-credentials|htpasswd)$/.test(lower)) return false
  if (/^id_(?:rsa|dsa|ecdsa|ed25519)/.test(lower)) return false
  if (/^(?:credentials?|secrets?|tokens?|passwd|passwords?)(?:[._-]|$)/i.test(lower)) return false
  return !/\.(?:key|pem|p12|pfx|keystore|kdbx)$/i.test(lower)
}

function parsePath(value: unknown, acceptRoot: boolean): string[] {
  if (value === '' && acceptRoot) return []
  if (typeof value !== 'string' || Buffer.byteLength(value) > 1024) throw invalidPath()
  const segments = value.split('/')
  if (segments.length > 32 || !segments.every(validName)) throw invalidPath()
  if (!segments.every(visibleName)) throw unsupported()
  return segments
}

function lookupEntry(root: string, segments: string[], kind: 'file' | 'directory'): { absolute: string, stats: Stats } {
  try {
    let absolute = root
    let stats = inspectDirectory(root)
    for (const [index, segment] of segments.entries()) {
      absolute = join(absolute, segment)
      if (kind === 'directory' || index < segments.length - 1) {
        stats = inspectDirectory(absolute)
        continue
      }
      stats = lstatSync(absolute)
      if (!stats.isFile() || stats.nlink !== 1 || realpathSync.native(absolute) !== absolute) throw unsupported()
    }
    return { absolute, stats }
  }
  catch (error) {
    if (filesystemCode(error) === 'ENOENT') throw missingEntry()
    if (filesystemCode(error) === 'ENOTDIR' || filesystemCode(error) === 'ELOOP') throw unsupported()
    throw error
  }
}

function sameEntry(a: Stats, b: Stats): boolean {
  return a.dev === b.dev && a.ino === b.ino
}

function sameVersion(a: Stats, b: Stats): boolean {
  return sameEntry(a, b) && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs
}

function entryOrder(a: { kind: string, name: string }, b: { kind: string, name: string }): number {
  if (a.kind !== b.kind) return a.kind === 'directory' ? -1 : 1
  return a.name < b.name ? -1 : Number(a.name > b.name)
}

export function listSessionWorkspaceEntries(root: string, inputPath: unknown, canEdit: boolean) {
  const segments = parsePath(inputPath, true)
  const path = segments.join('/')
  const { absolute, stats } = lookupEntry(root, segments, 'directory')
  const directory = opendirSync(absolute)
  const entries: Array<{ name: string, path: string, kind: 'file' | 'directory' }> = []
  let scanned = 0
  let truncated = false
  try {
    if (!sameEntry(stats, lookupEntry(root, segments, 'directory').stats)) throw stale()
    for (let entry = directory.readSync(); entry; entry = directory.readSync()) {
      if (++scanned > MAX_SCANNED_ENTRIES) {
        truncated = true
        break
      }
      if (!validName(entry.name) || !visibleName(entry.name)) continue
      if (!entry.isDirectory() && !entry.isFile()) continue
      const entryPath = path ? `${path}/${entry.name}` : entry.name
      if (Buffer.byteLength(entryPath) > 1024 || segments.length === 32) continue
      const entryStats = lstatSync(join(absolute, entry.name), { throwIfNoEntry: false })
      if (!entryStats || (!entryStats.isDirectory() && !(entryStats.isFile() && entryStats.nlink === 1))) continue
      if (entries.length === MAX_ENTRIES) {
        truncated = true
        break
      }
      entries.push({ name: entry.name, path: entryPath, kind: entryStats.isDirectory() ? 'directory' : 'file' })
    }
    if (!sameEntry(stats, lookupEntry(root, segments, 'directory').stats)) throw stale()
  }
  finally {
    directory.closeSync()
  }
  return { path, entries: entries.sort(entryOrder), truncated, canEdit }
}

export function createSessionWorkspaceEntry(root: string, input: { path: string, kind: 'file' | 'directory' }) {
  const { kind } = input
  const segments = parsePath(input.path, false)
  const path = segments.join('/')
  const name = segments.pop()!
  if (kind === 'file' && !editableName(name)) throw unsupported()

  const { absolute: parent } = lookupEntry(root, segments, 'directory')
  const absolute = join(parent, name)
  try {
    if (kind === 'directory') mkdirSync(absolute, { mode: 0o700 })
    else closeSync(openSync(absolute, 'wx', 0o600))
  }
  catch (error) {
    switch (filesystemCode(error)) {
      case 'EEXIST':
      case 'EISDIR':
        throw new AppError(409, 'SESSION_WORKSPACE_ENTRY_EXISTS', 'A file or folder with this name already exists')
      case 'ENOENT':
        throw missingEntry()
      case 'ENOTDIR':
      case 'ELOOP':
        throw unsupported()
      default:
        throw error
    }
  }
  return { path, name, kind }
}

function decodeText(bytes: Buffer): string {
  let text: string
  try {
    text = decoder.decode(bytes)
  }
  catch {
    throw unsupported()
  }
  // eslint-disable-next-line no-control-regex -- Permit tabs and line endings in otherwise printable text.
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u.test(text)) throw unsupported()
  return text
}

function revisionOf(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function readStableFile(root: string, segments: string[]) {
  const { absolute, stats } = lookupEntry(root, segments, 'file')
  if (stats.size > MAX_WORKSPACE_FILE_BYTES) throw unsupported()
  const fd = openSync(absolute, constants.O_RDONLY | noFollow | nonBlocking)
  try {
    const opened = fstatSync(fd)
    if (!opened.isFile() || opened.nlink !== 1) throw unsupported()
    if (!sameVersion(stats, opened)) throw stale()
    const buffer = Buffer.allocUnsafe(opened.size + 1)
    let total = 0
    while (total < buffer.length) {
      const read = readSync(fd, buffer, total, buffer.length - total, total)
      if (!read) break
      total += read
    }
    if (total > MAX_WORKSPACE_FILE_BYTES) throw unsupported()
    if (total !== opened.size || !sameVersion(opened, fstatSync(fd))
      || !sameVersion(opened, lookupEntry(root, segments, 'file').stats)) throw stale()
    const bytes = buffer.subarray(0, total)
    return { absolute, stats: opened, content: decodeText(bytes), revision: revisionOf(bytes) }
  }
  finally {
    closeSync(fd)
  }
}

export function readSessionWorkspaceFile(root: string, inputPath: unknown, canEdit: boolean) {
  const segments = parsePath(inputPath, false)
  const path = segments.join('/')
  const extension = extname(path).toLowerCase()
  const basename = path.split('/').at(-1) ?? ''
  if (!PREVIEW_EXTENSIONS.has(extension) && !editableName(basename)) throw unsupported()
  const { content, revision } = readStableFile(root, segments)
  return { path, content, revision, canEdit: canEdit && editableName(basename) }
}

export interface WorkspaceContextRef {
  path: string
  lineStart?: number
  lineEnd?: number
}

function invalidWorkspaceContext() {
  return new AppError(400, 'SESSION_WORKSPACE_INVALID_CONTEXT', 'Expected a workspace file context with an existing relative path')
}

/** Validate an IDE file context against the session/project root. Never accepts host paths. */
export function normalizeWorkspaceContext(root: string, input: unknown): WorkspaceContextRef | undefined {
  if (input === undefined || input === null) return undefined
  if (typeof input !== 'object' || Array.isArray(input)) throw invalidWorkspaceContext()
  const row = input as Record<string, unknown>
  let segments: string[]
  try {
    segments = parsePath(row.path, false)
  }
  catch {
    throw invalidWorkspaceContext()
  }
  const path = segments.join('/')
  const extension = extname(path).toLowerCase()
  const basename = path.split('/').at(-1) ?? ''
  if (!PREVIEW_EXTENSIONS.has(extension) && !editableName(basename)) throw invalidWorkspaceContext()
  try {
    lookupEntry(root, segments, 'file')
  }
  catch {
    throw invalidWorkspaceContext()
  }
  const parseLine = (value: unknown): number | undefined => {
    if (value === undefined || value === null) return undefined
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > 1_000_000) throw invalidWorkspaceContext()
    return value
  }
  const lineStart = parseLine(row.lineStart)
  const lineEnd = parseLine(row.lineEnd)
  if (lineStart !== undefined && lineEnd !== undefined && lineStart > lineEnd) throw invalidWorkspaceContext()
  return { path, ...(lineStart !== undefined ? { lineStart } : {}), ...(lineEnd !== undefined ? { lineEnd } : {}) }
}

function readFileForSave(root: string, segments: string[]) {
  try {
    return readStableFile(root, segments)
  }
  catch (error) {
    if (filesystemCode(error) === 'SESSION_WORKSPACE_ENTRY_NOT_FOUND' || filesystemCode(error) === 'ENOENT') throw stale()
    throw error
  }
}

export function saveSessionWorkspaceFile(root: string, input: { path?: unknown, content?: unknown, expectedRevision?: unknown }) {
  const segments = parsePath(input.path, false)
  const path = segments.join('/')
  if (!editableName(path.split('/').at(-1) ?? '')) throw unsupported()
  const { content, expectedRevision } = input
  if (typeof content !== 'string' || typeof expectedRevision !== 'string' || !/^[a-f0-9]{64}$/.test(expectedRevision)) {
    throw new AppError(400, 'SESSION_WORKSPACE_INVALID_SAVE', 'Content and a valid expectedRevision are required')
  }
  if (Buffer.byteLength(content) > MAX_WORKSPACE_FILE_BYTES) throw unsupported()
  const bytes = Buffer.from(content, 'utf8')
  if (decodeText(bytes) !== content) throw unsupported()

  // The bounded compare-and-replace runs synchronously, serializing saves in this server process.
  // Check again before rename for Agent/host edits. External processes can still race the last check.
  const current = readFileForSave(root, segments)
  if (current.revision !== expectedRevision) throw stale()
  const revision = revisionOf(bytes)
  if (revision === current.revision) return { path, content, revision, canEdit: true }

  const parent = dirname(current.absolute)
  const temporary = join(parent, `.aw-save-${randomUUID()}.tmp`)
  const fd = openSync(temporary, 'wx', 0o600)
  try {
    try {
      writeFileSync(fd, bytes)
      fchmodSync(fd, current.stats.mode & 0o777)
      fsyncSync(fd)
    }
    finally {
      closeSync(fd)
    }
    const latest = readFileForSave(root, segments)
    if (latest.revision !== expectedRevision || !sameVersion(current.stats, latest.stats)) throw stale()
    renameSync(temporary, current.absolute)
  }
  catch (error) {
    try {
      unlinkSync(temporary)
    }
    catch { /* The original save error takes precedence. */ }
    throw error
  }
  return { path, content, revision, canEdit: true }
}
