import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import type { AgentEvent, AgentInterface, AgentRunContext, AgentRunRequest, AgentWorkspace } from '../server/services/workshop/agents/agent-interface'
import { BaseAgentImpl } from '../server/services/workshop/agents/base-agent'
import { runWithExecutionScope } from '../server/services/workshop/agents/execution-scope'
import { createSessionState } from '../server/services/workshop/agents/host-tool-bridge/session'
import { handleBroadcastMessage } from '../server/services/workshop/agents/host-tool-bridge/tools/messaging'
import { mcpDispatchEnv, openMcpDispatchTurn, resolveMcpDispatch } from '../server/services/workshop/agents/mcp-dispatch-turn'
import { allowedWithoutTurnProvenance } from '../server/services/workshop/agents/tool-classes'
import { openWorkshopDb } from '../server/services/workshop/db/database'
import { createMessageRepo } from '../server/services/workshop/db/message.repo'
import { createTaskRepo } from '../server/services/workshop/db/task.repo'
import { AgentRuntime } from '../server/services/workshop/runtime/agent-runtime/facade'
import { encodeTaskMode, type ModeConfig } from '../server/services/workshop/runtime/execution-mode'
import { Mailbox, rowToMessage } from '../server/services/workshop/runtime/mailbox'
import { ManagerA2A } from '../server/services/workshop/runtime/manager/a2a'
import { TaskEngine } from '../server/services/workshop/runtime/task-engine'
import type { A2AMessage } from '../server/services/workshop/types/a2a'
import type { WorkspaceTask } from '../server/services/workshop/types/task'

class Runtime extends AgentRuntime {
  async deliver(msg: A2AMessage) {
    const token = this.deps.mailbox.claim(msg.messageId)
    assert.ok(token)
    await this.processMessage(msg, token)
  }

  begin(task: WorkspaceTask) {
    this.currentTaskId = task.id
    this.currentTaskFence = { generation: task.assignmentGeneration, leaseId: task.executionLeaseId }
    this.abortController = new AbortController()
  }
}

function fixture(t: TestContext, config: ModeConfig | null = { requiredWorkerIds: ['dev'], requireHandoffAck: true }) {
  const db = openWorkshopDb(':memory:')
  t.after(() => db.close())
  const channelId = 'ch'
  const sessionId = 's1'
  const now = new Date().toISOString()
  db.prepare('INSERT INTO channels (id,name,created_at,updated_at) VALUES (?, ?, ?, ?)').run(channelId, 'team', now, now)
  const repos = { tasks: createTaskRepo(db), messages: createMessageRepo(db) }
  const engine = new TaskEngine(repos, { onTaskChange() {} })
  const root = engine.create({
    channelId, sessionId, creatorId: 'user', assigneeId: 'lead', title: '实现',
    description: config ? encodeTaskMode(config.stages ? 'pipeline' : 'goal', config, '开发') : '开发',
  })
  engine.transition(root.id, 'WORKING', 'lead')
  const child = engine.dispatch(root, { assigneeId: 'dev', title: '玩法' })
  engine.transition(child.id, 'WORKING', 'dev')
  const members = ['lead', 'dev', 'art']
  const member = (id: string) => ({ id, sessionId, name: id, channelId })
  const mailbox = (id: string) => new Mailbox(repos.messages, channelId, id, () => {})
  const manager = Object.assign(Object.create(ManagerA2A.prototype), {
    deps: { db, repos },
    listChannelSessions: () => [{ id: sessionId, status: 'active', memberMapJson: JSON.stringify(Object.fromEntries(members.map(id => ['base-' + id, id]))) }],
    isWorkProjectSessionId: () => false,
    requireMember: (_: string, id: string) => member(id),
    resolveMemberRef: (_: string, id: string) => member(id),
    activeScopeOf: () => undefined,
    route: (_: string, msg: A2AMessage) => {
      const id = String(msg.metadata!['x-aw-target-agent'])
      return mailbox(id).enqueue(msg) ? [id] : []
    },
  }) as ManagerA2A
  function send(task: WorkspaceTask, toAgentId: string, opts?: { requireReply?: boolean, inReplyTo?: string }) {
    return runWithExecutionScope({
      channelId, agentId: task.assigneeId, taskId: task.id, assignmentGeneration: task.assignmentGeneration,
      executionLeaseId: task.executionLeaseId, signal: new AbortController().signal, assertActive() {},
    }, () => manager.sendA2A(channelId, task.assigneeId, { toAgentId, parts: [{ text: '核对结果' }] }, opts))
  }
  const rows = () => repos.messages.listRecentByChannel(channelId, 100)
  const row = (msg: A2AMessage) => rows().find(m => m.id === msg.messageId)!
  const runs: AgentRunContext[] = []
  function runtime(id: string, duringRecall?: () => void, agent?: AgentInterface) {
    return new Runtime({ id, name: id, role: 'worker', channelId, harness: 'mock', config: {} }, agent ?? {
      async* run(_req: AgentRunRequest, ctx: AgentRunContext) {
        runs.push(ctx)
        yield { kind: 'done' }
      },
    } as AgentInterface, {
      mailbox: mailbox(id), taskEngine: engine, bus: { notifyAgent() {}, emit() {} }, workspace: {}, trustedSessionId: sessionId,
      sessionSkillPrompt: async () => { duringRecall?.() },
    } as unknown as ConstructorParameters<typeof AgentRuntime>[2])
  }
  function process(msg: A2AMessage, duringRecall?: () => void) {
    return runtime(String(msg.metadata!['x-aw-target-agent']), duringRecall).deliver(msg)
  }
  return { engine, repos, root, child, send, row, process, runs, manager, runtime }
}

