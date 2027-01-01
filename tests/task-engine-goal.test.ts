/**
 * TaskEngine Goal 生命周期回归(整改计划阶段0/1 安全网,docs/plans 2026-10-30 v2):
 *   - Goal 无真实交付不得 COMPLETED(此前平台合成 goal-summary 自证过闸)
 *   - goal-summary(含平台合成)不作为唯一证据
 *   - completionPolicy=no-deliverable 显式声明时允许无交付收口
 *   - FAILED/CANCELED 子任务经 supersede(显式替代关系)后父 Goal 可收口
 *   - 无替代的失败/取消分支不可收口;superseded 关系落库可查
 * 直测 TaskEngineLifecycle(in-memory 库),覆盖 REST/MCP/Agent 工具/调度器五路完成汇合点。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { openWorkshopDb } from '../server/services/workshop/db/database'
import { createTaskRepo } from '../server/services/workshop/db/task.repo'
import { createMessageRepo } from '../server/services/workshop/db/message.repo'
import { TaskEngine } from '../server/services/workshop/runtime/task-engine'
import { encodeTaskMode, synthesizeGoalSummary } from '../server/services/workshop/runtime/execution-mode'
import type { A2AArtifact } from '../server/services/workshop/types/a2a'

function harness() {
  const db = openWorkshopDb(':memory:')
  const now = new Date().toISOString()
  db.prepare('INSERT INTO channels (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)')
    .run('ch-1', 'goal 生命周期测试频道', now, now)
  const repos = { tasks: createTaskRepo(db), messages: createMessageRepo(db) }
  const engine = new TaskEngine(repos, { onTaskChange: () => {} })
  return { engine, repos }
}

const evidence = (text: string): A2AArtifact[] => [{ artifactId: randomUUID(), name: 'report', parts: [{ text }] }]

test('基础负责人邮件在分页前隔离会话，保留较早的频道请求', () => {
  const { repos } = harness()
  const msg = { channelId: 'ch-1', fromAgentId: 'dev', toAgentId: 'lead', role: 'ROLE_USER' as const, parts: [{ text: '请验收' }] }
  const base = repos.messages.create(msg)
  repos.messages.create({ ...msg, sessionId: 's1' })
  repos.messages.create({ ...msg, sessionId: 's2' })
  assert.deepEqual(repos.messages.listRecentByChannel('ch-1', 1, true).map(m => m.id), [base.id])
  assert.equal(repos.messages.listRecentByChannel('ch-1', 5).length, 3)
})

test('指定阶段拒绝错人、错序和单份交付替代多阶段，同一人可承担两个阶段', () => {
  const { engine } = harness()
  const stages = [
    { name: '准备', description: '整理数据', assigneeId: 'dev' },
    { name: '验收', description: '验证数据', assigneeId: 'dev' },
  ]
  const root = engine.create({
    channelId: 'ch-1', sessionId: 's1', creatorId: 'user', assigneeId: 'lead',
    title: '流水线', description: encodeTaskMode('pipeline', { stages }, '执行'),
  })
  engine.transition(root.id, 'WORKING', 'user')
  const attempt = () => engine.complete(root.id, evidence('负责人验收'))
  const deliver = (assigneeId: string, title: string) => {
    const child = engine.dispatch(engine.get(root.id)!, { assigneeId, title })
    engine.transition(child.id, 'WORKING', 'system')
    engine.onChildCompleted(engine.complete(child.id, evidence('已核对并交付')))
  }
  assert.throws(attempt, { code: 'PIPELINE_STAGE_DELIVERY_MISSING' })
  assert.throws(() => deliver('qa', '准备'), { code: 'PIPELINE_STAGE_ORDER' })
  assert.throws(() => deliver('dev', '验收'), { code: 'PIPELINE_STAGE_ORDER' })
  assert.throws(attempt, /准备.*验收/)
  const first = engine.dispatch(root, { assigneeId: 'dev', title: '准备和验收（返工）' })
  assert.throws(() => deliver('dev', '验收'), { code: 'PIPELINE_STAGE_ACTIVE' })
  engine.transition(first.id, 'WORKING', 'system')
  engine.onChildCompleted(engine.complete(first.id, evidence('第一阶段已完成')))
  assert.throws(attempt, /验收 \(dev\)/)
  deliver('dev', '验收（第 2 轮）')
  assert.equal(attempt().state, 'COMPLETED')
})

test('指定会话成员交付并由负责人验收，最后一个并行成员交付时按原目标接续一次', () => {
  const { engine, repos } = harness()
  const root = engine.create({
    channelId: 'ch-1', sessionId: 's1', creatorId: 'user', assigneeId: 'lead',
    title: '订单核算', description: encodeTaskMode('goal', { requiredWorkerIds: ['qa', 'dev'] }, '原始需求'),
  })
  engine.transition(root.id, 'WORKING', 'user')
  const attempt = () => engine.complete(root.id, evidence('收到私信，准备结清'))
  assert.throws(attempt, { code: 'REQUIRED_WORKER_DELIVERY_MISSING' })
  const first = engine.dispatch(root, { assigneeId: 'dev', title: '开发' })
  const second = engine.dispatch(engine.get(root.id)!, { assigneeId: 'qa', title: '复核' })
  const deliver = (id: string, text: string) => {
    engine.transition(id, 'WORKING', 'system')
    engine.onChildCompleted(engine.complete(id, evidence(text)))
  }
  const notices = () => repos.messages.listPendingByChannelAgent('ch-1', 'lead')
    .filter(m => m.metadataJson?.includes('child-completed'))
  deliver(first.id, '开发证据')
  assert.equal(notices().length, 0)
  assert.throws(attempt, { code: 'REQUIRED_WORKER_DELIVERY_MISSING' })
  deliver(second.id, '复核证据')
  engine.onChildCompleted(engine.get(second.id)!)
  assert.equal(notices().length, 1)
  assert.match(notices()[0]!.partsJson, /原始需求[\s\S]*开发证据[\s\S]*复核证据/)
  assert.throws(() => engine.complete(root.id), { code: 'LEAD_ACCEPTANCE_REQUIRED' })
  repos.tasks.update(second.id, { closeReason: 'HUMAN_COMPLETE' })
  assert.throws(attempt, { code: 'REQUIRED_WORKER_DELIVERY_MISSING' })
  repos.tasks.update(second.id, { closeReason: null })
  assert.equal(engine.complete(root.id, evidence('已比对两个成员交付')).state, 'COMPLETED')
})

test('显式交接隔离代次、成员、会话、线程，不能凭消费状态、无关回复或失败消息验收', () => {
  const { engine, repos } = harness()
  const root = engine.create({
    channelId: 'ch-1', sessionId: 's1', creatorId: 'user', assigneeId: 'lead',
    title: '正式交接', description: encodeTaskMode('goal', { requiredWorkerIds: ['qa'], requireHandoffAck: true }, '核对'),
  })
  engine.transition(root.id, 'WORKING', 'user')
  // Lead 可自行增派未列入交接约束的协作者，不能让其替代 QA 或阻断根任务结案。
  const optional = engine.dispatch(root, { assigneeId: 'extra', title: '额外辅助' })
  const child = engine.dispatch(engine.get(root.id)!, { assigneeId: 'qa', title: '核对' })
  engine.transition(optional.id, 'WORKING', 'system')
  engine.onChildCompleted(engine.complete(optional.id, evidence('辅助成果，无单独交接')))
  assert.throws(() => engine.complete(root.id, evidence('仅有辅助成果')), { code: 'REQUIRED_WORKER_DELIVERY_MISSING' })
  engine.transition(child.id, 'WORKING', 'system')
  const deliver = () => engine.complete(child.id, evidence('核对交付'))
  const attempt = () => engine.complete(root.id, evidence('收齐结果'))
  const handoff = {
    channelId: 'ch-1', fromAgentId: 'qa', toAgentId: 'lead', role: 'ROLE_AGENT', sessionId: 's1',
    parts: [{ text: '已完成核对' }], metadata: { 'x-aw-handoff': child.id + '@0' },
  }
  repos.messages.create({ ...handoff, fromAgentId: 'dev' })
  repos.messages.create({ ...handoff, sessionId: 'other' })
  repos.messages.create({ ...handoff, metadata: { 'x-aw-handoff': child.id + '@1' } })
  repos.messages.create({ ...handoff, state: 'dead' })
  assert.throws(deliver, { code: 'WORKER_HANDOFF_MISSING' })
  const msg = repos.messages.create({ ...handoff, state: 'consumed' })
  engine.onChildCompleted(deliver())
  const ack = { ...handoff, toAgentId: 'qa', fromAgentId: 'lead', metadata: { 'x-aw-in-reply-to': msg.id } }
  repos.messages.create({ ...ack, fromAgentId: 'dev' })
  repos.messages.create({ ...ack, sessionId: 'other' })
  repos.messages.create({ ...ack, metadata: { 'x-aw-in-reply-to': randomUUID() } })
  repos.messages.create({ ...ack, state: 'dead' })
  repos.messages.create({ ...ack, parts: [{ text: ' ' }] })
  assert.throws(attempt, { code: 'HANDOFF_ACK_MISSING' })
  assert.throws(attempt, new RegExp(msg.id))
  repos.messages.create(ack)
  repos.messages.create({ ...handoff, state: 'dead' })
  assert.throws(attempt, { code: 'WORKER_HANDOFF_MISSING' })
  const last = repos.messages.create({ ...handoff, state: 'consumed' })
  repos.messages.create({ ...ack, metadata: { 'x-aw-in-reply-to': last.id } })
  assert.equal(attempt().state, 'COMPLETED')
  assert.equal(attempt().state, 'COMPLETED')
})

function makeGoal(engine: InstanceType<typeof TaskEngine>, opts: { policy?: string } = {}) {
  const policy = opts.policy ? ` [policy:${opts.policy}]` : ''
  return engine.create({
    channelId: 'ch-1',
    creatorId: 'user-1',
    assigneeId: 'lead-1',
    title: `目标 ${randomUUID().slice(0, 6)}`,
    description: `[mode:goal] 多步目标 [criteria:全部完成]${policy}`,
  })
}

function makeChild(engine: InstanceType<typeof TaskEngine>, parent: { id: string }, title: string) {
  engine.transition(parent.id, 'WORKING', 'user-1')
  return engine.create({
    channelId: 'ch-1',
    creatorId: 'lead-1',
    assigneeId: 'worker-1',
    parentId: parent.id,
    title,
  })
}

const childDone = (engine: InstanceType<typeof TaskEngine>, parent: { id: string }, title: string, text = '子任务交付:结论与数据') => {
  const c = makeChild(engine, parent, title)
  engine.complete(c.id, evidence(text))
  return c
}

test('T-1 重复派发/重复汇总：WORKING→WORKING 幂等 no-op，不抛 INVALID_TRANSITION', () => {
  const { engine } = harness()
  const task = engine.create({
    channelId: 'ch-1',
    creatorId: 'user-1',
    assigneeId: 'lead-1',
    title: '幂等迁移目标',
  })
  const first = engine.transition(task.id, 'WORKING', 'lead-1')
  assert.equal(first.state, 'WORKING')
  const second = engine.transition(task.id, 'WORKING', 'lead-1')
  assert.equal(second.state, 'WORKING', '重复 WORKING 请求是 no-op，不是非法迁移')
  // 收口不可重入：终态自迁移仍必须显式失败
  engine.complete(task.id, evidence('done'))
  assert.throws(
    () => engine.transition(task.id, 'COMPLETED', 'lead-1'),
    (err: unknown) => (err as { code?: string }).code === 'INVALID_TRANSITION',
    'COMPLETED→COMPLETED 仍拒绝',
  )
})

test('T-1b 完成时 history 为空 → 补一条 task-completed 审计条目', () => {
  const { engine } = harness()
  const task = engine.create({
    channelId: 'ch-1',
    creatorId: 'user-1',
    assigneeId: 'worker-1',
    title: '长回合直交任务',
    description: '直接 complete_task，无过程进度消息',
  })
  engine.transition(task.id, 'WORKING', 'user-1')
  const done = engine.complete(task.id, evidence('交付成果 A：温差 ±2℃'))
  assert.ok(done.history.length >= 1, '完成任务的 history 不得为空')
  const last = done.history.at(-1) as { parts?: Array<{ text?: string }>, metadata?: Record<string, unknown> }
  assert.equal(last.metadata?.['x-aw-system'], 'task-completed')
  assert.match(last.parts?.[0]?.text ?? '', /任务完成/)
})

const childFailed = (engine: InstanceType<typeof TaskEngine>, parent: { id: string }, title: string) => {
  const c = makeChild(engine, parent, title)
  engine.transition(c.id, 'WORKING', 'system')
  engine.transition(c.id, 'FAILED', 'system')
  return c
}

const childCanceled = (engine: InstanceType<typeof TaskEngine>, parent: { id: string }, title: string) => {
  const c = makeChild(engine, parent, title)
  engine.cancel(c.id, 'lead-1', 'LEAD_CANCEL')
  return c
}

test('goal 无任何交付不得完成(假完成回归闸)', () => {
  const { engine } = harness()
  const g = makeGoal(engine)
  assert.throws(() => engine.complete(g.id), (err: { code?: string, message?: string }) =>
    err?.code === 'TASK_DELIVERABLE_REQUIRED' || /证据|deliverable/i.test(err?.message ?? ''))
})

test('平台合成的 goal-summary 不能作为唯一交付过闸(自证防堵)', () => {
  const { engine } = harness()
  const g = makeGoal(engine)
  const synthetic = synthesizeGoalSummary(g, [], '全部完成')
  assert.throws(() => engine.complete(g.id, [synthetic]), (err: { code?: string, message?: string }) =>
    err?.code === 'TASK_DELIVERABLE_REQUIRED' || /证据|deliverable/i.test(err?.message ?? ''))
})

test('goal 显式声明 no-deliverable 策略时可无交付收口', () => {
  const { engine } = harness()
  const g = makeGoal(engine, { policy: 'no-deliverable' })
  const done = engine.complete(g.id)
  assert.equal(done.state, 'COMPLETED')
})

test('有真实交付的 goal 正常完成(防过度收紧)', () => {
  const { engine } = harness()
  const g = makeGoal(engine)
  const done = engine.complete(g.id, evidence('真实成果:目标达成,附数据'))
  assert.equal(done.state, 'COMPLETED')
})

test('FAILED 子任务被 supersede 后父 Goal 可收口', () => {
  const { engine } = harness()
  const g = makeGoal(engine)
  childDone(engine, g, '成功子任务 A')
  const bad = childFailed(engine, g, '失败子任务 B')
  const replacement = childDone(engine, g, '替代子任务 B2')
  engine.supersede(bad.id, replacement.id, 'lead-1', 'B 失败,B2 已重新完成同一工作')
  const done = engine.complete(g.id, evidence('Lead 验收:A 与 B2 交付满足判定标准'))
  assert.equal(done.state, 'COMPLETED')
})

test('FAILED 子任务无替代时父 Goal 不可收口', () => {
  const { engine } = harness()
  const g = makeGoal(engine)
  const bad = childFailed(engine, g, '失败子任务')
  assert.throws(() => engine.complete(g.id, evidence('试图收口')), (err: { code?: string, message?: string }) =>
    err?.code === 'INVALID_STATE' || /未.*处置|替代|失败/.test(err?.message ?? ''))
  // 补上替代后同一父任务可收口(错误可恢复,不是死局)
  const replacement = childDone(engine, g, '替代子任务')
  engine.supersede(bad.id, replacement.id, 'lead-1')
  const done = engine.complete(g.id, evidence('验收通过'))
  assert.equal(done.state, 'COMPLETED')
})

test('CANCELED 子任务经 supersede 后父 Goal 可收口(取消分支出口)', () => {
  const { engine } = harness()
  const g = makeGoal(engine)
  childDone(engine, g, '成功子任务')
  const canceled = childCanceled(engine, g, '取消子任务')
  const replacement = childDone(engine, g, '替代子任务')
  engine.supersede(canceled.id, replacement.id, 'lead-1')
  const done = engine.complete(g.id, evidence('验收通过'))
  assert.equal(done.state, 'COMPLETED')
})

test('superseded 关系落库可查且指向替代任务', () => {
  const { engine, repos } = harness()
  const g = makeGoal(engine)
  const bad = childFailed(engine, g, '失败子任务')
  const replacement = childDone(engine, g, '替代子任务')
  engine.supersede(bad.id, replacement.id, 'lead-1')
  const row = repos.tasks.findById(bad.id)
  assert.equal(row?.supersededByTaskId, replacement.id)
})

test('supersede 校验:替代任务必须存在且同属一个父任务', () => {
  const { engine } = harness()
  const g1 = makeGoal(engine)
  const g2 = makeGoal(engine)
  const bad = childFailed(engine, g1, '失败子任务')
  const other = childDone(engine, g2, '别的父任务的子任务')
  assert.throws(() => engine.supersede(bad.id, randomUUID(), 'lead-1'))
  assert.throws(() => engine.supersede(bad.id, other.id, 'lead-1'))
})
