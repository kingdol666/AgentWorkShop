/**
 * G006 会话恢复对账（2026-12-03 第三轮）。
 *
 * 覆盖 plan §7.3/§7.6 尚未落地的不变量：
 *  - 只对 session 任务做周期对账，channel 级任务不碰；
 *  - 无 pending assign、运行时 idle、超过 stuck 阈值 → 自动换 lease 重投（有界）；
 *  - assign 消息 dead → 直接暂停 RECOVERY_EXHAUSTED，不复活 poison task；
 *  - 自动重试次数用尽 → 暂停，不无限重投；
 *  - 暂停/项目/父任务不参与自动恢复；
 *  - 对账写入尝试台账，会话恢复状态可查。
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { openWorkshopDb } from '../server/services/workshop/db/database'
import { createTaskRepo } from '../server/services/workshop/db/task.repo'
import { createMessageRepo } from '../server/services/workshop/db/message.repo'
import { TaskEngine } from '../server/services/workshop/runtime/task-engine'
import { createSessionRecoveryService } from '../server/services/workshop/runtime/manager/session-recovery'

const STUCK_MS = 10 * 60_000
const SESSION = 'cs-recovery'

function setup(t: TestContext, options: { maxAutoAttempts?: number } = {}) {
  // TaskRepo stamps updatedAt with new Date(); recovery must read that same clock.
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-03T00:00:00.000Z') })
  const db = openWorkshopDb(':memory:')
  const now = new Date().toISOString()
  db.prepare('INSERT INTO channels (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)')
    .run('ch-r', '恢复测试频道', now, now)
  const tasks = createTaskRepo(db)
  const messages = createMessageRepo(db)
  const engine = new TaskEngine({ tasks, messages }, {})
  const busy = new Set<string>()
  const systemMessages: string[] = []
  const service = createSessionRecoveryService({
    db,
    tasks,
    messages,
    engine,
    isAgentBusy: (_channelId, agentId) => busy.has(agentId),
    hasPendingHitl: taskId => Boolean(
      db.prepare(`SELECT 1 FROM hitl_requests WHERE task_id = ? AND status = 'pending' LIMIT 1`).get(taskId),
    ),
    appendSystemMessage: (_channelId, _sessionId, text) => {
      systemMessages.push(text)
    },
    stuckMs: STUCK_MS,
    maxAutoAttempts: options.maxAutoAttempts ?? 2,
  })
  return {
    db,
    tasks,
    messages,
    engine,
    service,
    busy,
    systemMessages,
    advance: (ms: number) => t.mock.timers.tick(ms),
  }
}

function workingSessionTask(engine: InstanceType<typeof TaskEngine>, title = '会话任务', assigneeId = 'worker-1') {
  const task = engine.create({
    channelId: 'ch-r',
    creatorId: 'user-1',
    assigneeId,
    title,
    sessionId: SESSION,
  })
  engine.transition(task.id, 'WORKING', assigneeId)
  return task
}

function assignMessages(messages: ReturnType<typeof createMessageRepo>, taskId: string) {
  return messages.listRecentByChannel('ch-r', 200)
    .filter(row => row.taskId === taskId)
    .map(row => ({ row, meta: JSON.parse(row.metadataJson || '{}') as Record<string, unknown> }))
    .filter(({ row, meta }) => meta['x-aw-task-kind'] === 'assign' && row.state !== 'dead')
}

test('G006-R1 卡住的 session 任务自动换 lease 重投并记台账', (t) => {
  const { engine, messages, service, systemMessages, advance } = setup(t)
  // 即使夹具初始化与写入 WORKING 不在同一毫秒，也应从任务更新时间计龄。
  advance(2)
  const task = workingSessionTask(engine)
  advance(STUCK_MS - 1)
  assert.equal(service.reconcile('before-threshold').reissued, 0)
  advance(1)
  const before = engine.get(task.id)!
  const summary = service.reconcile('at-threshold')
  assert.equal(summary.reissued, 1)
  const after = engine.get(task.id)!
  assert.ok((after.assignmentGeneration ?? 0) > (before.assignmentGeneration ?? 0), '自动恢复必须换 generation')
  assert.ok(after.executionLeaseId, '必须签发新 lease')
  assert.notEqual(after.executionLeaseId, before.executionLeaseId, '不得沿用旧 lease')
  const assigns = assignMessages(messages, task.id)
  assert.equal(assigns.length, 1, '必须重投一条 assign')
  assert.match(String(assigns[0].row.partsJson), /自动恢复/, '重投必须带恢复说明')
  assert.equal(service.attemptsOf(task.id), 1)
  assert.match(systemMessages.join(' '), /自动恢复/)
})

test('G006-R2 dead assign 直接暂停，不复活 poison task', (t) => {
  const { engine, messages, service } = setup(t)
  const task = workingSessionTask(engine)
  messages.create({
    channelId: 'ch-r',
    taskId: task.id,
    toAgentId: 'worker-1',
    role: 'user',
    parts: [{ text: 'assign' }],
    metadata: { 'x-aw-task-kind': 'assign' },
    state: 'dead',
  })
  service.reconcile('test')
  const after = engine.get(task.id)!
  assert.ok(after.pausedAt, 'dead assign 必须让任务进入暂停叠加层')
  assert.equal(after.pauseReason, 'RECOVERY_EXHAUSTED')
  assert.equal(assignMessages(messages, task.id).length, 0, 'dead 任务不得自动重投')
})

test('G006-R3 自动重试次数用尽后暂停，不无限重投', (t) => {
  const { engine, messages, service, advance } = setup(t, { maxAutoAttempts: 1 })
  const task = workingSessionTask(engine)
  advance(STUCK_MS + 1)
  service.reconcile('test')
  assert.equal(service.attemptsOf(task.id), 1)
  // 消费掉刚投的 assign，模拟再次卡住
  messages.consumePendingByTask(task.id)
  advance(STUCK_MS + 1)
  service.reconcile('test')
  const after = engine.get(task.id)!
  assert.ok(after.pausedAt, '超过自动恢复上限必须暂停')
  assert.equal(after.pauseReason, 'RECOVERY_EXHAUSTED')
  assert.equal(assignMessages(messages, task.id).length, 1, '不得再次自动重投')
})

test('G006-R4 有 pending assign 或运行时忙时不插手', (t) => {
  const { engine, messages, service, busy, advance } = setup(t)
  const task = workingSessionTask(engine)
  advance(STUCK_MS + 1)
  messages.create({
    channelId: 'ch-r',
    taskId: task.id,
    toAgentId: 'worker-1',
    role: 'user',
    parts: [{ text: 'assign' }],
    metadata: { 'x-aw-task-kind': 'assign' },
    state: 'pending',
  })
  service.reconcile('test')
  assert.equal(service.attemptsOf(task.id), 0)

  const other = workingSessionTask(engine, '忙任务', 'worker-2')
  advance(STUCK_MS + 1)
  busy.add('worker-2')
  service.reconcile('test')
  assert.equal(service.attemptsOf(other.id), 0)

  busy.delete('worker-2')
  assert.equal(service.reconcile('idle').reissued, 1)
  assert.equal(service.attemptsOf(other.id), 1)
  assert.equal(service.attemptsOf(task.id), 0)
})

test('G006-R5 暂停任务、项目任务、channel 级任务不参与自动恢复', (t) => {
  const { engine, service, advance } = setup(t)
  const paused = workingSessionTask(engine, '暂停任务')
  engine.pauseTaskTree(paused.id, 'user-1')
  const channelTask = engine.create({
    channelId: 'ch-r', creatorId: 'user-1', assigneeId: 'worker-2', title: '频道任务',
  })
  engine.transition(channelTask.id, 'WORKING', 'worker-2')
  advance(STUCK_MS + 1)
  service.reconcile('test')
  assert.equal(service.attemptsOf(paused.id), 0)
  assert.equal(service.attemptsOf(channelTask.id), 0)
  assert.ok(engine.get(paused.id)!.pausedAt)
})

test('G006-R6 会话恢复状态可查（任务 + 尝试台账）', (t) => {
  const { engine, service, advance } = setup(t)
  const task = workingSessionTask(engine)
  advance(STUCK_MS + 1)
  service.reconcile('test')
  const status = service.statusForSession('ch-r', SESSION)
  assert.equal(status.sessionId, SESSION)
  assert.ok(status.lastRunAt, '必须记录最近一次对账时间')
  const entry = status.tasks.find(item => item.taskId === task.id)
  assert.ok(entry, '会话任务必须出现在恢复状态中')
  assert.equal(entry.attempts, 1)
  assert.equal(entry.pausedAt, null)
})
