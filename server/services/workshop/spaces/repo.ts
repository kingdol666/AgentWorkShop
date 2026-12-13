/**
 * 资料空间仓储（R34，2026-12-13）。
 *
 * 所有读写都按 (owner_user_id, workspace_id, deleted_at IS NULL) 三重键约束：
 * 跨用户/跨工作区访问在仓储层直接落空（服务层再统一映射为 404，不泄漏存在性）。
 * 会话绑定只存覆盖项 include/exclude（不存快照）—— 新建空间自动进入默认集。
 */
import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { AppError } from '../../../utils/errors'
import { withTransaction } from '../db/transaction'

export type SpaceVisibility = 'private' | 'workspace'
export type DocumentStatus = 'pending' | 'parsing' | 'ready' | 'failed'
export type DocumentSource = 'upload' | 'ima' | 'agent'
export type ParseJobStatus = 'queued' | 'running' | 'done' | 'failed'
export type OverrideState = 'include' | 'exclude'

export interface SpaceRow {
  id: string
  ownerUserId: string
  workspaceId: string
  name: string
  description: string
  visibility: SpaceVisibility
  isDefault: boolean
  createdAt: string
  updatedAt: string
  deletedAt: string | null
}

export interface SpaceDocumentRow {
  id: string
  spaceId: string
  ownerUserId: string
  workspaceId: string
  name: string
  mime: string
  ext: string
  sizeBytes: number
  contentSha256: string
  version: number
  status: DocumentStatus
  source: DocumentSource
  externalRef: string | null
  blobPath: string
  errorCode: string | null
  errorDetail: string | null
  chunkCount: number
  charCount: number
  pageCount: number
  purgeAfter: string | null
  createdAt: string
  updatedAt: string
  deletedAt: string | null
}

export interface SpaceChunkRow {
  id: string
  rowid: number
  versionId: string
  documentId: string
  spaceId: string
  ownerUserId: string
  workspaceId: string
  chunkIndex: number
  headingPath: string
  pageFrom: number | null
  pageTo: number | null
  charStart: number
  charEnd: number
  tokenCount: number
  title: string
  content: string
  contentSha256: string
}

export interface SpaceDocumentVersionRow {
  id: string
  documentId: string
  version: number
  contentSha256: string
  parser: string
  parserVersion: string
  charCount: number
  pageCount: number
  status: string
  errorCode: string | null
  createdAt: string
}

export interface ParseJobRow {
  id: string
  documentId: string
  spaceId: string
  ownerUserId: string
  workspaceId: string
  status: ParseJobStatus
  attempts: number
  errorCode: string | null
  errorDetail: string | null
  claimedAt: string | null
  finishedAt: string | null
  createdAt: string
}

export interface SessionSpaceOverrideRow {
  sessionId: string
  spaceId: string
  state: OverrideState
  createdAt: string
}

export interface DocumentCounts { total: number, ready: number, parsing: number, failed: number }

type SpaceSqlRow = {
  id: string
  owner_user_id: string
  workspace_id: string
  name: string
  description: string
  visibility: SpaceVisibility
  is_default: number
  created_at: string
  updated_at: string
  deleted_at: string | null
}

type DocumentSqlRow = {
  id: string
  space_id: string
  owner_user_id: string
  workspace_id: string
  name: string
  mime: string
  ext: string
  size_bytes: number
  content_sha256: string
  version: number
  status: DocumentStatus
  source: DocumentSource
  external_ref: string | null
  blob_path: string
  error_code: string | null
  error_detail: string | null
  chunk_count: number
  char_count: number
  page_count: number
  purge_after: string | null
  created_at: string
  updated_at: string
  deleted_at: string | null
}

type ChunkSqlRow = {
  rowid: number
  id: string
  version_id: string
  document_id: string
  space_id: string
  owner_user_id: string
  workspace_id: string
  chunk_index: number
  heading_path: string
  page_from: number | null
  page_to: number | null
  char_start: number
  char_end: number
  token_count: number
  title: string
  content: string
  content_sha256: string
}

