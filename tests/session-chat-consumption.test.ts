import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { createPinia, defineStore } from 'pinia'
import { createRenderer, nextTick } from 'vue'
import type { ChannelMessageDto } from '../app/composables/workshop/useWorkshopApi'
import { blockHasVisibleContent, buildStreamText } from '../app/composables/workshop/useEventBlocks'
import type { AepEnvelope } from '../shared/workshop-protocol'

// Nuxt normally supplies these globals before the stores are imported.
let fetchHistory = async (_path: string, _options: { params: HistoryParams, headers: Record<string, string> }): Promise<HistoryResponse> => ({ code: 0, data: { items: [], hasMore: false } })
/** 当前路由参数:会话数据面只读 params.wsId(Workspace 路由作用域),用例可改写 */
const currentRoute = { params: {} as Record<string, string | string[]> }
Object.assign(globalThis, {
  defineStore,
  $fetch: (...args: Parameters<typeof fetchHistory>) => fetchHistory(...args),
  window: {},
  useRoute: () => currentRoute,
})
const { splitLiveAgentActivity, useSessionChat } = await import('../app/composables/workshop/useSessionChat')
const { useEventsStore } = await import('../app/stores/workshop/events')
const { useHitlStore } = await import('../app/stores/workshop/hitl')

const channelId = 'channel'
const sessionId = 'session'
const agentId = 'clone-1'
const peerId = 'clone-2'
const at = '2026-12-10T10:00:00.000Z'
const sessionPath = `/workshop/channels/${channelId}/sessions/${sessionId}`
type PageParams = { limit?: number, before?: string, beforeId?: string }
type HistoryParams = { limit: number, sessionId: string, beforeSeq?: number, excludeTypes: string }
type HistoryResponse = { code: number, data: { items: AepEnvelope[], hasMore: boolean } }

function historyFrame(seq: number, type: string, payload: object, scope: Partial<AepEnvelope> = {}): AepEnvelope {
  return { v: 1, seq, type, payload, at, channelId, sessionId, agentId, ...scope } as AepEnvelope
}

function message(id: string, createdAt = at, state = 'consumed'): ChannelMessageDto {
  return { id, channelId, sessionId, taskId: null, fromAgentId: null, toAgentId: null, role: 'ROLE_USER', parts: [{ text: id }], metadata: {}, state, createdAt }
}

function fixture(t: TestContext, beforeMount: AepEnvelope[] = []) {
  let list: (params: PageParams) => ChannelMessageDto[] | Promise<ChannelMessageDto[]> = () => []
  let post = (_path: string): Promise<object> => Promise.resolve({ messageId: 'sent' })
  const pageRequests: PageParams[] = []
  const historyRequests: HistoryParams[] = []
  const postCalls: Array<{ path: string, body: unknown }> = []
  let listHistory: (params: HistoryParams) => HistoryResponse | Promise<HistoryResponse> = () => ({ code: 0, data: { items: [], hasMore: false } })
  fetchHistory = async (path, opts) => {
    if (path !== `/api/workshop/channels/${channelId}/events`) throw new Error(`Unexpected fetch ${path}`)
    historyRequests.push(opts.params)
    return listHistory(opts.params)
  }
  const http = {
    async get(path: string, params: PageParams = {}) {
      if (path === `${sessionPath}/messages`) {
        pageRequests.push(params)
        return { data: { items: await list(params) } }
      }
      if (path === sessionPath) return { data: { id: sessionId, status: 'active', memberMap: { base1: agentId, base2: peerId } } }
      if (path === `${sessionPath}/members`) return { data: { agents: [], canPost: true } }
      if (path === `${sessionPath}/tasks`) return { data: [] }
      if (path === `${sessionPath}/brief`) return { data: null }
      throw new Error(`Unexpected GET ${path}`)
    },
    async post(path: string, body?: unknown) {
      postCalls.push({ path, body })
      return { data: await post(path) }
    },
  }
  Object.assign(globalThis, { useHttp: () => http })

  const renderer = createRenderer<object, object>({
    createElement: () => ({}),
    createText: () => ({}),
    createComment: () => ({}),
    parentNode: () => null,
    nextSibling: () => null,
    insert() {},
    remove() {},
    patchProp() {},
    setText() {},
    setElementText() {},
  })
  const pinia = createPinia()
  const events = useEventsStore(pinia)
  for (const event of beforeMount) events.ingest(event)
  useHitlStore(pinia).snapshotLoaded = true
  let chat!: ReturnType<typeof useSessionChat>
  const app = renderer.createApp({
    setup() {
      chat = useSessionChat(channelId, sessionId)
      return () => null
    },
  })
  app.use(pinia)
  app.mount({})
  t.after(() => app.unmount())

  return {
    chat,
    events,
    pageRequests,
    historyRequests,
    postCalls,
    setHistory(next: typeof listHistory) { listHistory = next },
    setList(next: typeof list) { list = next },
    setPost(next: typeof post) { post = next },
    async emit(type: string, payload: object, scope: Partial<Pick<AepEnvelope, 'agentId' | 'taskId' | 'sessionId'>> = {}) {
      events.ingest({ v: 1, type, seq: events.lastSeq(channelId) + 1, at, channelId, ...scope, payload } as AepEnvelope)
      await nextTick()
    },
    async liveDelta(agent: string, text: string, taskId?: string) {
      await this.emit('agent.delta', { delta: text }, { agentId: agent, taskId })
    },
  }
}