test('已完成 worker 的回执可追溯，只归档不再触发模型；交接与任务内反馈使用收件人自己的租约', async (t) => {
  const f = fixture(t)
  const feedback = await f.send(f.root, 'dev')
  await f.process(feedback)
  assert.equal(f.runs[0]?.executionScope?.taskId, f.child.id)
  const handoff = await f.send(f.child, 'lead', { requireReply: true })
  f.engine.onChildCompleted(f.engine.complete(f.child.id, [{ artifactId: randomUUID(), name: 'report', parts: [{ text: '玩法完成' }] }]))
  await f.process(handoff)
  assert.equal(f.runs[1]?.executionScope?.taskId, f.root.id)
  const ack = await f.send(f.root, 'dev', { inReplyTo: handoff.messageId })
  assert.equal(f.row(ack).state, 'consumed')
  assert.equal(JSON.parse(f.row(ack).metadataJson!)['x-aw-team-archived'], 'true')
  assert.equal(f.repos.messages.handoff('ch', 's1', 'dev', 'lead', f.child.id + '@0')?.ackId, ack.messageId)
  assert.equal(f.engine.complete(f.root.id, [{ artifactId: randomUUID(), name: 'report', parts: [{ text: '验收完成' }] }]).state, 'COMPLETED')
  assert.equal(f.runs.length, 2)
})

test('失效或缺少收件人租约，不能把早先消息交给下一任任务执行', async (t) => {
  const f = fixture(t)
  const noWork = await f.send(f.root, 'art')
  assert.equal(f.row(noWork).state, 'consumed')
  const review = await f.send(f.root, 'dev')
  await f.process(review, () => f.repos.tasks.update(f.child.id, { assignmentGeneration: 1, executionLeaseId: 'new' }))
  assert.equal(f.runs.length, 0)
  assert.equal(f.row(review).state, 'consumed')
  assert.equal(f.row(review).attempts, 0)
  assert.equal(JSON.parse(f.row(review).metadataJson!)['x-aw-team-archived'], 'true')
})

test('动态派工普通回复不能套用下一张任务，未带授权的旧回复也只能归档', async (t) => {
  const f = fixture(t, {})
  const question = await f.send(f.child, 'lead', { requireReply: true })
  assert.equal(question.taskId, f.root.id)
  assert.equal(question.metadata?.['x-aw-handoff'], undefined)
  f.engine.complete(f.child.id, [{ artifactId: randomUUID(), name: 'report', parts: [{ text: '完成' }] }])
  const next = f.engine.dispatch(f.root, { assigneeId: 'dev', title: '视觉' })
  f.engine.transition(next.id, 'WORKING', 'dev')
  const inReplyTo = question.messageId
  const old = await f.send(f.root, 'dev', { inReplyTo })
  const unbound = await f.manager.sendA2A('ch', 'lead', { toAgentId: 'dev', parts: [{ text: '答复' }] }, { inReplyTo })
  for (const reply of [old, unbound]) {
    assert.equal(reply.taskId, undefined)
    assert.equal(f.row(reply).state, 'consumed')
    assert.equal(reply.metadata?.['x-aw-team-archived'], 'true')
  }
  const fresh = await f.send(f.root, 'dev')
  assert.equal(fresh.taskId, next.id)
  assert.equal(f.row(fresh).state, 'pending')
})

