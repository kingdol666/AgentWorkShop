import { createHash, randomUUID } from 'node:crypto'
import { closeSync, constants, fchmodSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, opendirSync, readSync, realpathSync, renameSync, unlinkSync, writeFileSync, type Stats } from 'node:fs'
import { unzipSync } from 'fflate'
import { dirname, extname, isAbsolute, join, resolve } from 'node:path'
import { AppError } from '../../../utils/errors'
import type { ChannelSessionRow } from '../db/channel-session.repo'

export const MAX_WORKSPACE_FILE_BYTES = 256 * 1024
export const MAX_WORKSPACE_BINARY_BYTES = 32 * 1024 * 1024
export const MAX_WORKSPACE_SAVE_BODY_BYTES = Math.ceil(MAX_WORKSPACE_BINARY_BYTES * 4 / 3) + 64 * 1024
const MAX_ENTRIES = 200
const MAX_SCANNED_ENTRIES = 1000
const MAX_OOXML_ENTRIES = 5000
const MAX_OOXML_UNCOMPRESSED_BYTES = 128 * 1024 * 1024
const EDITABLE_EXTENSIONS = new Set([
  '.txt', '.md', '.markdown', '.csv', '.tsv', '.json', '.jsonc', '.yaml', '.yml', '.toml',
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py', '.rb', '.go', '.rs', '.java', '.kt', '.kts',
  '.c', '.h', '.cc', '.cpp', '.hpp', '.cs', '.php', '.lua', '.r', '.sql', '.sh', '.bash', '.ps1',
  '.bat', '.cmd', '.vue', '.svelte', '.astro', '.html', '.htm', '.css', '.scss', '.less', '.styl',
  '.xml', '.svg', '.mmd', '.tex', '.latex', '.ini', '.conf', '.cfg', '.properties', '.gradle', '.gitignore', '.dockerignore', '.editorconfig',
])
interface WorkspaceDocumentSpec {
  kind: 'pdf' | 'docx' | 'pptx' | 'xlsx' | 'image'
  mime: string
  editable: boolean
  ooxmlPrefix?: string
  ooxmlMainPart?: string
}
const DOCUMENT_SPECS = new Map<string, WorkspaceDocumentSpec>([
  ['.pdf', { kind: 'pdf', mime: 'application/pdf', editable: true }],
  ['.docx', { kind: 'docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', editable: true, ooxmlPrefix: 'word/', ooxmlMainPart: 'word/document.xml' }],
  ['.pptx', { kind: 'pptx', mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', editable: true, ooxmlPrefix: 'ppt/', ooxmlMainPart: 'ppt/presentation.xml' }],
  ['.xlsx', { kind: 'xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', editable: true, ooxmlPrefix: 'xl/', ooxmlMainPart: 'xl/workbook.xml' }],
  ['.png', { kind: 'image', mime: 'image/png', editable: false }],
  ['.jpg', { kind: 'image', mime: 'image/jpeg', editable: false }],
  ['.jpeg', { kind: 'image', mime: 'image/jpeg', editable: false }],
  ['.gif', { kind: 'image', mime: 'image/gif', editable: false }],
  ['.webp', { kind: 'image', mime: 'image/webp', editable: false }],
  ['.bmp', { kind: 'image', mime: 'image/bmp', editable: false }],
])
function documentSpec(path: string): WorkspaceDocumentSpec | null {
  return DOCUMENT_SPECS.get(extname(path).toLowerCase()) ?? null
}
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
 * legacy(非 project)会话的频道工作区根:data/workspaces/<channelId>。
 * 与 harness-spawn-policy 既有目录收权口径一致;根不存在时按需 provision,
 * 符号链接/非目录 fail-closed,不回退到会话托管目录。
 */
export function resolveLegacyChannelWorkspaceRoot(dataDir: string | undefined, channelId: string, provision = false): string {
  if (!dataDir) throw unavailable()
  const identifier = /^[a-z0-9][a-z0-9-]{0,79}$/
  if (!isAbsolute(dataDir) || !identifier.test(channelId)) throw unavailable()
  const root = join(realpathSync.native(dataDir), 'workspaces', channelId)
  if (provision) {
    try {
      mkdirSync(root, { recursive: true, mode: 0o700 })
    }
    catch (error) {
      if (filesystemCode(error) !== 'EEXIST') throw unavailable()
    }
  }
  inspectDirectory(root)
  return root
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

/** Submission must apply the same exclusions as the workspace reader, even before the file exists. */
export function isWorkspaceFilePath(value: string): boolean {
  try {
    parsePath(value, false)
    return true
  }
  catch { return false }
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

/** 任务已注册交付物(产物清单兜底):文件系统缺失时仍如实回显,标 missing 供前端提示。 */
export interface RegisteredWorkspaceArtifact {
  path: string
  name: string
  kind: 'file' | 'directory'
  size?: number | null
  revision?: string | null
}

/** 注册条目是否属于当前列出的相对目录层级(含嵌套后代,按完整相对路径回显) */
function registeredForPath(registered: RegisteredWorkspaceArtifact[], segments: string[]): RegisteredWorkspaceArtifact[] {
  const prefix = segments.join('/')
  return registered.filter((item) => {
    const itemSegments = item.path.split('/').filter(Boolean)
    if (itemSegments.length <= segments.length) return false
    return prefix === '' || itemSegments.slice(0, segments.length).join('/') === prefix
  })
}

export function listSessionWorkspaceEntries(root: string, inputPath: unknown, canEdit: boolean, registered: RegisteredWorkspaceArtifact[] = []) {
  const segments = parsePath(inputPath, true)
  const path = segments.join('/')
  const { absolute, stats } = lookupEntry(root, segments, 'directory')
  const directory = opendirSync(absolute)
  const entries: Array<{ name: string, path: string, kind: 'file' | 'directory', missing?: boolean, size?: number | null, revision?: string | null }> = []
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
  const onDisk = new Set(entries.map(entry => entry.path))
  for (const item of registeredForPath(registered, segments)) {
    if (onDisk.has(item.path)) continue
    if (!validName(item.name) || !visibleName(item.name)) continue
    entries.push({ name: item.name, path: item.path, kind: item.kind, missing: true, size: item.size ?? null, revision: item.revision ?? null })
  }
  return { path, entries: entries.sort(entryOrder), truncated, canEdit }
}

const MAX_WORKSPACE_MENTION_ENTRIES = 400
const MAX_WORKSPACE_MENTION_DEPTH = 8
const MAX_WORKSPACE_MENTION_SCAN = 4000
const MENTION_SKIP_DIRECTORIES = new Set(['node_modules', '.nuxt', '.output', '.next', '__pycache__'])

/**
 * Bounded recursive listing for composer @ workspace path selection.
 * Uses the same visibility and symlink restrictions as immediate listing; heavy
 * dependency/cache directories are skipped so source files remain reachable.
 */
export function listSessionWorkspaceEntriesRecursive(root: string, canEdit: boolean, registered: RegisteredWorkspaceArtifact[] = []) {
  const entries: Array<{ name: string, path: string, kind: 'file' | 'directory', missing?: boolean, size?: number | null, revision?: string | null }> = []
  const state = { scanned: 0, truncated: false }

  function walk(directoryPath: string, segments: string[], depth: number): void {
    if (state.truncated || depth > MAX_WORKSPACE_MENTION_DEPTH) return
    const { absolute } = lookupEntry(root, segments, 'directory')
    const directory = opendirSync(absolute)
    const children: Array<{ name: string, path: string, kind: 'file' | 'directory', segments: string[] }> = []
    try {
      for (let entry = directory.readSync(); entry; entry = directory.readSync()) {
        if (++state.scanned > MAX_WORKSPACE_MENTION_SCAN) {
          state.truncated = true
          break
        }
        if (!validName(entry.name) || !visibleName(entry.name)) continue
        if (!entry.isDirectory() && !entry.isFile()) continue
        const childSegments = [...segments, entry.name]
        const entryPath = directoryPath ? `${directoryPath}/${entry.name}` : entry.name
        if (Buffer.byteLength(entryPath) > 1024 || childSegments.length > 32) continue
        const entryStats = lstatSync(join(absolute, entry.name), { throwIfNoEntry: false })
        if (!entryStats || (!entryStats.isDirectory() && !(entryStats.isFile() && entryStats.nlink === 1))) continue
        if (entryStats.isDirectory()) {
          try {
            inspectDirectory(join(absolute, entry.name))
          }
          catch {
            continue
          }
        }
        children.push({
          name: entry.name,
          path: entryPath,
          kind: entryStats.isDirectory() ? 'directory' : 'file',
          segments: childSegments,
        })
      }
    }
    finally {
      directory.closeSync()
    }
    children.sort(entryOrder)
    for (const child of children) {
      if (entries.length >= MAX_WORKSPACE_MENTION_ENTRIES) {
        state.truncated = true
        break
      }
      entries.push({ name: child.name, path: child.path, kind: child.kind })
      if (child.kind === 'directory' && !MENTION_SKIP_DIRECTORIES.has(child.name.toLowerCase())) {
        try {
          walk(child.path, child.segments, depth + 1)
        }
        catch {
          // An unreadable nested directory must not hide its reachable siblings.
        }
      }
    }
  }

  walk('', [], 0)
  const onDisk = new Set(entries.map(entry => entry.path))
  for (const item of registered) {
    if (onDisk.has(item.path)) continue
    const segments = item.path.split('/').filter(Boolean)
    if (!segments.length || !validName(item.name) || !visibleName(item.name)) continue
    entries.push({ name: item.name, path: item.path, kind: item.kind, missing: true, size: item.size ?? null, revision: item.revision ?? null })
  }
  entries.sort(entryOrder)
  return { path: '', entries, truncated: state.truncated, canEdit }
}

export interface WorkspaceMentionRef {
  path: string
  kind: 'file' | 'directory'
}

function invalidWorkspaceMentions() {
  return new AppError(400, 'SESSION_WORKSPACE_INVALID_MENTIONS', 'Expected workspace-relative existing files or folders')
}

/** Validate composer workspace path selections against the session/project root. Never accepts host paths. */
export function normalizeWorkspaceMentions(root: string, input: unknown): WorkspaceMentionRef[] | undefined {
  if (input === undefined || input === null) return undefined
  if (!Array.isArray(input) || input.length > 10) throw invalidWorkspaceMentions()
  const mentions: WorkspaceMentionRef[] = []
  const seen = new Set<string>()
  for (const item of input) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw invalidWorkspaceMentions()
    const row = item as Record<string, unknown>
    if (row.kind !== 'file' && row.kind !== 'directory') throw invalidWorkspaceMentions()
    let segments: string[]
    try {
      segments = parsePath(row.path, false)
    }
    catch {
      throw invalidWorkspaceMentions()
    }
    const path = segments.join('/')
    try {
      lookupEntry(root, segments, row.kind)
    }
    catch {
      throw invalidWorkspaceMentions()
    }
    if (!seen.has(path)) {
      seen.add(path)
      mentions.push({ path, kind: row.kind })
    }
  }
  return mentions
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

function readStableRaw(root: string, segments: string[], maxBytes: number) {
  const { absolute, stats } = lookupEntry(root, segments, 'file')
  if (stats.size > maxBytes) throw unsupported()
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
    if (total > maxBytes) throw unsupported()
    if (total !== opened.size || !sameVersion(opened, fstatSync(fd))
      || !sameVersion(opened, lookupEntry(root, segments, 'file').stats)) throw stale()
    const bytes = buffer.subarray(0, total)
    return { absolute, stats: opened, bytes, revision: revisionOf(bytes) }
  }
  finally {
    closeSync(fd)
  }
}

function startsWithBytes(bytes: Uint8Array, signature: readonly number[], offset = 0): boolean {
  if (bytes.length < offset + signature.length) return false
  return signature.every((value, index) => bytes[offset + index] === value)
}

function validateBinaryDocument(spec: WorkspaceDocumentSpec, bytes: Uint8Array): void {
  if (bytes.length === 0) throw unsupported()
  if (spec.kind === 'pdf') {
    if (!startsWithBytes(bytes, [0x25, 0x50, 0x44, 0x46, 0x2D])) throw unsupported()
    return
  }
  if (spec.kind === 'image') {
    const valid = spec.mime === 'image/png'
      ? startsWithBytes(bytes, [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])
      : spec.mime === 'image/jpeg'
        ? startsWithBytes(bytes, [0xFF, 0xD8, 0xFF])
        : spec.mime === 'image/gif'
          ? (startsWithBytes(bytes, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) || startsWithBytes(bytes, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61]))
          : spec.mime === 'image/webp'
            ? (startsWithBytes(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWithBytes(bytes, [0x57, 0x45, 0x42, 0x50], 8))
            : spec.mime === 'image/bmp' ? startsWithBytes(bytes, [0x42, 0x4D]) : false
    if (!valid) throw unsupported()
    return
  }
  // Office Open XML 必须是带内容类型声明、对应目录和主文档部件的 ZIP 容器,不能把任意 ZIP 改成 .docx 落盘。
  if (!startsWithBytes(bytes, [0x50, 0x4B, 0x03, 0x04]) && !startsWithBytes(bytes, [0x50, 0x4B, 0x05, 0x06])) throw unsupported()
  const mainPart = spec.ooxmlMainPart
  if (!mainPart) throw unsupported()
  let entries = 0
  let total = 0
  let hasContentTypes = false
  let hasMainPart = false
  try {
    unzipSync(bytes, {
      filter: (file) => {
        const name = file.name
        const segments = name.split('/')
        if (!name || name.startsWith('/') || name.includes('\\') || name.includes('\0')
          || segments.some(segment => segment === '..' || segment === '.')) throw new Error('ooxml-bad-entry-name')
        entries += 1
        total += file.originalSize
        if (entries > MAX_OOXML_ENTRIES || total > MAX_OOXML_UNCOMPRESSED_BYTES) throw new Error('ooxml-too-large')
        if (name === '[Content_Types].xml' && file.originalSize > 0) hasContentTypes = true
        if (name === mainPart && file.originalSize > 0) hasMainPart = true
        return false
      },
    })
  }
  catch {
    throw unsupported()
  }
  if (!hasContentTypes || !hasMainPart || !entries) throw unsupported()
}

function decodeBase64Document(value: unknown): Buffer {
  if (typeof value !== 'string' || value.length === 0) {
    throw new AppError(400, 'SESSION_WORKSPACE_INVALID_SAVE', 'A valid base64 document payload is required')
  }
  const normalized = value.trim()
  if (normalized.length % 4 !== 0 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(normalized)) {
    throw new AppError(400, 'SESSION_WORKSPACE_INVALID_SAVE', 'The document payload is not valid base64')
  }
  const bytes = Buffer.from(normalized, 'base64')
  if (bytes.toString('base64') !== normalized) {
    throw new AppError(400, 'SESSION_WORKSPACE_INVALID_SAVE', 'The document payload is not valid base64')
  }
  if (bytes.length > MAX_WORKSPACE_BINARY_BYTES) throw unsupported()
  return bytes
}

/** Read a bounded, stable version without exposing file contents in the task ledger. */
export function workspaceDeliveryRevision(root: string, path: string, maxBytes: number) {
  const segments = parsePath(path, false)
  const raw = readStableRaw(root, segments, maxBytes)
  if (!raw.bytes.length) throw unsupported()
  if (editableName(segments.at(-1)!) || PREVIEW_EXTENSIONS.has(extname(path).toLowerCase())) {
    const text = decodeText(raw.bytes)
    if (!text.trim()) throw unsupported()
    if (extname(path).toLowerCase() === '.json') JSON.parse(text)
  }
  return { path, bytes: raw.bytes.length, sha256: raw.revision }
}

export interface WorkspaceFileResult {
  path: string
  content: string
  revision: string
  canEdit: boolean
  encoding?: 'utf8' | 'base64'
  kind?: 'pdf' | 'docx' | 'pptx' | 'xlsx' | 'image'
  mime?: string
  size?: number
}

export function readSessionWorkspaceFile(root: string, inputPath: unknown, canEdit: boolean, options: { textOnly?: boolean } = {}): WorkspaceFileResult {
  const segments = parsePath(inputPath, false)
  const path = segments.join('/')
  const extension = extname(path).toLowerCase()
  const basename = path.split('/').at(-1) ?? ''
  const spec = documentSpec(path)
  if (spec) {
    if (options.textOnly) throw unsupported()
    const raw = readStableRaw(root, segments, MAX_WORKSPACE_BINARY_BYTES)
    return {
      path,
      content: raw.bytes.toString('base64'),
      encoding: 'base64' as const,
      kind: spec.kind,
      mime: spec.mime,
      size: raw.bytes.length,
      revision: raw.revision,
      canEdit: canEdit && spec.editable,
    }
  }
  if (!PREVIEW_EXTENSIONS.has(extension) && !editableName(basename)) throw unsupported()
  const raw = readStableRaw(root, segments, MAX_WORKSPACE_FILE_BYTES)
  return {
    path,
    content: decodeText(raw.bytes),
    revision: raw.revision,
    canEdit: canEdit && editableName(basename),
  }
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
  if (!PREVIEW_EXTENSIONS.has(extension) && !editableName(basename) && !documentSpec(path)) throw invalidWorkspaceContext()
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

function readFileForSave(root: string, segments: string[], maxBytes: number) {
  try {
    return readStableRaw(root, segments, maxBytes)
  }
  catch (error) {
    if (filesystemCode(error) === 'SESSION_WORKSPACE_ENTRY_NOT_FOUND' || filesystemCode(error) === 'ENOENT') throw stale()
    throw error
  }
}

function replaceStableFile(root: string, segments: string[], current: { absolute: string, stats: Stats }, bytes: Buffer, expectedRevision: string) {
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
    const latest = readFileForSave(root, segments, Math.max(MAX_WORKSPACE_FILE_BYTES, MAX_WORKSPACE_BINARY_BYTES))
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
}

export function saveSessionWorkspaceFile(root: string, input: { path?: unknown, content?: unknown, contentBase64?: unknown, expectedRevision?: unknown }): WorkspaceFileResult {
  const segments = parsePath(input.path, false)
  const path = segments.join('/')
  const expectedRevision = input.expectedRevision
  if (typeof expectedRevision !== 'string' || !/^[a-f0-9]{64}$/.test(expectedRevision)) {
    throw new AppError(400, 'SESSION_WORKSPACE_INVALID_SAVE', 'A valid expectedRevision is required')
  }
  const spec = documentSpec(path)

  if (input.contentBase64 !== undefined) {
    if (!spec || !spec.editable || input.content !== undefined) throw unsupported()
    const bytes = decodeBase64Document(input.contentBase64)
    validateBinaryDocument(spec, bytes)
    const current = readFileForSave(root, segments, MAX_WORKSPACE_BINARY_BYTES)
    if (current.revision !== expectedRevision) throw stale()
    const revision = revisionOf(bytes)
    if (revision !== current.revision) replaceStableFile(root, segments, current, bytes, expectedRevision)
    return {
      path,
      // 二进制保存只回传元数据与 revision;回显 43MB base64 无调用方消费且会放大响应/内存。
      content: '',
      encoding: 'base64' as const,
      kind: spec.kind,
      mime: spec.mime,
      size: bytes.length,
      revision,
      canEdit: true,
    }
  }

  if (!editableName(path.split('/').at(-1) ?? '')) throw unsupported()
  const content = input.content
  if (typeof content !== 'string') {
    throw new AppError(400, 'SESSION_WORKSPACE_INVALID_SAVE', 'Content and a valid expectedRevision are required')
  }
  if (Buffer.byteLength(content) > MAX_WORKSPACE_FILE_BYTES) throw unsupported()
  const bytes = Buffer.from(content, 'utf8')
  if (decodeText(bytes) !== content) throw unsupported()

  // The bounded compare-and-replace runs synchronously, serializing saves in this server process.
  // Check again before rename for Agent/host edits. External processes can still race the last check.
  const current = readFileForSave(root, segments, MAX_WORKSPACE_FILE_BYTES)
  if (current.revision !== expectedRevision) throw stale()
  const revision = revisionOf(bytes)
  if (revision !== current.revision) replaceStableFile(root, segments, current, bytes, expectedRevision)
  return { path, content, revision, canEdit: true }
}