function a2a(id: string, metadata: Record<string, unknown> = {}, createdAt = at) {
  return { messageId: id, role: metadata['x-aw-from-agent'] ? 'ROLE_AGENT' : 'ROLE_USER', createdAt, parts: [{ text: id }], metadata }
}

test('drains scoped live frames after initial load and keeps the REST version of shared ids', async (t) => {
  const f = fixture(t)
  const initial = Promise.withResolvers<ChannelMessageDto[]>()
  f.setList(() => initial.promise)
  const loading = f.chat.loadAll()
  await f.emit('a2a.message', a2a('in-both', { 'x-aw-session-id': sessionId }))
  await f.emit('a2a.message', a2a('live-only', { 'x-aw-target-agent': agentId }))
  await f.emit('a2a.message', a2a('other-session', { 'x-aw-target-agent': agentId }), { sessionId: 'other' })
  await f.emit('agent.status', { state: 'busy' }, { agentId })
  await f.liveDelta(agentId, 'started during load')
  initial.resolve([message('in-both')])
  await loading
  assert.deepEqual(f.chat.messages.value.map(row => [row.id, row.state]), [['in-both', 'consumed'], ['live-only', 'pending']])
  assert.deepEqual(f.chat.busyAgents.value, { [agentId]: true })
  assert.equal(f.chat.live.value.length, 1)

  f.setList(() => [message('in-both')])
  await f.chat.loadAll()
  assert.deepEqual(f.chat.messages.value.map(row => row.id), ['in-both', 'live-only'])
})

test('human sends, routed sends and task submissions preserve live turns after POST', async (t) => {
  const f = fixture(t)
  await f.chat.loadAll()
  await f.liveDelta(peerId, 'already running')

  const humanPost = Promise.withResolvers<object>()
  f.setPost(() => humanPost.promise)
  const humanSend = f.chat.sendMessage('@Alice Hello')
  await f.liveDelta(agentId, 'new activity during human send')
  humanPost.resolve({ messageId: 'human' })
  assert.deepEqual(await humanSend, { human: true, sent: true })
  assert.deepEqual(f.chat.liveAgents.value.map(agent => agent.agentId), [peerId, agentId])

  for (const operation of ['message', 'task']) {
    const pending = Promise.withResolvers<object>()
    f.setPost(() => pending.promise)
    const sending = operation === 'message' ? f.chat.sendMessage('Hello', agentId) : f.chat.sendTask({ title: 'Inspect' })
    await f.liveDelta(peerId, `during ${operation}`)
    const count = f.chat.live.value.length
    pending.resolve({ toAgentId: agentId })
    const result = await sending
    if (operation === 'message') assert.deepEqual(result, { human: false, sent: true })
    assert.equal(f.chat.live.value.length, count)
    assert.deepEqual(f.chat.liveAgents.value.map(agent => agent.agentId), [peerId, agentId])
  }
})

test('sends carry the route workspace scope only on a workspace route', async (t) => {
  const f = fixture(t)
  const saved = { ...currentRoute.params }
  t.after(() => {
    currentRoute.params = saved
  })
  await f.chat.loadAll()

  await f.chat.sendMessage('outside a workspace')
  const plain = f.postCalls.at(-1)!
  assert.equal(plain.path, `${sessionPath}/messages`)
  assert.equal('workspaceId' in (plain.body as object), false, 'no workspace scope outside /workshop/w/:wsId')

  currentRoute.params = { wsId: 'ws-1' }
  await f.chat.sendMessage('inside a workspace')
  assert.equal((f.postCalls.at(-1)!.body as { workspaceId?: string }).workspaceId, 'ws-1', 'workspace scope must ride on the send')
})

