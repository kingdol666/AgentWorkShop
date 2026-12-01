/**
 * Task 3：事件映射与回合收口（纯函数）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isAgentToolBlock } from '../shared/agent-blocks'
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
  assert.deepEqual(a, [{ kind: 'delta', delta: { text: 'ab' } }])
  const b = run({ type: 'message_update', assistantMessageEvent: { type: 'text_end', content: 'abcd', contentIndex: 0 } } as never, state)
  assert.deepEqual(b, [{ kind: 'delta', delta: { text: 'cd' } }])
  const c = run({ type: 'message_update', assistantMessageEvent: { type: 'text_end', content: 'abcd', contentIndex: 0 } } as never, state)
  assert.deepEqual(c, [])
  assert.equal(state.text, 'abcd')
})

test('thinking_delta 不产出事件', () => {
  const out = run({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: 'hmm' } } as never)
  assert.deepEqual(out, [])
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

test('tool_execution_start 并行产出 🔧 文本与原生块', () => {
  const out = run({ type: 'tool_execution_start', toolName: 'report_task', args: { taskId: 'T-1', progress: 40 } } as never)
  assert.equal(out.length, 1)
  const e = out[0]!
  assert.equal(e.kind, 'status')
  if (e.kind !== 'status' || !e.status.message) return assert.fail('no message')
  const parts = e.status.message.parts as Array<{ text?: string, data?: unknown }>
  assert.equal(parts[0]?.text, '🔧 report_task(T-1)')
  const block = parts[1]?.data
  assert.ok(isAgentToolBlock(block))
  assert.equal(block.harness, 'aw-pi')
  assert.equal(block.phase, 'start')
  assert.equal(block.tool, 'report_task')
  assert.equal(block.argsPreview, 'T-1')
})

test('tool_execution_end 成功与失败两相', () => {
  const ok = run({ type: 'tool_execution_end', toolName: 'echo', result: 'done', isError: false } as never)
  const okE = ok[0]!
  assert.equal(okE.kind, 'status')
  if (okE.kind === 'status') {
    const parts = okE.status.message!.parts as Array<{ text?: string, data?: unknown }>
    assert.match(String(parts[0]?.text), /^🔧 echo ✅ 完成: done$/)
    assert.ok(isAgentToolBlock(parts[1]?.data))
    assert.equal((parts[1]!.data as { status?: string }).status, 'ok')
  }
  const bad = run({ type: 'tool_execution_end', toolName: 'echo', result: 'boom', isError: true } as never)
  const badE = bad[0]!
  if (badE.kind === 'status') {
    const parts = badE.status.message!.parts as Array<{ text?: string, data?: unknown }>
    assert.match(String(parts[0]?.text), /^🔧 echo ❌ 失败: boom$/)
    assert.equal((parts[1]!.data as { status?: string }).status, 'error')
  }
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
