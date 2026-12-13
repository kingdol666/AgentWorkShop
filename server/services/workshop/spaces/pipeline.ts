/**
 * 解析管道：上传后入队 → 进程内 worker 领取 → 解析/分块/FTS/向量 → 状态回写。
 *
 * - 失败必须显性：ParseError 的 code 原样落库（UNSUPPORTED_TYPE/ENCRYPTED_PDF/
 *   NO_TEXT_LAYER/EMPTY_DOCUMENT/PARSE_FAILED/TIMEOUT），文档不进检索。
 * - 向量是增强：provider 不可用/维度不符时退化为纯 FTS，解析仍成功。
 * - 并发：单进程内串行（running 闸），多实例部署时由 parse_jobs 的 claimed_at+attempts 兜底。
 */
import { randomUUID } from 'node:crypto'
import type { EmbeddingProvider } from '../runtime/embedding-provider'
import { getEmbeddingProvider } from '../runtime/embedding-provider'
import { ParseError, type ParsedDocument } from './parse/types'
import { chunkSections, parseDocument, type TextChunk } from './parse'
import { readSpaceBlob } from './storage'
import type { ParseJobRow, SpaceDocumentRow, SpacesRepo } from './repo'

export interface SpacesPipelineOptions {
  repo: SpacesRepo
  dataDir?: string
  /** 显式注入（测试）；undefined = 按运行时配置解析；null = 强制纯 FTS */
  embedder?: EmbeddingProvider | null
  timeoutMs?: number
  onEvent?: (event: { kind: 'parse_done' | 'parse_failed', documentId: string, code?: string }) => void
}

export interface ParseOutcome {
  ok: boolean
  code?: string
  chunks?: number
  charCount?: number
  pageCount?: number
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new ParseError('TIMEOUT', `解析超时（>${Math.round(ms / 1000)}s）`)), ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (err) => {
        clearTimeout(timer)
        reject(err)
      },
    )
  })
}

