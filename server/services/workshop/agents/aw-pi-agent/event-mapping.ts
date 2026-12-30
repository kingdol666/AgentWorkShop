/**
 * pi 内核事件 → 平台 AgentEvent 的纯映射（无副作用，便于单测）。
 *
 * 与 omp 适配器的产物保持同形：助手文本走 delta（流式 UX）+ 终态 output 工件；
 * 工具调用发 🔧 文本行并并行挂 AgentBlock v1 结构块；供应商失败映射为 error，
 * 错误码前缀 AWPI_。回合收口以 agent_settled 为准（pi 在 agent_end 后仍可能重试）。
 */
import { randomUUID } from 'node:crypto'
import type { AgentEvent } from '../agent-interface'
import type { A2AMessage } from '../../types/a2a'
import { AWPI_OUTPUT_LIMIT } from '../../types/task'
import { toolArgsPreview } from '../prompt-builder'
import { isPlanTool, toolCallFields, toolResultFields, toolStartTodos } from '../tool-block-fields'
import { toolFileEndFields, toolFileStartFields } from '../tool-block-files'
import { toolBlockDataPart } from '@/shared/agent-blocks'
import type { PiKernelAssistant, PiKernelEvent } from './types'

export interface TurnRunState {
  runId: string
  messageId?: string
  /** 当前是否有文本流在产出（steer 的送达依据） */
  streaming: boolean
  /** 本回合已产出的助手文本（诊断与兜底） */
  text: string
  /** 正文差额账本：contentIndex → 已流出长度 */
  sentByIndex: Map<number, number>
  /** 内核报告本回合被中止 */
  aborted: boolean
  /** 会话快照可能缺少刚结束的消息，以本回合最后一次助手 message_end 为准。 */
  lastAssistantStopReason?: string
}

export function createTurnRunState(): TurnRunState {
  return { runId: randomUUID(), streaming: false, text: '', sentByIndex: new Map(), aborted: false }
}

/** 参数预览：toolArgsPreview 产出 "(a, b)" 包裹形，块里去掉成对括号（与文本归一口径一致） */
function argsPreviewOf(argsText: string): string | null {
  if (!argsText) return null
  const inner = argsText.startsWith('(') && argsText.endsWith(')') ? argsText.slice(1, -1) : argsText
  return inner.slice(0, 200) || null
}