test('concurrent Agent blocks show silent starts and keep each worker’s activity and terminal state separate', async (t) => {
  const f = fixture(t)
  await f.chat.loadAll()
  const first = { agentId, sessionId }
  const second = { agentId: peerId, sessionId, taskId: 'peer-task' }
  await f.emit('agent.status', { state: 'busy' }, first)
  await f.emit('agent.status', { state: 'busy' }, second)
  const grouped = () => splitLiveAgentActivity(f.chat.activity.value, f.chat.liveAgents.value)
  assert.deepEqual(grouped().live.map(({ agent, entries }) => [agent.agentId, entries.length]), [[agentId, 0], [peerId, 0]])

  await f.emit('agent.thinking', { text: 'Checking the batch.' }, first)
  await f.emit('agent.thinking', { text: 'Outside this conversation.' }, { ...first, sessionId: 'another-session' })
  const tool = { v: 1, kind: 'agent.tool', harness: 'omp', callId: 'call', tool: 'read', text: '🔧 read' }
  await f.emit('agent.block', { block: { ...tool, phase: 'start' } }, second)
  const [thinking, call] = grouped().live.map(group => group.entries[0]!.block)
  assert.equal(thinking?.overrideText, 'Checking the batch.')
  assert.equal(thinking?.settled, false)
  assert.equal(call?.settled, false)

  await f.emit('error', { code: 'RUN_ERROR', message: 'Model failed' }, first)
  assert.deepEqual(grouped().live.map(group => group.agent.agentId), [peerId])
  assert.equal(thinking?.settled, true)
  assert.equal(call?.settled, false)
  assert.deepEqual(grouped().history.map(entry => entry.block.kind), ['thinking', 'error'])

  await f.emit('agent.block', { block: { ...tool, phase: 'end', status: 'ok', resultPreview: 'Found batch record' } }, second)
  assert.equal(grouped().live[0]?.entries[0]?.block, call)
  assert.equal(call?.settled, true)
  assert.equal((call?.events.at(-1)?.payload as { block: { resultPreview?: string } }).block.resultPreview, 'Found batch record')
  await f.emit('task.status', { state: 'COMPLETED', assigneeId: peerId }, second)
  assert.deepEqual(grouped().live, [])
  assert.equal(grouped().history.filter(entry => entry.block.id === call?.id).length, 1)
})

test('first visible answer closes only its own reasoning and preserves independent reasoning rounds', async (t) => {
  const f = fixture(t)
  await f.chat.loadAll()
  const scope = { agentId, sessionId, taskId: 'analysis' }
  const other = { agentId: peerId, sessionId, taskId: 'analysis' }
  const thoughts = () => f.chat.activity.value.filter(entry => entry.block.kind === 'thinking').map(entry => entry.block)
  await f.emit('agent.thinking', { text: 'First check' }, scope)
  await f.emit('agent.thinking', { text: 'Separate check' }, other)
  await f.emit('agent.status.message', { text: '🔧' }, scope)
  await f.liveDelta(agentId, 'other task', 'inspect')
  await f.liveDelta(agentId, '…', scope.taskId)
  assert.deepEqual(thoughts().map(block => block.settled), [false, false])
  await f.liveDelta(agentId, 'Answer', scope.taskId)
  assert.deepEqual(thoughts().map(block => block.settled), [true, false])
  const history = f.chat.activity.value
  await f.liveDelta(agentId, ' continued', scope.taskId)
  assert.equal(f.chat.activity.value, history)
  await f.emit('agent.thinking', { text: 'Second check' }, scope)
  await f.emit('agent.status.message', { text: 'Done', assistantFinal: true }, scope)
  assert.deepEqual(thoughts().map(block => [block.overrideText, block.settled]), [
    ['First check', true], ['Separate check', false], ['Second check', true],
  ])
  await f.emit('a2a.message', a2a('Peer answer', { 'x-aw-from-agent': peerId }), other)
  assert.equal(thoughts()[1]?.settled, true)
})

