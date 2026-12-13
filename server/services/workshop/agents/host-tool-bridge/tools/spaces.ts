/**
 * kb_space_search —— 只读资料空间检索（R34）。
 *
 * 时机契约（与 host-tools 描述一致）：
 *  - 用户指代附件/上传物、点名文件或资料空间、问"总结/对比/找条款/引用出处/有没有提到"时调用；
 *  - 问候、闲聊、能力/元问题、代码运维指令、通识问题不调用。
 * 作用域只由服务端会话绑定解析；模型传的 space_ids 只能是生效集子集（越界 → denied），
 * 绝不回退工作区 KB / kb_agent。每回合 ≤2 次（进程内 5 分钟窗口兜底）。
 */
import { getAmlRuntime } from '../../../aml/runtime'
import { createSpacesRepo } from '../../../spaces/repo'
import { resolveSpaceScope } from '../../../spaces/scope'
import { searchSpaces, type SpaceSearchResponse } from '../../../spaces/search'
import { getEmbeddingProvider } from '../../../runtime/embedding-provider'
import { currentExecutionScope } from '../../execution-scope'
import type { HostToolResult } from '../types'

const MAX_CALLS_PER_TURN = 2
const BUDGET_TTL_MS = 5 * 60_000
const budgets = new Map<string, { count: number, at: number }>()

function budgetKey(sessionId: string): string {
  try {
    const scope = currentExecutionScope()
    return `${sessionId}|${scope?.sourceMessageId ?? scope?.taskId ?? 'window'}`
  }
  catch {
    return `${sessionId}|window`
  }
}

function consumeBudget(sessionId: string): boolean {
  const key = budgetKey(sessionId)
  const now = Date.now()
  if (budgets.size > 500) {
    // 长进程防泄漏：惰性清理过期键（每次最多扫全部，500 上限内开销可忽略）
    for (const [entryKey, entry] of budgets) {
      if (now - entry.at > BUDGET_TTL_MS) budgets.delete(entryKey)
    }
  }
  const current = budgets.get(key)
  if (!current || now - current.at > BUDGET_TTL_MS) {
    budgets.set(key, { count: 1, at: now })
    return true
  }
  if (current.count >= MAX_CALLS_PER_TURN) return false
  current.count++
  return true
}

/** 测试/运维复位（不影响生产调用路径）。 */
export function resetSpaceSearchBudget(): void {
  budgets.clear()
}

function describeSpaces(result: SpaceSearchResponse): string {
  return result.spaces.map(s =>
    `- ${s.name}（就绪 ${s.ready}/${s.total}${s.isDefault ? ' · 默认' : ''}）`,
  ).join('\n')
}

function formatHits(result: SpaceSearchResponse): string {
  const lines = result.hits.map((hit) => {
    const location = [
      hit.headingPath ? `章节 ${hit.headingPath}` : '',
      hit.pageFrom ? `第 ${hit.pageFrom}${hit.pageTo && hit.pageTo !== hit.pageFrom ? `-${hit.pageTo}` : ''} 页` : '',
      `空间 ${hit.spaceName}`,
    ].filter(Boolean).join(' · ')
    const before = hit.contextBefore ? `（前文…${hit.contextBefore.slice(-160)}）` : ''
    const after = hit.contextAfter ? `（后文…${hit.contextAfter.slice(0, 160)}）` : ''
    return `[${hit.ref}] 《${hit.documentName}》${location ? ` — ${location}` : ''}\n${before}${hit.excerpt}${after}`
  })
  return lines.join('\n\n')
}

export async function handleKbSpaceSearch(
  args: Record<string, unknown>,
  channelId: string | undefined,
  sessionId?: string | null,
  overrides: { db?: import('node:sqlite').DatabaseSync, embedder?: import('../../../runtime/embedding-provider').EmbeddingProvider | null } = {},
): Promise<HostToolResult> {
  if (!channelId) return { text: '缺少频道上下文，无法检索资料空间', isError: true }
  if (!sessionId) return { text: '当前回合没有会话上下文，资料空间不可用；请改用工作区知识库工具。', isError: true }
  const query = typeof args.query === 'string' ? args.query.trim() : ''
  if (!query) return { text: 'query 不能为空', isError: true }
  const topK = typeof args.top_k === 'number' && Number.isFinite(args.top_k) ? Math.trunc(args.top_k) : undefined
  const spaceIds = Array.isArray(args.space_ids)
    ? args.space_ids.filter((id): id is string => typeof id === 'string' && id.trim() !== '').slice(0, 8)
    : undefined

  const db = overrides.db ?? getAmlRuntime().db
  const repo = createSpacesRepo(db)
  const resolution = resolveSpaceScope(db, repo, channelId, sessionId)
  if (resolution.kind === 'none') {
    return { text: '会话不存在或不属于该频道，资料空间不可用（未执行任何工作区 KB 回退）。', isError: true }
  }
  if (resolution.kind === 'unbound') {
    return { text: '当前会话未绑定工作区，资料空间不可用（未执行任何工作区 KB 回退）。', isError: true }
  }
  if (!consumeBudget(sessionId)) {
    return { text: `本回合资料空间检索已达上限（${MAX_CALLS_PER_TURN} 次）。请基于已有结果作答；如需更多请让用户缩小问题。`, isError: true }
  }

  let embedder = overrides.embedder ?? null
  if (overrides.embedder === undefined) {
    try {
      embedder = getEmbeddingProvider()
    }
    catch { embedder = null }
  }

  const result = await searchSpaces({
    repo,
    scope: resolution.scope,
    query,
    topK,
    ...(spaceIds && spaceIds.length > 0 ? { spaceIds } : {}),
    embedder,
  })

  const statusLine = `status=${result.status}; spaces=${result.spaces.length}; hits=${result.hits.length}`
  if (result.status === 'denied') {
    return {
      text: `status=denied\n请求的资料空间不在本会话生效集：${result.deniedSpaceIds.join(', ')}。\n可用空间:\n${describeSpaces(result)}\n不得改用工作区 KB 或其他资料空间。`,
      isError: true,
    }
  }
  if (result.status === 'space_unavailable') {
    const sharedNote = resolution.scope.shared && resolution.scope.droppedPrivate > 0
      ? `\n本会话已共享（≥2 位成员），${resolution.scope.droppedPrivate} 个私有资料空间已自动停用；如需在共享会话使用，请把空间可见性改为「工作区可见」。`
      : '\n请让用户在会话页的「资料空间」按钮中挂载资料空间。'
    return { text: `status=space_unavailable\n当前会话没有生效的资料空间。${sharedNote}`, isError: true }
  }
  if (result.status === 'not_ready') {
    return {
      text: `status=not_ready\n已绑定的资料空间还没有就绪文档（解析中或失败）:\n${describeSpaces(result)}\n请如实告诉用户资料仍在解析，或先基于通识回答并标注未使用资料。`,
    }
  }
  if (result.status === 'unavailable') {
    return { text: 'status=unavailable\n资料空间检索服务当前不可用，无法校验内容；不要编造引用。可提示用户稍后重试。', isError: true }
  }
  if (result.status === 'no_hits') {
    return {
      text: `status=no_hits\n未在已绑定的 ${result.spaces.length} 个资料空间就绪文档中检索到「${query}」。\n${describeSpaces(result)}\n请如实说明未找到，不要编造引用；可以换个关键词或询问用户是否要用通识回答。`,
    }
  }
  return {
    text: `${statusLine}\n资料空间检索结果（引用只允许使用下列 ref）:\n\n${formatHits(result)}`,
  }
}
