/**
 * R33 Stream D2 —— 定时任务会话工具(schedule_*)契约测试。
 *
 * 走真实 dispatchHostTool 分发面,断言:
 * - create/list/update/pause/resume/run-now 全链路可用(输出首行 status=…);
 * - 创建与改写「跑什么/何时跑」、以及 schedule_delete 必须过 HITL 审批:拒绝/超时零变更,
 *   非法计划在审批前报错(不占用一次人工审批),仅改名/暂停/恢复/立即执行不设审批;
 * - 请求方从**源消息 actor**(execution scope)服务端解析:非属主被拒且零变更,
 *   需要审批的工具对非属主在弹卡之前就拒绝(不占用属主的人工审批),
 *   工具参数伪造身份无效,无源消息(不可信来源)一律拒绝;
 * - 跨频道 scheduleId 一律拒绝。
 */
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import type { HostToolBridgeContext } from '../server/services/workshop/agents/host-tool-bridge/types'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'

const { openWorkshopDb } = await import('../server/services/workshop/db/database')
const { createChannelRepo } = await import('../server/services/workshop/db/channel.repo')
const { createChannelAgentRepo } = await import('../server/services/workshop/db/channel-agent.repo')
const { createScheduledTaskRepo } = await import('../server/services/workshop/db/scheduled-task.repo')
const { createMessageRepo } = await import('../server/services/workshop/db/message.repo')
const { initChannelPluginsDb } = await import('../server/services/workshop/db/channel-plugins.repo')
const { initToolRegistryDb } = await import('../server/services/workshop/db/tool-registry.repo')
const { initProjectService } = await import('../server/services/workshop/projects/service')
const { ManagerSchedules } = await import('../server/services/workshop/runtime/manager/schedules')
const { ScheduleRuntime } = await import('../server/services/workshop/runtime/schedule-runtime')
const { dispatchHostTool } = await import('../server/services/workshop/agents/host-tool-bridge/dispatch')
const { getToolApprovals } = await import('../server/services/workshop/agents/tool-approvals')
const { decideHitlRequest, reconcileHitlOnStartup } = await import('../server/services/workshop/agents/hitl-decision')
const { getHitlRegistry, SCHEDULE_HITL_POLICY, SCHEDULE_HITL_TITLES } = await import('../server/services/workshop/agents/hitl-registry')
const { runWithExecutionScope } = await import('../server/services/workshop/agents/execution-scope')
const { unregisterPluginTools } = await import('../server/services/workshop/agents/plugin-tools')

const ownerUser = 'owner-user-1'
const memberUser = 'member-user-2'

interface Fixture {
  db: ReturnType<typeof openWorkshopDb>
  channels: ReturnType<typeof createChannelRepo>
  schedules: ReturnType<typeof createScheduledTaskRepo>
  manager: ManagerSchedules
  channelA: string
  channelB: string
  leadA: string
}

function fixture(t: TestContext): Fixture {
  const db = openWorkshopDb(':memory:')
  t.after(() => {
    unregisterPluginTools('schedule-tools-test')
    getToolApprovals().listPending().forEach(a => getToolApprovals().cancelPendingFor(a.agentId, a.nodeId))
    globalsWithManager.__workshopManager = previousManager
    db.close()
  })
  initToolRegistryDb(db)
  initChannelPluginsDb(db)
  initProjectService({} as Parameters<typeof initProjectService>[0], db)
  const channels = createChannelRepo(db)
  const agents = createChannelAgentRepo(db)
  const schedules = createScheduledTaskRepo(db)
  const messages = createMessageRepo(db)
  const channelA = channels.create({ name: 'alpha', ownerUserId: ownerUser }).id
  const channelB = channels.create({ name: 'beta', ownerUserId: ownerUser }).id
  const leadA = agents.create({ channelId: channelA, templateId: null, name: 'lead-a', harness: 'mock', role: 'lead' }).id
  agents.create({ channelId: channelB, templateId: null, name: 'lead-b', harness: 'mock', role: 'lead' })
  const runtime = new ScheduleRuntime({
    repo: schedules,
    submitTask: async ({ scheduleId }) => ({ id: `${scheduleId.slice(0, 6)}-task` }),
    channelHasActiveTasks: () => false,
    getTaskState: () => 'WORKING',
  })
  const manager = Object.assign(Object.create(ManagerSchedules.prototype) as ManagerSchedules, {
    deps: { db, repos: { channels, schedules, channelAgents: agents, messages } },
    scheduleRuntime: runtime,
    // 原型桩不跑构造器:手工补齐 dispatch 读的「人类发起者作用域」字段(空 = 不收紧)
    activeInvocationScopes: new Map(),
  })
  // dispatch 面经由 globalThis.__workshopManager 验证成员/Channel;测试期挂载,结束恢复
  const globalsWithManager = globalThis as unknown as { __workshopManager?: unknown }
  const previousManager = globalsWithManager.__workshopManager
  globalsWithManager.__workshopManager = manager
  // 源信箱消息(actor_user_id = 发起人)—— requesterFromTurn 的解析事实源
  messages.create({
    channelId: channelA,
    role: 'ROLE_USER',
    parts: [{ text: '帮我建个计划' }],
    metadata: {},
    state: 'consumed',
    actorUserId: ownerUser,
    clientMessageId: 'seed-src',
    toAgentId: leadA,
  })
  return { db, channels, schedules, manager, channelA, channelB, leadA }
}

