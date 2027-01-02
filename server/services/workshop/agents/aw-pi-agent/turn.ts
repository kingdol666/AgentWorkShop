/**
 * AwPiAgentImplTurn —— 回合执行与 steer。
 *
 * 与 omp 适配器同形：prompt 由共享 prompt-builder 组装（场景/名册/会话块仍随每回合文本进入），
 * 回合内事件的消费、50ms delta 合并、停滞看门狗与收口规则在这里实现。
 * 收口以 `agent_settled`（内核 prompt 落定）为准：artifact output + done 或显式 error。
 */
import type { AgentEvent, AgentRunContext, AgentRunRequest } from '../agent-interface'
import { parseSteerBanner, peerPrompt, supervisePrompt, systemManual, workerPrompt } from '../prompt-builder'
import { workshopSettings } from '../../settings'
import { createLogger } from '../../logger'
import { recordOmpAgentTeamToolEvent } from '../omp-agent/agentteam-audit'
import { recordSupervisionToolHistory } from '../omp-agent/supervision-history'
import { createTurnRunState, finalizeTurn, mapPiEvent } from './event-mapping'
import { AwPiAgentImplContext } from './context-governance'
import type { PiKernelEvent } from './types'
import { isDeepStrictEqual } from 'node:util'
import { AWPI_REPEATED_TOOL_FAILURE } from '../../types/task'

type Delta = Extract<AgentEvent, { kind: 'delta' }>['delta']

const AWPI_AUDIT_SOURCE = 'aw-pi-agent-adapter'
const log = createLogger('workshop.aw-pi')

export abstract class AwPiAgentImplTurn extends AwPiAgentImplContext {
  /** 实时注入：仅在内核正在流式输出时同轮排队；否则由信箱延迟处理 */
  async steer(text: string): Promise<'steer' | 'deferred'> {
    const banner = parseSteerBanner(text)
    if (banner) this.toolState.replyContext = banner
    const kernel = this.kernel
    if (!kernel || !this.turnActive || !kernel.isStreaming) return 'deferred'
    try {
      await kernel.steer(text)
      return 'steer'
    }
    catch {
      return 'deferred'
    }
  }

  protected async* workerTurn(request: AgentRunRequest, ctx: AgentRunContext): AsyncGenerator<AgentEvent, void, unknown> {
    const taskId = request.taskId ?? (request.message.metadata?.['x-aw-task-id'] as string | undefined)
    if (!taskId) return
    this.toolState.currentTaskId = taskId
    try {
      try {
        await this.ensureSession(ctx)
      }
      catch (err) {
        yield this.kernelFailureEvent(err)
        return
      }
      const prompt = workerPrompt({
        role: this.identityRole(),
        agentName: this.agentName,
        channelId: this.channelId,
        taskId,
        taskText: this.partsText(request.message),
        memory: request.memory,
        ctxPrefix: await this.contextPrefix(),
        manual: systemManual(),
      })
      yield* this.runTurn(prompt, taskId, ctx.signal)
    }
    finally {
      this.toolState.currentTaskId = null
    }
  }

  protected async* peerTurn(request: AgentRunRequest, ctx: AgentRunContext): AsyncGenerator<AgentEvent, void, unknown> {
    try {
      await this.ensureSession(ctx)
    }
    catch (err) {
      yield this.kernelFailureEvent(err)
      return
    }
    const msg = request.message
    const fromId = request.fromAgentId
      ?? (typeof msg.metadata?.['x-aw-from-label'] === 'string' ? msg.metadata['x-aw-from-label'] : undefined)
      ?? 'unknown'
    const requireReply = msg.metadata?.['x-aw-require-reply'] === 'true'
    const crossChannel = msg.metadata?.['x-aw-cross-channel'] === 'true'
    this.toolState.replyContext = requireReply && request.fromAgentId && !crossChannel
      ? { fromId: request.fromAgentId, messageId: msg.messageId }
      : null
    const prompt = peerPrompt({
      agentName: this.agentName,
      role: this.identityRole(),
      channelId: this.channelId,
      ctxPrefix: await this.contextPrefix(),
      manual: systemManual(),
      memory: request.memory,
      fromId,
      messageId: msg.messageId,
      requireReply,
      isReply: typeof msg.metadata?.['x-aw-in-reply-to'] === 'string',
      crossChannel,
      fromChannel: typeof msg.metadata?.['x-aw-from-channel'] === 'string' ? String(msg.metadata['x-aw-from-channel']) : '',
      msgText: this.partsText(msg),
    })
    yield* this.runTurn(prompt, undefined, ctx.signal)
  }

