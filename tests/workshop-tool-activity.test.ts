import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AgentToolBlock } from '../shared/agent-blocks'
import type { AepEnvelope, AepEvent } from '../shared/workshop-protocol'
import { BlockClusterer, buildStreamText } from '../app/composables/workshop/useEventBlocks'
import { projectToolCalls } from '../app/composables/workshop/event-blocks/tool-calls'
import { timestampMs } from '../app/composables/workshop/event-blocks/text-utils'

function frame(seq: number, event: AepEvent, scope: Partial<Pick<AepEnvelope, 'sessionId' | 'agentId' | 'taskId'>> = {}): AepEnvelope {
  return { v: 1, seq, at: '2026-12-11T10:00:00Z', channelId: 'ch', sessionId: 'session', agentId: 'agent', taskId: 'task', ...scope, ...event }
}

function tool(seq: number, callId: string, phase: AgentToolBlock['phase'], extra: Partial<AgentToolBlock> = {}, scope?: Parameters<typeof frame>[2]) {
  return frame(seq, {
    type: 'agent.block',
    payload: { block: { v: 1, kind: 'agent.tool', harness: 'omp', tool: 'read', text: '🔧 read', callId, phase, ...extra } },
  }, scope)
}

test('tool results update the original calls across intervening progress, in reverse completion order', () => {
  const cluster = new BlockClusterer()
  const events = [
    tool(1, 'a', 'start', { argsPreview: 'first.txt' }),
    frame(2, { type: 'agent.status.message', payload: { text: '🔧 read' } }),
    tool(3, 'b', 'start', { argsPreview: 'second.txt' }),
    frame(4, { type: 'agent.status.message', payload: { text: 'Checking both inputs.' } }),
    frame(5, { type: 'agent.status.message', payload: { text: 'Comparing the results.' } }),
  ]
  cluster.sync(events)
  const group = cluster.blocks[0]!
  assert.equal(group.settled, false)
  assert.deepEqual(cluster.blocks.map(block => [block.kind, block.events.length]), [['tool', 2], ['status', 2]])
  assert.deepEqual(projectToolCalls(group.events).map(row => [row.seq, row.state]), [[1, 'running'], [3, 'running']])

  events.push(
    tool(6, 'b', 'end', { status: 'ok', resultPreview: 'Second input available' }),
    frame(7, { type: 'agent.status.message', payload: { text: '🔧 read' } }),
    tool(8, 'a', 'end', { status: 'error', resultPreview: 'First input unavailable', errorText: 'Legacy raw error' }),
  )
  cluster.sync(events)
  assert.equal(cluster.blocks[0], group)
  assert.equal(group.settled, true)
  assert.deepEqual(cluster.blocks.map(block => block.kind), ['tool', 'status'])
  assert.deepEqual(projectToolCalls(group.events).map(row => [row.seq, row.state, row.result]), [
    [1, 'error', 'First input unavailable'],
    [3, 'ok', 'Second input available'],
  ])
  // 完成态必须能取到结束帧序号（耗时=结束帧时间-开始帧时间），运行中调用保持无 endSeq。
  assert.deepEqual(projectToolCalls(group.events).map(row => [row.seq, row.endSeq ?? null]), [
    [1, 8],
    [3, 6],
  ])
  const reopened = new BlockClusterer()
  reopened.sync(events)
  assert.deepEqual(projectToolCalls(reopened.blocks[0]!.events), projectToolCalls(group.events))
})

test('oversized replayed args previews are clamped to the producer cap', () => {
  const oversized = 'x'.repeat(201)
  const rows = projectToolCalls([
    tool(1, 'a', 'start', { argsPreview: oversized }),
    tool(2, 'a', 'end', { status: 'ok' }),
  ])
  assert.equal(rows[0]!.args?.length, 200, 'args preview must never exceed 200 characters')
  assert.notEqual(rows[0]!.args, oversized)
})

test('matching call IDs do not merge across session or task and pending calls settle on idle', () => {
  const cluster = new BlockClusterer()
  cluster.sync([
    tool(1, 'same', 'start'),
    tool(2, 'same', 'end', { status: 'ok' }, { sessionId: 'different' }),
    tool(3, 'same', 'end', { status: 'ok' }, { taskId: 'different' }),
    frame(4, { type: 'agent.status', payload: { agentId: 'agent', state: 'idle' } }),
  ])
  const groups = cluster.blocks.filter(block => block.kind === 'tool')
  assert.equal(groups.length, 3)
  assert.equal(groups[0]?.settled, true)
  assert.deepEqual(groups.map(group => projectToolCalls(group.events)[0]?.state), ['running', 'ok', 'ok'])
})

test('legacy tools remain readable and plan updates keep structured todo states', () => {
  const legacy = [
    frame(1, { type: 'agent.status.message', payload: { text: '🔧 read(example.md)' } }),
    frame(2, { type: 'agent.status.message', payload: { text: '🔧 read ✅ 完成: records' } }),
  ]
  assert.deepEqual(projectToolCalls(legacy).map(row => [row.args, row.state]), [['example.md', 'ok']])
  const todos = [{ text: 'Check evidence', status: 'in_progress' as const }]
  const plan = projectToolCalls([
    tool(3, 'plan', 'start', { tool: 'todo_write', todos }),
    tool(4, 'plan', 'end', { tool: 'todo_write', status: 'ok' }),
  ])
  assert.deepEqual(plan[0]?.todos, todos)
})