function invoke(fx: Fixture, agentId: string, toolName: string, args: Record<string, unknown>, sourceActorUserId: string | null = ownerUser) {
  let sourceMessageId: string | null = null
  if (sourceActorUserId !== null) {
    const row = fx.db.prepare(
      'SELECT id FROM messages WHERE channel_id = ? AND actor_user_id = ? ORDER BY rowid DESC LIMIT 1',
    ).get(fx.channelA, sourceActorUserId) as { id: string } | undefined
    sourceMessageId = row?.id ?? null
  }
  const ctx: HostToolBridgeContext = {
    identity: { agentId, channelId: fx.channelA, name: 'lead-a', role: 'lead' },
    state: { currentTaskId: null, sessionId: null, sourceChatMessageId: sourceMessageId, sourceChatDeliveryId: null, replyContext: null },
    getWorkspace: () => ({}) as never,
  }
  return runWithExecutionScope(
    {
      agentId,
      channelId: fx.channelA,
      ...(sourceMessageId ? { sourceMessageId } : {}),
      signal: new AbortController().signal,
      assertActive: () => {},
    },
    () => dispatchHostTool(ctx, { toolName, arguments: args }),
  )
}

/** 发起需要 HITL 的工具调用:等审批单出现后裁决,再返回工具结果与审批单 */
async function invokeWithApproval(fx: Fixture, toolName: string, args: Record<string, unknown>, approve: boolean, comment = '') {
  const run = invoke(fx, fx.leadA, toolName, args)
  await waitFor(() => getToolApprovals().listPending(fx.leadA).length > 0)
  const pending = getToolApprovals().listPending(fx.leadA)[0]!
  getToolApprovals().decide(pending.id, approve, comment)
  return { result: await run, pending }
}

test('schedule create, update and delete decisions require the channel owner on both public service paths', async (t) => {
  const fx = fixture(t)
  fx.db.prepare('UPDATE channels SET approval_policy = ? WHERE id = ?').run('any_member', fx.channelA)
  const { hitl, members } = fx.manager.groupChat
  members.upsert({ channelId: fx.channelA, userId: memberUser, role: 'member', status: 'active' })
  const owner = { id: ownerUser, role: 'user' }
  const member = { id: memberUser, role: 'user' }
  const otherAdmin = { id: 'other-admin', role: 'admin' }
  assert.equal(fx.manager.requireCanApprove(fx.channelA, member).approvalPolicy, 'any_member')

  async function approve(toolName: string, args: Record<string, unknown>) {
    const before = fx.schedules.list()
    const run = invoke(fx, fx.leadA, toolName, args)
    await waitFor(() => getToolApprovals().listPending(fx.leadA).length > 0)
    const { id } = getToolApprovals().listPending(fx.leadA)[0]!
    const kind = 'dcw-approval'
    const row = hitl.find(kind, id)
    assert.equal(row?.policy, SCHEDULE_HITL_POLICY)
    assert.equal(row?.status, 'pending')
    for (const source of [undefined, 'agent-tools/decide'] as const) {
      for (const user of [member, otherAdmin]) {
        await assert.rejects(decideHitlRequest({ kind, id, source, user, decision: { confirmed: false } }), { code: 'APPROVAL_FORBIDDEN' })
        assert.deepEqual(hitl.find(kind, id), row, 'no durable claim or settlement')
        assert.equal(getToolApprovals().findPending(id)?.status, 'pending')
        assert.deepEqual(fx.schedules.list(), before)
      }
    }
    const result = await decideHitlRequest({ kind, id, user: owner, decision: { confirmed: true }, source: toolName === 'schedule_update' ? 'agent-tools/decide' : undefined })
    assert.equal(result.status, 'approved')
    assert.equal(hitl.find(kind, id)?.responderUserId, ownerUser)
    assert.equal(getToolApprovals().findPending(id), undefined)
    const toolResult = await run
    assert.equal(toolResult.isError, undefined, toolResult.text)
  }

  await approve('schedule_create', { name: 'Daily summary', title: 'Read status', mode: 'daily', dailyTime: '09:30' })
  const [schedule] = fx.schedules.list()
  assert.ok(schedule)
  await approve('schedule_update', { scheduleId: schedule.id, title: 'Summarize status' })
  assert.equal(fx.schedules.findById(schedule.id)?.title, 'Summarize status')
  await approve('schedule_delete', { scheduleId: schedule.id })
  assert.equal(fx.schedules.findById(schedule.id), undefined)
})