test('buffered out-of-order chunks leave reasoning open until the first visible text', async (t) => {
  const f = fixture(t)
  await f.chat.loadAll()
  const scope = { agentId, sessionId }
  const output = { runId: 'run', messageId: 'reply' }
  await f.emit('agent.thinking', { text: 'Checking…' }, scope)
  await f.emit('agent.delta', { ...output, chunkIndex: 1, delta: 'answer' }, scope)
  assert.equal(f.chat.live.value.length, 0)
  assert.equal(f.chat.activity.value[0]?.block.settled, false)
  await f.emit('agent.delta', { ...output, chunkIndex: 0, delta: '…' }, scope)
  assert.equal(buildStreamText(f.chat.live.value[0]!), '…answer')
  assert.equal(f.chat.activity.value[0]?.block.settled, true)
})

test('a silent Agent indicator expires independently of other workers without disabling Stop', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = fixture(t)
  await f.chat.loadAll()
  await f.emit('agent.status', { state: 'busy' }, { agentId, sessionId })
  t.mock.timers.tick(60_000)
  await f.emit('agent.status', { state: 'busy' }, { agentId: peerId, sessionId })
  t.mock.timers.tick(30_000)
  assert.deepEqual(f.chat.liveAgents.value.map(agent => agent.agentId), [peerId])
  assert.equal(f.chat.busyAgents.value[agentId], true)
  await f.liveDelta(agentId, 'Late output')
  assert.deepEqual(f.chat.liveAgents.value.map(agent => agent.agentId), [peerId, agentId])
  await f.emit('agent.status', { state: 'idle' }, { agentId, sessionId })
  assert.deepEqual(f.chat.liveAgents.value.map(agent => agent.agentId), [peerId])
  assert.equal(f.chat.live.value[0]?.settled, true)
})

test('only matching relay and task terminals settle live output, including stale task frames', async (t) => {
  const f = fixture(t)
  await f.chat.loadAll()
  await f.emit('agent.status', { state: 'busy' }, { agentId })
  await f.liveDelta(agentId, 'chat turn')
  await f.liveDelta(peerId, 'parallel task', 'task-peer')

  await f.emit('a2a.message', a2a('assignment', { 'x-aw-from-agent': agentId, 'x-aw-target-agent': peerId, 'x-aw-task-kind': 'assign', 'x-aw-in-reply-to': 'chat' }), { sessionId })
  await f.emit('a2a.message', a2a('old-relay', { 'x-aw-from-agent': agentId, 'x-aw-relayed': 'true', 'x-aw-in-reply-to': 'old-chat' }), { sessionId })
  await f.emit('a2a.message', a2a('old-result', { 'x-aw-from-agent': agentId, 'x-aw-task-result': 'true' }), { sessionId, taskId: 'old-task' })
  await f.emit('task.status', { state: 'FAILED', taskId: 'old-task', assigneeId: agentId }, { agentId, sessionId })
  assert.equal(f.chat.busyAgents.value[agentId], true)
  assert.deepEqual(f.chat.liveAgents.value.map(agent => agent.agentId), [agentId, peerId])

  const relayMeta = { 'x-aw-relayed': 'true', 'x-aw-in-reply-to': 'chat' }
  await f.emit('agent.message', a2a('relay-frame', relayMeta), { agentId })
  await f.emit('a2a.message', a2a('final-reply', { ...relayMeta, 'x-aw-from-agent': agentId }), { sessionId })
  assert.deepEqual(f.chat.busyAgents.value, {})
  assert.deepEqual(f.chat.liveAgents.value.map(agent => agent.agentId), [peerId])

  await f.emit('task.status', { state: 'COMPLETED', taskId: 'task-peer', assigneeId: peerId }, { agentId: 'status-actor', sessionId })
  assert.deepEqual(f.chat.live.value, [])
  await f.emit('agent.status.message', { text: 'implicit completion' }, { agentId: peerId })
  assert.deepEqual(f.chat.live.value, [])
  await f.emit('agent.status', { state: 'busy' }, { agentId: peerId })
  await f.emit('agent.status.message', { text: 'old task status' }, { agentId: peerId, taskId: 'task-peer' })
  assert.deepEqual(f.chat.live.value, [])
  await f.liveDelta(peerId, 'new task', 'task-new')
  assert.equal(f.chat.live.value[0]?.taskId, 'task-new')
})

