import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { createPinia } from 'pinia'
import { effectScope, nextTick } from 'vue'
import type { AepEnvelope } from '../shared/workshop-protocol'
import { useEventsStore } from '../app/stores/workshop/events'
import { BlockClusterer, buildStreamText } from '../app/composables/workshop/useEventBlocks'
import { useClusteredBlocks } from '../app/composables/workshop/useClusteredBlocks'

const channelId = 'stream-tests'
const sessionId = 'session-a'
const agentId = 'clone-a'
const taskId = 'task-a'

function frame(seq: number, type: string, payload: object, scope: Partial<AepEnvelope> = {}): AepEnvelope {
  return { v: 1, at: '2026-12-11T10:00:00Z', seq, channelId, sessionId, agentId, taskId, type, payload, ...scope } as AepEnvelope
}

const delta = (seq: number, text: string, scope?: Partial<AepEnvelope>) => frame(seq, 'agent.delta', { delta: text }, scope)
const final = (seq: number, text: string) => frame(seq, 'agent.status.message', { text, assistantFinal: true })

test('mounted timeline and lane consume same-array appends and replace split output with the authoritative final', async (t) => {
  const pinia = createPinia()
  const events = useEventsStore(pinia)
  const scope = effectScope()
  t.after(() => scope.stop())
  const variants = scope.run(() => [
    useClusteredBlocks(channelId, { sessionId }),
    useClusteredBlocks(channelId, { sessionId, agentId, raw: true }),
  ])!
  const note = (text: string) => variants.forEach((view) => {
    assert.deepEqual(view.blocks.value.filter(b => b.kind === 'stream').map(buildStreamText), [text])
  })

  events.ingest(delta(1, '过'))
  await nextTick()
  await delay(90)
  note('过')
  const firstBlocks = variants.map(view => view.blocks.value[0])
  events.ingest(delta(2, '程'))
  events.ingest(delta(2, '重复')) // Replayed seq.
  await nextTick()
  note('过程')
  variants.forEach((view, i) => assert.equal(view.blocks.value[0], firstBlocks[i]))

  events.ingest(frame(3, 'agent.status.message', { text: '🔧 read_data' }))
  events.ingest(delta(4, '尾片。'))
  events.ingest(delta(5, 'foreign session', { sessionId: 'session-b' }))
  events.ingest(final(6, '过程数据已完整核对。'))
  await nextTick()
  note('过程数据已完整核对。')
  for (const view of variants) {
    assert.equal(view.blocks.value.find(b => b.kind === 'stream')?.settled, true)
    assert.equal(view.blocks.value.some(b => b.kind === 'tool'), true)
  }
  firstBlocks.forEach(block => assert.equal(block?.settled, true))
})

test('thinking snapshots accumulate into one block per segment and settle on done or the next event', () => {
  const cluster = new BlockClusterer()
  cluster.push(frame(1, 'agent.thinking', { text: '先核对批次…' }))
  cluster.push(frame(2, 'agent.thinking', { text: '先核对批次…再检查配方。' }))
  const first = cluster.blocks.find(block => block.kind === 'thinking')!
  assert.equal(cluster.blocks.filter(block => block.kind === 'thinking').length, 1)
  assert.equal(first.overrideText, '先核对批次…再检查配方。')
  assert.equal(first.settled, false)
  assert.equal(first.events.length, 2, 'snapshots stay as audit frames on the same block')

  cluster.push(frame(3, 'agent.thinking', { text: '先核对批次…再检查配方。', done: true }))
  assert.equal(first.settled, true)
  assert.equal(cluster.blocks.filter(block => block.kind === 'thinking').length, 1)

  cluster.push(frame(4, 'agent.block', {
    block: { kind: 'agent.tool', v: 1, harness: 'mock', tool: 'read', phase: 'start', text: '🔧 read' },
  }))
  cluster.push(frame(5, 'agent.thinking', { text: '读取后继续推理。' }))
  const second = cluster.blocks.filter(block => block.kind === 'thinking')[1]!
  assert.equal(second.overrideText, '读取后继续推理。')
  assert.equal(second.settled, false)
  // `done` 帧丢失时,后续任意非思考事件也必须让思考段落定。
  cluster.push(frame(6, 'agent.status.message', { text: '中间状态文本' }))
  assert.equal(second.settled, true)
})