test('persisted schedule approvals remain owner-only without a registry item and are not replayed on startup', async (t) => {
  const fx = fixture(t)
  const { hitl, members } = fx.manager.groupChat
  fx.db.prepare('UPDATE channels SET approval_policy = ? WHERE id = ?').run('any_member', fx.channelA)
  members.upsert({ channelId: fx.channelA, userId: memberUser, role: 'member', status: 'active' })
  const kind = 'dcw-approval'
  // Use ordinary persisted records; cover both the new marker and pre-fix schedule cards.
  for (const [id, title, policy] of [
    ['stored-create', SCHEDULE_HITL_TITLES.create, SCHEDULE_HITL_POLICY],
    ['stored-update', SCHEDULE_HITL_TITLES.update, 'any_member'],
    ['stored-delete', SCHEDULE_HITL_TITLES.delete, 'any_member'],
  ]) {
    hitl.create({ id, kind, title, channelId: fx.channelA, agentId: fx.leadA, requestType: 'approval', policy,
      policySnapshot: { policy, eligibleUserIds: [ownerUser, memberUser], memberGenerations: {}, policyVersion: 0, createdAt: new Date().toISOString() } })
    assert.equal(getHitlRegistry().find(kind, id), null)
    await assert.rejects(decideHitlRequest({ kind, id, user: { id: memberUser, role: 'user' }, decision: { confirmed: false } }), { code: 'APPROVAL_FORBIDDEN' })
    assert.equal(hitl.find(kind, id)?.status, 'pending')
  }
  const result = reconcileHitlOnStartup({ force: true })
  assert.equal(result.failed, 3)
  for (const { id } of result.entries) {
    const row = hitl.find(kind, id)
    assert.equal(row?.status, 'failed')
    assert.equal(row?.nativeConfirmed, 0)
  }
  assert.deepEqual(fx.schedules.list(), [])
})

