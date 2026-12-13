/**
 * 资料空间检索（R34）：每空间 FTS 单字榜 + 中文二元精度榜 + 向量 kNN，RRF 融合；
 * 跨空间按默认空间加权、每空间配额 5、按块内容去重，最后按预算截断。
 *
 * 作用域只来自 resolveSpaceScope；模型传入的 space_ids 只能是生效集的子集，
 * 越界 → denied（不猜测、不回退工作区 KB）。
 */
import type { EmbeddingProvider } from '../runtime/embedding-provider'
import { buildBigramQuery, buildMatchQuery } from '../runtime/memory/helpers'
import type { ResolvedSpaceScope } from './scope'
import type { SpaceChunkRow, SpaceDocumentRow, SpacesRepo } from './repo'

const RRF_K = 60
const FTS_POOL = 20
const VEC_K = 10
const PER_SPACE_QUOTA = 5
const DEFAULT_SPACE_WEIGHT = 1.2
const NORMAL_SPACE_WEIGHT = 1.0
const EXCERPT_CHARS = 320
const CONTEXT_BUDGET_CHARS = 1200

export type SpaceSearchStatus = 'ok' | 'no_hits' | 'not_ready' | 'denied' | 'unavailable' | 'space_unavailable'

export interface SpaceSearchHit {
  spaceId: string
  spaceName: string
  documentId: string
  documentName: string
  chunkIndex: number
  headingPath: string
  pageFrom: number | null
  pageTo: number | null
  excerpt: string
  contextBefore: string
  contextAfter: string
  ref: string
  score: number
}

export interface SpaceSearchResponse {
  status: SpaceSearchStatus
  hits: SpaceSearchHit[]
  spaces: Array<{ id: string, name: string, ready: number, total: number, isDefault: boolean }>
  /** 请求里出现但不在本会话生效集的 id（denied 时） */
  deniedSpaceIds: string[]
  query: string
}

export interface SpaceSearchOptions {
  repo: SpacesRepo
  scope: ResolvedSpaceScope
  query: string
  topK?: number
  spaceIds?: string[]
  embedder?: EmbeddingProvider | null
}

function normalizeExcerpt(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > EXCERPT_CHARS ? `${flat.slice(0, EXCERPT_CHARS)}…` : flat
}

export function citationRef(spaceId: string, documentId: string, chunkIndex: number): string {
  return `space:${spaceId}/doc:${documentId}#c${chunkIndex}`
}

