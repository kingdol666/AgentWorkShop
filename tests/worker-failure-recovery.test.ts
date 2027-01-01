import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-worker-recovery-'))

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
const { encodeTaskMode } = await import('../server/services/workshop/runtime/execution-mode')
const { initToolRegistryDb, getToolRegistryRepo } = await import('../server/services/workshop/db/tool-registry.repo')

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
  const channel = repos.channels.create({ name: 'recovery', ownerUserId })
  const lead = repos.channelAgents.create({ channelId: channel.id, templateId: null, name: 'lead', harness: 'mock', role: 'lead' })
  repos.channels.update(channel.id, { leadAgentId: lead.id })
  const manager = createAgentChannelManager({ db, repos, implFactory: createAgentImpl })
  return { db, repos, manager, channel, lead }
}

const evidence = [{ artifactId: 'delivery', name: 'report', parts: [{ text: '完成该成员的正式交付' }] }]

async function setup(t: TestContext) {
  const { db, manager, repos, channel, lead } = fixture()
  initToolRegistryDb(db)
  t.after(async () => {
    await manager.shutdown()
    db.close()
  })
  const actor = { id: 'user-1', role: 'user' }
  const channelId = channel.id
  const add = (name: string) => repos.channelAgents.create({
    channelId, templateId: null, name, role: 'worker', harness: 'mock',
  }).id
  const dev = add('dev')
  const qa = add('qa')
  const { sessionId, members } = await manager.createChannelSession({ channelId, actor })
  const clone = (id: string) => members.find(m => m.baseAgentId === id)!.cloneId
  const leader = clone(lead.id)
  const requiredWorkerIds = [clone(dev), clone(qa)]
  const internal = manager as unknown as {
    getTaskEngine(): import('../server/services/workshop/runtime/task-engine').TaskEngine
    wakeAgent(): void
    ensureChannelActive(): void
  }
  // Exercise the production task hooks without starting an actual model.
  t.mock.method(internal, 'wakeAgent', () => {})
  t.mock.method(internal, 'ensureChannelActive', () => {})
  db.prepare('UPDATE channel_agents SET harness=? WHERE id=?').run('aw-pi', leader)
  const engine = internal.getTaskEngine()
  const root = engine.create({
    channelId, sessionId, assigneeId: leader, creatorId: actor.id,
    title: '验收', description: encodeTaskMode('goal', { requiredWorkerIds }, '协同开发'),
  })
  engine.transition(root.id, 'WORKING', leader)
  const dispatch = (assigneeId: string, title: string) =>
    manager.dispatchTask(channelId, leader, { assigneeId, title, parentTaskId: root.id })
  function fail(id: string, reason = 'WORKER_TIMEOUT') {
    engine.transition(id, 'WORKING', 'system')
    engine.timeoutTree(id, 'system', reason)
  }
  function finish(id: string) {
    engine.transition(id, 'WORKING', 'system')
    engine.onChildCompleted(engine.complete(id, evidence))
  }
  return { db, manager, channelId, leader, engine, root, dispatch, fail, finish, dev, qa, clone, repos }
}