test('an interrupt response preserves a newer turn and the richer WebSocket interruption details', async (t) => {
  const f = fixture(t)
  await f.chat.loadAll()
  await f.emit('agent.status', { state: 'busy' }, { agentId })
  await f.liveDelta(agentId, 'before interrupt')

  const post = Promise.withResolvers<object>()
  f.setPost(() => post.promise)
  const interrupting = f.chat.interruptTurn(agentId)
  await f.emit('agent.interrupted', { messageId: 'original', resumeOfMessageId: 'partial', partialText: 'before interrupt' }, { agentId })
  assert.deepEqual(f.chat.live.value, [])
  await f.emit('agent.status', { state: 'busy' }, { agentId })
  await f.liveDelta(agentId, 'new turn')
  post.resolve({ interrupted: true, agentId, messageId: 'original', taskId: null })
  assert.equal(await interrupting, true)
  assert.equal(f.chat.live.value.length, 1)
  assert.equal(f.chat.busyAgents.value[agentId], true)
  assert.deepEqual(f.chat.interruptedTurns.value[agentId], { messageId: 'original', resumeOf: 'partial', partialText: 'before interrupt' })
})

test('consumes successive chunks and seals an idle turn before the next output', async (t) => {
  const f = fixture(t)
  await f.chat.loadAll()
  await f.emit('agent.status', { state: 'busy' }, { agentId })
  await f.liveDelta(agentId, 'first ')
  await f.liveDelta(agentId, 'answer')
  const block = f.chat.live.value.find(row => row.kind === 'stream')
  assert.ok(block)
  assert.equal(block.events.length, 2)
  await f.emit('agent.status', { state: 'idle' }, { agentId })
  assert.equal(block.settled, true)
  assert.equal(f.chat.busyAgents.value[agentId], undefined)
  await f.emit('agent.status', { state: 'busy' }, { agentId })
  await f.liveDelta(agentId, 'second answer')
  assert.equal(f.chat.live.value.filter(row => row.kind === 'stream').length, 1)
  assert.notEqual(f.chat.live.value.find(row => row.kind === 'stream')?.id, block.id)
})

test('mounting conversation mid-turn reconstructs the active text after the snapshot baseline', async (t) => {
  const seeded = (seq: number, type: string, payload: object, sid = sessionId) => ({
    v: 1, seq, type, payload, at, channelId, sessionId: sid, agentId,
  } as AepEnvelope)
  const f = fixture(t, [
    seeded(10, 'channel.snapshot', {}),
    seeded(11, 'agent.delta', { delta: 'previous answer' }),
    seeded(12, 'agent.status', { state: 'idle' }),
    seeded(13, 'agent.status', { state: 'busy' }),
    seeded(14, 'agent.delta', { delta: 'active ' }),
    seeded(15, 'agent.delta', { delta: 'reply' }),
    seeded(16, 'agent.delta', { delta: 'wrong session' }, 'other'),
  ])
  await f.chat.loadAll()
  assert.deepEqual(f.chat.live.value.map(block => block.overrideText), ['active reply'])
  await f.emit('agent.status.message', { text: 'complete reply', assistantFinal: true }, { agentId, sessionId })
  assert.deepEqual(f.chat.live.value.map(block => [block.overrideText, block.settled]), [['complete reply', true]])
})

test('an older task terminal does not erase a different live task from the same agent', async (t) => {
  const f = fixture(t)
  await f.chat.loadAll()
  await f.liveDelta(agentId, 'active output', 'active-task')
  await f.liveDelta(agentId, 'late output', 'old-task')
  await f.emit('task.status', { state: 'COMPLETED', taskId: 'old-task', assigneeId: agentId }, { sessionId })
  assert.deepEqual(f.chat.live.value.map(block => block.overrideText), ['active output'])
  assert.equal(f.chat.liveAgents.value[0]?.agentId, agentId)
})

test('older pagination uses the REST boundary and recent refreshes preserve UTC tie order and exhaustion', async (t) => {
  const f = fixture(t)
  const page = [message('z-first', '2026-12-10T18:00:00+08:00'), message('a-second'),
    ...Array.from({ length: 198 }, (_, i) => message(`recent-${i}`, '2026-12-10 11:00:00'))]
  const older = [message('older', '2026-12-10T17:00:00+08:00'), message('z-older-tie')]
  f.setList(params => params.before ? older : page)
  await f.chat.loadAll()
  await f.emit('a2a.message', a2a('live-earlier', { 'x-aw-session-id': sessionId }, '2026-12-10T15:00:00+08:00'))
  assert.deepEqual(f.chat.messages.value.slice(0, 3).map(row => row.id), ['live-earlier', 'z-first', 'a-second'])
  assert.equal(f.chat.hasMore.value, true)

  await f.chat.loadOlder()
  assert.deepEqual(f.pageRequests[1], { limit: 200, before: page[0]?.createdAt, beforeId: 'z-first' })
  assert.equal(f.chat.hasMore.value, false)
  assert.deepEqual(f.chat.messages.value.slice(0, 5).map(row => row.id), ['live-earlier', 'older', 'z-older-tie', 'z-first', 'a-second'])
  await f.chat.loadMessages()
  assert.equal(f.chat.hasMore.value, false)
  await f.chat.loadOlder()
  assert.equal(f.pageRequests.length, 3)
  assert.deepEqual(f.chat.messages.value.slice(0, 5).map(row => row.id), ['live-earlier', 'older', 'z-older-tie', 'z-first', 'a-second'])
})

