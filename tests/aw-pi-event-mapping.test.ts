/**
 * Task 3：事件映射与回合收口（纯函数）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import type { ChannelStream } from '../server/api/workshop/ws/shared'
import { AGENT_TOOL_TODO_MAX, AGENT_TOOL_TODO_TEXT_MAX, selectStatusFrame } from '../shared/agent-blocks'
import { OmpRpcAgentImpl } from '../server/services/workshop/agents/omp-agent'
import {
  createTurnRunState,
  finalizeTurn,
  llmFailureOf,
  mapPiEvent,
} from '../server/services/workshop/agents/aw-pi-agent/event-mapping'
import type { PiKernelEvent } from '../server/services/workshop/agents/aw-pi-agent/types'

const CH = 'ch-1'
const run = (event: PiKernelEvent, state = createTurnRunState(), taskId?: string) =>
  mapPiEvent(event, { state, channelId: CH, taskId })

test('text_delta 产出 delta 并记账，text_end 只补未流出的差额', () => {
  const state = createTurnRunState()
  const a = run({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'ab', contentIndex: 0 } } as never, state)
  assert.ok(a[0]?.kind === 'delta' && a[0].delta.messageId)
  const { messageId } = a[0].delta
  assert.deepEqual(a, [{ kind: 'delta', delta: { text: 'ab', runId: state.runId, messageId } }])
  const b = run({ type: 'message_update', assistantMessageEvent: { type: 'text_end', content: 'abcd', contentIndex: 0 } } as never, state)
  assert.deepEqual(b, [{ kind: 'delta', delta: { text: 'cd', runId: state.runId, messageId } }])
  const c = run({ type: 'message_update', assistantMessageEvent: { type: 'text_end', content: 'abcd', contentIndex: 0 } } as never, state)
  assert.deepEqual(c, [])
  assert.equal(state.text, 'abcd')
})

test('thinking_delta 产出思考增量，thinking_end 产出段结束标记', () => {
  const out = run({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: 'hmm' } } as never)
  assert.deepEqual(out, [{ kind: 'thinking', thinking: { text: 'hmm' } }])
  assert.deepEqual(
    run({ type: 'message_update', assistantMessageEvent: { type: 'thinking_end', content: 'hmm' } } as never),
    [{ kind: 'thinking', thinking: { text: '', end: true } }],
  )
  assert.deepEqual(run({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: '' } } as never), [])
})

test('助手 message_end 产出 ROLE_AGENT status', () => {
  const out = run({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: '你好' }] } } as never)
  assert.equal(out.length, 1)
  const e = out[0]!
  assert.equal(e.kind, 'status')
  if (e.kind === 'status') {
    assert.equal(e.status.message?.role, 'ROLE_AGENT')
    assert.equal(e.status.message?.parts[0] && 'text' in e.status.message.parts[0] ? e.status.message.parts[0].text : '', '你好')
  }
})

test('websocket maps assistant identity and preserves unkeyed legacy payloads', async (t) => {
  // The websocket imports Nitro's runtime config even when publishing in memory.
  const hook = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === '#imports') {
        return { url: 'data:text/javascript,export const useRuntimeConfig = () => ({ public: {} })', shortCircuit: true }
      }
      return nextResolve(specifier, context)
    },
  })
  t.after(() => hook.deregister())
  const { mapAgentEvent } = await import('../server/api/workshop/ws/event-mapping')
  const stream: ChannelStream = {
    channelId: CH, seq: 0, ring: [], ringBytes: 0, peers: new Set(), unsubs: [],
    hitlUnsub: null, busRef: null, dbBuffer: [], dbFlushTimer: null,
  }
  t.after(() => {
    if (stream.dbFlushTimer) clearTimeout(stream.dbFlushTimer)
  })
  const manager = { sessionIdOfAgent: () => 'session-1' } as unknown as Parameters<typeof mapAgentEvent>[0]
  const source: Parameters<typeof mapAgentEvent>[3] = {
    messageId: 'inbound', contextId: CH, role: 'ROLE_USER', parts: [], taskId: 'task-1',
  }
  const identity = { runId: 'run-1', messageId: 'assistant-1' }
  const message = {
    messageId: identity.messageId, contextId: CH, role: 'ROLE_AGENT' as const,
    parts: [{ text: 'reply' }], metadata: { 'x-aw-assistant-final': 'true' },
  }
  const status = { state: 'WORKING', timestamp: new Date().toISOString(), message }
  mapAgentEvent(manager, stream, { kind: 'delta', delta: { text: 'reply', ...identity, chunkIndex: 0 } }, source)
  mapAgentEvent(manager, stream, { kind: 'status', status: { ...status, ...identity } }, source)
  mapAgentEvent(manager, stream, { kind: 'delta', delta: { text: 'legacy' } }, source)
  mapAgentEvent(manager, stream, { kind: 'status', status }, source)
  mapAgentEvent(manager, stream, { kind: 'thinking', thinking: { text: '核对配方…' } }, source)
  mapAgentEvent(manager, stream, { kind: 'thinking', thinking: { text: '核对配方…', end: true } }, source)
  mapAgentEvent(manager, stream, { kind: 'thinking', thinking: { text: '   ' } }, source)
  assert.deepEqual(stream.ring.map(({ e }) => [e.type, e.payload]), [
    ['agent.delta', { delta: 'reply', ...identity, chunkIndex: 0 }],
    ['agent.status.message', { text: 'reply', assistantFinal: true, ...identity }],
    ['agent.delta', { delta: 'legacy' }],
    ['agent.status.message', { text: 'reply', assistantFinal: true }],
    ['agent.thinking', { text: '核对配方…' }],
    ['agent.thinking', { text: '核对配方…', done: true }],
  ])
  assert.ok(stream.ring.every(({ e }) => e.taskId === 'task-1' && e.sessionId === 'session-1'))
  // 思考快照只落 done 一帧(实时快照仍在内存环里,供在线端流式渲染)。
  assert.deepEqual(
    stream.dbBuffer.filter(e => e.type === 'agent.thinking').map(e => e.payload),
    [{ text: '核对配方…', done: true }],
  )
})

function toolFrame(out: ReturnType<typeof run>) {
  assert.equal(out.length, 1)
  const e = out[0]
  assert.ok(e?.kind === 'status' && e.status.message)
  const { blocks, derived, text } = selectStatusFrame(e.status.message.parts)
  assert.equal(derived, null)
  assert.equal(blocks.length, 1)
  const block = blocks[0]!
  assert.equal(block.text, text.trimEnd())
  return block
}

test('tool_execution_start 并行产出工具文本与原生块', () => {
  const block = toolFrame(run({ type: 'tool_execution_start', toolName: 'report_task', args: { taskId: 'T-1', progress: 40 } }))
  assert.equal(block.harness, 'aw-pi')
  assert.equal(block.phase, 'start')
  assert.equal(block.tool, 'report_task')
  assert.equal(block.argsPreview, 'T-1')
  assert.equal(block.callId, undefined)
})

class MappingOmpAgent extends OmpRpcAgentImpl {
  map(event: PiKernelEvent) {
    return this.mapOmpEvent(event, undefined)
  }

  resetDedupe() {
    this.resetOmpToolEventDedupe()
  }

  duplicate(event: PiKernelEvent) {
    return this.isDuplicateOmpToolPhase(event as never)
  }
}

const omp = new MappingOmpAgent({ agentId: 'mapping-test', channelId: CH })
for (const [harness, map] of [['aw-pi', run], ['omp', (event: PiKernelEvent) => omp.map(event)]] as const) {
  test(`${harness}: thinking_start maps to a public phase and thinking text stays a dedicated event`, () => {
    const events = map({ type: 'message_update', assistantMessageEvent: { type: 'thinking_start' } })
    assert.equal(events.length, 1)
    const event = events[0]
    assert.ok(event?.kind === 'status')
    assert.deepEqual(event.status, { state: 'WORKING', timestamp: event.status.timestamp, phase: 'thinking_started' })
    assert.deepEqual(map({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: 'private' } }),
      [{ kind: 'thinking', thinking: { text: 'private' } }])
    assert.deepEqual(map({ type: 'message_update', assistantMessageEvent: { type: 'thinking_end', content: 'private' } }),
      [{ kind: 'thinking', thinking: { text: '', end: true } }])
  })

  test(`${harness} correlates calls without publishing opaque output or error text`, () => {
    const toolName = 'read'
    const callId = 'call_7|fc_8'
    const start = toolFrame(map({ type: 'tool_execution_start', toolName, toolCallId: callId }))
    assert.equal(start.callId, callId)
    assert.equal(start.resultPreview, undefined)
    assert.equal(start.harness, harness)

    const result = { content: [{ type: 'text', text: 'private raw output' }], summary: 'internal system prompt' }
    const end = toolFrame(map({ type: 'tool_execution_end', toolName, toolCallId: callId, result }))
    assert.equal(end.callId, callId)
    assert.equal(end.status, 'ok')
    assert.equal(end.resultPreview, '结果条目：1 项')
    assert.doesNotMatch(JSON.stringify(end), /private raw output|internal system prompt/)

    const failure = toolFrame(map({ type: 'tool_execution_end', toolName, toolCallId: '', isError: true, output: 'password=hunter2' }))
    assert.equal(failure.callId, undefined)
    assert.equal(failure.status, 'error')
    assert.equal(failure.errorText, null)
    assert.equal(failure.resultPreview, '文本结果（16 字符）')
    assert.doesNotMatch(JSON.stringify(failure), /password|hunter2/)
  })

  test(`${harness} distinguishes settling rejection and deferred approval from a successful control write`, () => {
    const end = (text: string, isError = false) => toolFrame(map({
      type: 'tool_execution_end', toolName: 'recipe_trial', isError,
      result: { content: [{ type: 'text', text }], details: { token: 'private-value' } },
    }))
    const denied = end('稳态保护：稳态信号 #1：全窗极差超限', true)
    assert.equal(denied.status, 'error')
    assert.equal(denied.errorText, '稳态保护：全窗极差超限')
    assert.equal(denied.resultPreview, denied.errorText)
    const secret = end('稳态保护：token=private-value', true)
    assert.equal(secret.errorText, '稳态保护：下发条件未满足')
    const raw = JSON.stringify({ status: 'awaiting_approval', approval_id: 'ap-private', message: 'token=private-value' })
    const pending = end(raw)
    assert.equal(pending.status, 'unknown')
    assert.equal(pending.resultPreview, '待审批，尚未执行')
    assert.equal(pending.resultSummary, undefined)
    assert.doesNotMatch(pending.text, /完成/)
    assert.doesNotMatch(JSON.stringify([denied, secret, pending]), /private|token/)
    assert.equal(end(raw + ' '.repeat(4096)).resultPreview, '结果条目：1 项')
    assert.equal(end('{bad json').resultPreview, '结果条目：1 项')
  })

  test(`${harness} projects only bounded checklist fields and ignores failed or unrelated plans`, () => {
    const plan = [
      { step: '  Compare\n readings  ', status: 'in_progress', internal: 'private tool metadata' },
      { step: 'Send API_KEY="dont-display"', status: 'pending' },
      { step: 'Malformed status', status: 'done' },
      { step: 'Long plan '.repeat(40), status: 'completed' },
      ...Array.from({ length: AGENT_TOOL_TODO_MAX }, (_, i) => ({ step: `Step ${i + 4}`, status: 'pending' })),
    ]
    const start = toolFrame(map({ type: 'tool_execution_start', toolName: 'update_plan', args: { plan, command: 'private tool argument' } }))
    assert.equal(start.todos?.length, AGENT_TOOL_TODO_MAX)
    assert.deepEqual(start.todos?.slice(0, 2), [
      { text: 'Compare readings', status: 'in_progress' },
      { text: '[已省略]', status: 'pending' },
    ])
    assert.equal(start.todos?.[2]?.text.length, AGENT_TOOL_TODO_TEXT_MAX)
    assert.doesNotMatch(JSON.stringify(start), /private tool|dont-display|Malformed status/)
    assert.equal(toolFrame(map({ type: 'tool_execution_end', toolName: 'read', result: { plan } })).todos, undefined)
    assert.equal(toolFrame(map({ type: 'tool_execution_end', toolName: 'update_plan', isError: true, result: { plan } })).todos, undefined)
  })

  test(`${harness} keeps final reasoning out of replies and only accepts explicit thinking deltas`, () => {
    for (const role of ['user', 'toolResult']) {
      assert.deepEqual(map({ type: 'message_end', message: { role, content: [{ type: 'text', text: 'private' }] } }), [])
    }
    // 最终 message_end 里的 thinking part 不进回执文本(思考只走 thinking_delta 通道)。
    assert.deepEqual(map({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'thinking', text: 'private' }] } }), [])
    assert.deepEqual(map({ type: 'message_update', assistantMessageEvent: { type: 'reasoning_summary', delta: 'unverified' } }), [])
  })
}

test('OMP native todo projects the returned full phase snapshot, not append arguments', () => {
  const callId = 'todo-call-1'
  const start = toolFrame(omp.map({ type: 'tool_execution_start', toolName: 'todo', toolCallId: callId, args: { op: 'append', items: ['Review readings'] } }))
  assert.equal(start.todos, undefined)
  const end = toolFrame(omp.map({
    type: 'tool_execution_end', toolName: 'todo', toolCallId: callId,
    result: {
      content: [{ type: 'text', text: 'private output' }],
      details: { op: 'append', phases: [
        { name: 'private phase metadata', tasks: [{ content: 'Collect readings', status: 'completed' }] },
        { name: 'Review', tasks: [{ content: 'Review readings', status: 'pending' }] },
      ] },
    },
  }))
  assert.equal(end.callId, callId)
  assert.equal(end.resultPreview, '待办摘要：2 项')
  assert.deepEqual(end.todos, [
    { text: 'Collect readings', status: 'completed' },
    { text: 'Review readings', status: 'pending' },
  ])
  assert.doesNotMatch(JSON.stringify(end), /private/)
  assert.deepEqual(toolFrame(omp.map({ type: 'tool_execution_end', toolName: 'todo', result: { details: { phases: [] } } })).todos, [])
})

test('OMP duplicate host/native tool phases are dropped once per callId+phase', () => {
  const agent = new MappingOmpAgent({ agentId: 'dedupe-test', channelId: CH })
  agent.resetDedupe()
  const start = { type: 'tool_execution_start', toolName: 'daq_query', toolCallId: 'call_dup_1', args: {} } as never
  const end = { type: 'tool_execution_end', toolName: 'daq_query', toolCallId: 'call_dup_1', result: 'ok' } as never
  assert.equal(agent.duplicate(start), false, 'first start is kept')
  assert.equal(agent.duplicate(start), true, 'duplicate start from the second event stream is dropped')
  assert.equal(agent.duplicate(end), false, 'first end is kept')
  assert.equal(agent.duplicate(end), true, 'duplicate end is dropped')
  const noId = { type: 'tool_execution_start', toolName: 'legacy' } as never
  assert.equal(agent.duplicate(noId), false, 'callId-less frames are not deduped')
  assert.equal(agent.duplicate(noId), false)
  agent.resetDedupe()
  assert.equal(agent.duplicate(start), false, 'a new turn starts with a clean dedupe set')
})

test('agent_settled 记录 aborted 且不产出事件', () => {
  const state = createTurnRunState()
  assert.deepEqual(run({ type: 'agent_settled', aborted: true } as never, state), [])
  assert.equal(state.aborted, true)
})

test('llmFailureOf 识别 stopReason=error 与状态码', () => {
  assert.deepEqual(llmFailureOf({ text: '', stopReason: 'error', errorStatus: 429, errorMessage: 'rate limited' }), { code: 'AWPI_LLM_429', message: 'rate limited' })
  assert.deepEqual(llmFailureOf({ text: '', stopReason: 'error' }), { code: 'AWPI_LLM_ERROR', message: 'harness 回合以错误结束(无错误详情)' })
  assert.equal(llmFailureOf({ text: 'ok', stopReason: 'stop' }), null)
  assert.equal(llmFailureOf(null), null)
})

test('finalizeTurn 正常收口产出 output 工件与 done', () => {
  const state = createTurnRunState()
  state.text = 'partial'
  const out = finalizeTurn({ taskId: 'T-9', state, lastAssistant: { text: '最终答复', stopReason: 'stop' } })
  assert.equal(out.length, 2)
  assert.equal(out[0]!.kind, 'artifact')
  if (out[0]!.kind === 'artifact') {
    assert.equal(out[0]!.artifact.name, 'output')
    assert.deepEqual(out[0]!.artifact.parts, [{ text: '最终答复' }])
  }
  assert.deepEqual(out[1], { kind: 'done', final: { taskId: 'T-9' } })
})

test('finalizeTurn：供应商失败只产出 error', () => {
  const out = finalizeTurn({ state: createTurnRunState(), lastAssistant: { text: 'x', stopReason: 'error', errorStatus: 401 } })
  assert.equal(out.length, 1)
  assert.equal(out[0]!.kind, 'error')
  if (out[0]!.kind === 'error') assert.equal(out[0]!.error.code, 'AWPI_LLM_401')
})

test('finalizeTurn：结构化余额错误保留供应商状态和业务码，丢弃敏感请求头', () => {
  const err = Object.assign(new Error('余额不足或无可用资源包，请充值。'), { status: 429, error: { code: '1113' }, headers: { Authorization: 'fake-private-value' } })
  const out = finalizeTurn({ state: createTurnRunState(), lastAssistant: null, promptError: err })
  assert.equal(out.length, 1)
  assert.match(JSON.stringify(out), /HARNESS_INSUFFICIENT_QUOTA.*429.*余额不足.*1113/)
  assert.doesNotMatch(JSON.stringify(out), /fake-private-value/)
})

test('finalizeTurn：promptError 映射为 AWPI_PROMPT_FAILED', () => {
  const out = finalizeTurn({ state: createTurnRunState(), lastAssistant: null, promptError: new Error('socket closed') })
  assert.equal(out[0]!.kind, 'error')
  if (out[0]!.kind === 'error') {
    assert.equal(out[0]!.error.code, 'AWPI_PROMPT_FAILED')
    assert.match(out[0]!.error.message, /socket closed/)
  }
})

test('finalizeTurn：中止回合不产工件，只 done', () => {
  const state = createTurnRunState()
  state.text = 'partial'
  state.aborted = true
  assert.deepEqual(finalizeTurn({ state, lastAssistant: null }), [{ kind: 'done', final: undefined }])
})