type ParseJobSqlRow = {
  id: string
  document_id: string
  space_id: string
  owner_user_id: string
  workspace_id: string
  status: ParseJobStatus
  attempts: number
  error_code: string | null
  error_detail: string | null
  claimed_at: string | null
  finished_at: string | null
  created_at: string
}

const toSpace = (r: SpaceSqlRow): SpaceRow => ({
  id: r.id,
  ownerUserId: r.owner_user_id,
  workspaceId: r.workspace_id,
  name: r.name,
  description: r.description,
  visibility: r.visibility,
  isDefault: r.is_default === 1,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  deletedAt: r.deleted_at,
})

const toDocument = (r: DocumentSqlRow): SpaceDocumentRow => ({
  id: r.id,
  spaceId: r.space_id,
  ownerUserId: r.owner_user_id,
  workspaceId: r.workspace_id,
  name: r.name,
  mime: r.mime,
  ext: r.ext,
  sizeBytes: r.size_bytes,
  contentSha256: r.content_sha256,
  version: r.version,
  status: r.status,
  source: r.source,
  externalRef: r.external_ref,
  blobPath: r.blob_path,
  errorCode: r.error_code,
  errorDetail: r.error_detail,
  chunkCount: r.chunk_count,
  charCount: r.char_count,
  pageCount: r.page_count,
  purgeAfter: r.purge_after,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  deletedAt: r.deleted_at,
})

const toChunk = (r: ChunkSqlRow): SpaceChunkRow => ({
  id: r.id,
  rowid: Number(r.rowid),
  versionId: r.version_id,
  documentId: r.document_id,
  spaceId: r.space_id,
  ownerUserId: r.owner_user_id,
  workspaceId: r.workspace_id,
  chunkIndex: r.chunk_index,
  headingPath: r.heading_path,
  pageFrom: r.page_from,
  pageTo: r.page_to,
  charStart: r.char_start,
  charEnd: r.char_end,
  tokenCount: r.token_count,
  title: r.title,
  content: r.content,
  contentSha256: r.content_sha256,
})

const toJob = (r: ParseJobSqlRow): ParseJobRow => ({
  id: r.id,
  documentId: r.document_id,
  spaceId: r.space_id,
  ownerUserId: r.owner_user_id,
  workspaceId: r.workspace_id,
  status: r.status,
  attempts: r.attempts,
  errorCode: r.error_code,
  errorDetail: r.error_detail,
  claimedAt: r.claimed_at,
  finishedAt: r.finished_at,
  createdAt: r.created_at,
})