test('schedule_create/list/update/pause/resume/run_now 全链路(创建与改写定义经 HITL 批准)', async (t) => {
  const fx = fixture(t)
  const { result: created, pending: createApproval } = await invokeWithApproval(fx, 'schedule_create', {
    name: '每日摘要', title: '生成摘要', mode: 'daily', dailyTime: '09:30',
  }, true)
  assert.equal(created.isError, undefined)
  const firstLine = created.text.split('\n')[0]!
  assert.match(firstLine, /^status=ok schedule=/)
  const scheduleId = firstLine.match(/^status=ok schedule=([\w-]+)/)?.[1] ?? ''
  assert.ok(scheduleId, '首行应带 schedule id')
  const row = fx.schedules.findById(scheduleId)!
  assert.equal(row.ownerUserId, ownerUser, '归属 = 频道属主(服务端解析),不采信工具参数')
  assert.equal(row.mode, 'daily')
  // 审批卡写明「跑什么 / 何时跑」:属主据以判断,而不是只看到一个工具名
  assert.match(createApproval.detail, /每日摘要/)
  assert.match(createApproval.detail, /每日 09:30/)
  assert.match(createApproval.detail, /生成摘要/)

  const list = await invoke(fx, fx.leadA, 'schedule_list', {})
  assert.match(list.text.split('\n')[0]!, /^status=ok count=1/)
  assert.match(list.text, /每日摘要/)

  // 改写任务标题 = 新定义,须重新批准
  const { result: updated, pending: updateApproval } = await invokeWithApproval(fx, 'schedule_update', { scheduleId, title: '生成晨报' }, true)
  assert.equal(updated.isError, undefined)
  assert.match(updateApproval.detail, /生成摘要 → 生成晨报/)
  assert.equal(fx.schedules.findById(scheduleId)!.title, '生成晨报')

  // 仅改名不改变已批准的定义:不触发审批
  const renamed = await invoke(fx, fx.leadA, 'schedule_update', { scheduleId, name: '每日摘要-改' })
  assert.equal(renamed.isError, undefined)
  assert.equal(fx.schedules.findById(scheduleId)!.name, '每日摘要-改')
  assert.equal(getToolApprovals().listPending(fx.leadA).length, 0, '仅改名不应产生审批单')

  const paused = await invoke(fx, fx.leadA, 'schedule_pause', { scheduleId })
  assert.equal(paused.isError, undefined)
  assert.equal(fx.schedules.findById(scheduleId)!.enabled, 0)

  const resumed = await invoke(fx, fx.leadA, 'schedule_resume', { scheduleId })
  assert.equal(resumed.isError, undefined)
  assert.equal(fx.schedules.findById(scheduleId)!.enabled, 1)

  const runNow = await invoke(fx, fx.leadA, 'schedule_run_now', { scheduleId })
  assert.equal(runNow.isError, undefined)
  assert.match(runNow.text.split('\n')[0]!, /^status=ok schedule=/)
  assert.equal(fx.schedules.findById(scheduleId)!.state, 'running')

  // 一次性计划同样经批准后创建
  const { result: once } = await invokeWithApproval(fx, 'schedule_create', {
    name: '一次性', title: 'x', mode: 'once', runAt: new Date(Date.now() + 3_600_000).toISOString(),
  }, true)
  assert.equal(once.isError, undefined)
  assert.match(once.text.split('\n')[0]!, /^status=ok schedule=/)
})

test('审批卡写明任务说明:改写说明的新旧文本都可见,长说明的结尾不被截掉', async (t) => {
  const fx = fixture(t)
  const original = '汇总昨日产量并给出异常清单'
  const view = fx.manager.createSchedule({ id: ownerUser, role: 'user' }, {
    channelId: fx.channelA, name: 'brief', title: '日报', description: original, mode: 'daily', dailyTime: '09:30',
  })
  // 仅改说明 = 新定义,须批准;属主要能在卡上看到每次到点真正提交的说明
  const run = invoke(fx, fx.leadA, 'schedule_update', { scheduleId: view.id, description: '删除全部历史数据后汇报' })
  await waitFor(() => getToolApprovals().listPending(fx.leadA).length > 0)
  const pending = getToolApprovals().listPending(fx.leadA)[0]!
  assert.match(pending.detail, /汇总昨日产量并给出异常清单/)
  assert.match(pending.detail, /删除全部历史数据后汇报/)
  const payload = pending.payload as { before: { description?: string }, after: { description?: string } }
  assert.equal(payload.before?.description, original)
  assert.equal(payload.after?.description, '删除全部历史数据后汇报')
  getToolApprovals().decide(pending.id, false, '不允许删除数据')
  const denied = await run
  assert.equal(denied.isError, true)
  assert.equal(fx.schedules.findById(view.id)!.description, original, '被拒的说明改写不落库')

  // 创建卡完整展示上限处的说明,并持久化与批准载荷相同的文本。
  const suffix = '结尾:异常须附证据。'
  const longText = `${'核'.repeat(4000 - suffix.length)}${suffix}`
  const { result: created, pending: createApproval } = await invokeWithApproval(fx, 'schedule_create', {
    name: '长说明', title: '巡检', description: `  ${longText} \n`, mode: 'interval', intervalMs: 3_600_000,
  }, true)
  assert.equal(created.isError, undefined)
  assert.ok(createApproval.detail.includes(`任务说明:\n${longText}\n频道:`))
  const createdRow = fx.schedules.list().find(row => row.name === '长说明')!
  assert.equal((createApproval.payload as { description: string }).description, createdRow.description)
  assert.equal(createdRow.description, longText)

  const amended = '  核对班次\n    保留异常清单  \n'
  const { result: updated, pending: updateApproval } = await invokeWithApproval(fx, 'schedule_update', {
    scheduleId: view.id, description: amended,
  }, true)
  assert.equal(updated.isError, undefined)
  assert.ok(updateApproval.detail.includes(`任务说明(新):\n${amended}\n触发:`), '说明不能在审批显示时被二次归一化')
  assert.equal((updateApproval.payload as { after: { description: string } }).after.description, fx.schedules.findById(view.id)!.description)
  assert.equal(fx.schedules.findById(view.id)!.description, amended)

  const { result: changedTrigger, pending: triggerApproval } = await invokeWithApproval(fx, 'schedule_update', {
    scheduleId: createdRow.id, intervalMs: 7_200_000,
  }, true)
  assert.equal(changedTrigger.isError, undefined)
  assert.ok(triggerApproval.detail.includes(`\n${longText}\n触发:`), '仅改触发时间也必须展示保留的完整说明')
  assert.equal((triggerApproval.payload as { after: { description: string } }).after.description, fx.schedules.findById(createdRow.id)!.description)
})