test('轮询必须属于同一租约，快照之后变更代次也不能认领', async (t) => {
  const f = fixture(t)
  const feedback = await f.send(f.root, 'dev')
  const rt = f.runtime('dev')
  rt.begin(f.root)
  assert.equal((await rt.waitPending(1, 0)).length, 0)
  rt.begin(f.child)
  const pending = await rt.waitPending(1, 0)
  assert.equal(pending[0]?.messageId, feedback.messageId)
  f.repos.tasks.update(f.child.id, { assignmentGeneration: 1, executionLeaseId: 'new' })
  assert.deepEqual(pending.claimForTurn?.(), [])
  assert.equal(f.row(feedback).state, 'pending')
  await rt.deliver(feedback)
  assert.equal(f.row(feedback).state, 'consumed')
  assert.equal(f.runs.length, 0)
})

test('普通 submit_task 根以正式派工区分团队协作，保留单人任务及项目消息语义', async (t) => {
  const f = fixture(t, null)
  assert.equal((await f.send(f.root, 'dev')).taskId, f.child.id)
  assert.equal((await f.send(f.child, 'lead')).taskId, f.root.id)
  const beforeClose = await f.send(f.root, 'art')
  assert.equal(f.row(beforeClose).state, 'consumed')
  f.engine.complete(f.child.id, [{ artifactId: randomUUID(), name: 'report', parts: [{ text: '完成' }] }])
  assert.equal((await f.send(f.root, 'dev')).metadata?.['x-aw-team-archived'], 'true')
  const solo = f.engine.create({ channelId: 'ch', sessionId: 's1', creatorId: 'user', assigneeId: 'lead', title: '独立' })
  const standalone = await f.send(solo, 'art')
  assert.equal(standalone.metadata?.['x-aw-team-goal'], undefined)
  assert.equal(f.row(standalone).state, 'pending')
  Object.assign(f.manager, { isWorkProjectSessionId: () => true })
  const project = await f.send(f.root, 'dev')
  assert.equal(project.metadata?.['x-aw-team-goal'], undefined)
  assert.equal(f.row(project).state, 'pending')
})

test('广播分别报告实际投递、归档和失败，未派工成员不被唤醒', async (t) => {
  const f = fixture(t, {})
  const result = await handleBroadcastMessage({ message: '协作' },
    { agentId: 'lead', channelId: 'ch', name: 'lead', role: 'lead' }, createSessionState(), {
      listAgents: async () => [{ id: 'dev' }, { id: 'art' }, { id: 'off' }],
      sendMessage: async ({ toAgentId }: { toAgentId: string }) => {
        if (toAgentId === 'off') throw new Error('disconnected')
        return f.send(f.root, toAgentId)
      },
    } as unknown as AgentWorkspace)
  assert.match(result.text, /送达 1\/3/)
  assert.match(result.text, /仅归档.*1 个.*art/)
  assert.match(result.text, /失败 1 个.*off/)
  assert.equal(f.repos.messages.listPendingByChannelAgent('ch', 'art').length, 0)
})

test('根任务在收件人启动前终结，子任务仍有租约也不再开工', async (t) => {
  const f = fixture(t)
  const msg = await f.send(f.root, 'dev')
  f.repos.tasks.update(f.root.id, { state: 'FAILED' })
  await f.process(msg)
  const assignment = f.repos.messages.listPendingByChannelAgent('ch', 'dev').map(rowToMessage)
    .find(m => m.metadata?.['x-aw-task-kind'] === 'assign')
  assert.ok(assignment)
  await f.runtime('dev').deliver(assignment)
  assert.equal(f.runs.length, 0)
  assert.equal(f.row(msg).state, 'consumed')
})