export function createSpacesRepo(db: DatabaseSync) {
  const now = (): string => new Date().toISOString()

  function spaceOf(id: string, ownerUserId: string): SpaceRow | null {
    const row = db.prepare(
      `SELECT * FROM spaces WHERE id = ? AND owner_user_id = ? AND deleted_at IS NULL`,
    ).get(id, ownerUserId) as SpaceSqlRow | undefined
    return row ? toSpace(row) : null
  }

  function requireSpace(id: string, ownerUserId: string): SpaceRow {
    const row = spaceOf(id, ownerUserId)
    if (!row) throw new AppError(404, 'NOT_FOUND', '资料空间不存在')
    return row
  }

  return {
    /** 生效（未删除）空间；workspaceId 省略 = 该用户全部工作区。 */
    listSpaces(ownerUserId: string, workspaceId?: string | null): SpaceRow[] {
      const rows = workspaceId
        ? db.prepare(
            `SELECT * FROM spaces WHERE owner_user_id = ? AND workspace_id = ? AND deleted_at IS NULL
             ORDER BY is_default DESC, updated_at DESC`,
          ).all(ownerUserId, workspaceId)
        : db.prepare(
            `SELECT * FROM spaces WHERE owner_user_id = ? AND deleted_at IS NULL
             ORDER BY is_default DESC, updated_at DESC`,
          ).all(ownerUserId)
      return (rows as SpaceSqlRow[]).map(toSpace)
    },

    getSpace: spaceOf,

    requireSpace,

    createSpace(input: {
      ownerUserId: string
      workspaceId: string
      name: string
      description?: string
      visibility?: SpaceVisibility
    }): SpaceRow {
      const name = input.name.trim()
      if (!name) throw new AppError(400, 'SPACE_NAME_REQUIRED', '资料空间名称不能为空')
      const exists = db.prepare(
        `SELECT id FROM spaces WHERE owner_user_id = ? AND workspace_id = ? AND name = ? AND deleted_at IS NULL`,
      ).get(input.ownerUserId, input.workspaceId, name) as { id: string } | undefined
      if (exists) throw new AppError(409, 'SPACE_NAME_EXISTS', `同名资料空间已存在: ${name}`)
      const id = randomUUID()
      const at = now()
      db.prepare(
        `INSERT INTO spaces(id, owner_user_id, workspace_id, name, description, visibility, is_default, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)`,
      ).run(id, input.ownerUserId, input.workspaceId, name, input.description?.trim() ?? '', input.visibility ?? 'private', at, at)
      return requireSpace(id, input.ownerUserId)
    },

    updateSpace(id: string, ownerUserId: string, patch: { name?: string, description?: string, visibility?: SpaceVisibility }): SpaceRow {
      const current = requireSpace(id, ownerUserId)
      const nextName = patch.name === undefined ? current.name : patch.name.trim()
      if (!nextName) throw new AppError(400, 'SPACE_NAME_REQUIRED', '资料空间名称不能为空')
      if (nextName !== current.name) {
        const exists = db.prepare(
          `SELECT id FROM spaces WHERE owner_user_id = ? AND workspace_id = ? AND name = ? AND deleted_at IS NULL AND id <> ?`,
        ).get(ownerUserId, current.workspaceId, nextName, id) as { id: string } | undefined
        if (exists) throw new AppError(409, 'SPACE_NAME_EXISTS', `同名资料空间已存在: ${nextName}`)
      }
      db.prepare(
        `UPDATE spaces SET name = ?, description = ?, visibility = ?, updated_at = ? WHERE id = ? AND owner_user_id = ?`,
      ).run(nextName, patch.description === undefined ? current.description : patch.description.trim(), patch.visibility ?? current.visibility, now(), id, ownerUserId)
      return requireSpace(id, ownerUserId)
    },

    /** 设为唯一默认空间（其余取消）；空间不存在/非本人 → 404。 */
    setDefault(spaceId: string, ownerUserId: string): SpaceRow {
      requireSpace(spaceId, ownerUserId)
      withTransaction(db, () => {
        const at = now()
        db.prepare(`UPDATE spaces SET is_default = 0, updated_at = ? WHERE owner_user_id = ? AND is_default = 1`).run(at, ownerUserId)
        db.prepare(`UPDATE spaces SET is_default = 1, updated_at = ? WHERE id = ? AND owner_user_id = ?`).run(at, spaceId, ownerUserId)
      })
      return requireSpace(spaceId, ownerUserId)
    },

    /** 懒创建每人唯一的默认空间「我的资料空间」（首次上传/首次打开时调用）。 */
    ensureDefaultSpace(ownerUserId: string, workspaceId: string): SpaceRow {
      const existing = db.prepare(
        `SELECT * FROM spaces WHERE owner_user_id = ? AND is_default = 1 AND deleted_at IS NULL`,
      ).get(ownerUserId) as SpaceSqlRow | undefined
      if (existing) return toSpace(existing)
      const name = '我的资料空间'
      const any = db.prepare(
        `SELECT * FROM spaces WHERE owner_user_id = ? AND workspace_id = ? AND name = ? AND deleted_at IS NULL`,
      ).get(ownerUserId, workspaceId, name) as SpaceSqlRow | undefined
      if (any) {
        db.prepare(`UPDATE spaces SET is_default = 1, updated_at = ? WHERE id = ?`).run(now(), any.id)
        return requireSpace(any.id, ownerUserId)
      }
      const id = randomUUID()
      const at = now()
      db.prepare(
        `INSERT INTO spaces(id, owner_user_id, workspace_id, name, description, visibility, is_default, created_at, updated_at)
         VALUES (?, ?, ?, ?, '', 'private', 1, ?, ?)`,
      ).run(id, ownerUserId, workspaceId, name, at, at)
      return requireSpace(id, ownerUserId)
    },

    softDeleteSpace(id: string, ownerUserId: string): void {
      requireSpace(id, ownerUserId)
      const at = now()
      withTransaction(db, () => {
        db.prepare(`UPDATE spaces SET deleted_at = ?, is_default = 0, updated_at = ? WHERE id = ? AND owner_user_id = ?`).run(at, at, id, ownerUserId)
        // 文档立即退出检索（deleted_at 过滤），blob 由 GC 在 24h 后清理。
        db.prepare(`UPDATE space_documents SET deleted_at = ?, purge_after = ?, updated_at = ? WHERE space_id = ? AND owner_user_id = ? AND deleted_at IS NULL`)
          .run(at, new Date(Date.now() + 24 * 3600_000).toISOString(), at, id, ownerUserId)
      })
    },

    /** 会话绑定的空间仍存在且属于用户（用于检索前再校验，防止绑定陈旧）。 */
    spacesByIdsForOwner(ownerUserId: string, ids: string[]): SpaceRow[] {
      if (ids.length === 0) return []
      const marks = ids.map(() => '?').join(',')
      const rows = db.prepare(
        `SELECT * FROM spaces WHERE owner_user_id = ? AND deleted_at IS NULL AND id IN (${marks})`,
      ).all(ownerUserId, ...ids)
      return (rows as SpaceSqlRow[]).map(toSpace)
    },

    // ===== 文档 =====
    listDocuments(spaceId: string, ownerUserId: string, opts: { limit?: number } = {}): SpaceDocumentRow[] {
      const limit = Math.min(500, Math.max(1, opts.limit ?? 200))
      const rows = db.prepare(
        `SELECT * FROM space_documents WHERE space_id = ? AND owner_user_id = ? AND deleted_at IS NULL
         ORDER BY created_at DESC LIMIT ?`,
      ).all(spaceId, ownerUserId, limit)
      return (rows as DocumentSqlRow[]).map(toDocument)
    },

    getDocument(documentId: string, ownerUserId: string): SpaceDocumentRow | null {
      const row = db.prepare(
        `SELECT * FROM space_documents WHERE id = ? AND owner_user_id = ? AND deleted_at IS NULL`,
      ).get(documentId, ownerUserId) as DocumentSqlRow | undefined
      return row ? toDocument(row) : null
    },

    requireDocument(documentId: string, ownerUserId: string): SpaceDocumentRow {
      const row = this.getDocument(documentId, ownerUserId)
      if (!row) throw new AppError(404, 'NOT_FOUND', '资料不存在')
      return row
    },

    findDocumentByHash(spaceId: string, ownerUserId: string, sha256: string): SpaceDocumentRow | null {
      const row = db.prepare(
        `SELECT * FROM space_documents WHERE space_id = ? AND owner_user_id = ? AND content_sha256 = ? AND deleted_at IS NULL`,
      ).get(spaceId, ownerUserId, sha256) as DocumentSqlRow | undefined
      return row ? toDocument(row) : null
    },

    insertDocument(input: {
      spaceId: string
      ownerUserId: string
      workspaceId: string
      name: string
      mime: string
      ext: string
      sizeBytes: number
      contentSha256: string
      source?: DocumentSource
      externalRef?: string | null
      blobPath: string
      status: DocumentStatus
      version?: number
    }): SpaceDocumentRow {
      const id = randomUUID()
      const at = now()
      db.prepare(
        `INSERT INTO space_documents(id, space_id, owner_user_id, workspace_id, name, mime, ext, size_bytes,
           content_sha256, version, status, source, external_ref, blob_path, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(id, input.spaceId, input.ownerUserId, input.workspaceId, input.name, input.mime, input.ext,
        input.sizeBytes, input.contentSha256, input.version ?? 1, input.status, input.source ?? 'upload',
        input.externalRef ?? null, input.blobPath, at, at)
      return this.requireDocument(id, input.ownerUserId)
    },

    updateDocument(documentId: string, ownerUserId: string, patch: {
      status?: DocumentStatus
      version?: number
      chunkCount?: number
      charCount?: number
      pageCount?: number
      errorCode?: string | null
      errorDetail?: string | null
      blobPath?: string
      purgeAfter?: string | null
      name?: string
    }): SpaceDocumentRow {
      const current = this.requireDocument(documentId, ownerUserId)
      const pick = <T>(value: T | undefined, fallback: T): T => (value === undefined ? fallback : value)
      db.prepare(
        `UPDATE space_documents SET status = ?, version = ?, chunk_count = ?, char_count = ?, page_count = ?,
           error_code = ?, error_detail = ?, blob_path = ?, purge_after = ?, name = ?, updated_at = ?
         WHERE id = ? AND owner_user_id = ?`,
      ).run(
        pick(patch.status, current.status), pick(patch.version, current.version), pick(patch.chunkCount, current.chunkCount),
        pick(patch.charCount, current.charCount), pick(patch.pageCount, current.pageCount),
        pick(patch.errorCode, current.errorCode), pick(patch.errorDetail, current.errorDetail),
        pick(patch.blobPath, current.blobPath), pick(patch.purgeAfter, current.purgeAfter),
        pick(patch.name, current.name), now(), documentId, ownerUserId,
      )
      return this.requireDocument(documentId, ownerUserId)
    },

    softDeleteDocument(documentId: string, ownerUserId: string): void {
      const doc = this.requireDocument(documentId, ownerUserId)
      const at = now()
      withTransaction(db, () => {
        this.deleteVectorsForDocument(documentId)
        db.prepare(`DELETE FROM space_chunks WHERE document_id = ?`).run(documentId)
        db.prepare(`UPDATE space_documents SET deleted_at = ?, purge_after = ?, chunk_count = 0, updated_at = ? WHERE id = ? AND owner_user_id = ?`)
          .run(at, new Date(Date.now() + 24 * 3600_000).toISOString(), at, documentId, ownerUserId)
        // 空间统计随之更新
        db.prepare(`UPDATE spaces SET updated_at = ? WHERE id = ? AND owner_user_id = ?`).run(at, doc.spaceId, ownerUserId)
      })
    },

    counts(spaceId: string, ownerUserId: string): DocumentCounts {
      const row = db.prepare(
        `SELECT COUNT(*) AS total,
                SUM(CASE WHEN status = 'ready' THEN 1 ELSE 0 END) AS ready,
                SUM(CASE WHEN status IN ('pending','parsing') THEN 1 ELSE 0 END) AS parsing,
                SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed
         FROM space_documents WHERE space_id = ? AND owner_user_id = ? AND deleted_at IS NULL`,
      ).get(spaceId, ownerUserId) as { total: number, ready: number | null, parsing: number | null, failed: number | null } | undefined
      return {
        total: Number(row?.total ?? 0),
        ready: Number(row?.ready ?? 0),
        parsing: Number(row?.parsing ?? 0),
        failed: Number(row?.failed ?? 0),
      }
    },

    sumBytes(spaceId: string, ownerUserId: string): number {
      // 配额口径 = 活跃文档 + 等待 GC 的软删文档（blob 仍在磁盘上）。
      const row = db.prepare(
        `SELECT COALESCE(SUM(size_bytes), 0) AS bytes FROM space_documents
         WHERE space_id = ? AND owner_user_id = ?
           AND (deleted_at IS NULL OR purge_after > ?)`,
      ).get(spaceId, ownerUserId, new Date().toISOString()) as { bytes: number } | undefined
      return Number(row?.bytes ?? 0)
    },

    countsForQuota(spaceId: string, ownerUserId: string): number {
      const row = db.prepare(
        `SELECT COUNT(*) AS n FROM space_documents
         WHERE space_id = ? AND owner_user_id = ?
           AND (deleted_at IS NULL OR purge_after > ?)`,
      ).get(spaceId, ownerUserId, new Date().toISOString()) as { n: number } | undefined
      return Number(row?.n ?? 0)
    },

    // ===== 版本 / 分块 =====
    insertVersion(input: {
      documentId: string
      version: number
      contentSha256: string
      parser: string
      parserVersion: string
      charCount: number
      pageCount: number
      status?: string
      errorCode?: string | null
    }): SpaceDocumentVersionRow {
      const id = randomUUID()
      const at = now()
      db.prepare(
        `INSERT INTO space_document_versions(id, document_id, version, content_sha256, parser, parser_version,
           char_count, page_count, status, error_code, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(id, input.documentId, input.version, input.contentSha256, input.parser, input.parserVersion,
        input.charCount, input.pageCount, input.status ?? 'ready', input.errorCode ?? null, at)
      return db.prepare(`SELECT * FROM space_document_versions WHERE id = ?`).get(id) as unknown as SpaceDocumentVersionRow
    },

    listVersions(documentId: string): SpaceDocumentVersionRow[] {
      return db.prepare(
        `SELECT id, document_id AS documentId, version, content_sha256 AS contentSha256, parser, parser_version AS parserVersion,
                char_count AS charCount, page_count AS pageCount, status, error_code AS errorCode, created_at AS createdAt
         FROM space_document_versions WHERE document_id = ? ORDER BY version DESC`,
      ).all(documentId) as unknown as SpaceDocumentVersionRow[]
    },

    deleteChunksForDocument(documentId: string): void {
      this.deleteVectorsForDocument(documentId)
      db.prepare(`DELETE FROM space_chunks WHERE document_id = ?`).run(documentId)
    },

    insertChunks(chunks: Array<Omit<SpaceChunkRow, 'rowid'>>): void {
      if (chunks.length === 0) return
      // FTS5 的 unicode61 不切中文：与记忆系统同规约，索引列存 CJK 单字切分副本，
      // 原文 content 保持可读（引用/注入展示用）。两列分离，展示时不会看到空格切分。
      const segment = (text: string): string => text.replace(/[\u4e00-\u9fff]+/g, run => ` ${run.split('').join(' ')} `)
      withTransaction(db, () => {
        const stmt = db.prepare(
          `INSERT INTO space_chunks(id, version_id, document_id, space_id, owner_user_id, workspace_id, chunk_index,
             heading_path, page_from, page_to, char_start, char_end, token_count, title, title_fts, content, content_fts, content_sha256)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        for (const c of chunks) {
          stmt.run(c.id, c.versionId, c.documentId, c.spaceId, c.ownerUserId, c.workspaceId, c.chunkIndex,
            c.headingPath, c.pageFrom, c.pageTo, c.charStart, c.charEnd, c.tokenCount,
            c.title, segment(c.title), c.content, segment(c.content), c.contentSha256)
        }
      })
    },

    listChunks(documentId: string): SpaceChunkRow[] {
      const rows = db.prepare(
        `SELECT rowid, * FROM space_chunks WHERE document_id = ? ORDER BY chunk_index`,
      ).all(documentId) as unknown as ChunkSqlRow[]
      return rows.map(toChunk)
    },

    /** 命中块的前后邻居（引用展开用；同文档、索引相邻）。 */
    chunksAround(spaceId: string, documentId: string, chunkIndex: number): SpaceChunkRow[] {
      const rows = db.prepare(
        `SELECT rowid, * FROM space_chunks
         WHERE space_id = ? AND document_id = ? AND chunk_index BETWEEN ? AND ?
         ORDER BY chunk_index`,
      ).all(spaceId, documentId, chunkIndex - 1, chunkIndex + 1) as unknown as ChunkSqlRow[]
      return rows.map(toChunk)
    },

    chunkById(spaceId: string, chunkId: string): SpaceChunkRow | null {
      const row = db.prepare(`SELECT rowid, * FROM space_chunks WHERE space_id = ? AND id = ?`).get(spaceId, chunkId) as ChunkSqlRow | undefined
      return row ? toChunk(row) : null
    },

    /** FTS 检索（只返回给定空间集合内的块；空间集合由服务端解析，绝不来自模型参数）。 */
    searchFts(spaceIds: string[], match: string, limit: number): Array<{ chunk: SpaceChunkRow, score: number }> {
      if (spaceIds.length === 0 || !match) return []
      const marks = spaceIds.map(() => '?').join(',')
      const rows = db.prepare(
        `SELECT c.rowid, c.*, bm25(space_chunks_fts) AS score
         FROM space_chunks_fts f JOIN space_chunks c ON c.rowid = f.chunk_rowid
         WHERE space_chunks_fts MATCH ? AND f.space_id IN (${marks})
         ORDER BY score LIMIT ?`,
      ).all(match, ...spaceIds, limit) as unknown as Array<ChunkSqlRow & { score: number }>
      return rows.map(r => ({ chunk: toChunk(r), score: Number(r.score) }))
    },

    // ===== 向量（懒建表；无扩展/维度不符时 honest false） =====
    ensureVec(dims: number): boolean {
      try {
        db.prepare(`CREATE VIRTUAL TABLE IF NOT EXISTS space_chunks_vec USING vec0(
          embedding float[${dims}], space_id TEXT partition key, +chunk_rowid INTEGER)`).run()
        const probe = db.prepare(`INSERT INTO space_chunks_vec(embedding, space_id, chunk_rowid) VALUES (?, ?, ?)`)
        probe.run(new Float32Array(dims), '__probe__', BigInt(-1))
        db.prepare(`DELETE FROM space_chunks_vec WHERE chunk_rowid = ?`).run(BigInt(-1))
        return true
      }
      catch {
        return false
      }
    },

    vecUpsert(spaceId: string, chunkRowid: number, embedding: Float32Array): boolean {
      try {
        db.prepare(`DELETE FROM space_chunks_vec WHERE chunk_rowid = ?`).run(BigInt(chunkRowid))
        db.prepare(`INSERT INTO space_chunks_vec(embedding, space_id, chunk_rowid) VALUES (?, ?, ?)`).run(embedding, spaceId, BigInt(chunkRowid))
        return true
      }
      catch {
        return false
      }
    },

    vecSearch(spaceId: string, query: Float32Array, k: number): Array<{ chunkRowid: number, distance: number }> {
      try {
        const rows = db.prepare(
          `SELECT chunk_rowid, distance FROM space_chunks_vec WHERE space_id = ? AND embedding MATCH ? AND k = ?`,
        ).all(spaceId, query, k) as Array<{ chunk_rowid: number | bigint, distance: number }>
        return rows.map(r => ({ chunkRowid: Number(r.chunk_rowid), distance: Number(r.distance) }))
      }
      catch {
        return []
      }
    },

    deleteVectorsForDocument(documentId: string): void {
      try {
        db.prepare(
          `DELETE FROM space_chunks_vec WHERE chunk_rowid IN (SELECT rowid FROM space_chunks WHERE document_id = ?)`,
        ).run(documentId)
      }
      catch { /* 向量表不存在（未启用嵌入） */ }
    },

    chunksByRowids(spaceIds: string[], rowids: number[]): SpaceChunkRow[] {
      if (rowids.length === 0 || spaceIds.length === 0) return []
      const marks = rowids.map(() => '?').join(',')
      const spaceMarks = spaceIds.map(() => '?').join(',')
      const rows = db.prepare(
        `SELECT rowid, * FROM space_chunks WHERE rowid IN (${marks}) AND space_id IN (${spaceMarks})`,
      ).all(...rowids, ...spaceIds) as unknown as ChunkSqlRow[]
      return rows.map(toChunk)
    },

    // ===== 解析任务 =====
    enqueueJob(input: { documentId: string, spaceId: string, ownerUserId: string, workspaceId: string }): ParseJobRow {
      const id = randomUUID()
      const at = now()
      db.prepare(
        `INSERT INTO parse_jobs(id, document_id, space_id, owner_user_id, workspace_id, status, created_at)
         VALUES (?, ?, ?, ?, ?, 'queued', ?)`,
      ).run(id, input.documentId, input.spaceId, input.ownerUserId, input.workspaceId, at)
      return toJob(db.prepare(`SELECT * FROM parse_jobs WHERE id = ?`).get(id) as ParseJobSqlRow)
    },

    claimNextJob(): ParseJobRow | null {
      const row = db.prepare(
        `UPDATE parse_jobs SET status = 'running', claimed_at = ?, attempts = attempts + 1
         WHERE id = (SELECT id FROM parse_jobs WHERE status = 'queued' ORDER BY created_at LIMIT 1)
           AND status = 'queued'
         RETURNING *`,
      ).get(now()) as ParseJobSqlRow | undefined
      return row ? toJob(row) : null
    },

    finishJob(id: string, status: 'done' | 'failed', error?: { code?: string, detail?: string }): void {
      db.prepare(
        `UPDATE parse_jobs SET status = ?, error_code = ?, error_detail = ?, finished_at = ? WHERE id = ?`,
      ).run(status, error?.code ?? null, error?.detail ?? null, now(), id)
    },

    /** 进程重启恢复：running 超时（15 分钟）的任务回到队列或标记失败。 */
    requeueStaleJobs(staleBeforeIso: string, maxAttempts: number): number {
      const retry = db.prepare(
        `UPDATE parse_jobs SET status = 'queued', claimed_at = NULL
         WHERE status = 'running' AND claimed_at IS NOT NULL AND claimed_at < ? AND attempts < ?`,
      ).run(staleBeforeIso, maxAttempts)
      const fail = db.prepare(
        `UPDATE parse_jobs SET status = 'failed', error_code = 'TIMEOUT', error_detail = '解析超时', finished_at = ?
         WHERE status = 'running' AND claimed_at IS NOT NULL AND claimed_at < ? AND attempts >= ?`,
      ).run(now(), staleBeforeIso, maxAttempts)
      return Number(retry.changes) + Number(fail.changes)
    },

    getJob(id: string): ParseJobRow | null {
      const row = db.prepare(`SELECT * FROM parse_jobs WHERE id = ?`).get(id) as ParseJobSqlRow | undefined
      return row ? toJob(row) : null
    },

    listJobs(spaceId: string, ownerUserId: string, limit = 50): ParseJobRow[] {
      return (db.prepare(
        `SELECT * FROM parse_jobs WHERE space_id = ? AND owner_user_id = ? ORDER BY created_at DESC LIMIT ?`,
      ).all(spaceId, ownerUserId, Math.min(200, Math.max(1, limit))) as ParseJobSqlRow[]).map(toJob)
    },

    // ===== 会话覆盖 =====
    listOverrides(sessionId: string): SessionSpaceOverrideRow[] {
      const rows = db.prepare(
        `SELECT session_id AS sessionId, space_id AS spaceId, state, created_at AS createdAt
         FROM session_space_overrides WHERE session_id = ?`,
      ).all(sessionId) as unknown as SessionSpaceOverrideRow[]
      return rows
    },

    replaceOverrides(sessionId: string, entries: Array<{ spaceId: string, state: OverrideState }>, createdBy: string): void {
      withTransaction(db, () => {
        db.prepare(`DELETE FROM session_space_overrides WHERE session_id = ?`).run(sessionId)
        const at = now()
        const stmt = db.prepare(
          `INSERT INTO session_space_overrides(session_id, space_id, state, created_by, created_at) VALUES (?, ?, ?, ?, ?)`,
        )
        for (const e of entries) stmt.run(sessionId, e.spaceId, e.state, createdBy, at)
      })
    },

    /** GC：删除超过 purge_after 的软删文档（连同块/向量）与失去空间的孤儿行。 */
    purgeExpired(nowIso: string): number {
      const rows = db.prepare(
        `SELECT id, owner_user_id AS ownerUserId FROM space_documents
         WHERE deleted_at IS NOT NULL AND purge_after IS NOT NULL AND purge_after <= ?`,
      ).all(nowIso) as Array<{ id: string, ownerUserId: string }>
      for (const row of rows) {
        withTransaction(db, () => {
          this.deleteVectorsForDocument(row.id)
          db.prepare(`DELETE FROM space_chunks WHERE document_id = ?`).run(row.id)
          // 不依赖外键级联：GC 连接可能未开 foreign_keys。
          db.prepare(`DELETE FROM parse_jobs WHERE document_id = ?`).run(row.id)
          db.prepare(`DELETE FROM space_document_versions WHERE document_id = ?`).run(row.id)
          db.prepare(`DELETE FROM space_documents WHERE id = ?`).run(row.id)
        })
      }
      return rows.length
    },
  }
}

export type SpacesRepo = ReturnType<typeof createSpacesRepo>