export function mapPiEvent(
  event: PiKernelEvent,
  input: { taskId?: string, state: TurnRunState, channelId: string },
): AgentEvent[] {
  const { state, channelId } = input
  switch (event.type) {
    case 'message_start': {
      if (event.message?.role === 'assistant') {
        state.lastAssistantStopReason = undefined
        state.messageId = undefined
        state.sentByIndex.clear()
      }
      return []
    }

    case 'message_update': {
      if (event.message && event.message.role !== 'assistant') return []
      const ev = event.assistantMessageEvent as
        | { type?: string, delta?: string, content?: string, contentIndex?: number }
        | undefined
      if (ev?.type === 'thinking_start') {
        return [{ kind: 'status', status: { state: 'WORKING', timestamp: new Date().toISOString(), phase: 'thinking_started' } }]
      }
      // 思考正文:逐 token 增量交给 runtime 聚合节流;end 标记思考段结束。
      if (ev?.type === 'thinking_delta') {
        const text = typeof ev.delta === 'string' ? ev.delta : typeof ev.content === 'string' ? ev.content : ''
        return text ? [{ kind: 'thinking', thinking: { text } }] : []
      }
      if (ev?.type === 'thinking_end') return [{ kind: 'thinking', thinking: { text: '', end: true } }]
      if (ev?.type === 'text_delta') {
        const text = ev.delta ?? ''
        const ci = typeof ev.contentIndex === 'number' ? ev.contentIndex : 0
        state.streaming = true
        state.sentByIndex.set(ci, (state.sentByIndex.get(ci) ?? 0) + text.length)
        state.text += text
        if (!text) return []
        const messageId = state.messageId ??= randomUUID()
        return [{ kind: 'delta', delta: { text, runId: state.runId, messageId } }]
      }
      if (ev?.type === 'text_end' && typeof ev.content === 'string') {
        const ci = typeof ev.contentIndex === 'number' ? ev.contentIndex : 0
        const sent = state.sentByIndex.get(ci) ?? 0
        if (ev.content.length > sent) {
          const chunk = ev.content.slice(sent)
          state.sentByIndex.set(ci, ev.content.length)
          state.streaming = true
          state.text += chunk
          const messageId = state.messageId ??= randomUUID()
          return [{ kind: 'delta', delta: { text: chunk, runId: state.runId, messageId } }]
        }
        return []
      }
      return []
    }

    case 'message_end': {
      state.streaming = false
      const msg = event.message
      if (msg?.role !== 'assistant') return []
      const streamedMessageId = state.messageId
      state.messageId = undefined
      state.sentByIndex.clear()
      // 流式片段仍可查看，但截断的消息不能被标记为完整的最终答复。
      state.lastAssistantStopReason = 'stopReason' in msg && typeof msg.stopReason === 'string' ? msg.stopReason : undefined
      if (state.lastAssistantStopReason === 'length') return []
      if (!Array.isArray(msg.content)) return []
      const text = (msg.content as Array<{ type?: string, text?: string }>)
        .filter(c => c.type === 'text')
        .map(c => c.text ?? '')
        .join('')
      if (!text) return []
      const messageId = streamedMessageId ?? randomUUID()
      const a2aMsg: A2AMessage = {
        messageId, contextId: channelId, role: 'ROLE_AGENT', parts: [{ text }],
        metadata: { 'x-aw-assistant-final': 'true' },
      }
      return [{
        kind: 'status',
        status: { state: 'WORKING', message: a2aMsg, timestamp: new Date().toISOString(), runId: state.runId, messageId },
      }]
    }

    case 'tool_execution_start': {
      const toolName = event.toolName ?? 'tool'
      const argsText = isPlanTool(toolName) ? '' : toolArgsPreview(event.args)
      const startLine = `🔧 ${toolName}${argsText}`
      return [{
        kind: 'status',
        status: {
          state: 'WORKING',
          message: {
            messageId: randomUUID(),
            contextId: channelId,
            role: 'ROLE_AGENT',
            parts: [
              { text: startLine },
              toolBlockDataPart({
                kind: 'agent.tool',
                v: 1,
                harness: 'aw-pi',
                tool: toolName,
                phase: 'start',
                ...toolCallFields(event.toolCallId),
                ...toolStartTodos(toolName, event.args),
                ...toolFileStartFields(toolName, event.args),
                argsPreview: argsPreviewOf(argsText),
                text: startLine,
              }),
            ],
          },
          timestamp: new Date().toISOString(),
        },
      }]
    }

    case 'tool_execution_end': {
      const toolName = event.toolName ?? 'tool'
      const isError = event.isError === true
      const fields = {
        ...toolResultFields(toolName, event.result ?? event.output, isError),
        ...toolFileEndFields(toolName, event.args, event.result ?? event.output, isError),
      }
      const summary = fields.resultPreview
      const endLine = `🔧 ${toolName} ${isError ? '❌ 失败' : '✅ 完成'}${summary ? ': ' + summary : ''}`
      return [{
        kind: 'status',
        status: {
          state: 'WORKING',
          message: {
            messageId: randomUUID(),
            contextId: channelId,
            role: 'ROLE_AGENT',
            parts: [
              { text: endLine },
              toolBlockDataPart({
                kind: 'agent.tool',
                v: 1,
                harness: 'aw-pi',
                tool: toolName,
                phase: 'end',
                status: isError ? 'error' : 'ok',
                ...toolCallFields(event.toolCallId),
                ...fields,
                errorText: null,
                text: endLine,
              }),
            ],
          },
          timestamp: new Date().toISOString(),
        },
      }]
    }

    case 'agent_settled': {
      state.streaming = false
      state.aborted = event.aborted === true
      return []
    }

    case 'agent_end': {
      state.streaming = false
      return []
    }

    default:
      return []
  }
}

/** 供应商失败的特征：pi 把错误挂在最后一条助手消息上（stopReason/errorMessage） */
export function llmFailureOf(assistant: PiKernelAssistant | null): { code: string, message: string } | null {
  if (!assistant) return null
  const hasError = assistant.stopReason === 'error' || typeof assistant.errorMessage === 'string'
  if (!hasError) return null
  const code = assistant.errorStatus != null ? `AWPI_LLM_${assistant.errorStatus}` : 'AWPI_LLM_ERROR'
  return { code, message: assistant.errorMessage ?? 'harness 回合以错误结束(无错误详情)' }
}

/** 回合收口：promptError → error；供应商失败 → error；否则 output 工件（有文本时）+ done */
export function finalizeTurn(input: {
  taskId?: string
  state: TurnRunState
  lastAssistant: PiKernelAssistant | null
  promptError?: unknown
}): AgentEvent[] {
  const done: AgentEvent = { kind: 'done', final: input.taskId ? { taskId: input.taskId } : undefined }
  if (input.promptError !== undefined) {
    const err = input.promptError
    return [{
      kind: 'error',
      error: {
        code: 'AWPI_PROMPT_FAILED',
        message: err instanceof Error ? err.message : String(err),
      },
    }]
  }
  if ((input.state.lastAssistantStopReason ?? input.lastAssistant?.stopReason) === 'length') {
    if (input.state.aborted) return [done]
    return [{
      kind: 'error',
      error: {
        code: AWPI_OUTPUT_LIMIT,
        message: '已达到模型输出上限，回复被截断。请先核对已执行的操作和保存的文件，再决定是否继续。',
      },
    }]
  }
  const failure = llmFailureOf(input.lastAssistant)
  if (failure) return [{ kind: 'error', error: failure }]
  if (input.state.aborted) return [done]
  const text = (input.lastAssistant?.text ?? input.state.text).trim()
  const events: AgentEvent[] = []
  if (text) {
    events.push({
      kind: 'artifact',
      artifact: { artifactId: randomUUID(), name: 'output', parts: [{ text }] },
      lastChunk: true,
      totalChunks: 1,
    })
  }
  events.push(done)
  return events
}