for (const failedLast of [true, false]) {
  test(`指定成员失败时只唤醒一次 Lead 验收，显式替代保留失败原因（最后一席失败=${failedLast}）`, async (t) => {
    const f = await setup(t)
    const a = await f.dispatch(f.dev, '开发')
    const b = await f.dispatch(f.qa, '测试')
    const fail = () => f.fail(a.id)
    const pass = () => f.finish(b.id)
    const [first, last] = failedLast ? [pass, fail] : [fail, pass]
    first()
    await Promise.resolve()
    assert.equal(f.engine.get(f.root.id)?.state, 'WAITING')
    last()
    await Promise.resolve()
    assert.equal(f.engine.get(f.root.id)?.state, 'WORKING')
    const messages = f.repos.messages.listRecentByChannel(f.channelId, 20).filter(m => m.taskId === f.root.id)
    assert.equal(messages.length, 1)
    assert.match(messages[0]!.partsJson, /supersede_task/)
    assert.match(messages[0]!.partsJson, new RegExp(a.id))
    assert.equal(JSON.parse(messages[0]!.metadataJson!)['x-aw-execution-lease-id'], f.root.executionLeaseId)
    assert.throws(() => f.engine.complete(f.root.id, evidence))
    assert.throws(() => f.engine.supersede(a.id, b.id, f.leader), /同一成员/)
    const retry = await f.dispatch(f.dev, '修订')
    await assert.rejects(f.dispatch(f.dev, '再发修订'), { code: 'REPLACEMENT_PENDING' })
    const args = { taskId: a.id, replacementTaskId: retry.id, reason: '缩小输出' }
    await assert.rejects(f.manager.supersedeTask(f.channelId, f.clone(f.dev), args), { code: 'SCOPE_VIOLATION' })
    await f.manager.supersedeTask(f.channelId, f.leader, args)
    await f.manager.supersedeTask(f.channelId, f.leader, args)
    assert.equal(f.engine.get(a.id)?.closeReason, 'WORKER_TIMEOUT')
    assert.equal(f.engine.get(a.id)?.supersededByTaskId, retry.id)
    assert.equal(f.engine.get(a.id)?.state, 'FAILED')
    assert.throws(() => f.engine.reassign(a.id, f.dev, 'LEAD_REASSIGN'), /已替代/)
    assert.throws(() => f.engine.complete(f.root.id, evidence))
    f.finish(retry.id)
    await Promise.resolve()
    assert.equal(f.engine.complete(f.root.id, evidence).state, 'COMPLETED')
    const messagesBefore = f.repos.messages.listRecentByChannel(f.channelId, 30).length
    await assert.rejects(f.manager.retryTask(f.channelId, f.leader, a.id), /已替代/)
    assert.equal(f.repos.messages.listRecentByChannel(f.channelId, 30).length, messagesBefore)
    assert.equal(f.engine.get(a.id)?.state, 'FAILED')
  })

  test(`须人工重试的失败不触发恢复派发（最后一席失败=${failedLast}）`, async (t) => {
    const f = await setup(t)
    const a = await f.dispatch(f.dev, '开发')
    const b = await f.dispatch(f.qa, '测试')
    if (failedLast) f.finish(b.id)
    f.fail(a.id, failedLast ? 'AWPI_OUTPUT_LIMIT' : 'AWPI_REPEATED_TOOL_FAILURE')
    if (!failedLast) {
      await assert.rejects(f.dispatch(f.dev, '违规重派'), { code: 'MANUAL_RETRY_REQUIRED' })
      assert.throws(() => f.engine.supersede(a.id, b.id, f.leader), { code: 'MANUAL_RETRY_REQUIRED' })
      f.finish(b.id)
    }
    await Promise.resolve()
    assert.equal(f.engine.get(f.root.id)?.state, 'FAILED')
    assert.equal(f.repos.messages.listRecentByChannel(f.channelId, 20).filter(m => m.taskId === f.root.id).length, 0)
  })
}

test('失败后直接重派原任务会重新等待，交付后给会话负责人一条验收通知', async (t) => {
  const f = await setup(t)
  const a = await f.dispatch(f.dev, '开发')
  f.finish((await f.dispatch(f.qa, '测试')).id)
  f.fail(a.id)
  await Promise.resolve()
  assert.equal(f.engine.get(f.root.id)?.state, 'WORKING')
  const pending = () => f.repos.messages.listPendingByChannelAgent(f.channelId, f.leader).filter(m => m.taskId === f.root.id)
  assert.equal(pending().length, 1)
  f.repos.messages.consumePendingByTask(f.root.id)
  const retried = await f.manager.reassignTask(f.channelId, f.leader, a.id, f.dev)
  assert.equal(retried.retryCount, 1)
  assert.equal(f.engine.get(f.root.id)?.state, 'WAITING')
  assert.equal(pending().length, 0)
  f.finish(a.id)
  await Promise.resolve()
  assert.equal(f.engine.get(f.root.id)?.state, 'WORKING')
  assert.equal(pending().length, 1)
  assert.equal(JSON.parse(pending()[0]!.metadataJson!)['x-aw-child-task-id'], a.id)
  assert.equal(f.engine.complete(f.root.id, evidence).state, 'COMPLETED')
})

test('同一执行者运行中重派不打断在途任务或发出第二次唤醒', async (t) => {
  const f = await setup(t)
  const a = await f.dispatch(f.dev, '开发')
  const running = f.engine.transition(a.id, 'WORKING', a.assigneeId)
  const admin = f.manager as unknown as { runtimeOf(): unknown, wakeAgent(): void }
  const runtime = t.mock.method(admin, 'runtimeOf', () => ({ abortTask: () => assert.fail('误中断任务') }))
  const wake = t.mock.method(admin, 'wakeAgent', () => {})
  const next = await f.manager.reassignTask(f.channelId, f.leader, a.id, f.dev)
  assert.equal(next.executionLeaseId, running.executionLeaseId)
  assert.equal(next.assignmentGeneration, running.assignmentGeneration)
  assert.equal(runtime.mock.callCount(), 0)
  assert.equal(wake.mock.callCount(), 0)
})