test('legacy results reconnect across progress and prefer the adjacent typed counterpart', () => {
  const cluster = new BlockClusterer()
  const text = '🔧 read ❌ 失败: Old raw output'
  const events = [
    frame(1, { type: 'agent.status.message', payload: { text: '🔧 read(example.md)' } }),
    frame(2, { type: 'task.progress', payload: { taskId: 'task', progress: 45 } }),
    frame(3, { type: 'agent.status.message', payload: { text } }),
    tool(4, '', 'end', { callId: undefined, text, status: 'error', errorText: 'Old raw output' }),
  ]
  cluster.sync(events)
  assert.deepEqual(cluster.blocks.map(block => block.kind), ['tool', 'task'])
  assert.deepEqual(projectToolCalls(cluster.blocks[0]!.events).map(row => [row.seq, row.state, row.result]), [[1, 'error', null]])
})

test('an ambiguous legacy result stays separate from both pending calls', () => {
  const cluster = new BlockClusterer()
  cluster.sync([
    frame(1, { type: 'agent.status.message', payload: { text: '🔧 read(first.md)' } }),
    frame(2, { type: 'task.progress', payload: { taskId: 'task', progress: 45 } }),
    frame(3, { type: 'agent.status.message', payload: { text: '🔧 read(second.md)' } }),
    frame(4, { type: 'agent.status.message', payload: { text: '🔧 read ✓' } }),
  ])
  const groups = cluster.blocks.filter(block => block.kind === 'tool')
  assert.deepEqual(groups.map(group => projectToolCalls(group.events).map(row => row.state)), [['running'], ['running'], ['ok']])
})

test('database replay without delta frames renders a single final body', () => {
  const cluster = new BlockClusterer()
  const text = 'This is the saved answer.'
  cluster.sync([
    frame(1, { type: 'agent.status.message', payload: { text, assistantFinal: true } }),
    frame(2, { type: 'agent.message', payload: { messageId: 'answer', role: 'ROLE_AGENT', parts: [{ text }], metadata: { 'x-aw-relayed': 'true' } } }),
  ])
  assert.deepEqual(cluster.blocks.map(buildStreamText), [text])
})

test('historical prompt diagnostics stay out of public status groups', () => {
  const cluster = new BlockClusterer()
  cluster.sync([
    frame(1, { type: 'agent.status.message', payload: { text: '[Session 上下文已注入]\nMock prompt context' } }),
    frame(2, { type: 'agent.status.message', payload: { text: 'Checking both inputs.' } }),
  ])
  assert.deepEqual(cluster.blocks.map(block => block.events.map(event => event.seq)), [[2]])
})

test('live offsets and SQLite timestamps sort on the same clock', () => {
  const utc = timestampMs('2026-12-11T03:57:00.930Z')
  assert.equal(timestampMs('2026-12-11T11:57:00.930+08:00'), utc)
  assert.equal(timestampMs('2026-12-11 03:57:00.930'), utc)
})

test('consecutive events update one task row even when completion comes from a different actor', () => {
  const cluster = new BlockClusterer()
  cluster.sync([
    frame(1, { type: 'task.status', payload: { state: 'WORKING', taskId: 'task', assigneeId: 'agent' } }),
    frame(2, { type: 'task.progress', payload: { progress: 45, taskId: 'task' } }),
    frame(3, { type: 'task.status', payload: { state: 'COMPLETED', taskId: 'task', assigneeId: 'agent' } }, { agentId: 'lead' }),
  ])
  assert.deepEqual(cluster.blocks.map(block => [block.kind, block.events.length]), [['task', 3]])
})

test('task completion updates the original task row after intervening worker output', () => {
  const cluster = new BlockClusterer()
  cluster.sync([
    frame(1, { type: 'task.status', payload: { state: 'WORKING', taskId: 'task', assigneeId: 'agent' } }),
    tool(2, 'a', 'start'),
    frame(3, { type: 'agent.delta', payload: { delta: 'working on it' } }),
    frame(4, { type: 'task.progress', payload: { progress: 65, taskId: 'task' } }),
    frame(5, { type: 'task.status', payload: { state: 'COMPLETED', taskId: 'task', assigneeId: 'agent', progress: 100 } }, { agentId: 'lead' }),
  ])
  const task = cluster.blocks.filter(block => block.kind === 'task')
  assert.equal(task.length, 1)
  assert.deepEqual(task[0]?.events.map(event => [event.type, (event.payload as { state?: string, progress?: number }).state ?? (event.payload as { progress?: number }).progress]), [
    ['task.status', 'WORKING'],
    ['task.progress', 65],
    ['task.status', 'COMPLETED'],
  ])
  assert.deepEqual(cluster.blocks.map(block => block.kind), ['task', 'tool', 'stream'])
})

test('completed tool errors preserve errorText for result panel rendering', () => {
  const rows = projectToolCalls([
    tool(1, 'err-1', 'start', { argsPreview: 'README.md' }),
    tool(2, 'err-1', 'end', { status: 'error', errorText: 'Permission denied', resultPreview: '文本结果（17 字符）' }),
  ])
  assert.equal(rows[0]?.state, 'error')
  assert.equal(rows[0]?.errorText, 'Permission denied')
  assert.equal(rows[0]?.result, '文本结果（17 字符）')
})