test('Messages filter settles an interrupted stream without leaking task or session boundaries', async (t) => {
  const events = useEventsStore(createPinia())
  events.setFilter(channelId, 'messages')
  const scope = effectScope()
  t.after(() => scope.stop())
  const { blocks } = scope.run(() => useClusteredBlocks(channelId, { sessionId }))!
  events.ingest(delta(1, 'unfinished text'))
  await nextTick()
  await delay(90)
  const stream = blocks.value[0]!
  assert.equal(stream.settled, false)

  events.ingest(frame(2, 'agent.interrupted', { messageId: 'other' }, { taskId: 'other-task' }))
  events.ingest(frame(3, 'agent.status', { state: 'idle' }, { sessionId: 'other-session' }))
  await nextTick()
  assert.equal(stream.settled, false)

  events.ingest(frame(4, 'agent.interrupted', { messageId: 'actual' }))
  await nextTick()
  assert.equal(stream.settled, true)
  assert.deepEqual(blocks.value.map(b => b.kind), ['stream'])

  events.ingest(frame(5, 'agent.status', { state: 'busy' }))
  events.ingest(delta(6, 'resumed draft'))
  events.ingest(final(7, 'resumed answer'))
  await nextTick()
  assert.deepEqual(blocks.value.map(buildStreamText), ['unfinished text', 'resumed answer'])
})

test('late final replaces idle preview and the marked relay does not duplicate it', () => {
  const cluster = new BlockClusterer()
  cluster.sync([
    delta(1, 'early'),
    frame(2, 'agent.status', { state: 'idle' }),
    delta(3, ' late'),
    final(4, 'early and late'),
    frame(5, 'agent.message', { parts: [{ text: 'early and late' }], metadata: { 'x-aw-relayed': 'true' } }),
  ])
  const replies = cluster.blocks.filter(b => b.kind === 'stream' && !b.coveredBy)
  assert.deepEqual(replies.map(buildStreamText), ['early and late'])
  assert.ok(replies[0]?.settled)
})

test('lane receives the terminal event when another agent canceled its task', async (t) => {
  const events = useEventsStore(createPinia())
  const scope = effectScope()
  t.after(() => scope.stop())
  const { blocks } = scope.run(() => useClusteredBlocks(channelId, { sessionId, agentId, raw: true }))!
  events.ingest(delta(1, 'worker output'))
  events.ingest(frame(2, 'task.progress', { taskId, progress: 50, agentId }, { agentId: undefined }))
  events.ingest(frame(3, 'task.status', { taskId, state: 'CANCELED', assigneeId: agentId }, { agentId: 'lead' }))
  await nextTick()
  assert.equal(blocks.value.find(b => b.kind === 'stream')?.settled, true)
  assert.deepEqual(blocks.value.find(b => b.kind === 'task')?.events.map(event => event.type), ['task.progress', 'task.status'])
})

test('keyed output waits for missing chunks and late finals update only their own row', () => {
  const cluster = new BlockClusterer()
  const old = { runId: 'run-old', messageId: 'body' }
  const current = { runId: 'run-new', messageId: 'body' }
  cluster.push(frame(1, 'agent.delta', { ...old, chunkIndex: 1, delta: 'B' }))
  const first = cluster.blocks[0]!
  assert.equal(buildStreamText(first), '')
  cluster.push(frame(2, 'agent.delta', { ...old, chunkIndex: 0, delta: 'A' }))
  cluster.push(frame(3, 'agent.delta', { ...old, chunkIndex: 1, delta: 'duplicate' }))
  assert.equal(buildStreamText(first), 'AB')
  cluster.push(frame(4, 'agent.status', { state: 'idle' }))
  cluster.push(frame(5, 'agent.delta', { ...current, chunkIndex: 0, delta: 'new' }))
  const next = cluster.blocks.at(-1)!
  cluster.push(frame(6, 'agent.status.message', { ...old, text: 'AB final', assistantFinal: true }))
  cluster.push(frame(7, 'agent.delta', { ...old, chunkIndex: 2, delta: 'late fragment' }))
  assert.equal(cluster.blocks[0], first)
  assert.equal(buildStreamText(first), 'AB final')
  assert.equal(first.settled, true)
  assert.equal(buildStreamText(next), 'new')
  assert.equal(next.settled, false)

  const reopened = new BlockClusterer()
  reopened.push(frame(6, 'agent.status.message', { ...old, text: 'AB final', assistantFinal: true }))
  assert.equal(reopened.blocks[0]?.id, first.id)
  assert.equal(buildStreamText(reopened.blocks[0]!), 'AB final')
})

test('two assistant messages on one task retain their own final text and keep ordinary status separate', () => {
  const cluster = new BlockClusterer()
  cluster.sync([
    delta(1, 'first draft'),
    frame(2, 'agent.status.message', { text: 'ordinary status' }),
    final(3, 'first final'),
    delta(4, 'second draft'),
    final(5, 'second final'),
    frame(6, 'agent.status', { state: 'idle' }),
  ])
  const replies = cluster.blocks.filter(b => b.kind === 'stream' && !b.coveredBy)
  assert.deepEqual(replies.map(buildStreamText), ['first final', 'second final'])
  assert.ok(replies.every(b => b.settled))
  assert.equal(cluster.blocks.filter(b => b.kind === 'status').length, 1)
})