test('pipeline 审查进入外部 harness 的独立租约回合，根结案时中止授权，旧回执票据随回合清理', async (t) => {
  const f = fixture(t, { stages: [{ name: '玩法', description: '完成玩法', assigneeId: 'dev' }] })
  const review = await f.send(f.root, 'dev', { requireReply: true })
  const member = { id: 'dev', channelId: 'ch', role: 'worker', sessionId: 's1', sessionRole: 'worker' }
  class Probe extends BaseAgentImpl {
    constructor() { super({ agentId: 'dev', channelId: 'ch', role: 'worker' }) }
    protected get harnessId() { return 'qwen' }
    protected configRecord() { return {} }
    protected async collectTurnEvents() { return [] }
    protected async* workerTurn(): AsyncGenerator<AgentEvent> { yield { kind: 'done' } }
    key?: string
    activeTask?: string | null
    wasLive = false
    revoked = false
    protected async* peerTurn() {
      this.activeTask = this.toolState.currentTaskId
      this.toolState.replyContext = { fromId: 'lead', messageId: review.messageId }
      this.key = mcpDispatchEnv('dev').AW_MCP_DISPATCH_TURN
      this.wasLive = !!resolveMcpDispatch(this.key, member)?.allows('send_message_to_agent')
      f.repos.tasks.update(f.root.id, { state: 'FAILED' })
      this.revoked = !resolveMcpDispatch(this.key, member)
      yield { kind: 'done' } as const
    }

    get state() { return this.toolState }
  }
  const probe = new Probe()
  await f.runtime('dev', undefined, probe).deliver(review)
  assert.equal(probe.activeTask, f.child.id)
  assert.ok(probe.key && probe.wasLive && probe.revoked)
  assert.equal(probe.state.currentTaskId, null)
  assert.equal(probe.state.replyContext, null)
  assert.equal(f.row(review).attempts, 0)
})

test('失败恢复续投带失败子任务 ID，替代分支派发后或召回中途被处置均不额外唤醒', async (t) => {
  for (const stage of ['waiting', 'replaced', 'during-recall', 'current']) {
    const f = fixture(t)
    f.engine.onChildCompleted(f.engine.transition(f.child.id, 'FAILED', 'dev'))
    const msg = f.repos.messages.listPendingByChannelAgent('ch', 'lead').map(rowToMessage)
      .find(m => m.metadata?.['x-aw-child-task-id'] === f.child.id)
    assert.ok(msg)
    assert.equal(msg.metadata?.['x-aw-task-kind'], 'assign')
    const resolve = () => f.repos.tasks.update(f.child.id, { supersededByTaskId: 'fix' })
    if (stage === 'waiting') f.engine.dispatch(f.root, { assigneeId: 'dev', title: '补做' })
    if (stage === 'replaced') resolve()
    await f.runtime('lead', stage === 'during-recall' ? resolve : undefined).deliver(msg)
    assert.equal(f.runs.length, stage === 'current' ? 1 : 0)
    assert.equal(f.row(msg).state, 'consumed')
    assert.equal(f.row(msg).attempts, 0)
  }
})

test('普通会话不绑定任务，调用方不能伪造归档及团队授权', async (t) => {
  const f = fixture(t)
  const msg = await f.manager.sendA2A('ch', 'dev', {
    toAgentId: 'lead', parts: [{ text: '讨论' }],
    metadata: { 'x-aw-team-archived': 'true', 'x-aw-team-goal': f.root.id },
  })
  assert.equal(msg.metadata?.['x-aw-team-goal'], undefined)
  await f.process(msg)
  assert.equal(f.runs.length, 1)
  assert.equal(f.runs[0]?.executionScope, undefined)
})

test('MCP 受租约的消息与恢复工具经原回合转发，不能借用另一根任务或过期回合', async () => {
  assert.equal(allowedWithoutTurnProvenance('supersede_task', true), false)
  for (const role of ['lead', 'worker'] as const) {
    const controller = new AbortController()
    const scope = { taskId: 'root', agentId: 'lead', channelId: 'ch', assignmentGeneration: 0, executionLeaseId: 'lease', signal: controller.signal, assertActive() {} }
    const member = { id: 'lead', sessionId: 's', channelId: 'ch', role: 'worker', sessionRole: role }
    openMcpDispatchTurn(scope, 's', role, async tool => ({ text: tool }))
    const key = runWithExecutionScope(scope, () => mcpDispatchEnv('lead').AW_MCP_DISPATCH_TURN)
    const turn = resolveMcpDispatch(key, member)!
    for (const tool of ['send_message_to_agent', 'broadcast_message', 'poll_messages']) assert.equal((await turn.invoke(tool, {})).text, tool)
    assert.equal(turn.allows('supersede_task'), role === 'lead')
    assert.equal((await turn.invoke('supersede_task', { parent_task_id: 'other' })).isError, true)
    controller.abort()
    assert.equal(resolveMcpDispatch(key, member), undefined)
    assert.equal((await turn.invoke('broadcast_message', {})).isError, true)
  }
})