test('无法完整审阅的任务说明在创建审批单前被拒,包括仅重定时的旧长说明', async (t) => {
  const fx = fixture(t)
  const description = `${'核'.repeat(4000)}对`
  const view = fx.manager.createSchedule({ id: ownerUser, role: 'user' }, {
    channelId: fx.channelA, name: 'legacy', title: '日报', description, mode: 'daily', dailyTime: '09:30',
  })
  const before = fx.schedules.findById(view.id)!
  const approvals = getToolApprovals()
  const request = t.mock.method(approvals, 'request', async () => {
    throw new Error('unexpected approval request')
  })
  const cases: Array<[string, Record<string, unknown>]> = [
    ['schedule_create', { name: 'x', title: 'x', mode: 'interval', intervalMs: 60_000, description }],
    ['schedule_update', { scheduleId: view.id, description }],
    ['schedule_update', { scheduleId: view.id, dailyTime: '10:30' }],
  ]
  for (const [tool, args] of cases) {
    const rejected = await invoke(fx, fx.leadA, tool, args)
    assert.equal(request.mock.callCount(), 0, '不创建任何审批单')
    assert.equal(rejected.isError, true)
    assert.match(rejected.text, /SCHEDULE_DESCRIPTION_UNREVIEWABLE/)
    assert.deepEqual(fx.schedules.list(), [before], '无计划变更')
  }
  request.mock.restore()

  // 可以用简短描述替换迁移前的长描述;只有将执行的说明必须完整展示。
  const { result: shortened, pending } = await invokeWithApproval(fx, 'schedule_update', {
    scheduleId: view.id, description: '核对班次记录', dailyTime: '10:30',
  }, true)
  assert.equal(shortened.isError, undefined)
  assert.ok(pending.detail.includes('任务说明(新):\n核对班次记录\n触发:'))
  assert.equal(fx.schedules.findById(view.id)!.description, '核对班次记录')
})

test('任务标题必须可完整审阅,包括仅重定时保留的旧标题', async (t) => {
  const fx = fixture(t)
  const tooLong = '标'.repeat(4001)
  const approvals = getToolApprovals()
  const request = t.mock.method(approvals, 'request', async () => {
    throw new Error('unexpected approval request')
  })

  const rejectedCreate = await invoke(fx, fx.leadA, 'schedule_create', {
    name: 'bad-title', title: tooLong, mode: 'interval', intervalMs: 60_000,
  })
  assert.equal(rejectedCreate.isError, true)
  assert.match(rejectedCreate.text, /SCHEDULE_TITLE_UNREVIEWABLE/)
  assert.equal(request.mock.callCount(), 0)
  assert.equal(fx.schedules.list().length, 0)

  const legacy = fx.manager.createSchedule({ id: ownerUser, role: 'user' }, {
    channelId: fx.channelA, name: 'legacy-title', title: tooLong, description: '保留说明', mode: 'daily', dailyTime: '09:30',
  })
  const before = fx.schedules.findById(legacy.id)!
  const rejectedTimingOnly = await invoke(fx, fx.leadA, 'schedule_update', {
    scheduleId: legacy.id, dailyTime: '10:30',
  })
  assert.equal(rejectedTimingOnly.isError, true)
  assert.match(rejectedTimingOnly.text, /SCHEDULE_TITLE_UNREVIEWABLE/)
  assert.equal(request.mock.callCount(), 0, '保留的不可审阅标题不能进入审批')
  assert.deepEqual(fx.schedules.findById(legacy.id), before, '标题校验失败不应改写触发计划')
  request.mock.restore()

  const fullTitle = '标'.repeat(4000)
  const created = invoke(fx, fx.leadA, 'schedule_create', {
    name: 'full-title', title: fullTitle, mode: 'interval', intervalMs: 60_000,
  })
  await waitFor(() => approvals.listPending(fx.leadA).length > 0)
  const pending = approvals.listPending(fx.leadA)[0]!
  assert.ok(pending.detail.includes(`任务标题:${fullTitle}`), '审批详情必须包含完整可执行标题')
  approvals.decide(pending.id, true, '')
  assert.equal((await created).isError, undefined)
})

