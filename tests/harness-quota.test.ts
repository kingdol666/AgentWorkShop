import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { openWorkshopDb } from '../server/services/workshop/db/database'
import { createTaskRepo } from '../server/services/workshop/db/task.repo'
import { createMessageRepo } from '../server/services/workshop/db/message.repo'
import { TaskEngine } from '../server/services/workshop/runtime/task-engine'
import { classifyHarnessFailure, quotaFailure } from '../server/services/workshop/runtime/agent-runtime/harness-failure'
import { AgentRuntime } from '../server/services/workshop/runtime/agent-runtime/facade'
import { Mailbox } from '../server/services/workshop/runtime/mailbox'
import { fenceToMetadata } from '../server/services/workshop/runtime/task-engine/lease'
import { getToolApprovals } from '../server/services/workshop/agents/tool-approvals'
import { failedRetryReady, HARNESS_INSUFFICIENT_QUOTA } from '../server/services/workshop/types/task'
import type { AgentInterface } from '../server/services/workshop/agents/agent-interface'
import type { A2AMessage } from '../server/services/workshop/types/a2a'

const detail = '429 余额不足或无可用资源包,请充值。 (code=1113) Authorization: Bearer fake-private-value'
class Runtime extends AgentRuntime {
  async deliver(msg: A2AMessage) {
    this.deps.mailbox.enqueue(msg)
    const token = this.deps.mailbox.claim(msg.messageId)
    assert.ok(token)
    await this.processMessage(msg, token)
  }
}
async function exercise(t: TestContext, state: 'active' | 'paused' | 'completed' | 'approval' | 'chat' | 'chat-id' | 'waiting', text: string, throws: boolean | Error = false) {
  const db = openWorkshopDb(':memory:')
  t.after(() => db.close())
  db.prepare('INSERT INTO channels (id,name,created_at,updated_at) VALUES (?,?,?,?)').run('ch', 'demo', 't', 't')
  const repos = { tasks: createTaskRepo(db), messages: createMessageRepo(db) }
  const engine = new TaskEngine(repos)
  const task = engine.create({ channelId: 'ch', sessionId: 's1', creatorId: 'user', assigneeId: 'dev', title: '核算' })
  engine.transition(task.id, 'WORKING', 'dev')
  const mailbox = new Mailbox(repos.messages, 'ch', 'dev', () => {})
  const events: unknown[] = []
  if (state === 'approval') t.mock.method(getToolApprovals(), 'hasUnsettledDcwForTask', () => true)
  const runtime = new Runtime({ id: 'dev', name: 'dev', role: 'worker', channelId: 'ch', harness: throws instanceof Error ? 'codex' : 'omp', config: {} }, {
    async* run() {
      if (state === 'waiting') engine.dispatch(task, { assigneeId: 'child', title: '收据' })
      if (state === 'paused') repos.tasks.update(task.id, { pausedAt: new Date().toISOString() })
      if (state === 'completed') engine.transition(task.id, 'COMPLETED', 'dev')
      if (throws instanceof Error) {
        yield { kind: 'artifact', artifact: { artifactId: 'out', name: 'output', parts: [{ text: 'I was beginning this assignment but did not actually finish my work.' }] } }
        throw throws
      }
      if (throws) throw new Error(text)
      yield { kind: 'error', error: { code: 'OMP_LLM_429', message: text } }
      yield { kind: 'error', error: { code: 'RPC_ERROR', message: 'secondary' } }
    },
  } as AgentInterface, {
    mailbox, taskEngine: engine, bus: { notifyAgent() {}, emit(e: unknown) { events.push(e) } }, workspace: {}, trustedSessionId: 's1',
  } as unknown as ConstructorParameters<typeof AgentRuntime>[2])
  await runtime.deliver({
    contextId: 'ch', messageId: 'm1', role: 'ROLE_USER', parts: [{ text: '核算' }],
    ...(state === 'chat' ? {} : state === 'chat-id' ? { taskId: task.id } : { taskId: task.id, metadata: { 'x-aw-task-kind': 'assign', 'x-aw-task-id': task.id, 'x-aw-target-agent': 'dev', 'x-aw-session-id': 's1', ...fenceToMetadata(task) } }),
  })
  return { task: engine.get(task.id)!, children: engine.list('ch').filter(c => c.parentId === task.id), msg: repos.messages.listRecentByChannel('ch', 10).find(m => m.id === 'm1')!, events }
}