export function createSpacesPipeline(options: SpacesPipelineOptions) {
  const { repo } = options
  const timeoutMs = options.timeoutMs ?? 60_000
  let running = false

  function resolveEmbedder(): EmbeddingProvider | null {
    if (options.embedder !== undefined) return options.embedder
    try {
      return getEmbeddingProvider()
    }
    catch {
      return null
    }
  }

  async function embedChunks(document: SpaceDocumentRow, chunks: TextChunk[], embedder: EmbeddingProvider | null): Promise<boolean> {
    if (!embedder || chunks.length === 0) return false
    let dims = embedder.dims()
    try {
      if (!dims) {
        const [probe] = await embedder.embed([chunks[0]!.content])
        dims = probe?.length ?? null
      }
      if (!dims) return false
      if (!repo.ensureVec(dims)) return false
      const rows = repo.listChunks(document.id)
      const rowidByIndex = new Map(rows.map(row => [row.chunkIndex, row.rowid]))
      const batchSize = 16
      for (let start = 0; start < chunks.length; start += batchSize) {
        const batch = chunks.slice(start, start + batchSize)
        const vectors = await embedder.embed(batch.map(chunk => chunk.content))
        batch.forEach((chunk, offset) => {
          const vector = vectors[offset]
          const rowid = rowidByIndex.get(chunk.index)
          if (vector && rowid !== undefined) repo.vecUpsert(document.spaceId, rowid, vector)
        })
      }
      return true
    }
    catch {
      // 向量失败不拖垮解析：FTS 仍可用，健康面板会显示向量不可用
      return false
    }
  }

  /** 解析单个文档（首次入库与重新解析共用）。 */
  async function processDocument(documentId: string, ownerUserId: string): Promise<ParseOutcome> {
    const document = repo.requireDocument(documentId, ownerUserId)
    repo.updateDocument(document.id, ownerUserId, { status: 'parsing', errorCode: null, errorDetail: null })
    let parsed: ParsedDocument
    try {
      const bytes = readSpaceBlob(document.blobPath, options.dataDir)
      parsed = await withTimeout(parseDocument(document.ext, bytes), timeoutMs)
    }
    catch (err) {
      const code = err instanceof ParseError ? err.code : 'PARSE_FAILED'
      const detail = (err instanceof Error ? err.message : String(err)).slice(0, 500)
      // 重新解析失败不能摧毁已在用的旧索引：保留旧 chunks/向量，状态回到 ready，
      // 只记录失败原因；首次解析失败才进入 failed（不参与检索）。
      if (document.chunkCount > 0) {
        repo.updateDocument(document.id, ownerUserId, {
          status: 'ready', errorCode: code, errorDetail: detail,
        })
      }
      else {
        repo.deleteChunksForDocument(document.id)
        repo.updateDocument(document.id, ownerUserId, {
          status: 'failed', chunkCount: 0, errorCode: code, errorDetail: detail,
        })
      }
      options.onEvent?.({ kind: 'parse_failed', documentId: document.id, code })
      return { ok: false, code }
    }
    const totalChars = parsed.sections.reduce((sum, section) => sum + section.text.length, 0)
    if (totalChars > 20_000_000) {
      const detail = '文本量超出限制（20M 字符）'
      if (document.chunkCount > 0) {
        repo.updateDocument(document.id, ownerUserId, { status: 'ready', errorCode: 'PARSE_FAILED', errorDetail: detail })
      }
      else {
        repo.deleteChunksForDocument(document.id)
        repo.updateDocument(document.id, ownerUserId, { status: 'failed', chunkCount: 0, errorCode: 'PARSE_FAILED', errorDetail: detail })
      }
      return { ok: false, code: 'PARSE_FAILED' }
    }
    const chunks = chunkSections(parsed.sections, document.name)
    if (chunks.length === 0) {
      if (document.chunkCount > 0) {
        repo.updateDocument(document.id, ownerUserId, {
          status: 'ready', errorCode: 'EMPTY_DOCUMENT', errorDetail: '重新解析没有可索引的文本（旧索引保留）',
        })
      }
      else {
        repo.updateDocument(document.id, ownerUserId, {
          status: 'failed', chunkCount: 0, errorCode: 'EMPTY_DOCUMENT', errorDetail: '没有可索引的文本',
        })
      }
      options.onEvent?.({ kind: 'parse_failed', documentId: document.id, code: 'EMPTY_DOCUMENT' })
      return { ok: false, code: 'EMPTY_DOCUMENT' }
    }
    // 版本号由已有版本推导：首次=1，重新解析递增（unique(document_id, version)）。
    const versionNumber = (repo.listVersions(document.id)[0]?.version ?? 0) + 1
    const version = repo.insertVersion({
      documentId: document.id,
      version: versionNumber,
      contentSha256: document.contentSha256,
      parser: parsed.parser,
      parserVersion: parsed.parserVersion,
      charCount: chunks.reduce((sum, chunk) => sum + chunk.content.length, 0),
      pageCount: parsed.pageCount,
    })
    repo.deleteChunksForDocument(document.id)
    repo.insertChunks(chunks.map(chunk => ({
      id: randomUUID(),
      versionId: version.id,
      documentId: document.id,
      spaceId: document.spaceId,
      ownerUserId,
      workspaceId: document.workspaceId,
      chunkIndex: chunk.index,
      headingPath: chunk.headingPath,
      pageFrom: chunk.pageFrom,
      pageTo: chunk.pageTo,
      charStart: chunk.charStart,
      charEnd: chunk.charEnd,
      tokenCount: chunk.tokenCount,
      title: chunk.title,
      content: chunk.content,
      contentSha256: `${document.contentSha256}:${chunk.index}`,
    })))
    const charCount = chunks.reduce((sum, chunk) => sum + chunk.content.length, 0)
    repo.updateDocument(document.id, ownerUserId, {
      status: 'ready', chunkCount: chunks.length, charCount, pageCount: parsed.pageCount,
      version: versionNumber, errorCode: null, errorDetail: null,
    })
    await embedChunks(document, chunks, resolveEmbedder())
    options.onEvent?.({ kind: 'parse_done', documentId: document.id })
    return { ok: true, chunks: chunks.length, charCount, pageCount: parsed.pageCount }
  }

  async function processNextJob(): Promise<boolean> {
    if (running) return false
    const job = repo.claimNextJob()
    if (!job) return false
    running = true
    try {
      const outcome = await processDocument(job.documentId, job.ownerUserId)
      repo.finishJob(job.id, outcome.ok ? 'done' : 'failed', outcome.ok ? undefined : { code: outcome.code, detail: '解析失败' })
      return true
    }
    catch (err) {
      repo.finishJob(job.id, 'failed', { code: 'PARSE_FAILED', detail: (err instanceof Error ? err.message : String(err)).slice(0, 500) })
      return true
    }
    finally {
      running = false
    }
  }

  /** 测试/验收用：把队列跑空（有上限，防死循环）。 */
  async function drain(max = 20): Promise<number> {
    let processed = 0
    while (processed < max) {
      const did = await processNextJob()
      if (!did) break
      processed++
    }
    return processed
  }

  /** 请求内快速通道：直接解析已入队文档（不等待 worker 调度）。 */
  async function processQueued(document: SpaceDocumentRow, job: ParseJobRow): Promise<ParseOutcome> {
    const outcome = await processDocument(document.id, document.ownerUserId)
    repo.finishJob(job.id, outcome.ok ? 'done' : 'failed', outcome.ok ? undefined : { code: outcome.code, detail: '解析失败' })
    return outcome
  }

  /**
   * 后台唤醒（不阻塞请求）。单次 kick 只调度一个泵，泵自身把队列跑空：
   * 否则第二个上传在第一个解析期间 kick 会因 running 闸直接返回，job 永久滞留。
   */
  let draining = false
  function kick(): void {
    if (draining) return
    draining = true
    setTimeout(() => {
      void (async () => {
        try {
          while (await processNextJob()) { /* 队列跑空 */ }
        }
        finally {
          draining = false
        }
      })()
    }, 0)
  }

  return { processDocument, processNextJob, processQueued, drain, kick }
}

export type SpacesPipeline = ReturnType<typeof createSpacesPipeline>