  /** supervise 用的整回合收集（BaseAgentImpl 模板方法的默认实现） */
  protected async collectTurnEvents(prompt: string, timeoutMs: number, signal?: AbortSignal): Promise<AgentEvent[]> {
    const events: AgentEvent[] = []
    for await (const e of this.runTurn(prompt, undefined, signal, timeoutMs)) {
      events.push(e)
      if (e.kind === 'error') break
    }
    return events
  }

  protected supervisionPromptFor(snapshot: Parameters<typeof supervisePrompt>[0]['snapshot'], ctx: AgentRunContext): Promise<string> {
    return this.contextPrefix().then(ctxPrefix => supervisePrompt({
      snapshot,
      agentName: this.agentName,
      channelId: this.channelId,
      ctxPrefix,
      manual: systemManual(),
      memory: ctx.memory,
    }))
  }

  protected noteToolEvent(event: PiKernelEvent, taskId?: string): void {
    recordOmpAgentTeamToolEvent(event, {
      agentId: this.selfAgentId,
      role: this.agentRole,
      channelId: this.channelId,
      taskId,
    }, AWPI_AUDIT_SOURCE)
    // 监督回合没有 workerTurn 的事件映射通道：工具调用直接写入活动根任务历史
    if (this.activeRootTaskId && this.workspace) {
      void recordSupervisionToolHistory(this.workspace, this.activeRootTaskId, event).catch((err) => {
        // 与 omp 路径同口径：历史写入失败可见（DB 忙/收口竞态不应静默吞掉）。
        log.warn(`[aw-pi/${this.selfAgentId}] supervise task-history write failed:`, err instanceof Error ? err.message : err)
      })
    }
  }

  private stallTimeoutMs(override?: number): number {
    const configured = override ?? this.config.promptTimeoutMs
    if (typeof configured === 'number' && Number.isFinite(configured) && configured > 0) return configured
    return Number(workshopSettings().harness_stall_timeout_ms) || 600_000
  }