export async function searchSpaces(options: SpaceSearchOptions): Promise<SpaceSearchResponse> {
  const { repo, scope } = options
  const query = options.query.trim()
  const topK = Math.min(8, Math.max(1, options.topK ?? 6))
  const summary = scope.effective.map((space) => {
    const counts = repo.counts(space.id, scope.ownerUserId)
    return { id: space.id, name: space.name, ready: counts.ready, total: counts.total, isDefault: space.isDefault }
  })
  if (scope.effective.length === 0) {
    return { status: 'space_unavailable', hits: [], spaces: summary, deniedSpaceIds: [], query }
  }
  const effectiveIds = new Set(scope.effective.map(space => space.id))
  const requested = options.spaceIds?.filter(id => typeof id === 'string' && id.trim() !== '')
  if (requested && requested.length > 0) {
    const denied = requested.filter(id => !effectiveIds.has(id))
    if (denied.length > 0) {
      return { status: 'denied', hits: [], spaces: summary, deniedSpaceIds: denied, query }
    }
  }
  const targetIds = requested && requested.length > 0 ? new Set(requested) : effectiveIds
  const readySpaces = scope.effective.filter(space => targetIds.has(space.id) && summary.find(item => item.id === space.id)!.ready > 0)
  if (readySpaces.length === 0) {
    return { status: 'not_ready', hits: [], spaces: summary, deniedSpaceIds: [], query }
  }
  if (!query) {
    return { status: 'no_hits', hits: [], spaces: summary, deniedSpaceIds: [], query }
  }

  const match = buildMatchQuery(query)
  const bigram = buildBigramQuery(query)
  let queryVector: Float32Array | null = null
  if (options.embedder) {
    try {
      const [vector] = options.embedder.embedQuery
        ? await options.embedder.embedQuery([query])
        : await options.embedder.embed([query])
      queryVector = vector ?? null
    }
    catch {
      queryVector = null
    }
  }

  const candBySpace = new Map<string, Array<{ chunk: SpaceChunkRow, score: number }>>()
  let searched = 0
  let failures = 0
  for (const space of readySpaces) {
    try {
      const local = new Map<number, { chunk: SpaceChunkRow, score: number }>()
      const add = (chunk: SpaceChunkRow, rank: number, weight: number): void => {
        const inc = weight / (RRF_K + rank + 1)
        const current = local.get(chunk.rowid)
        if (current) current.score += inc
        else local.set(chunk.rowid, { chunk, score: inc })
      }
      if (match) {
        repo.searchFts([space.id], match, FTS_POOL).forEach((hit, rank) => add(hit.chunk, rank, 1))
        if (bigram) repo.searchFts([space.id], bigram, FTS_POOL).forEach((hit, rank) => add(hit.chunk, rank, 1.4))
      }
      if (queryVector) {
        const knn = repo.vecSearch(space.id, queryVector, VEC_K)
        if (knn.length > 0) {
          const rows = repo.chunksByRowids([space.id], knn.map(item => item.chunkRowid))
          const byRowid = new Map(rows.map(row => [row.rowid, row]))
          knn.forEach((item, rank) => {
            const row = byRowid.get(item.chunkRowid)
            if (row) add(row, rank, 1)
          })
        }
      }
      const ranked = [...local.values()].sort((a, b) => b.score - a.score).slice(0, PER_SPACE_QUOTA)
      const max = ranked[0]?.score ?? 1
      const weight = space.isDefault ? DEFAULT_SPACE_WEIGHT : NORMAL_SPACE_WEIGHT
      candBySpace.set(space.id, ranked.map(item => ({ ...item, score: (item.score / max) * weight })))
      searched++
    }
    catch {
      failures++
    }
  }
  if (searched === 0 && failures > 0) {
    return { status: 'unavailable', hits: [], spaces: summary, deniedSpaceIds: [], query }
  }

  const merged = [...candBySpace.values()].flat().sort((a, b) => b.score - a.score)
  const seen = new Set<string>()
  const spaceById = new Map(scope.effective.map(space => [space.id, space]))
  const documentCache = new Map<string, SpaceDocumentRow | null>()
  const hits: SpaceSearchHit[] = []
  let contextBudget = CONTEXT_BUDGET_CHARS
  for (const candidate of merged) {
    if (hits.length >= topK) break
    const chunk = candidate.chunk
    const dedupeKey = `${chunk.documentId}:${chunk.contentSha256}`
    if (seen.has(dedupeKey)) continue
    seen.add(dedupeKey)
    const space = spaceById.get(chunk.spaceId)
    if (!space) continue
    let document = documentCache.get(chunk.documentId)
    if (document === undefined) {
      document = repo.getDocument(chunk.documentId, scope.ownerUserId)
      documentCache.set(chunk.documentId, document)
    }
    if (!document) continue
    const neighbors = repo.chunksAround(chunk.spaceId, chunk.documentId, chunk.chunkIndex)
    const before = neighbors.filter(row => row.chunkIndex < chunk.chunkIndex).map(row => row.content).join('\n')
    const after = neighbors.filter(row => row.chunkIndex > chunk.chunkIndex).map(row => row.content).join('\n')
    const beforeText = contextBudget > 0 ? before.slice(-Math.floor(contextBudget / 2)) : ''
    const afterText = contextBudget > 0 ? after.slice(0, Math.floor(contextBudget / 2)) : ''
    contextBudget = Math.max(0, contextBudget - beforeText.length - afterText.length)
    hits.push({
      spaceId: chunk.spaceId,
      spaceName: space.name,
      documentId: chunk.documentId,
      documentName: document.name,
      chunkIndex: chunk.chunkIndex,
      headingPath: chunk.headingPath,
      pageFrom: chunk.pageFrom,
      pageTo: chunk.pageTo,
      excerpt: normalizeExcerpt(chunk.content),
      contextBefore: beforeText,
      contextAfter: afterText,
      ref: citationRef(chunk.spaceId, chunk.documentId, chunk.chunkIndex),
      score: Number(candidate.score.toFixed(4)),
    })
  }
  return { status: hits.length > 0 ? 'ok' : 'no_hits', hits, spaces: summary, deniedSpaceIds: [], query }
}
