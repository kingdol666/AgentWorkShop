/**
 * R34-09 clientTaskId 提交幂等:
 *  - 同 (channel, session, clientTaskId) 重复提交返回同一任务,不新增根行;
 *  - 归属冲突(同 clientTaskId 落到不同会话)→ 409 PROJECT_SOURCE_CONFLICT;
 *  - 不传 clientTaskId 行为不变;不同键正常新建。
 * 覆盖 REST 直发(submitChannelTask)与对话链路(submitChannelConversationTask)。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-task-client-idem-'))

const { openWorkshopDb } = await import('../server/services/workshop/db/database')
const { createUserRepo } = await import('../server/services/workshop/db/user.repo')
const { createChannelRepo } = await import('../server/services/workshop/db/channel.repo')
const { createAgentRepo } = await import('../server/services/workshop/db/agent.repo')
const { createChannelAgentRepo } = await import('../server/services/workshop/db/channel-agent.repo')
const { createTaskRepo } = await import('../server/services/workshop/db/task.repo')
const { createMemoryRepo } = await import('../server/services/workshop/db/memory.repo')
const { createChannelEventRepo } = await import('../server/services/workshop/db/channel-event.repo')
const { createChannelTemplateRepo } = await import('../server/services/workshop/db/channel-template.repo')
const { createTeamRepo } = await import('../server/services/workshop/db/team.repo')
const { createTeamMemberRepo } = await import('../server/services/workshop/db/team-member.repo')
const { createMessageRepo } = await import('../server/services/workshop/db/message.repo')
const { createSubscriptionRepo } = await import('../server/services/workshop/db/subscription.repo')
const { createScheduledTaskRepo } = await import('../server/services/workshop/db/scheduled-task.repo')
const { createChatMessageRepo } = await import('../server/services/workshop/db/chat-message.repo')
const { createOutboxRepo } = await import('../server/services/workshop/db/outbox.repo')
const { createAgentChannelManager } = await import('../server/services/workshop/runtime/manager')
const { createAgentImpl } = await import('../server/services/workshop/agents/factory')
const { encodeTaskMode, extractTaskMode } = await import('../server/services/workshop/runtime/execution-mode')
const { submitTaskSchema } = await import('../server/utils/task-submit-schema')

function fixture(ownerUserId = 'user-1') {
  const db = openWorkshopDb(':memory:')
  const repos = {
    users: createUserRepo(db),
    channels: createChannelRepo(db),
    agents: createAgentRepo(db),
    channelAgents: createChannelAgentRepo(db),
    tasks: createTaskRepo(db),
    memories: createMemoryRepo(db),
    channelEvents: createChannelEventRepo(db),
    channelTemplates: createChannelTemplateRepo(db),
    teams: createTeamRepo(db),
    teamMembers: createTeamMemberRepo(db),
    messages: createMessageRepo(db),
    subscriptions: createSubscriptionRepo(db),
    schedules: createScheduledTaskRepo(db),
    chatMessages: createChatMessageRepo(db),
    outbox: createOutboxRepo(db),
  }
  const channel = repos.channels.create({ name: 'client idem', ownerUserId })
  const lead = repos.channelAgents.create({ channelId: channel.id, templateId: null, name: 'lead', harness: 'mock', role: 'lead' })
  repos.channels.update(channel.id, { leadAgentId: lead.id })
  const manager = createAgentChannelManager({ db, repos, implFactory: createAgentImpl })
  return { db, repos, manager, channel, lead }
}

test('会话并行子任务一成功一不可重试，任意先后次序均明确结束父任务', async (t) => {
  const f = fixture()
  t.after(async () => {
    await f.manager.shutdown()
    f.db.close()
  })
  const channelId = f.channel.id
  const actor = { id: 'user-1', role: 'user' }
  const add = (name: string) => f.repos.channelAgents.create({
    channelId, templateId: null, name, role: 'worker', harness: 'mock',
  }).id
  const dev = add('dev')
  const qa = add('qa')
  const { sessionId, members } = await f.manager.createChannelSession({ channelId, actor })
  const leader = members.find(m => m.baseAgentId === f.lead.id)!.cloneId
  // Isolate the task transition hook without bringing up a live model.
  t.mock.method(f.manager as unknown as { ensureChannelActive(): void }, 'ensureChannelActive', () => {})
  f.db.prepare('UPDATE channel_agents SET harness=\'aw-pi\' WHERE id=?').run(leader)
  const engine = (f.manager as unknown as { getTaskEngine(): import('../server/services/workshop/runtime/task-engine').TaskEngine }).getTaskEngine()
  for (const [okFirst, reason] of [[true, 'AWPI_REPEATED_TOOL_FAILURE'], [false, 'AWPI_OUTPUT_LIMIT'], [true, null], [false, null]] as const) {
    const root = engine.create({ channelId, sessionId, assigneeId: leader, creatorId: actor.id, title: '验收' })
    engine.transition(root.id, 'WORKING', leader)
    const ok = engine.dispatch(root, { assigneeId: dev, title: '已交付分支' })
    const bad = engine.dispatch(root, { assigneeId: qa, title: '不可重试分支' })
    engine.transition(ok.id, 'WORKING', 'dev')
    engine.transition(bad.id, 'WORKING', 'qa')
    const success = () => engine.onChildCompleted(engine.complete(ok.id, [
      { artifactId: 'report', name: 'report', parts: [{ text: '通过' }] },
    ]))
    const fail = () => reason ? engine.timeoutTree(bad.id, 'qa', reason) : engine.transition(bad.id, 'FAILED', 'qa')
    const [first, last] = okFirst ? [success, fail] as const : [fail, success] as const
    first()
    await Promise.resolve()
    assert.equal(engine.get(root.id)?.state, 'WAITING')
    last()
    await Promise.resolve()
    assert.equal(engine.get(root.id)?.state, 'FAILED')
    assert.equal(engine.get(root.id)?.closeReason, reason ?? 'SESSION_CHILD_FAILED')
  }
})

test('正式回合不允许 submit_task 再登记根任务，普通会话仍保留登记入口', async () => {
  const { handleSubmitTask } = await import('../server/services/workshop/agents/host-tool-bridge/tools/tasks')
  const { createSessionState } = await import('../server/services/workshop/agents/host-tool-bridge')
  let calls = 0
  const ws = { submitTask: async () => ({ id: 't' + ++calls, state: 'SUBMITTED' }) } as never
  const state = createSessionState()
  state.currentTaskId = 'active'
  const blocked = await handleSubmitTask({ title: '重复' }, state, ws)
  assert.equal(blocked.isError, true)
  assert.match(blocked.text, /dispatch_task/)
  assert.equal(calls, 0)
  state.currentTaskId = null
  await handleSubmitTask({ title: '新任务' }, state, ws)
  assert.equal(calls, 1)
})

function rootCount(f: ReturnType<typeof fixture>): number {
  return (f.db.prepare('SELECT COUNT(*) AS n FROM tasks WHERE parent_id IS NULL').get() as { n: number }).n
}

test('不同请求同标题按 FIFO 并排入队，原键重试仍返回原单', async (t) => {
  const f = fixture()
  t.after(async () => {
    await f.manager.shutdown()
    f.db.close()
  })
  const channelId = f.channel.id
  const actor = { id: 'user-1', role: 'user' }
  const { sessionId } = await f.manager.createChannelSession({ channelId, actor })
  const common = { channelId, sessionId, actor, title: '核对订单' }
  const a = await f.manager.submitSessionTask({ ...common, clientTaskId: 'a', description: '订单 1' })
  const b = await f.manager.submitSessionTask({ ...common, clientTaskId: 'b', description: '订单 2' })
  assert.notEqual(a.id, b.id)
  assert.equal((await f.manager.submitSessionTask({ ...common, clientTaskId: 'b' })).id, b.id)
  assert.equal(rootCount(f), 2)
  assert.ok(b.rootQueueSeq! > a.rootQueueSeq!)
})

test('会话 submit_task 的普通与聊天根均可查询、入场和完成，其他会话不能复用来源', async (t) => {
  const f = fixture()
  t.after(async () => {
    await f.manager.shutdown()
    f.db.close()
  })
  const actor = { id: 'user-1', role: 'user' }
  const channelId = f.channel.id
  const { sessionId, members } = await f.manager.createChannelSession({ channelId, actor })
  const other = await f.manager.createChannelSession({ channelId, actor })
  const lead = members.find(m => m.baseAgentId === f.lead.id)!.cloneId
  const otherLead = other.members.find(m => m.baseAgentId === f.lead.id)!.cloneId
  const queue = await f.manager.queueOverview(channelId, lead)
  assert.deepEqual(queue.map(m => [m.agentId, m.role]), [[lead, 'lead']])
  const submit = (id: string, sourceChatMessageId?: string, description = '订单 1') =>
    f.manager['submitLeadRootTask'](channelId, id, { title: '[mock:simple] 核对', description, sourceChatMessageId })
  const a = await submit(lead)
  const retry = await submit(lead)
  const b = await submit(lead, undefined, '订单 2')
  const c = await submit(lead, 'chat:1')
  assert.equal(a.id, retry.id)
  assert.notEqual(a.id, b.id)
  assert.equal((await submit(lead, 'chat:1')).id, c.id)
  await assert.rejects(submit(otherLead, 'chat:1'), { code: 'SCOPE_VIOLATION' })
  for (const row of [a, b, c]) {
    assert.equal((await f.manager.getTask(channelId, lead, row.id)).sessionId, sessionId)
    await assert.rejects(f.manager.getTask(channelId, otherLead, row.id), { code: 'SCOPE_VIOLATION' })
  }
  assert.equal(rootCount(f), 3)
  const roots = () => f.manager.listSessionTasks(channelId, sessionId)
  const until = Date.now() + 8_000
  while (Date.now() < until && roots().some(task => task.state !== 'COMPLETED')) {
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  assert.deepEqual(roots().map(task => task.state), ['COMPLETED', 'COMPLETED', 'COMPLETED'])
})

test('结构化阶段说明、指定人、特殊字符均可回读，历史 stages 前缀仍可解析', () => {
  const stages = [{ name: '拆分 ] -> [', description: 'a [b] c\n下一行', assigneeId: 'worker' }]
  const description = encodeTaskMode('pipeline', { stages }, '正文 [stages:错误]')
  assert.deepEqual(extractTaskMode({ description })?.config.stages, stages)
  assert.deepEqual(extractTaskMode({ description: '[mode:pipeline][stages:准备->收工] x' })?.config.stages,
    [{ name: '准备', description: '' }, { name: '收工', description: '' }])
})

test('指定 worker 必须属于本会话，基础成员映射到 clone，流水线严格按阶段分发', async (t) => {
  const f = fixture()
  t.after(async () => {
    await f.manager.shutdown()
    f.db.close()
  })
  const channelId = f.channel.id
  const actor = { id: 'user-1', role: 'user' }
  const addWorker = (name: string) => f.repos.channelAgents.create({
    channelId, templateId: null, name, harness: 'mock', role: 'worker', config: { delayMs: 5 },
  }).id
  const engineer = addWorker('engineer')
  const auditor = addWorker('auditor')
  const other = await f.manager.createChannelSession({ channelId, actor })
  const { sessionId, members } = await f.manager.createChannelSession({ channelId, actor })
  const clone = (id: string) => members.find(m => m.baseAgentId === id)!.cloneId
  const common = { channelId, sessionId, actor, title: '双阶段验收' }
  const requiredWorkerIds = [engineer, clone(auditor)]
  const request = { title: common.title, modeConfig: { requiredWorkerIds } }
  assert.deepEqual(submitTaskSchema.parse(request).modeConfig, request.modeConfig)
  assert.throws(() => submitTaskSchema.parse({ ...request, modeConfig: { requiredWorkerIds: [] } }))
  for (const id of [f.lead.id, clone(f.lead.id), other.members.find(m => m.baseAgentId === engineer)!.cloneId, 'missing']) {
    await assert.rejects(f.manager.submitSessionTask({ ...common, modeConfig: { requiredWorkerIds: [id] } }), { code: 'TASK_WORKER_UNAVAILABLE' })
    await assert.rejects(f.manager.submitSessionTask({
      ...common, mode: 'pipeline', modeConfig: { stages: [{ name: '错误', description: '', assigneeId: id }] },
    }), { code: 'TASK_WORKER_UNAVAILABLE' })
  }
  await assert.rejects(f.manager.submitSessionTask({
    ...common, modeConfig: { requiredWorkerIds }, assigneeId: engineer,
  }), { code: 'INVALID_WORKER_REQUIREMENT' })
  await assert.rejects(f.manager.submitSessionTask({
    ...common, modeConfig: { requiredWorkerIds, completionPolicy: 'no-deliverable' },
  }), { code: 'INVALID_WORKER_REQUIREMENT' })
  assert.equal(rootCount(f), 0)
  const stages = [
    { name: '初审', description: 'STAGE41', assigneeId: auditor },
    { name: '复验', description: 'STAGE72', assigneeId: clone(engineer) },
  ]
  await assert.rejects(f.manager.submitSessionTask({
    ...common, assigneeId: engineer, mode: 'pipeline', modeConfig: { stages },
  }), { code: 'INVALID_PIPELINE_OWNER' })
  const root = await f.manager.submitSessionTask({ ...common, mode: 'pipeline', modeConfig: { stages } })
  const goal = await f.manager.submitSessionTask({ ...common, ...request, title: '正式协作' })
  assert.deepEqual(extractTaskMode(goal)?.config.requiredWorkerIds, [clone(engineer), clone(auditor)])
  await assert.rejects(f.manager.updateTask(channelId, goal.assigneeId, goal.id, { description: '取消验收' }), { code: 'TASK_MODE_LOCKED' })
  const tasks = () => f.manager.listSessionTasks(channelId, sessionId)
  const until = Date.now() + 8_000
  while (Date.now() < until && tasks().some(task => task.state !== 'COMPLETED')) {
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  const children = tasks().filter(task => task.parentId === root.id)
  assert.deepEqual(children.map(child => child.assigneeId), [clone(auditor), clone(engineer)])
  assert.match(children[0]!.description!, /STAGE41/)
  assert.match(children[1]!.description!, /STAGE72/)
  assert.deepEqual(tasks().filter(task => task.parentId === goal.id).map(child => child.assigneeId), [clone(engineer), clone(auditor)])
  assert.ok(tasks().every(task => task.state === 'COMPLETED'), JSON.stringify(tasks().map(task => [task.title, task.state])))
})

test('交接确认仅在指定成员的目标任务启用，实际 A2A 回执可追溯', async (t) => {
  const f = fixture()
  t.after(async () => {
    await f.manager.shutdown()
    f.db.close()
  })
  const channelId = f.channel.id
  const actor = { id: 'user-1', role: 'user' }
  const workers = ['dev', 'qa'].map(name => f.repos.channelAgents.create({
    channelId, templateId: null, name, harness: 'mock', role: 'worker', config: { delayMs: 5 },
  }).id)
  const { sessionId } = await f.manager.createChannelSession({ channelId, actor })
  const common = { channelId, sessionId, actor, title: '双人交接' }
  const modeConfig = { requiredWorkerIds: workers, requireHandoffAck: true }
  assert.deepEqual(submitTaskSchema.parse({ ...common, modeConfig }).modeConfig, modeConfig)
  await assert.rejects(f.manager.submitSessionTask({ ...common, modeConfig: { requireHandoffAck: true } }), { code: 'INVALID_WORKER_REQUIREMENT' })
  const goal = await f.manager.submitSessionTask({ ...common, modeConfig })
  assert.equal(extractTaskMode(goal)?.config.requireHandoffAck, true)
  const tasks = () => f.manager.listSessionTasks(channelId, sessionId)
  const until = Date.now() + 8_000
  while (Date.now() < until && tasks().some(task => task.state !== 'COMPLETED')) await new Promise(resolve => setTimeout(resolve, 20))
  assert.ok(tasks().every(task => task.state === 'COMPLETED'), JSON.stringify(tasks().map(task => [task.title, task.state, task.closeReason])))
  const children = tasks().filter(task => task.parentId === goal.id)
  assert.equal(children.length, 2)
  for (const child of children) {
    assert.ok(f.repos.messages.handoff(channelId, sessionId, child.assigneeId, goal.assigneeId, child.id + '@0')?.ackId)
  }
})

test('REST 直发:同 clientTaskId 重复提交返回同一任务,仅一行根', async (t) => {
  const f = fixture()
  t.after(async () => {
    await f.manager.shutdown()
    f.db.close()
  })
  const first = await f.manager.submitChannelTask({
    channelId: f.channel.id, title: '同一键', description: 'probe', clientTaskId: 'cli-rest-1',
  })
  const second = await f.manager.submitChannelTask({
    channelId: f.channel.id, title: '同一键 换标题', description: 'probe', clientTaskId: 'cli-rest-1',
  })
  assert.equal(second.id, first.id, '重复提交必须返回既有任务')
  assert.equal(rootCount(f), 1, '不得新增根行')
})

test('直接调用 completeTask 不能越过同一派发中的数控审批', async (t) => {
  const { getToolApprovals } = await import('../server/services/workshop/agents/tool-approvals')
  const f = fixture()
  const runtime = new AbortController()
  t.after(async () => {
    runtime.abort()
    await f.manager.shutdown()
    f.db.close()
  })
  const task = await f.manager.submitChannelTask({ channelId: f.channel.id, title: '审批中' })
  const pending = getToolApprovals().request(task.assigneeId, 'recipe:pending', 'dcw', 'test', {
    executionScope: {
      taskId: task.id, channelId: f.channel.id, agentId: task.assigneeId,
      assignmentGeneration: task.assignmentGeneration, executionLeaseId: task.executionLeaseId,
      signal: runtime.signal, assertActive: () => {},
    },
  })
  await assert.rejects(f.manager.completeTask(f.channel.id, task.assigneeId, { taskId: task.id }), {
    status: 409, code: 'DCW_RECEIPT_PENDING',
  })
  assert.equal(getToolApprovals().hasUnsettledDcwForTask(task), true)
  runtime.abort()
  assert.equal((await pending).approved, false)
  assert.equal(getToolApprovals().hasUnsettledDcwForTask(task), false)
})

test('配方审批回执只允许本次成功更新或回退产生的唯一版本变化，不放松写前、其他配方或租约检查', async (t) => {
  const { runWithExecutionScope, currentExecutionScope } = await import('../server/services/workshop/agents/execution-scope')
  const { runWithDeferredIndustrialApproval, signalDeferredIndustrialApproval, confirmDeferredRollbackCommit } = await import('../server/services/workshop/agents/industrial/deferred-approval')
  const { createSessionBindingOverrideRepo } = await import('../server/services/workshop/db/session-binding.repo')
  const { getDcwRecipeRepo } = await import('../server/services/workshop/dcw/dcw-recipe.repo')
  const { canonicalJson, canonicalHash } = await import('../shared/context/hash')
  const f = fixture()
  t.after(async () => {
    await f.manager.shutdown()
    f.db.close()
  })
  const actor = { id: 'user-1', role: 'user' }
  const channelId = f.channel.id
  const { sessionId, members } = await f.manager.createChannelSession({ channelId, actor })
  const agentId = members.find(m => m.baseAgentId === f.lead.id)!.cloneId
  t.mock.method(f.manager as unknown as { wakeAgent(): void }, 'wakeAgent', () => {})
  f.db.prepare('UPDATE channel_sessions SET channel_mode=? WHERE id=?').run('production_line_integrated', sessionId)
  const task = f.repos.tasks.create({
    channelId, sessionId, assigneeId: agentId, state: 'WORKING', title: '版本复核',
    executionLeaseId: 'lease', executionLeaseAgentId: agentId, assignmentGeneration: 3,
  })
  const repo = createSessionBindingOverrideRepo(f.db)
  const versions = { target: 1, other: 1 }
  t.mock.method(getDcwRecipeRepo(), 'byId', (id: keyof typeof versions) => ({
    id, productId: 'p', lineId: 'line', version: versions[id], params: [{ nodeId: 'n', value: versions[id] }],
  }))
  let revision = 0
  const save = (updatedBy: string) => {
    const binding = { schemaVersion: 1, revision: ++revision, channelId, productId: 'p', lineId: 'line', recipeIds: ['target', 'other'] }
    assert.ok(repo.save({ sessionId, revision, expectedRevision: revision - 1, bindingJson: canonicalJson(binding), bindingHash: canonicalHash(binding), updatedBy }))
  }
  save('initial')
  const signal = new AbortController().signal
  const scope = { channelId, taskId: task.id, agentId, assignmentGeneration: 3, executionLeaseId: 'lease', signal, runtimeSignal: signal, assertActive: () => {} }
  for (const scenario of ['update', 'rollback', 'failed', 'denied', 'foreign', 'other', 'expired']) {
    const op = scenario === 'rollback' ? 'rollback' : 'update'
    const editScope = f.manager.channelSessionScopeOfAgent(channelId, agentId)!
    const guard = f.manager.industrialApprovalGuard(scope, sessionId, editScope)
    const finish = Promise.withResolvers<undefined>()
    await runWithExecutionScope(scope, () => runWithDeferredIndustrialApproval({
      tool: 'recipe_' + op, sessionId, assertActive: guard,
    }, async () => {
      assert.ok(signalDeferredIndustrialApproval({
        id: scenario, agentId, nodeId: 'recipe:target', kind: 'dcw', detail: 'test',
        status: scenario === 'denied' ? 'denied' : 'approved', payload: { kind: 'recipe-gate', op, recipeId: 'target' },
        createdAt: '', expiresAt: '', comment: '', choice: null, decidedAt: null, decidedBy: '', decidedName: '',
      }))
      await finish.promise
      currentExecutionScope()!.assertActive()
      versions.target++
      if (scenario === 'other') versions.other++
      save(scenario === 'foreign' ? 'another' : agentId)
      const refreshed = f.manager.channelSessionScopeOfAgent(channelId, agentId)!
      Object.assign(editScope.recipes.find(r => r.id === 'target')!, refreshed.recipes.find(r => r.id === 'target'))
      if (scenario === 'rollback') {
        confirmDeferredRollbackCommit(scenario, 'target')
        currentExecutionScope()!.assertActive()
      }
      if (scenario === 'expired') f.repos.tasks.update(task.id, { executionLeaseId: 'expired' })
      return { text: 'done', isError: scenario === 'failed' }
    }))
    finish.resolve(undefined)
    await new Promise(resolve => setImmediate(resolve))
    assert.throws(() => guard(), /绑定已变更/)
    const row = f.db.prepare('SELECT task_id, state FROM messages WHERE id=?').get('pn-' + scenario)
    const accepted = scenario === 'update' || scenario === 'rollback'
    assert.equal(row?.state, accepted ? 'pending' : 'consumed', scenario)
    assert.equal(row?.task_id, accepted ? task.id : null, scenario)
  }
})

test('已审批 DCW 回执只在原租约内携带原目标接续，旧回执只留审计，普通通知不能提升', async (t) => {
  const { runWithExecutionScope } = await import('../server/services/workshop/agents/execution-scope')
  const { runWithDeferredIndustrialApproval } = await import('../server/services/workshop/agents/industrial/deferred-approval')
  const { getToolApprovals } = await import('../server/services/workshop/agents/tool-approvals')
  const { sendToolResult } = await import('../server/services/workshop/runtime/platform-notice')
  const f = fixture()
  t.after(async () => {
    await f.manager.shutdown()
    f.db.close()
  })
  const actor = { id: 'user-1', role: 'user' }
  const channelId = f.channel.id
  const { sessionId, members } = await f.manager.createChannelSession({ channelId, actor })
  const agentId = members.find(m => m.baseAgentId === f.lead.id)!.cloneId
  const wake = t.mock.method(f.manager as unknown as { wakeAgent(): void }, 'wakeAgent', () => {})
  const task = f.repos.tasks.create({
    channelId, sessionId, assigneeId: agentId, state: 'WORKING', title: '线速', description: '复测原目标',
    executionLeaseId: 'lease', executionLeaseAgentId: agentId, assignmentGeneration: 3,
  })
  const signal = new AbortController().signal
  const approvals = getToolApprovals()
  const request = await runWithExecutionScope({
    channelId, taskId: task.id, agentId, assignmentGeneration: 3,
    executionLeaseId: 'lease', signal, runtimeSignal: signal, assertActive: () => {},
  }, () => runWithDeferredIndustrialApproval({ tool: 'recipe_trial', sessionId, assertActive: () => {} }, async () => {
    const decision = await approvals.request(agentId, 'recipe:trial', 'dcw', 'test')
    return { text: decision.approved ? '实测反馈' : '拒绝' }
  }))
  const id = JSON.parse(request.text).approval_id
  approvals.decide(id, true, 'ok')
  await new Promise(resolve => setImmediate(resolve))
  const read = (job: string) => f.db.prepare('SELECT task_id, state, parts_json, metadata_json FROM messages WHERE id=?')
    .get('pn-' + job) as { task_id: string | null, state: string, parts_json: string, metadata_json: string }
  const delivered = read(id)
  assert.equal(delivered.task_id, task.id)
  assert.equal(delivered.state, 'pending')
  assert.match(delivered.parts_json, /复测原目标.*实测反馈/)
  const meta = JSON.parse(delivered.metadata_json)
  assert.equal(meta['x-aw-task-kind'], 'assign')
  assert.equal(meta['x-aw-assignment-generation'], 3)
  assert.equal(meta['x-aw-execution-lease-id'], 'lease')
  const notice = { agentId, channelId, taskId: task.id, sessionId, ok: true, tool: 'recipe_trial', title: '结果', summary: '非任务' }
  sendToolResult({ ...notice, jobId: 'ordinary' })
  assert.equal(read('ordinary').task_id, null)
  assert.equal(JSON.parse(read('ordinary').metadata_json)['x-aw-task-kind'], undefined)
  const calls = wake.mock.callCount()
  for (const [jobId, patch] of [
    ['rotated', { assignmentGeneration: 4, executionLeaseId: 'rotated' }],
    ['reassigned', { assignmentGeneration: 3, executionLeaseId: 'lease', assigneeId: 'another' }],
    ['revoked', { assigneeId: agentId, executionLeaseRevokedAt: new Date().toISOString() }],
    ['completed', { executionLeaseRevokedAt: null, state: 'COMPLETED' }],
  ] as const) {
    f.repos.tasks.update(task.id, patch)
    sendToolResult({ ...notice, jobId, dcwContinuation: { assignmentGeneration: 3, executionLeaseId: 'lease', active: true } })
    assert.equal(read(jobId).state, 'consumed')
    assert.equal(read(jobId).task_id, null)
  }
  assert.equal(wake.mock.callCount(), calls)
})

for (const action of ['complete', 'terminate'] as const) {
  test(`人工收口不能抢占本任务及后代的数控审批与回执，允许 ${action}`, { timeout: 10_000 }, async (t) => {
    const { runWithExecutionScope } = await import('../server/services/workshop/agents/execution-scope')
    const { runWithDeferredIndustrialApproval } = await import('../server/services/workshop/agents/industrial/deferred-approval')
    const { getToolApprovals } = await import('../server/services/workshop/agents/tool-approvals')
    const { SessionLoops } = await import('../server/services/workshop/runtime/session-loop')
    const f = fixture()
    const runtime = new AbortController()
    const finish = Promise.withResolvers<undefined>()
    t.after(async () => {
      finish.resolve(undefined)
      runtime.abort()
      await f.manager.shutdown()
      f.db.close()
    })
    const actor = { id: 'user-1', role: 'user' }
    const channelId = f.channel.id
    const { sessionId, members } = await f.manager.createChannelSession({ channelId, actor })
    const assigneeId = members.find(m => m.baseAgentId === f.lead.id)!.cloneId
    const base = { channelId, sessionId, assigneeId, state: 'WORKING' }
    const root = f.repos.tasks.create({ ...base, title: '根任务' })
    const child = f.repos.tasks.create({ ...base, title: '子任务', parentId: root.id })
    const leaf = f.repos.tasks.create({ ...base, title: '下发', parentId: child.id, executionLeaseId: 'lease' })
    const approvals = getToolApprovals()
    const stop = t.mock.method(SessionLoops.prototype, 'stopTask')
    const request = await runWithExecutionScope({
      channelId, taskId: leaf.id, agentId: assigneeId, assignmentGeneration: leaf.assignmentGeneration,
      executionLeaseId: 'lease', signal: runtime.signal, runtimeSignal: runtime.signal, assertActive: () => {},
    }, () => runWithDeferredIndustrialApproval({ tool: 'recipe_trial', sessionId, assertActive: () => {} }, async () => {
      const decision = await approvals.request(assigneeId, 'recipe:trial', 'dcw', 'test')
      if (decision.approved) await finish.promise
      return { text: decision.comment, isError: !decision.approved }
    }))
    const id = JSON.parse(request.text).approval_id
    const resolve = (taskId: string, kind: 'complete' | 'terminate') =>
      f.manager.resolveSessionTask(channelId, sessionId, taskId, { action: kind, note: '人工验收' }, actor)
    const checkBlocked = async () => {
      for (const target of [leaf, root]) {
        await assert.rejects(resolve(target.id, 'complete'), { status: 409, code: 'DCW_RECEIPT_PENDING' })
      }
      assert.equal(stop.mock.callCount(), 0)
      for (const item of [root, child, leaf]) assert.equal(f.repos.tasks.findById(item.id)?.state, 'WORKING')
    }
    await checkBlocked()
    assert.equal(approvals.findPending(id)?.status, 'pending')
    if (action === 'complete') {
      approvals.decide(id, true, 'ok')
      await checkBlocked()
      finish.resolve(undefined)
      await new Promise(resolve => setImmediate(resolve))
    }
    assert.equal((await resolve(root.id, action)).state, action === 'complete' ? 'COMPLETED' : 'CANCELED')
    assert.equal(approvals.findPending(id), undefined)
    for (const item of [child, leaf]) assert.equal(f.repos.tasks.findById(item.id)?.state, 'CANCELED')
  })
}

test('对话链路:同会话同 clientTaskId 重复提交返回同一任务', async (t) => {
  const f = fixture()
  t.after(async () => {
    await f.manager.shutdown()
    f.db.close()
  })
  const session = await f.manager.createChannelSession({
    channelId: f.channel.id, actor: { id: 'user-1', role: 'user' }, title: '对话',
  })
  const first = await f.manager.submitChannelConversationTask({
    channelId: f.channel.id, sessionId: session.sessionId, actor: { id: 'user-1', role: 'user' },
    title: '对话任务', description: 'probe', clientTaskId: 'cli-conv-1',
  })
  const second = await f.manager.submitChannelConversationTask({
    channelId: f.channel.id, sessionId: session.sessionId, actor: { id: 'user-1', role: 'user' },
    title: '对话任务 换标题', description: 'probe', clientTaskId: 'cli-conv-1',
  })
  assert.equal(second.id, first.id)
  assert.equal(rootCount(f), 1)
})

test('自动建会话的任务并发提交和丢包重试共用首个会话与根任务', async (t) => {
  const f = fixture()
  t.after(async () => {
    await f.manager.shutdown()
    f.db.close()
  })
  const request = {
    channelId: f.channel.id, actor: { id: 'user-1', role: 'user' },
    title: '自动建会话', clientTaskId: 'cli-auto',
  }
  const send = () => f.manager.submitChannelConversationTask(request)
  const [first, concurrent] = await Promise.all([send(), send()])
  assert.ok(first.sessionId)
  assert.equal(concurrent.id, first.id)
  const retry = await send()
  assert.equal(retry.id, first.id)
  assert.equal(retry.sessionId, first.sessionId)
  await assert.rejects(f.manager.submitChannelConversationTask({
    ...request, actor: { id: 'another-user', role: 'user' },
  }))
  assert.equal(rootCount(f), 1)
  assert.equal(f.manager.listChannelSessions(f.channel.id).length, 1)
})

test('归属冲突:同 clientTaskId 落到不同会话 → 409', async (t) => {
  const f = fixture()
  t.after(async () => {
    await f.manager.shutdown()
    f.db.close()
  })
  const s1 = await f.manager.createChannelSession({ channelId: f.channel.id, actor: { id: 'user-1', role: 'user' }, title: 's1' })
  const s2 = await f.manager.createChannelSession({ channelId: f.channel.id, actor: { id: 'user-1', role: 'user' }, title: 's2' })
  await f.manager.submitChannelConversationTask({
    channelId: f.channel.id, sessionId: s1.sessionId, actor: { id: 'user-1', role: 'user' },
    title: '冲突 A', clientTaskId: 'cli-conflict',
  })
  await assert.rejects(
    () => f.manager.submitChannelConversationTask({
      channelId: f.channel.id, sessionId: s2.sessionId, actor: { id: 'user-1', role: 'user' },
      title: '冲突 B', clientTaskId: 'cli-conflict',
    }),
    (err: { code?: string }) => err.code === 'PROJECT_SOURCE_CONFLICT',
  )
})

test('不同 clientTaskId 正常新建;不传键行为不变', async (t) => {
  const f = fixture()
  t.after(async () => {
    await f.manager.shutdown()
    f.db.close()
  })
  await f.manager.submitChannelTask({ channelId: f.channel.id, title: '任务 A', clientTaskId: 'cli-a' })
  await f.manager.submitChannelTask({ channelId: f.channel.id, title: '任务 B', clientTaskId: 'cli-b' })
  await f.manager.submitChannelTask({ channelId: f.channel.id, title: '任务 C' })
  assert.equal(rootCount(f), 3)
})

test('会话领队自动派发仅用本会话成员，loop 重试幂等，提交人降权后停止', async (t) => {
  const { userRepository } = await import('../server/repositories/user.repository')
  const actor = userRepository.create({
    name: 'loop owner', email: 'loop-owner@example.invalid', password: 'test-loop-123', role: 'admin', status: 'active',
  })
  const f = fixture(actor.id)
  t.after(async () => {
    await f.manager.shutdown()
    f.db.close()
  })
  const channelId = f.channel.id
  const worker = f.repos.channelAgents.create({
    channelId, templateId: null, name: 'worker', harness: 'mock', role: 'worker', config: { delayMs: 5 },
  })
  const other = await f.manager.createChannelSession({ channelId, actor, title: '另一会话' })
  const session = await f.manager.createChannelSession({ channelId, actor, title: '当前会话' })
  const sessionId = session.sessionId
  const tasks = () => f.manager.listSessionTasks(channelId, sessionId)
  const roots = () => tasks().filter(task => !task.parentId)
  const request = {
    channelId, sessionId, actor, title: '会话循环', mode: 'loop' as const,
    modeConfig: { maxIterations: 3, intervalMs: 300 }, clientTaskId: 'first',
  }
  const first = await f.manager.submitSessionTask(request)
  assert.equal((await f.manager.submitSessionTask(request)).id, first.id)
  const deadline = Date.now() + 8_000
  while (roots().filter(task => task.state === 'COMPLETED').length < 2 && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  assert.equal(roots().length, 2)
  assert.ok(roots().every(task => task.state === 'COMPLETED' && task.assigneeId === first.assigneeId))
  const children = tasks().filter(task => task.parentId)
  assert.equal(children.length, 2)
  const clone = session.members.find(m => m.baseAgentId === worker.id)!.cloneId
  assert.ok(children.every(task => task.assigneeId === clone && task.state === 'COMPLETED'))
  assert.equal(f.manager.listSessionTasks(channelId, other.sessionId).length, 0)
  userRepository.update(actor.id, { role: 'user' })
  await new Promise(resolve => setTimeout(resolve, 450))
  assert.equal(roots().length, 2, '角色已变化，旧管理员的后续轮必须停止')
})

test('内部重放遇到既有键或同名活动根均拒绝，正常用户重提保持幂等', async (t) => {
  const f = fixture()
  t.after(async () => {
    await f.manager.shutdown()
    f.db.close()
  })
  const actor = { id: 'user-1', role: 'user' }
  const channelId = f.channel.id
  const { sessionId } = await f.manager.createChannelSession({ channelId, actor })
  const request = { actor, channelId, sessionId, title: '现有活动任务', clientTaskId: 'claimed' }
  const root = await f.manager.submitSessionTask(request)
  const replay = { ...request, mode: 'loop' as const, modeConfig: { maxIterations: 3 } }
  await assert.rejects(f.manager.submitSessionTask({ ...replay, title: '另一任务' }, true), { code: 'LOOP_ROOT_CONFLICT' })
  await assert.rejects(f.manager.submitSessionTask({ ...replay, clientTaskId: 'new-key' }, true), { code: 'LOOP_ROOT_CONFLICT' })
  assert.equal((await f.manager.submitSessionTask(request)).id, root.id)
  assert.equal(rootCount(f), 1)
})

test('换线、解绑在异步清理前同步停止频道循环，无变化不停止', async (t) => {
  const { getDcwLineRepo } = await import('../server/services/workshop/dcw/dcw-line.repo')
  const { SessionLoops } = await import('../server/services/workshop/runtime/session-loop')
  const f = fixture()
  t.after(async () => {
    await f.manager.shutdown()
    f.db.close()
  })
  const line = getDcwLineRepo().create({ name: '隔离验收线', simulated: true })
  const stop = t.mock.method(SessionLoops.prototype, 'stop')
  const channelId = f.channel.id
  f.repos.channels.setLine(channelId, 'old')
  await f.manager.bindChannelLine(channelId, 'old')
  assert.equal(stop.mock.callCount(), 0)
  const change = f.manager.bindChannelLine(channelId, line.id)
  assert.deepEqual(stop.mock.calls[0]?.arguments, [channelId])
  await change
  const unbind = f.manager.bindChannelLine(channelId, null)
  assert.deepEqual(stop.mock.calls[1]?.arguments, [channelId])
  await unbind
})

for (const action of ['fail', 'cancel', 'pause-cancel-resume', 'human-complete', 'human-child'] as const) {
  test(`会话模拟 loop 子任务 ${action} 收口后队列继续，不重试孤立子任务`, async (t) => {
    const f = fixture()
    t.after(async () => {
      await f.manager.shutdown()
      f.db.close()
    })
    const actor = { id: 'user-1', role: 'user' }
    const channelId = f.channel.id
    f.repos.channelAgents.create({
      channelId, templateId: null, name: 'worker', harness: 'mock', role: 'worker', config: { delayMs: action === 'fail' ? 5 : 2_000 },
    })
    const { sessionId } = await f.manager.createChannelSession({ channelId, actor })
    const request = { actor, channelId, sessionId }
    const first = await f.manager.submitSessionTask({
      ...request, title: action === 'fail' ? '[mock:fail]' : '待处置',
      mode: 'loop', modeConfig: { maxIterations: action === 'human-child' ? 1 : 2, intervalMs: 100 },
    })
    const second = await f.manager.submitSessionTask({ ...request, title: '[mock:simple] 下一根' })
    const tasks = () => f.manager.listSessionTasks(channelId, sessionId)
    const waitUntil = async (predicate: () => boolean) => {
      // 子任务创建与后继任务完成是两次独立等待。中间控制操作不占用后者的期限。
      const deadline = Date.now() + 8_000
      while (!predicate() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20))
      assert.ok(predicate(), JSON.stringify(tasks().map(t => [t.title, t.state])))
    }
    await waitUntil(() => tasks().some(task => task.parentId === first.id))
    const child = tasks().find(task => task.parentId === first.id)!
    if (action === 'cancel') await f.manager.cancelTask(channelId, first.assigneeId, { taskId: child.id })
    if (action === 'pause-cancel-resume') {
      await f.manager.pauseSessionTask(channelId, sessionId, first.id, {}, actor)
      await f.manager.cancelTask(channelId, first.assigneeId, { taskId: child.id })
      assert.equal(f.repos.tasks.findById(first.id)?.state, 'WAITING')
      await f.manager.resumeSessionTask(channelId, sessionId, first.id, actor)
    }
    if (action === 'human-complete' || action === 'human-child') {
      const target = action === 'human-child' ? child.id : first.id
      await f.manager.resolveSessionTask(channelId, sessionId, target, { action: 'complete', note: '人工验收已完成' }, actor)
    }
    await waitUntil(() => tasks().some(task => task.id === second.id && task.state === 'COMPLETED'))
    const expected = { 'fail': 'FAILED', 'cancel': 'CANCELED', 'pause-cancel-resume': 'CANCELED', 'human-complete': 'COMPLETED', 'human-child': 'COMPLETED' }[action]
    assert.equal(f.repos.tasks.findById(first.id)?.state, expected)
    assert.equal(f.repos.tasks.findById(child.id)?.state, action === 'human-complete' ? 'CANCELED' : expected)
    assert.equal(f.repos.tasks.findById(child.id)?.retryCount, 0)
    assert.equal(rootCount(f), 2)
  })
}

test('重放等待期间仅会话管理者可终止后续轮，保留已完成的一轮', async (t) => {
  const { userRepository } = await import('../server/repositories/user.repository')
  const actor = userRepository.create({
    name: 'loop manager', email: 'loop-manager@example.invalid', password: 'test-loop-321', role: 'user', status: 'active',
  })
  const f = fixture(actor.id)
  t.after(async () => {
    await f.manager.shutdown()
    f.db.close()
  })
  const channelId = f.channel.id
  const { sessionId } = await f.manager.createChannelSession({ channelId, actor })
  const root = await f.manager.submitSessionTask({
    actor, channelId, sessionId, title: '检查循环取消', mode: 'loop', modeConfig: { maxIterations: 2, intervalMs: 350 },
  })
  const deadline = Date.now() + 8_000
  while (f.repos.tasks.findById(root.id)?.state !== 'COMPLETED' && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  assert.equal(f.repos.tasks.findById(root.id)?.state, 'COMPLETED')
  const request = { action: 'terminate' as const, note: '停止后续轮' }
  await assert.rejects(f.manager.resolveSessionTask(channelId, sessionId, root.id, request, { id: 'stranger', role: 'user' }))
  const result = await f.manager.resolveSessionTask(channelId, sessionId, root.id, request, actor)
  assert.equal(result.state, 'COMPLETED')
  await new Promise(resolve => setTimeout(resolve, 500))
  assert.equal(rootCount(f), 1)
})
