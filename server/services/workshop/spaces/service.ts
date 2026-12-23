/**
 * 资料空间业务服务（REST/前端共用）：空间 CRUD、上传入库、重解析、删除、
 * 会话挂载视图与保存。权限与隔离在仓储上再叠一层 owner/工作区/会话校验。
 */
import { createHash, randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { AppError } from '../../../utils/errors'
import { createUserRepo } from '../db/user.repo'
import { createSpacesRepo, type DocumentCounts, type SpaceDocumentRow, type SpaceRow, type SpacesRepo, type SpaceVisibility } from './repo'
import { createSpacesPipeline, type SpacesPipeline } from './pipeline'
import { extensionOf, isFastPath, isSupportedExtension } from './parse'
import { SPACE_MAX_DOCUMENTS, SPACE_MAX_FILE_BYTES, SPACE_MAX_TOTAL_BYTES, removeSpaceBlob, storeSpaceBlob } from './storage'
import { overridesForDesiredSet, resolveSpaceScope, type SpaceScopeResolution } from './scope'

export interface SpaceListItem extends SpaceRow {
  workspaceName: string
  counts: DocumentCounts
}

export interface DocumentView extends SpaceDocumentRow {
  /** 供前端展示的引用前缀（无状态） */
  refBase: string
}

const pipelines = new WeakMap<DatabaseSync, SpacesPipeline>()

export function spacesPipelineOf(db: DatabaseSync): SpacesPipeline {
  let pipeline = pipelines.get(db)
  if (!pipeline) {
    pipeline = createSpacesPipeline({ repo: createSpacesRepo(db) })
    pipelines.set(db, pipeline)
  }
  return pipeline
}

function requireOwnedWorkspace(db: DatabaseSync, workspaceId: string, userId: string) {
  const workspace = createUserRepo(db).getWorkspace(workspaceId)
  if (!workspace || workspace.ownerUserId !== userId) throw new AppError(404, 'NOT_FOUND', 'Workspace 不存在')
  return workspace
}

export function listSpacesWithCounts(db: DatabaseSync, repo: SpacesRepo, userId: string, workspaceId?: string | null): SpaceListItem[] {
  const users = createUserRepo(db)
  return repo.listSpaces(userId, workspaceId ?? null).map(space => ({
    ...space,
    workspaceName: users.getWorkspace(space.workspaceId)?.name ?? '',
    counts: repo.counts(space.id, userId),
  }))
}

export function spaceDetail(db: DatabaseSync, repo: SpacesRepo, userId: string, spaceId: string): SpaceListItem {
  const space = repo.requireSpace(spaceId, userId)
  const workspace = createUserRepo(db).getWorkspace(space.workspaceId)
  return { ...space, workspaceName: workspace?.name ?? '', counts: repo.counts(space.id, userId) }
}

/** 上传文件名净化：去路径/控制字符/Windows 非法字符，截断主名但保留扩展名。 */
export function sanitizeUploadName(raw: string | undefined): string {
  const base = (raw ?? '').replace(/\\/g, '/').split('/').pop() ?? ''
  const cleaned = [...base].filter((ch) => {
    const code = ch.codePointAt(0) ?? 0
    return code >= 0x20 && !'<>:"|?*'.includes(ch) && code !== 0x7f
  }).join('').trim()
  const target = cleaned || 'upload'
  const ext = (target.match(/\.[a-z0-9]{1,10}$/i) ?? [''])[0]
  const stem = ext ? target.slice(0, -ext.length) : target
  return `${(stem || 'upload').slice(0, Math.max(1, 200 - ext.length))}${ext}`
}

function stripControl(text: string, keepNewlines = false): string {
  return [...text].filter((ch) => {
    const code = ch.codePointAt(0) ?? 0
    if (keepNewlines && (code === 9 || code === 10 || code === 13)) return true
    // 控制字符、DEL、行分隔符/段分隔符都不允许进入名称/描述（会被注入到每轮 prompt）
    return code >= 0x20 && code !== 0x7f && code !== 0x2028 && code !== 0x2029
  }).join('')
}

function cleanSpaceName(raw: unknown): string {
  const name = typeof raw === 'string' ? stripControl(raw).trim() : ''
  if (!name) throw new AppError(400, 'SPACE_NAME_REQUIRED', '资料空间名称不能为空')
  if (typeof raw === 'string' && stripControl(raw) !== raw) {
    throw new AppError(400, 'SPACE_NAME_INVALID', '资料空间名称不能包含换行或控制字符')
  }
  if (name.length > 80) throw new AppError(400, 'SPACE_NAME_TOO_LONG', '资料空间名称最多 80 个字符')
  return name
}

function cleanDescription(raw: unknown): string {
  if (typeof raw !== 'string') throw new AppError(400, 'BAD_REQUEST', 'description 必须是字符串')
  const description = stripControl(raw, true).trim()
  if (description.length > 500) throw new AppError(400, 'SPACE_DESCRIPTION_TOO_LONG', '描述最多 500 个字符')
  return description
}

export function createSpaceForUser(db: DatabaseSync, repo: SpacesRepo, userId: string, input: {
  workspaceId?: unknown
  name?: unknown
  description?: unknown
  visibility?: unknown
}): SpaceListItem {
  const workspaceId = typeof input.workspaceId === 'string' ? input.workspaceId.trim() : ''
  if (!workspaceId) throw new AppError(400, 'WORKSPACE_REQUIRED', '必须选择工作区')
  requireOwnedWorkspace(db, workspaceId, userId)
  const name = cleanSpaceName(input.name)
  const visibility: SpaceVisibility = input.visibility === 'workspace' ? 'workspace' : 'private'
  const space = repo.createSpace({
    ownerUserId: userId,
    workspaceId,
    name,
    description: input.description === undefined ? '' : cleanDescription(input.description),
    visibility,
  })
  return spaceDetail(db, repo, userId, space.id)
}

export function updateSpaceForUser(db: DatabaseSync, repo: SpacesRepo, userId: string, spaceId: string, input: {
  name?: unknown
  description?: unknown
  visibility?: unknown
}): SpaceListItem {
  const patch: { name?: string, description?: string, visibility?: SpaceVisibility } = {}
  if (input.name !== undefined) {
    patch.name = cleanSpaceName(input.name)
  }
  if (input.description !== undefined) {
    patch.description = cleanDescription(input.description)
  }
  if (input.visibility !== undefined) {
    if (input.visibility !== 'private' && input.visibility !== 'workspace') throw new AppError(400, 'BAD_REQUEST', 'visibility 只能是 private|workspace')
    patch.visibility = input.visibility
  }
  repo.updateSpace(spaceId, userId, patch)
  return spaceDetail(db, repo, userId, spaceId)
}

export function setDefaultSpaceForUser(db: DatabaseSync, repo: SpacesRepo, userId: string, spaceId: string): SpaceListItem {
  repo.setDefault(spaceId, userId)
  return spaceDetail(db, repo, userId, spaceId)
}

export function deleteSpaceForUser(db: DatabaseSync, repo: SpacesRepo, userId: string, spaceId: string): void {
  const space = repo.requireSpace(spaceId, userId)
  repo.softDeleteSpace(spaceId, userId)
  // 默认空间被删后立即补一个，保证"每人一个默认空间"始终成立。
  const remaining = repo.listSpaces(userId)
  if (!remaining.some(item => item.isDefault)) {
    if (remaining[0]) repo.setDefault(remaining[0].id, userId)
    else repo.ensureDefaultSpace(userId, space.workspaceId)
  }
}

/** 对外 DTO：不返回服务器绝对路径（blob 路径只在服务端使用）。 */
export type PublicSpaceDocument = Omit<SpaceDocumentRow, 'blobPath'>

export function publicDocument(row: SpaceDocumentRow): PublicSpaceDocument {
  const { blobPath: _blobPath, ...rest } = row
  return rest
}

export interface UploadOutcome {
  document: PublicSpaceDocument
  jobId: string | null
  deduped: boolean
  parsed: boolean
}

export async function ingestSpaceUpload(db: DatabaseSync, repo: SpacesRepo, userId: string, spaceId: string, file: {
  name: string
  mime: string
  bytes: Uint8Array
}): Promise<UploadOutcome> {
  const space = repo.requireSpace(spaceId, userId)
  if (file.bytes.byteLength === 0) throw new AppError(400, 'EMPTY_FILE', '文件为空')
  if (file.bytes.byteLength > SPACE_MAX_FILE_BYTES) throw new AppError(413, 'SPACE_FILE_TOO_LARGE', '单个文件不能超过 25 MiB')
  // 配额按"已用 + 待清理"计算：软删文档在 blob 清理前仍占磁盘，不能被删除循环绕过。
  if (repo.countsForQuota(space.id, userId) >= SPACE_MAX_DOCUMENTS) {
    throw new AppError(429, 'SPACE_DOCUMENT_QUOTA', `单个资料空间最多 ${SPACE_MAX_DOCUMENTS} 份资料`)
  }
  if (repo.sumBytes(space.id, userId) + file.bytes.byteLength > SPACE_MAX_TOTAL_BYTES) {
    throw new AppError(429, 'SPACE_STORAGE_QUOTA', '资料空间容量已满（2 GiB）')
  }
  const sha256 = createHash('sha256').update(file.bytes).digest('hex')
  const existing = repo.findDocumentByHash(space.id, userId, sha256)
  if (existing) return { document: publicDocument(existing), jobId: null, deduped: true, parsed: existing.status === 'ready' }

  const ext = extensionOf(file.name)
  const documentId = randomUUID()
  if (!isSupportedExtension(ext)) {
    const failed = repo.insertDocument({
      spaceId: space.id,
      ownerUserId: userId,
      workspaceId: space.workspaceId,
      name: file.name,
      mime: file.mime,
      ext,
      sizeBytes: file.bytes.byteLength,
      contentSha256: sha256,
      blobPath: '',
      status: 'failed',
    })
    repo.updateDocument(failed.id, userId, { errorCode: 'UNSUPPORTED_TYPE', errorDetail: `不支持的文件类型: ${ext || '未知'}` })
    return { document: publicDocument(repo.requireDocument(failed.id, userId)), jobId: null, deduped: false, parsed: false }
  }

  const version = 1
  // 先落 DB 行（唯一索引挡并发重复），再写 blob：写失败/唯一冲突不会留下无主文件。
  let document: SpaceDocumentRow
  try {
    document = repo.insertDocument({
      spaceId: space.id,
      ownerUserId: userId,
      workspaceId: space.workspaceId,
      name: file.name,
      mime: file.mime,
      ext,
      sizeBytes: file.bytes.byteLength,
      contentSha256: sha256,
      blobPath: '',
      status: 'parsing',
      version,
    })
  }
  catch (err) {
    const raced = repo.findDocumentByHash(space.id, userId, sha256)
    if (raced) return { document: publicDocument(raced), jobId: null, deduped: true, parsed: raced.status === 'ready' }
    throw err
  }
  let blobPath = ''
  try {
    const blob = storeSpaceBlob({
      workspaceId: space.workspaceId,
      spaceId: space.id,
      documentId,
      version,
      ext,
      bytes: file.bytes,
    })
    blobPath = blob.path
    document = repo.updateDocument(document.id, userId, { blobPath })
  }
  catch (err) {
    repo.softDeleteDocument(document.id, userId)
    if (blobPath) removeSpaceBlob(blobPath)
    throw err
  }
  const job = repo.enqueueJob({ documentId: document.id, spaceId: space.id, ownerUserId: userId, workspaceId: space.workspaceId })
  const pipeline = spacesPipelineOf(db)
  if (isFastPath(ext, file.bytes.byteLength)) {
    // 小文本同步解析：请求返回时已可检索（更快符合"上传即用"）。
    const outcome = await pipeline.processQueued(document, job)
    return { document: publicDocument(repo.requireDocument(document.id, userId)), jobId: job.id, deduped: false, parsed: outcome.ok }
  }
  pipeline.kick()
  return { document: publicDocument(document), jobId: job.id, deduped: false, parsed: false }
}

export function reparseDocument(db: DatabaseSync, repo: SpacesRepo, userId: string, documentId: string): { document: PublicSpaceDocument, jobId: string } {
  const document = repo.requireDocument(documentId, userId)
  if (!document.ext || !isSupportedExtension(document.ext) || !document.blobPath) {
    throw new AppError(400, 'UNSUPPORTED_TYPE', '该资料没有可重解析的源文件')
  }
  // 单飞：解析中重复提交直接返回当前任务，避免同一文档堆积多个 job。
  if (document.status === 'parsing') {
    return { document: publicDocument(document), jobId: '' }
  }
  repo.updateDocument(document.id, userId, { status: 'parsing', errorCode: null, errorDetail: null })
  const job = repo.enqueueJob({ documentId: document.id, spaceId: document.spaceId, ownerUserId: userId, workspaceId: document.workspaceId })
  spacesPipelineOf(db).kick()
  return { document: publicDocument(repo.requireDocument(document.id, userId)), jobId: job.id }
}

export function deleteDocumentForUser(repo: SpacesRepo, userId: string, documentId: string): void {
  repo.softDeleteDocument(documentId, userId)
}

export interface SessionSpacesView {
  bound: boolean
  sessionId: string
  workspaceId: string | null
  /** unbound 结构化原因:channel_not_mounted / multiple_mounts / workspace_missing;bound 时为 null */
  unboundReason: string | null
  shared: boolean
  droppedPrivate: number
  defaultSpaceId: string | null
  effectiveSpaceIds: string[]
  spaces: Array<SpaceListItem & { effective: boolean, selectable: boolean }>
}

export function sessionSpacesView(db: DatabaseSync, repo: SpacesRepo, channelId: string, sessionId: string, viewerUserId?: string): SessionSpacesView {
  const resolution = resolveSpaceScope(db, repo, channelId, sessionId)
  if (resolution.kind === 'none') throw new AppError(404, 'NOT_FOUND', '会话不存在或不属于该频道')
  if (resolution.kind === 'unbound') {
    return { bound: false, sessionId, workspaceId: null, unboundReason: resolution.reason, shared: false, droppedPrivate: 0, defaultSpaceId: null, effectiveSpaceIds: [], spaces: [] }
  }
  const { scope } = resolution
  const users = createUserRepo(db)
  const effectiveIds = new Set(scope.effective.map(space => space.id))
  const selectableIds = new Set(scope.selectable.map(space => space.id))
  // 私密空间元数据只对空间 owner 可见：共享会话的其他读者看不到名称/文档数/生效标记。
  const visible = viewerUserId && viewerUserId !== scope.ownerUserId
    ? scope.eligible.filter(space => space.visibility === 'workspace')
    : scope.eligible
  return {
    bound: true,
    sessionId,
    workspaceId: scope.workspaceId,
    unboundReason: null,
    shared: scope.shared,
    droppedPrivate: scope.droppedPrivate,
    defaultSpaceId: scope.effective.find(space => space.isDefault)?.id ?? null,
    effectiveSpaceIds: [...effectiveIds],
    spaces: visible.map(space => ({
      ...space,
      workspaceName: users.getWorkspace(space.workspaceId)?.name ?? '',
      counts: repo.counts(space.id, scope.ownerUserId),
      effective: effectiveIds.has(space.id),
      selectable: selectableIds.has(space.id),
    })),
  }
}

export function saveSessionSpaces(db: DatabaseSync, repo: SpacesRepo, channelId: string, sessionId: string, desiredSpaceIds: string[], createdBy: string): SessionSpacesView {
  const resolution: SpaceScopeResolution = resolveSpaceScope(db, repo, channelId, sessionId)
  if (resolution.kind !== 'ok') throw new AppError(400, 'SPACE_SESSION_UNBOUND', '当前会话未绑定工作区，无法设置资料空间')
  const entries = overridesForDesiredSet(resolution.scope, desiredSpaceIds)
  repo.replaceOverrides(sessionId, entries, createdBy)
  return sessionSpacesView(db, repo, channelId, sessionId, createdBy)
}