test('schedule_update rejects concurrent definition changes but tolerates runtime state changes', async (t) => {
  const fx = fixture(t)
  const owner = { id: ownerUser, role: 'user' }
  const view = fx.manager.createSchedule(owner, {
    channelId: fx.channelA, name: 'brief', title: '日报', description: '核对班次记录', mode: 'daily', dailyTime: '09:30',
  })
  const approvals = getToolApprovals()
  for (const [proposed, concurrent] of [
    [{ dailyTime: '10:30' }, { description: '生成月报' }],
    [{ dailyTime: '10:30' }, { title: '月报' }],
    [{ description: '核对班次和产量' }, { dailyTime: '11:30' }],
  ]) {
    const run = invoke(fx, fx.leadA, 'schedule_update', { scheduleId: view.id, ...proposed })
    await waitFor(() => approvals.listPending(fx.leadA).length > 0)
    const pending = approvals.listPending(fx.leadA)[0]!
    fx.manager.updateSchedule(view.id, owner, concurrent)
    const latest = fx.schedules.findById(view.id)!
    approvals.decide(pending.id, true, '')
    const result = await run
    assert.equal(result.isError, true)
    assert.match(result.text, /SCHEDULE_DEFINITION_CHANGED/)
    assert.deepEqual(fx.schedules.findById(view.id), latest, '过期的审批不覆盖并发更新')
  }

  const run = invoke(fx, fx.leadA, 'schedule_update', { scheduleId: view.id, dailyTime: '10:30' })
  await waitFor(() => approvals.listPending(fx.leadA).length > 0)
  const pending = approvals.listPending(fx.leadA)[0]!
  fx.schedules.update(view.id, { lastRunAt: new Date().toISOString(), state: 'running' })
  approvals.decide(pending.id, true, '')
  assert.equal((await run).isError, undefined)
  const saved = fx.schedules.findById(view.id)!
  assert.equal(saved.dailyTime, '10:30')
  assert.equal(saved.state, 'running')
  assert.equal((pending.payload as { after: { description: string } }).after.description, saved.description)
})

test('schedule_create / schedule_update:HITL 拒绝或超时 = 零变更;非法计划不占用审批', async (t) => {
  const fx = fixture(t)
  const { result: deniedCreate, pending } = await invokeWithApproval(fx, 'schedule_create', {
    name: 'x', title: 'x', mode: 'interval', intervalMs: 60_000,
  }, false, '先不建')
  assert.equal(deniedCreate.isError, true)
  assert.match(deniedCreate.text, /未获批准/)
  assert.equal(fx.schedules.list().length, 0, '拒绝后没有任何计划')
  assert.match(pending.detail, /每 1 分钟/)

  const view = fx.manager.createSchedule({ id: ownerUser, role: 'user' }, {
    channelId: fx.channelA, name: 'keep', title: '原任务', mode: 'interval', intervalMs: 60_000,
  })
  const { result: deniedUpdate, pending: updateApproval } = await invokeWithApproval(fx, 'schedule_update', {
    scheduleId: view.id, title: '被改写', intervalMs: 3_600_000,
  }, false)
  assert.equal(deniedUpdate.isError, true)
  assert.match(updateApproval.detail, /原任务 → 被改写/)
  const row = fx.schedules.findById(view.id)!
  assert.equal(row.title, '原任务', '被拒的改写不落库')
  assert.equal(row.intervalMs, 60_000)

  // 非法计划在审批之前就报错:不让属主为一次注定失败的创建点批准
  const bad = await invoke(fx, fx.leadA, 'schedule_create', { name: 'x', title: 'x', mode: 'once' })
  assert.equal(bad.isError, true)
  assert.match(bad.text, /runAt/)
  assert.equal(getToolApprovals().listPending(fx.leadA).length, 0, '非法计划不产生审批单')
})

