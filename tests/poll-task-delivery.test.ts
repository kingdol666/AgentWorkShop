import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentInfo, AgentWorkspace } from '../server/services/workshop/agents/agent-interface'
import type { WorkspaceTask } from '../server/services/workshop/types/task'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-poll-task-delivery-'))

const { openWorkshopDb } = await import('../server/services/workshop/db/database/open')
const { createMessageRepo } = await import('../server/services/workshop/db/message.repo')
const { createChannelRepo } = await import('../server/services/workshop/db/channel.repo')
const { createChannelSessionRepo } = await import('../server/services/workshop/db/channel-session.repo')
const { createTaskRepo } = await import('../server/services/workshop/db/task.repo')
const { TaskEngine } = await import('../server/services/workshop/runtime/task-engine')
const { AgentRuntime } = await import('../server/services/workshop/runtime/agent-runtime')
const { Mailbox } = await import('../server/services/workshop/runtime/mailbox')
const { fenceToMetadata } = await import('../server/services/workshop/runtime/task-engine/lease')
const { handlePollMessages } = await import('../server/services/workshop/agents/host-tool-bridge/tools/messaging')
const { createSessionState } = await import('../server/services/workshop/agents/host-tool-bridge')

class Runtime extends AgentRuntime {
  idle() {
    this.abortController = null
  }

  finishSupervision() {
    this.supervisionAttempt = { ...this.supervisionAttempt, attemptId: 'next-supervision', state: 'IDLE' }
  }

  begin(task: WorkspaceTask) {
    this.currentTaskId = task.id
    this.currentTaskFence = { generation: task.assignmentGeneration, leaseId: task.executionLeaseId }
    this.abortController = new AbortController()
    return this.abortController
  }
}

function fixture(t: TestContext) {
  const db = openWorkshopDb(':memory:')
  const messages = createMessageRepo(db)
  const engine = new TaskEngine({ tasks: createTaskRepo(db), messages })
  const channelId = createChannelRepo(db).create({ name: 'poll' }).id
  createChannelSessionRepo(db).create({ id: 'session', channelId, memberMap: {} })
  const agentId = 'lead'
  const root = engine.create({ channelId, sessionId: 'session', creatorId: 'user', assigneeId: agentId, title: 'root', description: 'do-not-replay-root' })
  engine.transition(root.id, 'WORKING', agentId)
  const mailbox = new Mailbox(messages, channelId, agentId, () => {})
  const runtime = new Runtime(
    { id: agentId, channelId, name: 'Lead', role: 'worker', harness: 'mock' } as AgentInfo,
    {} as never, { taskEngine: engine, mailbox, bus: {} as never, workspace: {} as never },
  )
  const controller = runtime.begin(root)
  t.after(() => {
    controller.abort()
    db.close()
  })
  const state = createSessionState()
  state.currentTaskId = root.id
  const ws = {
    waitMailbox: (limit: number, wait: number) => runtime.waitPending(limit, wait),
    ackMailbox: async (ids: string[]) => {
      for (const id of ids) {
        const token = mailbox.claim(id)
        if (token) mailbox.markConsumed(id, token)
      }
    },
  } as AgentWorkspace
  const poll = (wait = 0) => handlePollMessages({ wait_seconds: wait, limit: 1 }, state, ws)
  const enqueue = (messageId: string, metadata: Record<string, unknown>) => mailbox.enqueue({
    messageId, contextId: channelId, taskId: root.id, role: 'ROLE_AGENT', parts: [{ text: messageId }], metadata,
  })
  function branch() {
    const child = engine.create({ channelId, sessionId: 'session', parentId: root.id, assigneeId: 'dev', creatorId: agentId, title: 'sub' })
    engine.transition(child.id, 'WORKING', 'dev')
    return () => {
      const done = engine.complete(child.id, [{ artifactId: 'output', name: 'report', parts: [{ text: 'do-not-replay-delivery' }] }])
      engine.onChildCompleted(done)
      return child.id
    }
  }
  return { root, poll, mailbox, branch, enqueue, controller, runtime, state }
}

