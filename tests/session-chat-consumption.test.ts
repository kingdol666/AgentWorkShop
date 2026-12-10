import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { createPinia, defineStore } from 'pinia'
import { createRenderer, nextTick } from 'vue'
import type { ChannelMessageDto } from '../app/composables/workshop/useWorkshopApi'
import type { AepEnvelope } from '../shared/workshop-protocol'

// Nuxt normally auto-imports defineStore for the chat store and useHttp for the API.
Object.assign(globalThis, { defineStore })
const { useSessionChat } = await import('../app/composables/workshop/useSessionChat')
const { useEventsStore } = await import('../app/stores/workshop/events')
const { useHitlStore } = await import('../app/stores/workshop/hitl')

const channelId = 'channel'
const sessionId = 'session'
const agentId = 'clone-1'
const peerId = 'clone-2'
const at = '2026-12-10T10:00:00.000Z'
const sessionPath = `/workshop/channels/${channelId}/sessions/${sessionId}`
type PageParams = { limit?: number, before?: string, beforeId?: string }

function message(id: string, createdAt = at, state = 'consumed'): ChannelMessageDto {
  return { id, channelId, sessionId, taskId: null, fromAgentId: null, toAgentId: null, role: 'ROLE_USER', parts: [{ text: id }], metadata: {}, state, createdAt }
}

function fixture(t: TestContext) {
  let list: (params: PageParams) => ChannelMessageDto[] | Promise<ChannelMessageDto[]> = () => []
  let post = (_path: string): Promise<object> => Promise.resolve({ messageId: 'sent' })
  const pageRequests: PageParams[] = []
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
    async post(path: string) {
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
    pageRequests,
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
  assert.deepEqual(await humanSend, { human: true })
  assert.deepEqual(f.chat.liveAgents.value.map(agent => agent.agentId), [peerId, agentId])

  for (const operation of ['message', 'task']) {
    const pending = Promise.withResolvers<object>()
    f.setPost(() => pending.promise)
    const sending = operation === 'message' ? f.chat.sendMessage('Hello', agentId) : f.chat.sendTask({ title: 'Inspect' })
    await f.liveDelta(peerId, `during ${operation}`)
    const count = f.chat.live.value.length
    pending.resolve({ toAgentId: agentId })
    const result = await sending
    if (operation === 'message') assert.deepEqual(result, { human: false })
    assert.equal(f.chat.live.value.length, count)
    assert.deepEqual(f.chat.liveAgents.value.map(agent => agent.agentId), [peerId, agentId])
  }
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