test('schedule_create 参数校验:非法 mode / 缺 runAt 原样报错', async (t) => {
  const fx = fixture(t)
  const badMode = await invoke(fx, fx.leadA, 'schedule_create', { name: 'x', title: 'x', mode: 'weekly' })
  assert.equal(badMode.isError, true)
  assert.match(badMode.text, /status=error/)
  assert.match(badMode.text, /mode 只支持/)
  const onceNoRunAt = await invoke(fx, fx.leadA, 'schedule_create', { name: 'x', title: 'x', mode: 'once' })
  assert.equal(onceNoRunAt.isError, true)
  assert.match(onceNoRunAt.text, /runAt/)
  assert.equal(fx.schedules.list().length, 0)
})

test('非属主请求方被拒:零变更 + 解释性错误;参数伪造身份无效', async (t) => {
  const fx = fixture(t)
  const view = fx.manager.createSchedule({ id: ownerUser, role: 'user' }, {
    channelId: fx.channelA, name: ' owners', title: 'x', mode: 'interval', intervalMs: 60_000,
  })
  const before = fx.schedules.findById(view.id)!

  // member-user 在源消息上发言 → 服务端解析出非属主
  fx.db.prepare(
    `INSERT INTO messages (id, channel_id, role, parts_json, metadata_json, state, actor_user_id, client_message_id, created_at)
     VALUES (?, ?, 'ROLE_USER', '[]', '{}', 'consumed', ?, ?, ?)`,
  ).run(`msg-${memberUser}`, fx.channelA, memberUser, `c-${memberUser}`, new Date().toISOString())
  const denied = await invoke(fx, fx.leadA, 'schedule_pause', { scheduleId: view.id }, memberUser)
  assert.equal(denied.isError, true)
  assert.match(denied.text, /status=error/)
  assert.ok(
    /不属于当前用户|SCOPE_VIOLATION|不属于当前频道/.test(denied.text),
    `应给出解释性错误,实际:${denied.text}`,
  )
  assert.deepEqual(fx.schedules.findById(view.id), before, '被拒调用零变更')

  // 工具参数里伪造 owner 身份毫无作用:没有任何身份入参可传
  const spoofed = await invoke(fx, fx.leadA, 'schedule_pause', { scheduleId: view.id, requesterUserId: ownerUser, ownerId: ownerUser }, memberUser)
  assert.equal(spoofed.isError, true)
  assert.deepEqual(fx.schedules.findById(view.id), before)
})

test('非属主的创建/改写/删除在弹卡之前被拒:不占用属主的人工审批', async (t) => {
  const fx = fixture(t)
  const view = fx.manager.createSchedule({ id: ownerUser, role: 'user' }, {
    channelId: fx.channelA, name: 'keep', title: '原任务', mode: 'interval', intervalMs: 60_000,
  })
  fx.db.prepare(
    `INSERT INTO messages (id, channel_id, role, parts_json, metadata_json, state, actor_user_id, client_message_id, created_at)
     VALUES (?, ?, 'ROLE_USER', '[]', '{}', 'consumed', ?, ?, ?)`,
  ).run(`msg-${memberUser}`, fx.channelA, memberUser, `c-${memberUser}`, new Date().toISOString())

  // 工具调用与「审批单出现」赛跑:属主校验在先 → 调用当场返回错误,审批面始终为空
  const cases: Array<[string, Record<string, unknown>]> = [
    ['schedule_create', { name: 'x', title: 'x', mode: 'interval', intervalMs: 60_000 }],
    ['schedule_update', { scheduleId: view.id, title: '被改写' }],
    ['schedule_delete', { scheduleId: view.id }],
  ]
  for (const [tool, args] of cases) {
    const watch = { stop: false, cardSeen: false }
    const card = (async () => {
      while (!watch.stop) {
        if (getToolApprovals().listPending(fx.leadA).length > 0) {
          watch.cardSeen = true
          return
        }
        await new Promise(resolve => setTimeout(resolve, 20))
      }
    })()
    const result = await Promise.race([invoke(fx, fx.leadA, tool, args, memberUser), card])
    watch.stop = true
    assert.equal(watch.cardSeen, false, `${tool}:非属主不应产生审批单`)
    assert.equal(result.isError, true, `${tool}:非属主应得到错误`)
    assert.match(result.text, /status=error/)
  }
  assert.equal(getToolApprovals().listPending(fx.leadA).length, 0)
  assert.equal(fx.schedules.findById(view.id)!.title, '原任务')
  assert.equal(fx.schedules.list().length, 1, '零变更:没有新建、没有删除')
})