  /** 一次内核回合：订阅事件 → 流式产出 → prompt 落定后收口 */
  protected async* runTurn(
    prompt: string,
    taskId: string | undefined,
    signal?: AbortSignal,
    timeoutMs?: number,
  ): AsyncGenerator<AgentEvent, void, unknown> {
    const kernel = this.kernel
    if (!kernel) {
      yield { kind: 'error', error: { code: 'AWPI_NOT_READY', message: 'aw-pi 内核会话未就绪' } }
      return
    }
    if (this.turnActive) {
      yield { kind: 'error', error: { code: 'AWPI_TURN_BUSY', message: 'aw-pi 上一回合尚未收口' } }
      return
    }

    const idleMs = this.stallTimeoutMs(timeoutMs)
    await this.contextGate('pre-prompt')
    this.prepareTurnTools()
    const state = createTurnRunState()
    const queue: AgentEvent[] = []
    let deltaBatch: Delta | null = null
    let lastFlushedMessageId: string | undefined
    let nextChunkIndex = 0
    let wake: (() => void) | null = null
    let pending = false
    let settled = false
    let stalled = false
    let promptError: unknown
    let idleTimer: ReturnType<typeof setTimeout> | null = null
    let deltaTimer: ReturnType<typeof setTimeout> | null = null
    let abortGuard: ReturnType<typeof setTimeout> | null = null

    const notify = (): void => {
      if (wake) {
        const fn = wake
        wake = null
        fn()
        return
      }
      // 等待者尚未登记：记下待发信号，下一次 wait() 立即返回（避免丢唤醒导致挂死）
      pending = true
    }
    const waitForEvent = (): Promise<void> => new Promise<void>((resolve) => {
      if (pending) {
        pending = false
        resolve()
        return
      }
      wake = resolve
    })
    const enqueue = (e: AgentEvent): void => {
      queue.push(e)
      notify()
    }
    const flushDelta = (): void => {
      if (deltaTimer) {
        clearTimeout(deltaTimer)
        deltaTimer = null
      }
      if (!deltaBatch) return
      const { messageId } = deltaBatch
      if (messageId) {
        if (messageId !== lastFlushedMessageId) nextChunkIndex = 0
        lastFlushedMessageId = messageId
        deltaBatch.chunkIndex = nextChunkIndex++
      }
      enqueue({ kind: 'delta', delta: deltaBatch })
      deltaBatch = null
    }
    const pushDelta = (delta: Delta): void => {
      if (deltaBatch && (deltaBatch.runId !== delta.runId || deltaBatch.messageId !== delta.messageId)) flushDelta()
      if (deltaBatch) deltaBatch.text += delta.text
      else deltaBatch = { ...delta }
      deltaTimer ??= setTimeout(() => {
        deltaTimer = null
        flushDelta()
      }, 50)
      deltaTimer.unref?.()
    }
    const armIdle = (): void => {
      if (idleTimer) clearTimeout(idleTimer)
      idleTimer = setTimeout(onStall, idleMs)
      idleTimer.unref?.()
    }
    const stopTurn = (failure?: { code: string, message: string }): void => {
      if (settled || stalled) return
      stalled = true
      this.harnessRestartReason = 'TURN_STALLED'
      enqueue({
        kind: 'error',
        error: failure ?? {
          code: 'AWPI_TURN_STALLED',
          message: `回合停滞 ${Math.round(idleMs / 1000)}s 无内核事件，已中止并重建会话`,
        },
      })
      // 内核可能已僵死：直接丢弃并让下一回合重建
      this.killProcess()
      // abort/dispose 之后 prompt 通常立即落定；兜底 1s 强制收口
      abortGuard = setTimeout(() => {
        if (!settled) {
          settled = true
          notify()
        }
      }, 1_000)
      abortGuard.unref?.()
    }

    const onStall = (): void => stopTurn()
    const pendingArgs = new Map<unknown, unknown>()
    let previousFailure: unknown
    let repeats = 0
    const unsub = kernel.subscribe((event: PiKernelEvent) => {
      if (stalled) return
      armIdle()
      if (event.type === 'tool_execution_start') {
        pendingArgs.set(event.toolCallId, event.args)
        this.toolCallsInFlight += 1
        this.noteToolEvent(event, taskId)
      }
      else if (event.type === 'tool_execution_end') {
        this.toolCallsInFlight = Math.max(0, this.toolCallsInFlight - 1)
        this.noteToolEvent(event, taskId)
        const args = event.args ?? pendingArgs.get(event.toolCallId)
        pendingArgs.delete(event.toolCallId)
        // Scope to consecutive failures in this turn. A new argument, outcome or success resets it.
        if (event.isError === true && args != null && event.toolName && (event.result ?? event.output) != null) {
          const failure = [event.toolName, args, event.result ?? event.output]
          repeats = isDeepStrictEqual(previousFailure, failure) ? repeats + 1 : 1
          previousFailure = failure
        }
        else {
          repeats = 0
          previousFailure = undefined
        }
      }
      const mapped = mapPiEvent(event, { state, channelId: this.channelId, taskId })
      this.streaming = state.streaming
      for (const e of mapped) {
        if (e.kind === 'delta') pushDelta(e.delta)
        else {
          // Preserve wire order when a tool or assistant-final frame overtakes the batch timer.
          flushDelta()
          enqueue(e)
        }
      }
      if (repeats >= 4) {
        stopTurn({ code: AWPI_REPEATED_TOOL_FAILURE, message: `工具 ${event.toolName} 使用相同参数连续失败 4 次，已停止自动重试。请核对之前操作的结果及调用条件。` })
      }
    })

    const onAbort = (): void => {
      void kernel.abort().catch(() => {})
      abortGuard ??= setTimeout(() => {
        if (!settled) {
          settled = true
          notify()
        }
      }, 5_000)
      abortGuard.unref?.()
    }

    this.turnActive = true
    this.streaming = false
    armIdle()
    if (signal?.aborted) onAbort()
    else signal?.addEventListener('abort', onAbort, { once: true })

    kernel.prompt(prompt, signal).then(
      () => {
        settled = true
        notify()
      },
      (err: unknown) => {
        promptError = err
        settled = true
        notify()
      },
    )

    try {
      for (;;) {
        if (queue.length === 0) {
          if (settled) break
          await waitForEvent()
          continue
        }
        yield queue.shift()!
      }
      flushDelta()
      while (queue.length > 0) yield queue.shift()!
      if (stalled) {
        yield { kind: 'done', final: taskId ? { taskId } : undefined }
        return
      }
      for (const event of finalizeTurn({ taskId, state, lastAssistant: kernel.lastAssistant(), promptError, contextUsage: kernel.getContextUsage() })) {
        yield event
      }
    }
    finally {
      if (idleTimer) clearTimeout(idleTimer)
      if (deltaTimer) clearTimeout(deltaTimer)
      if (abortGuard) clearTimeout(abortGuard)
      signal?.removeEventListener('abort', onAbort)
      unsub()
      this.clearTurnTools()
      this.turnActive = false
      this.streaming = false
      this.toolCallsInFlight = 0
    }
  }
}