test('只有持有正式执行租约的 WAITING 根记录额度受阻，派工保持原状', async (t) => {
  const { task, children, msg } = await exercise(t, 'waiting', detail)
  assert.equal(task.state, 'WAITING')
  assert.equal(task.history.filter(m => m.metadata?.['x-aw-error-code'] === HARNESS_INSUFFICIENT_QUOTA).length, 1)
  assert.deepEqual(children.map(c => c.state), ['ASSIGNED'])
  assert.equal(msg.state, 'consumed')
  assert.equal(msg.attempts, 0)
  const plain = await exercise(t, 'chat-id', detail)
  assert.equal(plain.task.state, 'WORKING')
  assert.doesNotMatch(JSON.stringify(plain.task.history), /额度|余额不足/)
  assert.equal(plain.msg.state, 'consumed')
})

test('供应商明确额度错误与普通 429 限流分离', () => {
  assert.equal(classifyHarnessFailure('OMP_LLM_429', detail), 'budget')
  assert.equal(classifyHarnessFailure('RUN_ERROR', '429 {"code":"1113"}'), 'budget')
  assert.equal(classifyHarnessFailure('429', 'insufficient_quota'), 'budget')
  assert.equal(classifyHarnessFailure('CODEX_insufficient_quota', ''), 'budget')
  assert.equal(quotaFailure(HARNESS_INSUFFICIENT_QUOTA, '')?.code, HARNESS_INSUFFICIENT_QUOTA)
  for (const text of ['429 rate_limit_exceeded', '429 quota per minute exceeded', '429 request id 1113', '429 code=11130']) {
    assert.equal(quotaFailure('OMP_LLM_429', text), undefined)
  }
})

test('Codex 部分输出后抛结构化额度错误不能隐式交付', async (t) => {
  for (const err of [
    Object.assign(new Error('余额不足或无可用资源包，请充值。'), { status: 429, code: '1113' }),
    Object.assign(new Error('provider error'), { statusCode: '429', error: { code: 1113 }, headers: { authorization: 'fake-private-value' } }),
    Object.assign(new Error('provider error'), { code: 'CODEX_insufficient_quota' }),
  ]) {
    const { task, msg, events } = await exercise(t, 'active', '', err)
    assert.equal(task.state, 'FAILED')
    assert.notEqual(task.progress, 100)
    assert.equal(task.closeReason, HARNESS_INSUFFICIENT_QUOTA)
    assert.equal(task.artifacts.some(a => a.name === 'deliverable'), false)
    assert.equal(task.history.filter(m => m.metadata?.['x-aw-system'] === 'task-failure').length, 1)
    assert.match(JSON.stringify(task.history), /429.*code=1113|insufficient_quota/)
    assert.doesNotMatch(JSON.stringify([task, events]), /fake-private-value/)
    assert.equal(msg.state, 'consumed')
    assert.equal(msg.attempts, 0)
  }
})

test('流式与抛异常的硬额度失败各收口一次，保留原始诊断并屏蔽凭据', async (t) => {
  for (const throws of [true, false]) {
    const { task, msg, events } = await exercise(t, 'active', detail, throws)
    assert.equal(task.state, 'FAILED')
    assert.equal(task.closeReason, HARNESS_INSUFFICIENT_QUOTA)
    assert.equal(failedRetryReady(task, Date.now() + 600000), false)
    assert.equal(task.history.filter(m => m.metadata?.['x-aw-system'] === 'task-failure').length, 1)
    assert.match(JSON.stringify(task.history), /余额不足或无可用资源包,请充值。.*code=1113/)
    assert.doesNotMatch(JSON.stringify([task, events]), /fake-private-value|secondary|执行结束但无交付/)
    assert.equal(msg.state, 'consumed')
    assert.equal(msg.attempts, 0)
  }
})

test('普通消息遇额度不足不重发，短期限流仍可重试', async (t) => {
  assert.equal((await exercise(t, 'chat', '429 insufficient_quota')).msg.state, 'consumed')
  assert.equal((await exercise(t, 'chat', '429 rate_limit_exceeded')).msg.state, 'pending')
})

test('迟到的额度错误不覆盖已完成、暂停或待审批任务', async (t) => {
  for (const state of ['completed', 'paused', 'approval'] as const) {
    const { task } = await exercise(t, state, detail)
    assert.equal(task.state, state === 'completed' ? 'COMPLETED' : 'WORKING')
    assert.equal(Boolean(task.pausedAt), state === 'paused')
    assert.notEqual(task.closeReason, HARNESS_INSUFFICIENT_QUOTA)
  }
})
