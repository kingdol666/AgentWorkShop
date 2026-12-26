import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { AgentEvent, AgentInfo, AgentInterface, AgentRunContext, AgentWorkspace } from '../server/services/workshop/agents/agent-interface'
import type { A2AMessage } from '../server/services/workshop/types/a2a'
import type { ExecutionFence } from '../server/services/workshop/runtime/task-engine/lease'
import type { HostToolSessionState } from '../server/services/workshop/agents/host-tool-bridge/types'
import type { WorkspaceTask } from '../server/services/workshop/types/task'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-r64-task-evidence-'))

const { openWorkshopDb } = await import('../server/services/workshop/db/database')
const { initWorkshopDb } = await import('../server/services/workshop/db/database/open')
const { createTaskRepo } = await import('../server/services/workshop/db/task.repo')
const { createMessageRepo } = await import('../server/services/workshop/db/message.repo')
const { TaskEngine } = await import('../server/services/workshop/runtime/task-engine')
const { isSubstantiveTaskArtifact } = await import('../server/services/workshop/runtime/task-engine/helpers')
const { handleCompleteTask } = await import('../server/services/workshop/agents/host-tool-bridge/tools/progress')
const { Mailbox } = await import('../server/services/workshop/runtime/mailbox')
const { AgentRuntime } = await import('../server/services/workshop/runtime/agent-runtime/facade')
const { fenceMatches, fenceToMetadata, issueLeaseFields } = await import('../server/services/workshop/runtime/task-engine/lease')
const { harnessImplicitCompletionFallback } = await import('../server/services/workshop/agents/registry')

test('R64-1: 框架过程工件 output/goal-summary/input 不算实质交付物', () => {
  const art = (name: string, text = 'content') => ({ artifactId: randomUUID(), name, parts: [{ text }] })
  assert.equal(isSubstantiveTaskArtifact(art('output', '当前状态汇总（任务仍在执行中，等待 HITL 回执注入）')), false)
  assert.equal(isSubstantiveTaskArtifact(art('goal-summary', '【目标完成总结】')), false)
  assert.equal(isSubstantiveTaskArtifact(art('input', 'task input')), false)
  assert.equal(isSubstantiveTaskArtifact(art('report', '   ')), false)
  assert.equal(isSubstantiveTaskArtifact(art('report', '交付内容')), true)
  assert.equal(isSubstantiveTaskArtifact(art('deliverable', '结论与数据')), true)
})

