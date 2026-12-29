import { reactive } from 'vue'
import { isInternalAgentStatus, type AgentToolBlock } from '#shared/agent-blocks'
import type { AepEnvelope } from '#shared/workshop-protocol'
import type { EventBlock } from './types'
import { classifyEvent } from './classify'
import { pendingLegacyCalls, projectToolCalls, toolFrame } from './tool-calls'
import { assistantOutputKey, foldRelation, isAssistantFinal, normText, statusPhaseOf, streamScope, streamBoundary, taskIdOf, textOf } from './text-utils'

interface StreamTrack {
  text: string
  pieces: EventBlock[]
  ended?: boolean
  interrupted?: boolean
}

interface KeyedOutput {
  block: EventBlock
  lastSeq: number
  finalSeq?: number
  nextIndex: number
  pending: Map<number, AepEnvelope>
}

/** Timeline, lanes and chat share the same stream assembly and settlement rules. */
export class BlockClusterer {
  private arr: EventBlock[] = []
  private last: EventBlock | null = null
  private lastScope = ''
  private tracks = new Map<string, StreamTrack>()
  private keyedStreams = new Map<string, KeyedOutput>()
  private activeStreams = new Map<EventBlock, AepEnvelope>()
  private finals = new Map<string, EventBlock>()
  private toolCalls = new Map<string, EventBlock>()
  private openTools = new Set<EventBlock>()
  /** 进行中的思考块(按 scope;快照帧持续覆盖正文,done 落定) */
  private thinkingBlocks = new Map<string, EventBlock>()
  // AEP v1 can publish the same tool operation as both a typed block and a status line.
  private toolTwin: { scope: string, text: string, legacy?: EventBlock } | null = null
  /** Per-task status row: lifecycle events may be separated by agent output, so they
   * must still land on the same task cluster instead of leaving a stale WORKING row. */
  private taskBlocks = new Map<string, EventBlock>()
  private trail = new Map<string, string>()
  private processed = 0
  private first: AepEnvelope | undefined
  private tail: AepEnvelope | undefined

  get blocks(): EventBlock[] {
    return this.arr
  }

  breakGroup(): void {
    this.last = null
    this.toolTwin = null
  }

  /** A reply may be rendered by the mailbox instead of being pushed as a stream. */
  endThinking(scope: string): void {
    const block = this.thinkingBlocks.get(scope)
    if (!block) return
    block.settled = true
    this.thinkingBlocks.delete(scope)
  }

  /** Chat removes a finished preview without rebuilding the other agents' blocks. */
  removeAgent(agentId: string, taskId?: string | null): void {
    const matches = (block: EventBlock) => block.agentId === agentId && (taskId === undefined || taskId === block.taskId)
    this.arr = this.arr.filter(block => !matches(block))
    for (const [scope, track] of this.tracks) {
      if (track.pieces[0] && matches(track.pieces[0])) this.tracks.delete(scope)
    }
    for (const [key, { block }] of this.keyedStreams) {
      if (!matches(block)) continue
      this.keyedStreams.delete(key)
      this.activeStreams.delete(block)
    }
    for (const [scope, block] of this.finals) {
      if (matches(block)) this.finals.delete(scope)
    }
    for (const [key, block] of this.toolCalls) {
      if (matches(block)) this.toolCalls.delete(key)
    }
    for (const block of this.openTools) {
      if (matches(block)) this.openTools.delete(block)
    }
    for (const [scope, block] of this.thinkingBlocks) {
      if (matches(block)) this.thinkingBlocks.delete(scope)
    }
    for (const [key, block] of this.taskBlocks) {
      if (matches(block)) this.taskBlocks.delete(key)
    }
    if (this.last && matches(this.last)) this.breakGroup()
  }

  reset(): void {
    this.arr = []
    this.breakGroup()
    this.lastScope = ''
    this.tracks.clear()
    this.keyedStreams.clear()
    this.activeStreams.clear()
    this.finals.clear()
    this.toolCalls.clear()
    this.openTools.clear()
    this.thinkingBlocks.clear()
    this.taskBlocks.clear()
    this.trail.clear()
    this.processed = 0
    this.first = undefined
    this.tail = undefined
  }