test('暂停时拒绝改派，父任务终结后不能重启未被替代的失败分支', async (t) => {
  const f = await setup(t)
  const a = await f.dispatch(f.dev, '开发')
  const b = await f.dispatch(f.qa, '测试')
  f.fail(a.id)
  f.engine.transition(b.id, 'WORKING', b.assigneeId)
  f.engine.pauseTaskTree(f.root.id, 'operator')
  assert.throws(() => f.engine.reassign(a.id, f.dev), /暂停/)
  assert.throws(() => f.engine.reassignRunning(b.id, f.dev, f.leader), /暂停/)
  f.engine.resumeTask(f.root.id, 'operator')
  f.engine.cancelTree(f.root.id, 'operator', 'STOP')
  assert.throws(() => f.engine.reassign(a.id, f.dev), /终结/)
  assert.equal(f.engine.get(a.id)?.state, 'FAILED')
})

test('旧交付不能代替同一成员的新失败，保留后续补做名额', async (t) => {
  const f = await setup(t)
  const a = await f.dispatch(f.dev, '初版')
  f.finish(a.id)
  const b = await f.dispatch(f.dev, '新需求')
  f.fail(b.id)
  await Promise.resolve()
  assert.throws(() => f.engine.supersede(b.id, a.id, f.leader), /晚于/)
  const retry = await f.dispatch(f.dev, '修正新需求')
  f.engine.supersede(b.id, retry.id, f.leader)
  f.finish(retry.id)
  f.finish((await f.dispatch(f.qa, '测试')).id)
  assert.equal(f.engine.complete(f.root.id, evidence).state, 'COMPLETED')
})

test('保留必需成员的最后一个派发名额', async (t) => {
  const f = await setup(t)
  for (let i = 0; i < 5; i++) f.finish((await f.dispatch(f.dev, '开发 ' + i)).id)
  await assert.rejects(f.dispatch(f.dev, '再次开发'), { code: 'TASK_QUOTA_EXCEEDED' })
  f.finish((await f.dispatch(f.qa, '测试')).id)
  assert.equal(f.engine.complete(f.root.id, evidence).state, 'COMPLETED')
})

test('缺少替代工具可以正常首次派发，但禁止失败后无效重派', async (t) => {
  const f = await setup(t)
  getToolRegistryRepo().savePolicy(f.channelId, 'selected', [{ name: 'dispatch_task', enabled: true }], 'owner')
  const bad = await f.dispatch(f.dev, '开发')
  const ok = await f.dispatch(f.qa, '测试')
  f.fail(bad.id)
  await assert.rejects(f.dispatch(f.dev, '改标题'), /supersede_task/)
  assert.equal(f.repos.tasks.listChildrenMeta(f.channelId, f.root.id).length, 2)
  f.finish(ok.id)
  await Promise.resolve()
  assert.equal(f.engine.get(f.root.id)?.state, 'FAILED')
})

test('不能以失败任务或其他会话任务洗掉失败', async (t) => {
  const f = await setup(t)
  const a = await f.dispatch(f.dev, '开发')
  const b = await f.dispatch(f.dev, '补充')
  await f.dispatch(f.qa, '测试')
  f.fail(a.id)
  f.fail(b.id)
  assert.throws(() => f.engine.supersede(a.id, b.id, f.leader), /失败/)
  const other = f.engine.create({
    channelId: f.channelId, sessionId: 'other', parentId: f.root.id,
    assigneeId: a.assigneeId, creatorId: f.leader, title: '跨会话',
  })
  assert.throws(() => f.engine.supersede(a.id, other.id, f.leader), /会话/)
})

test('替代不退还预算，六个名额用尽后不再自动唤醒', async (t) => {
  const f = await setup(t)
  f.finish((await f.dispatch(f.qa, '测试')).id)
  for (let i = 0; i < 5; i++) {
    const branch = await f.dispatch(f.dev, '开发 ' + i)
    const old = f.repos.tasks.listChildrenMeta(f.channelId, f.root.id).find(row => row.state === 'FAILED' && !row.supersededByTaskId)
    if (old) f.engine.supersede(old.id, branch.id, f.leader)
    f.fail(branch.id)
    await Promise.resolve()
  }
  assert.equal(f.repos.tasks.listChildrenMeta(f.channelId, f.root.id).length, 6)
  assert.equal(f.engine.get(f.root.id)?.state, 'FAILED')
})