test('poll notifies each fresh child delivery once while preserving the queued scheduler handoff', async (t) => {
  const f = fixture(t)
  const first = f.branch()()
  const firstPoll = await f.poll()
  assert.match(firstPoll.text, new RegExp(first))
  assert.doesNotMatch(firstPoll.text, /do-not-replay|已读即取/)
  assert.match((await f.poll()).text, /收件箱为空/)
  const finish = f.branch()
  const waiting = f.poll(1)
  await new Promise(resolve => setTimeout(resolve, 30))
  const next = finish()
  const response = await waiting
  assert.ok(response.text.includes(next) && !response.text.includes(first))
  assert.match((await f.poll()).text, /收件箱为空/)
  const pending = await f.mailbox.peek(10)
  assert.deepEqual(pending.map(m => m.metadata?.['x-aw-child-task-id']), [first, next])
  assert.ok(pending.every(m => m.parts.some(p => 'text' in p && p.text.includes('do-not-replay-root'))))
})

test('control and human messages cannot starve peers, even with concurrent reads and a one-item limit', async (t) => {
  const f = fixture(t)
  for (let i = 0; i < 12; i++) f.enqueue('assign' + i, { 'x-aw-task-kind': 'assign' })
  f.enqueue('human', { 'x-aw-from-label': 'human', 'x-aw-require-reply': 'true' })
  f.enqueue('stale', { ...fenceToMetadata(f.root), 'x-aw-task-kind': 'child-completed', 'x-aw-child-task-id': 'old', 'x-aw-execution-lease-id': 'stale' })
  f.enqueue('peer-reply', { 'x-aw-from-agent': 'dev' })
  const reads = await Promise.all([f.poll(), f.poll()])
  assert.equal(reads.filter(r => r.text.includes('peer-reply')).length, 1)
  assert.equal((await f.mailbox.peek(25)).length, 14)
  assert.match((await f.poll()).text, /收件箱为空/)
})

test('an aborted poll cannot take messages belonging to a later turn', async (t) => {
  const f = fixture(t)
  const waiting = f.poll(1)
  f.controller.abort()
  f.enqueue('new-reply', { 'x-aw-from-agent': 'dev' })
  assert.doesNotMatch((await waiting).text, /new-reply/)
  assert.equal((await f.mailbox.peek(1))[0]?.messageId, 'new-reply')
})

test('abort between the mailbox snapshot and poll delivery leaves the message and reply context untouched', async (t) => {
  const f = fixture(t)
  f.enqueue('still-pending', { 'x-aw-from-agent': 'dev', 'x-aw-require-reply': 'true' })
  const before = f.state.replyContext
  const result = f.poll()
  queueMicrotask(() => f.controller.abort())
  assert.doesNotMatch((await result).text, /still-pending/)
  assert.equal(f.state.replyContext, before)
  assert.equal((await f.mailbox.peek(1))[0]?.messageId, 'still-pending')
  f.runtime.begin(f.root)
  assert.match((await f.poll()).text, /still-pending/)
  assert.deepEqual(f.state.replyContext, { fromId: 'dev', messageId: 'still-pending' })
})

test('an idle long poll cannot steal an incoming turn’s peer message', async (t) => {
  const f = fixture(t)
  f.runtime.idle()
  const idle = f.poll(1)
  await new Promise(resolve => setTimeout(resolve, 10))
  f.runtime.begin(f.root)
  f.enqueue('next-turn', { 'x-aw-from-agent': 'dev' })
  const next = f.poll()
  assert.doesNotMatch((await idle).text, /next-turn/)
  assert.match((await next).text, /next-turn/)
  assert.equal((await f.mailbox.peek(1)).length, 0)
})

test('idle poll expires even when a supervision starts and finishes between two mailbox checks', async (t) => {
  const f = fixture(t)
  f.runtime.idle()
  const idle = f.poll(1)
  await new Promise(resolve => setImmediate(resolve))
  f.runtime.finishSupervision()
  f.enqueue('post-supervision', { 'x-aw-from-agent': 'dev' })
  assert.doesNotMatch((await idle).text, /post-supervision/)
  assert.match((await f.poll()).text, /post-supervision/)
})

test('a peer message already claimed by steer cannot be rendered or change reply context', async (t) => {
  const f = fixture(t)
  f.enqueue('steered', { 'x-aw-from-agent': 'dev', 'x-aw-require-reply': 'true' })
  const before = f.state.replyContext
  const result = f.poll()
  let token: string | null = null
  queueMicrotask(() => {
    token = f.mailbox.claim('steered')
  })
  assert.doesNotMatch((await result).text, /steered/)
  assert.equal(f.state.replyContext, before)
  assert.ok(token)
  assert.ok(f.mailbox.releaseClaim('steered', token))
  assert.match((await f.poll()).text, /steered/)
})