  sync(events: AepEnvelope[]): void {
    // History may insert rows in the middle even when the first event stays the same.
    if (events[0] !== this.first || events[this.processed - 1] !== this.tail) this.reset()
    for (let i = this.processed; i < events.length; i++) this.push(events[i]!)
    this.processed = events.length
    this.first = events[0]
    this.tail = events.at(-1)
  }

  push(e: AepEnvelope): void {
    if (e.type === 'channel.snapshot' || e.type === 'pong') return
    const kind = classifyEvent(e)
    const scope = streamScope(e)
    const agentId = e.agentId ?? null
    const taskId = taskIdOf(e)
    const groupScope = kind === 'task' && taskId ? streamScope({ ...e, agentId: undefined }) : scope
    const boundary = streamBoundary(e)
    const starting = e.type === 'agent.status' && (e.payload as { state?: string }).state === 'busy'
    if (boundary || starting) {
      const boundaryAgent = boundary?.agentId ?? agentId
      const boundaryTask = boundary?.taskId ?? taskId
      const inScope = (origin: AepEnvelope) => origin.channelId === e.channelId
        && (origin.sessionId ?? null) === (e.sessionId ?? null)
        && origin.agentId === boundaryAgent && (!boundaryTask || taskIdOf(origin) === boundaryTask)
      for (const [key, track] of this.tracks) {
        const origin = track.pieces[0]?.events[0]
        if (!origin || !inScope(origin)) continue
        if (boundary) {
          track.ended = true
          if (e.type === 'agent.interrupted') track.interrupted = true
          for (const piece of track.pieces) piece.settled = true
        }
        else if (track.ended) this.tracks.delete(key)
      }
      if (boundary) {
        for (const [block, origin] of this.activeStreams) {
          if (!inScope(origin)) continue
          block.settled = true
          this.activeStreams.delete(block)
        }
        for (const block of this.openTools) {
          if (!inScope(block.events[0]!)) continue
          block.settled = true
          this.openTools.delete(block)
        }
        for (const [key, block] of this.thinkingBlocks) {
          if (!inScope(block.events[0]!)) continue
          block.settled = true
          this.thinkingBlocks.delete(key)
        }
      }
      if (starting) {
        for (const [key, block] of this.toolCalls) {
          if (block.settled && inScope(block.events[0]!)) this.toolCalls.delete(key)
        }
        for (const [key, block] of this.finals) {
          if (inScope(block.events[0]!)) this.finals.delete(key)
        }
      }
      if (!boundary || kind !== 'task') this.last = null
    }

    // 思考快照:独立成块(不与文本/工具合并);任何非思考事件到达即结束当前思考段,
    // 防止 done 帧丢失时思考块永远停在"思考中"。
    if (kind === 'thinking') {
      this.pushThinking(e, scope)
      return
    }
    this.endThinking(scope)

    const text = textOf(e)
    if (kind === 'status' && isInternalAgentStatus(text)) return
    const tool = kind === 'tool' ? toolFrame(e) : null
    if (e.type === 'agent.block' && !tool) return
    const twin = this.toolTwin
    this.toolTwin = null
    if (tool && twin?.scope === scope && twin.text === tool.text.trim()) {
      if (e.type === 'agent.status.message' && !twin.legacy) return
      if (e.type === 'agent.block' && !tool.callId && twin.legacy) {
        twin.legacy.events.splice(-1, 1, e)
        twin.legacy.lastAt = e.at
        return
      }
    }
    const invocationKey = tool?.callId ? JSON.stringify([scope, tool.harness, tool.callId]) : null
    if (tool && e.type === 'agent.block') this.toolTwin = { scope, text: tool.text.trim() }
    if (tool?.phase === 'end') {
      const invocation = invocationKey ? this.toolCalls.get(invocationKey) : this.findLegacyInvocation(scope, tool)
      if (invocation) {
        invocation.events.push(e)
        invocation.lastAt = e.at
        this.settleCompletedTools(invocation)
        if (e.type === 'agent.status.message') this.toolTwin = { scope, text: tool.text.trim(), legacy: invocation }
        return
      }
      // Preserve the completion as a separate row if more than one call could own it.
      if (invocation === null) this.last = null
    }

    if (e.type === 'agent.delta' && !text) return
    if ((e.type === 'agent.status.message' || e.type === 'agent.message') && !text.trim() && !statusPhaseOf(e)) return

    const outputKey = assistantOutputKey(e)
    if (outputKey) {
      this.pushKeyedOutput(e, outputKey, scope, text)
      return
    }

    const isDelta = e.type === 'agent.delta'
    if (isDelta) {
      this.finals.delete(scope)
      if (this.tracks.get(scope)?.interrupted) this.tracks.delete(scope)
    }
    const track = this.tracks.get(scope)
    const assistantFinal = isAssistantFinal(e)
    const relay = e.type === 'agent.message'
      && (e.payload as { metadata?: Record<string, unknown> }).metadata?.['x-aw-relayed'] === 'true'
    const finalBlock = relay && !track ? this.finals.get(scope) : undefined
    if (finalBlock && normText(textOf(finalBlock.events.at(-1)!)) === normText(text)) {
      finalBlock.overrideText ??= textOf(finalBlock.events.at(-1)!)
      finalBlock.events.push(e)
      finalBlock.folded += 1
      finalBlock.lastAt = e.at
      this.finals.delete(scope)
      return
    }
    if (track && (assistantFinal
      || ((e.type === 'agent.message' || kind === 'status') && foldRelation(track.text, text) !== 'none'))) {
      const target = track.pieces.at(-1)!
      target.events.push(e)
      target.lastAt = e.at
      target.folded += 1
      target.overrideText = text
      for (const piece of track.pieces) {
        if (piece !== target) piece.coveredBy = target.id
      }
      this.seal(scope, track, text)
      if (assistantFinal) this.finals.set(scope, target)
      this.last = null
      return
    }

    // A standalone message is complete even if its text differs from the prior stream.
    // Ambiguous legacy status prose stays in its own row.
    if (track && e.type === 'agent.message') this.seal(scope, track)

    const adjacent = this.last && this.lastScope === groupScope && this.last.kind === kind
      && (agentId || (kind === 'task' && taskId))
      && (kind !== 'stream' || (isDelta && !this.last.settled))
      && (kind !== 'tool' || !this.last.settled)
    let block: EventBlock
    const taskKey = kind === 'task' && taskId ? `${groupScope}:${taskId}` : null
    const existingTask = taskKey ? this.taskBlocks.get(taskKey) : undefined
    if (adjacent && this.last) {
      block = this.last
      block.events.push(e)
      block.lastAt = e.at
    }
    else if (existingTask) {
      // A task keeps its lifecycle row even when output arrives between transitions.
      block = existingTask
      block.events.push(e)
      block.lastAt = e.at
      this.last = block
      this.lastScope = groupScope
    }
    else {
      const previous = this.trail.get(scope)
      block = reactive({
        id: `${e.channelId}:${e.seq}`,
        kind,
        agentId,
        taskId,
        events: [e],
        firstAt: e.at,
        lastAt: e.at,
        settled: kind === 'stream' && (!isDelta || track?.ended === true),
        folded: 0,
        overrideText: null,
        coveredBy: null,
        dupStream: kind === 'artifact' && !!previous && !!text && normText(previous) === normText(text),
      })
      this.arr.push(block)
      this.last = block
      this.lastScope = groupScope
    }
    if (taskKey) this.taskBlocks.set(taskKey, block)

    if (kind === 'tool') {
      if (tool?.phase === 'end') this.settleCompletedTools(block)
      else this.openTools.add(block)
    }
    if (tool && e.type === 'agent.status.message') this.toolTwin = { scope, text: tool.text.trim(), legacy: block }
    if (invocationKey && tool?.phase === 'start') this.toolCalls.set(invocationKey, block)

    if (isDelta) {
      const current = this.tracks.get(scope) ?? { text: '', pieces: [] }
      if (current.pieces.at(-1) !== block) current.pieces.push(block)
      current.text += text
      block.overrideText = (block.overrideText ?? '') + text
      this.tracks.set(scope, current)
    }
    else if (kind === 'stream') {
      this.trail.set(scope, text)
      if (assistantFinal) this.finals.set(scope, block)
    }
  }

