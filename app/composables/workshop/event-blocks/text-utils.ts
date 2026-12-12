/**
 * 文本口径与流文本构建:事件正文提取 / 统一化空白比较 / 落定折回关系。
 *
 * 注:`taskIdOf` / `foldRelation` / `textOf` 仅供本包内部模块
 * (clusterer / fold-stream)复用,不经门面 `../useEventBlocks` 导出。
 */
import type { AepAgentStatusMessage, AepEnvelope, AgentProcessPhase } from '#shared/workshop-protocol'
import type { EventBlock } from './types'

export function timestampMs(timestamp: string): number {
  // SQLite timestamps without an explicit offset are UTC as well.
  const at = timestamp.replace(' ', 'T')
  const ms = Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(at) ? at : `${at}Z`)
  return Number.isNaN(ms) ? 0 : ms
}

/** 统一化空白比较 */
export function normText(s: string): string {
  return s.replace(/\s+/g, ' ').trim()
}

/**
 * 纯标点/空白噪声(模型静默回合常见的 "." / "…" 流块)。
 * 只用于"整块无内容"的展示判定,不用于过滤正文里的标点。
 */
const NOISE_TEXT = /^[\s.。,…·、;；:：!?！？'"“”‘’`~\-—_/\\|*#()（）[\]【】<>《》]+$/u

export function isNoiseText(text: string): boolean {
  const trimmed = text.trim()
  return trimmed.length === 0 || NOISE_TEXT.test(trimmed)
}

/**
 * 过程块是否有可渲染正文(时间线渲染过滤的唯一口径)。
 *
 * - status:只有 phase 标记或纯标点文本 → 无正文(否则留一行空头 + 空 body);
 * - thinking:快照为空/纯标点 → 无正文;
 * - stream:delta 累计为空/纯标点 → 无正文。
 * 其它类别恒有正文。数据层不丢帧,只在呈现层隐藏。
 */
export function blockHasVisibleContent(block: EventBlock): boolean {
  if (block.kind === 'status') {
    return block.events.some(event => !statusPhaseOf(event)
      && !isNoiseText(String((event.payload as { text?: string }).text ?? '')))
  }
  if (block.kind === 'thinking') return !isNoiseText(block.overrideText ?? '')
  if (block.kind === 'stream') return !isNoiseText(buildStreamText(block))
  return true
}

/** 任务语义类的 taskId(信封 taskId 优先) */
export function taskIdOf(e: AepEnvelope): string | null {
  if (e.taskId) return e.taskId
  switch (e.type) {
    case 'task.status':
    case 'task.progress':
    case 'task.paused':
    case 'task.resumed':
      return String((e.payload as { taskId?: string }).taskId ?? '') || null
    case 'a2a.artifact':
      return String((e.payload as { taskId?: string }).taskId ?? '') || null
    default:
      return null
  }
}

export function statusPhaseOf(e: AepEnvelope): AgentProcessPhase | undefined {
  if (e.type !== 'agent.status.message') return
  const phase = (e.payload as AepAgentStatusMessage).phase
  return phase === 'thinking_started' ? phase : undefined
}

export function isAssistantFinal(e: AepEnvelope): boolean {
  return e.type === 'agent.status.message' && (e.payload as { assistantFinal?: true }).assistantFinal === true
}

export function streamScope(e: AepEnvelope): string {
  return JSON.stringify([e.channelId ?? null, e.sessionId ?? null, e.agentId ?? null, taskIdOf(e)])
}

export function assistantOutputKey(e: AepEnvelope): string | undefined {
  if (e.type !== 'agent.delta' && !isAssistantFinal(e)) return undefined
  const { runId, messageId } = e.payload as { runId?: string, messageId?: string }
  if (typeof runId === 'string' && runId && typeof messageId === 'string' && messageId) {
    return JSON.stringify([streamScope(e), runId, messageId])
  }
}

/** A terminal task closes its assignee's stream, never the actor's other work. */
export function streamBoundary(e: AepEnvelope): { agentId: string, taskId: string | null } | null {
  if (e.type === 'task.status') {
    const payload = e.payload as { state?: string, assigneeId?: string, taskId?: string }
    const taskId = taskIdOf(e)
    const agentId = payload.assigneeId ?? e.agentId
    if (agentId && taskId && ['COMPLETED', 'FAILED', 'CANCELED', 'BLOCKED'].includes(payload.state ?? '')) return { agentId, taskId }
  }
  const payload = e.payload as { state?: string, agentId?: string, taskId?: string }
  const agentId = e.agentId ?? payload.agentId
  if (!agentId) return null
  if (e.type === 'agent.interrupted' || e.type === 'error') return { agentId, taskId: e.taskId ?? payload.taskId ?? null }
  if (e.type === 'agent.status' && ['idle', 'stopped', 'error', 'failed'].includes(payload.state ?? '')) {
    return { agentId, taskId: e.taskId ?? null }
  }
  return null
}

/** 落定文本与累计水路的关系 */
export function foldRelation(trail: string, short: string): 'dup' | 'extend' | 'none' {
  const t = trail.trim()
  const s = short.trim()
  if (!t || !s) return 'none'
  if (t === s || normText(t) === normText(s)) return 'dup'
  if (s.startsWith(t)) return 'extend'
  return 'none'
}

/** 事件正文(delta/status.text/message.parts/artifact.parts) */
export function textOf(e: AepEnvelope): string {
  switch (e.type) {
    case 'agent.delta':
      return String((e.payload as { delta?: string }).delta ?? '')
    case 'agent.status.message':
      return String((e.payload as { text?: string }).text ?? '')
    case 'agent.message':
    case 'a2a.message': {
      const parts = (e.payload as { parts?: Array<{ text?: string }> }).parts ?? []
      return parts.map(p => p.text ?? '').join('\n')
    }
    case 'a2a.artifact': {
      const ap = (e.payload as { artifact?: { parts?: Array<{ text?: string }> } }).artifact?.parts ?? []
      return ap.map(p => p.text ?? '').join('\n')
    }
    default:
      return ''
  }
}

/** 流块的最终可见文本(delta 累计;落定帧不重复该文) */
export function buildStreamText(block: EventBlock): string {
  if (block.overrideText) return block.overrideText
  let acc = ''
  for (const e of block.events) {
    if (e.type === 'agent.delta') {
      acc += textOf(e)
      continue
    }
    // Legacy intermediate status has no assistant body.
    if (e.type === 'agent.status.message' && !isAssistantFinal(e)) continue
    if (e.type === 'agent.message' || isAssistantFinal(e)) {
      const t = textOf(e).trim()
      if (t) acc = `${acc ? `${acc}\n` : ''}${t}`
      continue
    }
    // 任务落定 / 交付物不自成为流文本
  }
  return acc
}

/**
 * 打字光标可见性(空光标闪烁修复的权威语义):
 * 仅当"已有文本 &&(流式未落定 || 揭示未追平)"时显示;空文本块绝不显示光标。
 */
export function streamCursorVisible(fullLen: number, visibleLen: number, streaming: boolean): boolean {
  return fullLen > 0 && (streaming || visibleLen < fullLen)
}