test('projects authenticated v1 history without a WebSocket and uses mailbox rows to delimit legacy status', async (t) => {
  const f = fixture(t)
  f.setList(() => [{ ...message('mailbox-reply', '2026-12-10T10:00:00.600Z'), fromAgentId: agentId }])
  const frames = [
    historyFrame(1, 'agent.status.message', { text: '🔧 read_data' }),
    historyFrame(2, 'agent.status.message', { text: 'Thinking summary' }),
    historyFrame(3, 'agent.status.message', { text: 'mailbox-reply' }, { at: '2026-12-10T10:00:00.400Z' }),
    historyFrame(4, 'agent.status.message', { text: 'explicit assistant reply', assistantFinal: true }),
    historyFrame(5, 'agent.message', { parts: [{ text: 'historical assistant reply' }] }),
    historyFrame(6, 'agent.status.message', { text: 'Todo updated' }, { at: '2026-12-10T10:00:00.700Z' }),
    historyFrame(7, 'task.paused', { taskId: 't', pausedAt: at }),
    historyFrame(8, 'task.resumed', { taskId: 't' }),
    historyFrame(9, 'agent.status.message', { text: 'wrong session' }, { sessionId: 'other' }),
    historyFrame(10, 'agent.block', { block: {} }),
  ]
  f.setHistory(() => ({ code: 0, data: { items: frames, hasMore: false } }))
  await f.chat.loadAll()
  assert.deepEqual(f.historyRequests, [{ limit: 200, sessionId, excludeTypes: 'agent.delta' }])
  assert.deepEqual(f.chat.activity.value.map(({ id, seq, block }) => [id, seq, block.kind, block.events.map(e => e.seq)]), [
    [`${channelId}:1`, 1, 'tool', [1]],
    [`${channelId}:2`, 2, 'status', [2]],
    [`${channelId}:6`, 6, 'status', [6]],
    [`${channelId}:7`, 7, 'task', [7, 8]],
  ])
  assert.deepEqual(f.chat.live.value, [])
})

test('replays a durable relay until its matching mailbox reply is available', async (t) => {
  const f = fixture(t)
  const metadata = { 'x-aw-relayed': 'true', 'x-aw-in-reply-to': 'origin' }
  const payload = { messageId: 'relay-event', role: 'ROLE_AGENT', parts: [{ text: 'Saved relay' }], metadata }
  const event = historyFrame(1, 'agent.message', payload)
  f.setHistory(() => ({ code: 0, data: { items: [event], hasMore: false } }))
  await f.chat.loadAll()
  assert.deepEqual(f.chat.activity.value.map(entry => buildStreamText(entry.block)), ['Saved relay'])
  assert.equal(f.chat.live.value.length, 0)

  f.setList(() => [{ ...message('mailbox'), fromAgentId: agentId, role: 'ROLE_AGENT', parts: [{ text: 'Mailbox version' }], metadata }])
  await f.chat.resync()
  assert.deepEqual(f.chat.messages.value.map(row => row.id), ['mailbox'])
  assert.equal(f.chat.activity.value.length, 0)
})

test('projects a textless process phase as activity on live delivery and replay', async (t) => {
  const f = fixture(t)
  const payload = { text: '', phase: 'thinking_started' }
  const frame = historyFrame(1, 'agent.status.message', payload)
  await f.chat.loadAll()
  await f.emit('agent.status.message', payload, { agentId, sessionId })
  const activity = () => f.chat.activity.value.map(({ block }) => [block.kind, block.events.map(event => event.payload)])
  assert.deepEqual(activity(), [['status', [payload]]])
  assert.deepEqual(f.chat.live.value, [])
  f.setHistory(() => ({ code: 0, data: { items: [frame], hasMore: false } }))
  await f.chat.loadAll()
  assert.deepEqual(activity(), [['status', [payload]]])
  assert.deepEqual(f.chat.live.value, [])
})

