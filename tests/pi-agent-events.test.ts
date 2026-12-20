/**
 * R70：一次性 pi 适配器 JSON 事件统一映射（流式文本不重复、思考流、工具块、usage）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { selectStatusFrame } from '../shared/agent-blocks'
import { piOneShotSpec } from '../server/services/workshop/agents/pi-agent'
import {
  oneShotToolEndEvent,
  oneShotToolStartEvent,
  type OneShotEventSink,
  type OneShotTurnState,
} from '../server/services/workshop/agents/adapters/one-shot-cli-agent'

function makeSink() {
  const calls: Array<{ kind: string, value: unknown }> = []
  const sink: OneShotEventSink = {
    delta: text => calls.push({ kind: 'delta', value: text }),
    status: text => calls.push({ kind: 'status', value: text }),
    usage: u => calls.push({ kind: 'usage', value: u }),
    session: id => calls.push({ kind: 'session', value: id }),
    thinking: (text, end) => calls.push({ kind: 'thinking', value: { text, end } }),
    toolStart: info => calls.push({ kind: 'toolStart', value: info }),
    toolEnd: info => calls.push({ kind: 'toolEnd', value: info }),
  }
  return { sink, calls }
}

function state(): OneShotTurnState {
  return { agentText: '', sessionId: null, usage: null, sawEngineFrame: true }
}

test('pi JSON：session/message_update 流式文本不重复、text_end 补差额、message_end 收 usage', () => {
  const s = state()
  const { sink, calls } = makeSink()
  piOneShotSpec.mapLine({ type: 'session', id: 'sess-1' }, '', s, sink)
  piOneShotSpec.mapLine({ type: 'message_start', message: { role: 'assistant' } }, '', s, sink)
  piOneShotSpec.mapLine({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '你' } }, '', s, sink)
  piOneShotSpec.mapLine({ type: 'message_update', assistantMessageEvent: { type: 'text_end', content: '你好！' } }, '', s, sink)
  piOneShotSpec.mapLine({
    type: 'message_end',
    message: { role: 'assistant', content: [{ type: 'text', text: '你好！' }], usage: { totalTokens: 42 } },
  }, '', s, sink)
  assert.deepEqual(calls, [
    { kind: 'session', value: 'sess-1' },
    { kind: 'delta', value: '你' },
    { kind: 'delta', value: '好！' },
    { kind: 'usage', value: { inputTokens: 42 } },
  ])
})

test('pi JSON：缺失增量帧时 message_end 整段兜底，不丢失文本；thinking 走独立事件', () => {
  const s = state()
  const { sink, calls } = makeSink()
  piOneShotSpec.mapLine({ type: 'message_update', assistantMessageEvent: { type: 'thinking_start' } }, '', s, sink)
  piOneShotSpec.mapLine({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: '推理' } }, '', s, sink)
  piOneShotSpec.mapLine({ type: 'message_update', assistantMessageEvent: { type: 'thinking_end', content: '推理' } }, '', s, sink)
  piOneShotSpec.mapLine({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: '完整回复' }] } }, '', s, sink)
  assert.deepEqual(calls, [
    { kind: 'thinking', value: { text: '推理', end: undefined } },
    { kind: 'thinking', value: { text: '', end: true } },
    { kind: 'delta', value: '完整回复' },
  ])
})

test('pi JSON：tool_execution_start/end 转发为统一工具块事件（含 callId/参数/结果/错误）', () => {
  const s = state()
  const { sink, calls } = makeSink()
  piOneShotSpec.mapLine({
    type: 'tool_execution_start', toolCallId: 'call-1', toolName: 'edit', args: { path: 'README.md' },
  }, '', s, sink)
  piOneShotSpec.mapLine({
    type: 'tool_execution_end', toolCallId: 'call-1', toolName: 'edit', args: { path: 'README.md' },
    result: { content: [{ type: 'text', text: 'done' }] }, isError: false,
  }, '', s, sink)
  assert.equal(calls.length, 2)
  assert.equal(calls[0]!.kind, 'toolStart')
  assert.deepEqual((calls[0]!.value as { tool: string }).tool, 'edit')
  assert.equal((calls[0]!.value as { callId: string }).callId, 'call-1')
  assert.equal(calls[1]!.kind, 'toolEnd')
  assert.equal((calls[1]!.value as { isError: boolean }).isError, false)
})

test('oneShotToolStart/EndEvent 产物与 omp/aw-pi 同形 AgentBlock v1（harness=pi、文件字段、错误态）', () => {
  const start = oneShotToolStartEvent('pi', 'ch-1', { tool: 'edit', callId: 'c1', args: { path: 'README.md', oldText: 'a', newText: 'b' } })
  assert.equal(start.kind, 'status')
  if (start.kind !== 'status' || !start.status.message) return assert.fail('expected status message')
  const startFrame = selectStatusFrame(start.status.message.parts)
  assert.equal(startFrame.blocks.length, 1)
  const block = startFrame.blocks[0]!
  assert.equal(block.harness, 'pi')
  assert.equal(block.tool, 'edit')
  assert.equal(block.phase, 'start')
  assert.equal(block.callId, 'c1')
  assert.equal(block.filePath, 'README.md')
  assert.equal(block.fileOp, 'edit')
  assert.match(String(block.text), /^🔧 edit\(/)

  const end = oneShotToolEndEvent('pi', 'ch-1', { tool: 'bash', callId: 'c2', args: { command: 'false' }, result: 'exit 1', isError: true })
  assert.equal(end.kind, 'status')
  if (end.kind !== 'status' || !end.status.message) return assert.fail('expected status message')
  const endBlock = selectStatusFrame(end.status.message.parts).blocks[0]!
  assert.equal(endBlock.harness, 'pi')
  assert.equal(endBlock.phase, 'end')
  assert.equal(endBlock.status, 'error')
  assert.equal(endBlock.errorText, null)
  assert.equal(endBlock.callId, 'c2')
  assert.doesNotMatch(JSON.stringify(endBlock), /exit 1/)
})