  /**
   * 思考快照帧 → 思考块。payload.text 是累计快照(不是增量),直接覆盖 overrideText;
   * `done` 落定当前段。同一 scope 的连续快照合并为一个块,段间由中间事件(done/工具)切开。
   */
  private pushThinking(e: AepEnvelope, scope: string): void {
    const payload = e.payload as { text?: string, done?: boolean }
    const text = String(payload.text ?? '')
    const done = payload.done === true
    const block = this.thinkingBlocks.get(scope)
    if (!block) {
      const created = reactive<EventBlock>({
        id: `${e.channelId}:${e.seq}`,
        kind: 'thinking',
        agentId: e.agentId ?? null,
        taskId: taskIdOf(e),
        events: [e],
        firstAt: e.at,
        lastAt: e.at,
        settled: done,
        folded: 0,
        overrideText: text,
        coveredBy: null,
        dupStream: false,
      })
      this.arr.push(created)
      if (!done) this.thinkingBlocks.set(scope, created)
      this.last = null
      return
    }
    block.events.push(e)
    block.lastAt = e.at
    if (text) block.overrideText = text
    if (done) {
      block.settled = true
      this.thinkingBlocks.delete(scope)
    }
    this.last = null
  }

  private pushKeyedOutput(e: AepEnvelope, key: string, scope: string, text: string): void {
    const final = isAssistantFinal(e)
    let output = this.keyedStreams.get(key)
    if (!output) {
      const block = reactive<EventBlock>({
        id: key,
        kind: 'stream',
        agentId: e.agentId ?? null,
        taskId: taskIdOf(e),
        events: [],
        firstAt: e.at,
        lastAt: e.at,
        settled: false,
        folded: 0,
        overrideText: null,
        coveredBy: null,
        dupStream: false,
      })
      output = { block, lastSeq: -1, nextIndex: 0, pending: new Map() }
      this.arr.push(block)
      this.keyedStreams.set(key, output)
      this.activeStreams.set(block, e)
      this.breakGroup()
    }
    const { block } = output
    if (final) {
      if (e.seq <= (output.finalSeq ?? -1)) return
      output.finalSeq = e.seq
      output.pending.clear()
      block.events.push(e)
      block.overrideText = text
      block.settled = true
      this.activeStreams.delete(block)
      this.trail.set(scope, text)
      this.finals.set(scope, block)
      this.breakGroup()
    }
    else {
      if (output.finalSeq !== undefined) return
      const { chunkIndex } = e.payload as { chunkIndex?: number }
      if (typeof chunkIndex === 'number' && Number.isSafeInteger(chunkIndex) && chunkIndex >= 0) {
        if (chunkIndex < output.nextIndex || output.pending.has(chunkIndex)) return
        // Bound the gap buffer on broken or truncated subscriptions. A final can always fill it.
        if (chunkIndex - output.nextIndex > 256) return
        output.pending.set(chunkIndex, e)
        while (output.pending.has(output.nextIndex)) {
          const chunk = output.pending.get(output.nextIndex)!
          output.pending.delete(output.nextIndex++)
          block.events.push(chunk)
          block.overrideText = (block.overrideText ?? '') + textOf(chunk)
        }
      }
      else {
        if (e.seq <= output.lastSeq) return
        block.events.push(e)
        block.overrideText = (block.overrideText ?? '') + text
      }
    }
    output.lastSeq = Math.max(output.lastSeq, e.seq)
    block.lastAt = e.at
  }

  private settleCompletedTools(block: EventBlock): void {
    if (!projectToolCalls(block.events).some(call => call.state === 'running')) {
      block.settled = true
      this.openTools.delete(block)
    }
  }

  private findLegacyInvocation(scope: string, tool: AgentToolBlock): EventBlock | null | undefined {
    let match: EventBlock | undefined
    for (const block of this.openTools) {
      if (streamScope(block.events[0]!) !== scope) continue
      const pending = pendingLegacyCalls(projectToolCalls(block.events), tool)
      if (pending.length > 1 || (match && pending.length)) return null
      if (pending.length === 1) match = block
    }
    return match
  }

  private seal(scope: string, track: StreamTrack, text = track.text): void {
    for (const piece of track.pieces) piece.settled = true
    this.trail.set(scope, text)
    this.tracks.delete(scope)
  }
}