test('merges live tools with database history and keeps the activity projection stable through deltas and snapshots', async (t) => {
  const f = fixture(t)
  const tool = { v: 1, kind: 'agent.tool', harness: 'omp', tool: 'read', phase: 'start', callId: 'call', text: '🔧 read' }
  await f.chat.loadAll()
  await f.emit('agent.status', { state: 'busy' }, { agentId, sessionId })
  await f.emit('agent.block', { block: tool }, { agentId, sessionId })
  await f.emit('agent.status.message', { text: tool.text }, { agentId })
  await f.emit('agent.status.message', { text: 'wrong session' }, { agentId, sessionId: 'other' })
  const beforeDeltas = f.chat.activity.value
  await f.liveDelta(agentId, 'draft ')
  await f.liveDelta(agentId, 'reply')
  assert.equal(f.chat.activity.value, beforeDeltas)
  assert.deepEqual(f.chat.live.value.map(block => block.kind), ['stream'])
  assert.equal(beforeDeltas.length, 1)
  assert.equal(beforeDeltas[0]?.seq, 2)

  const replay = [historyFrame(2, 'agent.block', { block: tool }), historyFrame(3, 'agent.status.message', { text: tool.text })]
  f.setHistory(() => ({ code: 0, data: { items: replay, hasMore: false } }))
  await f.chat.resync()
  assert.equal(f.chat.activity.value, beforeDeltas)
  await f.emit('channel.snapshot', {}, { sessionId })
  assert.deepEqual(f.chat.live.value, [])
  assert.equal(f.chat.activity.value[0]?.id, beforeDeltas[0]?.id)

  await f.emit('agent.block', { block: { ...tool, phase: 'end', status: 'ok', text: '🔧 read ✓' } }, { agentId, sessionId })
  assert.deepEqual(f.chat.activity.value.map(entry => entry.block.events.map(e => e.seq)), [[2, 8]])
})

test('hidden lifecycle frames settle only the matching tool activity during live delivery and replay', async (t) => {
  const f = fixture(t)
  await f.chat.loadAll()
  const taskId = 'tool-task'
  const tool = { block: { v: 1, kind: 'agent.tool', harness: 'omp', tool: 'read', phase: 'start', callId: 'call', text: '🔧 read' } }
  await f.emit('agent.block', tool, { agentId, sessionId, taskId })
  const open = f.chat.activity.value[0]
  assert.equal(open?.block.settled, false)

  await f.emit('agent.status', { state: 'idle' }, { agentId: peerId, sessionId })
  await f.emit('agent.interrupted', { messageId: 'elsewhere' }, { agentId, sessionId, taskId: 'other-task' })
  assert.equal(f.chat.activity.value[0], open)
  await f.emit('agent.interrupted', { messageId: 'interrupted' }, { agentId, sessionId, taskId })
  assert.deepEqual(f.chat.activity.value.map(entry => [entry.id, entry.block.settled]), [[open?.id, true]])

  await f.emit('agent.block', tool, { agentId: peerId, sessionId })
  await f.emit('agent.status', { state: 'idle' }, { agentId: peerId, sessionId })
  const liveActivity = f.chat.activity.value.map(entry => [entry.id, entry.block.settled])
  assert.deepEqual(liveActivity, [[`${channelId}:1`, true], [`${channelId}:5`, true]])

  const replay = f.events.rings[channelId]!.items
  // Mount with an empty ring and hydrate the same history through the authenticated endpoint.
  const fresh = fixture(t)
  fresh.setHistory(() => ({ code: 0, data: { items: replay, hasMore: false } }))
  await fresh.chat.loadAll()
  assert.deepEqual(fresh.chat.activity.value.map(entry => [entry.id, entry.block.settled]), liveActivity)
})

test('paginates activity independently and fills a reconnect gap across database pages', async (t) => {
  const f = fixture(t)
  const report = (seq: number) => historyFrame(seq, 'agent.status.message', { text: `status ${seq}` })
  const page = (items: AepEnvelope[], hasMore: boolean) => ({ code: 0, data: { items, hasMore } })
  f.setHistory(params => params.beforeSeq === 10 ? page([report(5)], false) : page([report(10)], true))
  await f.chat.loadAll()
  assert.equal(f.chat.hasMore.value, true)
  await f.chat.loadOlder()
  assert.equal(f.historyRequests[1]?.beforeSeq, 10)
  assert.equal(f.pageRequests.length, 1)
  assert.equal(f.chat.hasMore.value, false)

  f.setHistory(params => params.beforeSeq === 30 ? page([report(10), report(20)], true) : page([report(30), report(40)], true))
  await f.chat.resync()
  assert.deepEqual(f.historyRequests.map(request => request.beforeSeq), [undefined, 10, undefined, 30])
  assert.deepEqual(f.chat.activity.value.flatMap(entry => entry.block.events.map(e => e.seq)), [5, 10, 20, 30, 40])
  assert.equal(f.chat.hasMore.value, false)
})