test('R64-1: TaskEngine 只收到 output artifact 时拒绝完成', () => {
  const db = openWorkshopDb(':memory:')
  const now = new Date().toISOString()
  db.prepare('INSERT INTO channels (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run('ch-1', 'R64', now, now)
  const engine = new TaskEngine({ tasks: createTaskRepo(db), messages: createMessageRepo(db) }, { onTaskChange: () => {} })
  const task = engine.create({ channelId: 'ch-1', creatorId: 'user-1', assigneeId: 'worker-1', title: 'R63-3 形态' })
  engine.transition(task.id, 'WORKING', 'user-1')
  assert.throws(
    () => engine.complete(task.id, [{ artifactId: randomUUID(), name: 'output', parts: [{ text: '当前状态汇总（仍在执行中，等待 HITL 回执注入）' }] }]),
    (err: unknown) => (err as { code?: string }).code === 'TASK_DELIVERABLE_REQUIRED',
  )
  const done = engine.complete(task.id, [{ artifactId: randomUUID(), name: 'deliverable', parts: [{ text: '真实交付' }] }])
  assert.equal(done.state, 'COMPLETED')
})

test('R64-1: worker 不能在普通回合用显式 task_id 完成排队中的任务', async () => {
  const base: WorkspaceTask = {
    id: 'task-1', channelId: 'ch', state: 'SUBMITTED', assigneeId: 'worker-1', creatorId: 'lead-1',
    title: 'queued', progress: 0, retryCount: 0, artifacts: [], history: [],
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  }
  const completed: string[] = []
  const ws = {
    getTask: async (id: string) => (id === base.id ? base : null),
    listTasks: async () => [base],
    completeTask: async (id: string) => {
      completed.push(id)
      return { ...base, state: 'COMPLETED' }
    },
    myQueue: async () => ({ queued: [], completed: [], current: undefined }),
  } as unknown as AgentWorkspace
  const state: HostToolSessionState = { currentTaskId: null, sessionId: null, sourceChatMessageId: null, sourceChatDeliveryId: null, replyContext: null }
  const denied = await handleCompleteTask({ task_id: 'task-1', summary: '绕过 assign' }, state, ws, undefined, undefined, 'worker')
  assert.equal(denied.isError, true)
  assert.equal(completed.length, 0)
  const lead = await handleCompleteTask({ task_id: 'task-1', summary: 'lead 代收口' }, state, ws, undefined, undefined, 'lead')
  assert.equal(lead.isError, undefined)
  assert.equal(completed.length, 1)
})

async function runtimeFixture(harness: string) {
  const db = new DatabaseSync(':memory:')
  initWorkshopDb(db)
  db.exec('PRAGMA foreign_keys = OFF')
  const repo = createMessageRepo(db)
  const mailbox = new Mailbox(repo, 'ch', 'worker', () => {})
  const task = {
    id: 'task', channelId: 'ch', title: 'R63-3', state: 'WORKING', assigneeId: 'worker', createdAt: new Date().toISOString(),
    ...issueLeaseFields(1, 'worker'), artifacts: [] as Array<{ name?: string, parts: Array<{ text: string }> }>,
  }
  const transitions: string[] = []
  let completions = 0
  const engine = {
    get: (id: string) => (id === task.id ? task : undefined),
    assertAssignmentFence: (id: string, fence?: ExecutionFence) => id === task.id && fenceMatches(task, fence),
    list: () => [task],
    queueViewOf: () => ({ current: task, queued: [], completed: [] }),
    async transition(_id: string, state: string) {
      transitions.push(state)
      task.state = state
      return task
    },
    applyEvent(_id: string, event: AgentEvent) {
      if (event.kind === 'artifact') task.artifacts.push(event.artifact as typeof task.artifacts[number])
    },
    complete() {
      completions += 1
      task.state = 'COMPLETED'
      return task
    },
    onChildCompleted() {},
  }
  const events: AgentEvent[] = [
    { kind: 'artifact', artifact: { artifactId: 'out-1', name: 'output', parts: [{ text: '当前状态汇总（任务 R63-3 仍在执行中，等待 HITL 回执注入）：trial 已证实，等待后续 apply' }] }, lastChunk: true, totalChunks: 1 },
    { kind: 'status', status: { state: 'WORKING', timestamp: new Date().toISOString(), message: { messageId: 'm1', contextId: 'ch', role: 'ROLE_AGENT', parts: [{ text: '当前状态汇总（任务 R63-3 仍在执行中，等待 HITL 回执注入）：trial 已证实，等待后续 apply' }] } } },
  ]
  const impl = {
    async* run(_request: unknown, _context: AgentRunContext) {
      for (const ev of events) yield ev
    },
  }
  const processed = Promise.withResolvers<undefined>()
  class TestRuntime extends AgentRuntime {
    protected async processMessage(message: A2AMessage, claimToken: string): Promise<void> {
      try {
        await super.processMessage(message, claimToken)
      }
      finally {
        processed.resolve(undefined)
      }
    }
  }
  const runtime = new TestRuntime(
    { id: 'worker', channelId: 'ch', name: 'Worker', role: 'worker', harness, config: {} } as AgentInfo,
    impl as unknown as AgentInterface,
    {
      mailbox, taskEngine: engine as never,
      bus: { emit() {}, notifyAgent() {}, wakeScheduler() {} } as never,
      workspace: {} as never,
      memory: { async recall() { return undefined }, async recordTaskOutcome() {}, async recordPeerExchange() {} } as never,
    } as never,
  )
  const message: A2AMessage = {
    messageId: 'message', contextId: 'ch', taskId: 'task', role: 'ROLE_USER', parts: [{ text: 'Perform the task' }],
    metadata: { 'x-aw-task-kind': 'assign', ...fenceToMetadata(task), 'x-aw-from-agent': 'lead' },
  }
  runtime.enqueue(message)
  runtime.start()
  await processed.promise
  await new Promise(resolve => setTimeout(resolve, 20))
  await runtime.stop()
  db.close()
  return { task, transitions, completions }
}

test('R64-1: aw-pi 回合只输出状态文本时不再隐式 COMPLETED', async () => {
  assert.equal(harnessImplicitCompletionFallback('aw-pi'), false)
  const f = await runtimeFixture('aw-pi')
  assert.equal(f.completions, 0)
  assert.equal(f.task.state, 'WORKING')
  assert.deepEqual(f.task.artifacts.map(a => a.name), ['output'])
})

test('R64-1: 显式声明兜底的 harness（dsh）保留最终文本代录交付物', async () => {
  assert.equal(harnessImplicitCompletionFallback('dsh'), true)
  const f = await runtimeFixture('dsh')
  assert.equal(f.completions, 1)
  assert.equal(f.task.state, 'COMPLETED')
  assert.ok(f.task.artifacts.some(a => a.name === 'deliverable'))
})