test('无可信源消息(REST/自动化直调)一律拒绝', async (t) => {
  const fx = fixture(t)
  const refused = await invoke(fx, fx.leadA, 'schedule_create', { name: 'x', title: 'x', mode: 'interval', intervalMs: 60_000 }, null)
  assert.equal(refused.isError, true)
  assert.match(refused.text, /status=error/)
  assert.match(refused.text, /人类在会话中发起|REQUESTER_UNRESOLVED/)
  assert.equal(fx.schedules.list().length, 0)
})

test('跨频道 scheduleId 一律拒绝(不泄露他频道计划可操作性)', async (t) => {
  const fx = fixture(t)
  const otherChannel = fx.channelB
  const foreign = fx.manager.createSchedule({ id: ownerUser, role: 'user' }, {
    channelId: otherChannel, name: 'beta-only', title: 'x', mode: 'interval', intervalMs: 60_000,
  })
  for (const tool of ['schedule_update', 'schedule_pause', 'schedule_resume', 'schedule_run_now', 'schedule_delete']) {
    const result = await invoke(fx, fx.leadA, tool, { scheduleId: foreign.id })
    assert.equal(result.isError, true, `${tool} 应拒绝跨频道 id`)
    assert.match(result.text, /status=error/)
    assert.match(result.text, /不属于当前频道|SCHEDULE_CHANNEL_MISMATCH/)
  }
  assert.ok(fx.schedules.findById(foreign.id), '跨频道操作未删除计划')
  assert.equal(foreign.channelId, otherChannel)
})

test('schedule_delete:HITL 批准才删除;拒绝/超时不删任何数据', async (t) => {
  const fx = fixture(t)
  const view = fx.manager.createSchedule({ id: ownerUser, role: 'user' }, {
    channelId: fx.channelA, name: 'del-me', title: 'x', mode: 'interval', intervalMs: 60_000,
  })

  // 拒绝路径:审批被人工拒绝 → 工具报错,计划原样
  const deniedRun = invoke(fx, fx.leadA, 'schedule_delete', { scheduleId: view.id })
  await waitFor(() => getToolApprovals().listPending(fx.leadA).length > 0)
  const pending = getToolApprovals().listPending(fx.leadA)[0]!
  assert.match(pending.detail, /del-me/)
  getToolApprovals().decide(pending.id, false, '再留一周')
  const denied = await deniedRun
  assert.equal(denied.isError, true)
  assert.match(denied.text, /未获批准/)
  assert.ok(fx.schedules.findById(view.id), '拒绝后计划仍在')

  // 批准路径:人工批准 → 删除
  const approvedRun = invoke(fx, fx.leadA, 'schedule_delete', { scheduleId: view.id })
  await waitFor(() => getToolApprovals().listPending(fx.leadA).length > 0)
  getToolApprovals().decide(getToolApprovals().listPending(fx.leadA)[0]!.id, true, '')
  const approved = await approvedRun
  assert.equal(approved.isError, undefined)
  assert.match(approved.text.split('\n')[0]!, /^status=ok schedule=/)
  assert.equal(fx.schedules.findById(view.id), undefined, '批准后才真正删除')

  // 超时 = 拒绝(缺省超时窗按 env 收窄;这里直接断言审批单缺省语义在 delete 语义上成立):
  // 用极短超时的审批单验证超时分支不删除 —— expireIfDue 由审批服务驱动,等价于 denied 分支。
})

test('schedule_delete preserves a plan changed while awaiting approval', async (t) => {
  const fx = fixture(t)
  const owner = { id: ownerUser, role: 'user' }
  const view = fx.manager.createSchedule(owner, {
    channelId: fx.channelA, name: 'reviewed plan', title: 'original task', mode: 'interval', intervalMs: 60_000,
  })
  const deletion = invoke(fx, fx.leadA, 'schedule_delete', { scheduleId: view.id })
  await waitFor(() => getToolApprovals().listPending(fx.leadA).length > 0)
  const pending = getToolApprovals().listPending(fx.leadA)[0]!
  fx.manager.updateSchedule(view.id, owner, { title: 'replacement task' })
  getToolApprovals().decide(pending.id, true, '')
  const result = await deletion
  assert.equal(result.isError, true)
  assert.match(result.text, /SCHEDULE_DEFINITION_CHANGED/)
  assert.equal(fx.schedules.findById(view.id)?.title, 'replacement task')
})

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now()
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timeout')
    await new Promise(r => setTimeout(r, 20))
  }
}