test('a snapshot rewind discards reused sequences and ignores an older in-flight history response', async (t) => {
  const durable = historyFrame(2, 'agent.status.message', { text: 'durable' })
  const unflushed = historyFrame(10, 'agent.status.message', { text: 'old publisher' })
  const f = fixture(t, [durable, unflushed])
  f.setHistory(() => ({ code: 0, data: { items: [durable], hasMore: false } }))
  await f.chat.loadAll()

  const oldResponse = Promise.withResolvers<HistoryResponse>()
  f.setHistory(() => oldResponse.promise)
  const oldRequest = f.chat.resync()
  f.setHistory(() => ({ code: 0, data: { items: [durable], hasMore: false } }))
  f.events.ingest(historyFrame(5, 'channel.snapshot', {}))
  await nextTick()
  await f.emit('agent.status.message', { text: 'new publisher' }, { agentId, sessionId })
  oldResponse.resolve({ code: 0, data: { items: [unflushed], hasMore: false } })
  await oldRequest
  assert.deepEqual(f.chat.activity.value.flatMap(entry => entry.block.events.map(e => e.seq)), [2, 6])
})

test('thinking frames become a durable thinking block while punctuation-only noise never creates rows', async (t) => {
  const f = fixture(t)
  await f.chat.loadAll()
  await f.emit('agent.status', { state: 'busy' }, { agentId })
  await f.emit('agent.thinking', { text: '先核对批次…' }, { agentId, sessionId })
  await f.emit('agent.thinking', { text: '先核对批次…再检查配方。' }, { agentId, sessionId })
  await f.emit('agent.thinking', { text: '先核对批次…再检查配方。', done: true }, { agentId, sessionId })
  const thinking = f.chat.activity.value.find(entry => entry.block.kind === 'thinking')
  assert.equal(thinking?.block.overrideText, '先核对批次…再检查配方。')
  assert.equal(thinking?.block.settled, true)

  // 静默回合的纯标点状态/流块不占时间线(用户截图的空行):数据保留,呈现层隐藏。
  await f.emit('agent.status.message', { text: '.' }, { agentId, sessionId })
  await f.emit('agent.delta', { delta: '.' }, { agentId })
  await f.emit('agent.thinking', { text: '.', done: true }, { agentId, sessionId })
  const noiseStatus = f.chat.activity.value.find(entry => entry.block.kind === 'status')
  assert.ok(noiseStatus)
  assert.equal(blockHasVisibleContent(noiseStatus.block), false)
  const thoughts = f.chat.activity.value.filter(entry => entry.block.kind === 'thinking')
  assert.equal(thoughts.length, 2)
  assert.equal(blockHasVisibleContent(thoughts[0]!.block), true)
  assert.equal(blockHasVisibleContent(thoughts[1]!.block), false)
  assert.deepEqual(f.chat.live.value, [])
})

test('mailbox replies win over matching legacy previews and retain the event order anchor', async (t) => {
  const f = fixture(t, [historyFrame(1, 'agent.message', { messageId: 'old', parts: [{ text: 'old assistant body' }] })])
  await f.chat.loadAll()
  assert.deepEqual(f.chat.live.value, [])
  await f.liveDelta(agentId, 'final reply')
  const metadata = { 'x-aw-from-agent': agentId, 'x-aw-relayed': 'true', 'x-aw-in-reply-to': 'request' }
  await f.emit('a2a.message', a2a('final reply', metadata, '2026-12-10 10:00:00'), { sessionId })
  await f.emit('agent.message', a2a('late assistant frame', metadata), { agentId, sessionId })
  await f.emit('agent.status.message', { text: 'final reply', assistantFinal: true }, { agentId, sessionId })
  assert.deepEqual(f.chat.activity.value, [])
  assert.deepEqual(f.chat.live.value, [])

  f.setList(() => [{ ...message('final reply', '2026-12-10 10:00:00'), fromAgentId: agentId, metadata }])
  await f.chat.loadMessages()
  assert.deepEqual(f.chat.messageEventTimes.value.get('final reply'), { at, seq: 3 })
  assert.equal(f.chat.messages.value[0]?.createdAt, '2026-12-10 10:00:00')
})
