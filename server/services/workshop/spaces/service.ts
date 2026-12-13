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
import { SPACE_MAX_DOCUMENTS, SPACE_MAX_FILE_BYTES, SPACE_MAX_TOTAL_BYTES, storeSpaceBlob } from './storage'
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

export function createSpaceForUser(db: DatabaseSync, repo: SpacesRepo, userId: string, input: {
  workspaceId?: unknown
  name?: unknown
  description?: unknown
  visibility?: unknown
}): SpaceListItem {
  const workspaceId = typeof input.workspaceId === 'string' ? input.workspaceId.trim() : ''
  if (!workspaceId) throw new AppError(400, 'WORKSPACE_REQUIRED', '必须选择工作区')
  requireOwnedWorkspace(db, workspaceId, userId)
  const name = typeof input.name === 'string' ? input.name.trim() : ''
  if (!name) throw new AppError(400, 'SPACE_NAME_REQUIRED', '资料空间名称不能为空')
  if (name.length > 80) throw new AppError(400, 'SPACE_NAME_TOO_LONG', '资料空间名称最多 80 个字符')
  const visibility: SpaceVisibility = input.visibility === 'workspace' ? 'workspace' : 'private'
  const space = repo.createSpace({
    ownerUserId: userId,
    workspaceId,
    name,
    description: typeof input.description === 'string' ? input.description : '',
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
    if (typeof input.name !== 'string' || !input.name.trim()) throw new AppError(400, 'SPACE_NAME_REQUIRED', '资料空间名称不能为空')
    patch.name = input.name
  }
  if (input.description !== undefined) {
    if (typeof input.description !== 'string') throw new AppError(400, 'BAD_REQUEST', 'description 必须是字符串')
    patch.description = input.description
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

export function deleteSpaceForUser(repo: SpacesRepo, userId: string, spaceId: string): void {
  repo.softDeleteSpace(spaceId, userId)
}

export interface UploadOutcome {
  document: SpaceDocumentRow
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
  const counts = repo.counts(space.id, userId)
  if (counts.total >= SPACE_MAX_DOCUMENTS) throw new AppError(429, 'SPACE_DOCUMENT_QUOTA', `单个资料空间最多 ${SPACE_MAX_DOCUMENTS} 份资料`)
  if (repo.sumBytes(space.id, userId) + file.bytes.byteLength > SPACE_MAX_TOTAL_BYTES) {
    throw new AppError(429, 'SPACE_STORAGE_QUOTA', '资料空间容量已满（2 GiB）')
  }
  const sha256 = createHash('sha256').update(file.bytes).digest('hex')
  const existing = repo.findDocumentByHash(space.id, userId, sha256)
  if (existing) return { document: existing, jobId: null, deduped: true, parsed: existing.status === 'ready' }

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
    return { document: repo.requireDocument(failed.id, userId), jobId: null, deduped: false, parsed: false }
  }

  const version = 1
  const blob = storeSpaceBlob({
    workspaceId: space.workspaceId,
    spaceId: space.id,
    documentId,
    version,
    ext,
    bytes: file.bytes,
  })
  const document = repo.insertDocument({
    spaceId: space.id,
    ownerUserId: userId,
    workspaceId: space.workspaceId,
    name: file.name,
    mime: file.mime,
    ext,
    sizeBytes: blob.sizeBytes,
    contentSha256: sha256,
    blobPath: blob.path,
    status: 'parsing',
    version,
  })
  const job = repo.enqueueJob({ documentId: document.id, spaceId: space.id, ownerUserId: userId, workspaceId: space.workspaceId })
  const pipeline = spacesPipelineOf(db)
  if (isFastPath(ext, blob.sizeBytes)) {
    // 小文本同步解析：请求返回时已可检索（更快符合"上传即用"）。
    const outcome = await pipeline.processQueued(document, job)
    return { document: repo.requireDocument(document.id, userId), jobId: job.id, deduped: false, parsed: outcome.ok }
  }
  pipeline.kick()
  return { document, jobId: job.id, deduped: false, parsed: false }
}

export function reparseDocument(db: DatabaseSync, repo: SpacesRepo, userId: string, documentId: string): { document: SpaceDocumentRow, jobId: string } {
  const document = repo.requireDocument(documentId, userId)
  if (!document.ext || !isSupportedExtension(document.ext) || !document.blobPath) {
    throw new AppError(400, 'UNSUPPORTED_TYPE', '该资料没有可重解析的源文件')
  }
  repo.updateDocument(document.id, userId, { status: 'parsing', errorCode: null, errorDetail: null })
  const job = repo.enqueueJob({ documentId: document.id, spaceId: document.spaceId, ownerUserId: userId, workspaceId: document.workspaceId })
  spacesPipelineOf(db).kick()
  return { document: repo.requireDocument(document.id, userId), jobId: job.id }
}

export function deleteDocumentForUser(repo: SpacesRepo, userId: string, documentId: string): void {
  repo.softDeleteDocument(documentId, userId)
}

export interface SessionSpacesView {
  bound: boolean
  sessionId: string
  workspaceId: string | null
  shared: boolean
  droppedPrivate: number
  defaultSpaceId: string | null
  effectiveSpaceIds: string[]
  spaces: Array<SpaceListItem & { effective: boolean }>
}

export function sessionSpacesView(db: DatabaseSync, repo: SpacesRepo, channelId: string, sessionId: string): SessionSpacesView {
  const resolution = resolveSpaceScope(db, repo, channelId, sessionId)
  if (resolution.kind === 'none') throw new AppError(404, 'NOT_FOUND', '会话不存在或不属于该频道')
  if (resolution.kind === 'unbound') {
    return { bound: false, sessionId, workspaceId: null, shared: false, droppedPrivate: 0, defaultSpaceId: null, effectiveSpaceIds: [], spaces: [] }
  }
  const { scope } = resolution
  const users = createUserRepo(db)
  const effectiveIds = new Set(scope.effective.map(space => space.id))
  return {
    bound: true,
    sessionId,
    workspaceId: scope.workspaceId,
    shared: scope.shared,
    droppedPrivate: scope.droppedPrivate,
    defaultSpaceId: scope.effective.find(space => space.isDefault)?.id ?? null,
    effectiveSpaceIds: [...effectiveIds],
    spaces: scope.eligible.map(space => ({
      ...space,
      workspaceName: users.getWorkspace(space.workspaceId)?.name ?? '',
      counts: repo.counts(space.id, scope.ownerUserId),
      effective: effectiveIds.has(space.id),
    })),
  }
}

export function saveSessionSpaces(db: DatabaseSync, repo: SpacesRepo, channelId: string, sessionId: string, desiredSpaceIds: string[], createdBy: string): SessionSpacesView {
  const resolution: SpaceScopeResolution = resolveSpaceScope(db, repo, channelId, sessionId)
  if (resolution.kind !== 'ok') throw new AppError(400, 'SPACE_SESSION_UNBOUND', '当前会话未绑定工作区，无法设置资料空间')
  const entries = overridesForDesiredSet(resolution.scope, desiredSpaceIds)
  repo.replaceOverrides(sessionId, entries, createdBy)
  return sessionSpacesView(db, repo, channelId, sessionId)
}
