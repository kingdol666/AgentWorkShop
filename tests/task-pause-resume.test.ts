/**
 * 2026-12-03 G006：任务可恢复暂停 / 恢复 / 硬上限（paused_at 叠加层）回归。
 *
 * 覆盖 plan §7.2 的关键不变量：
 *  - 暂停不改变 TaskState，但换 lease + 作废残留 assign；
 *  - 暂停期间所有开工/写入路径拒绝（transition/applyEvent/complete/redeliver/dispatch）；
 *  - 恢复清 paused + generation+1 + resume_count+1 + 叶子重投 assign（带 resume brief）；
 *  - 恢复次数上限与硬上限 fail-closed；
 *  - 无锁迁移幂等（task recovery 列只加一次，重复 init 不报错）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { openWorkshopDb, initWorkshopDb } from '../server/services/workshop/db/database'
import { createTaskRepo } from '../server/services/workshop/db/task.repo'
import { createMessageRepo } from '../server/services/workshop/db/message.repo'
import type { TaskEngine as TaskEngineContract } from '../server/services/workshop/runtime/agent-runtime/types'
import { TaskEngine } from '../server/services/workshop/runtime/task-engine'
import { MAX_TASK_RESUME } from '../server/services/workshop/runtime/task-engine/helpers'

function harness() {
  const db = openWorkshopDb(':memory:')
  const now = new Date().toISOString()
  db.prepare('INSERT INTO channels (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)')
    .run('ch-p', 'pause 测试频道', now, now)
  const changes: Array<{ taskId: string, reason?: string }> = []
  const repos = { tasks: createTaskRepo(db), messages: createMessageRepo(db) }
  const engine = new TaskEngine(repos, { onTaskChange: e => changes.push({ taskId: e.taskId, reason: e.reason }) })
  return { db, engine, repos, changes }
}

function makeRoot(engine: InstanceType<typeof TaskEngine>, title = '根任务') {
  return engine.create({ channelId: 'ch-p', creatorId: 'user-1', assigneeId: 'lead-1', title })
}

test('G006-1 pauseTaskTree：置 paused_at 且不改变 state，换 lease，作废残留 assign', () => {
  const { engine, repos, changes } = harness()
  const root = makeRoot(engine)
  engine.transition(root.id, 'WORKING', 'user-1')

  const paused = engine.pauseTaskTree(root.id, 'user-1', 'USER_PAUSE')
  assert.equal(paused.length, 1)
  const row = repos.tasks.findById(root.id)!
  assert.ok(row.pausedAt, 'paused_at 必须落库')
  assert.equal(row.pauseReason, 'USER_PAUSE')
  assert.equal(row.state, 'WORKING', '暂停不改变 TaskState')
  assert.ok(row.executionLeaseId, '暂停保留新 lease（旧 lease 已作废）')
  assert.ok((row.assignmentGeneration ?? 0) >= 1, '暂停必须换 generation')
  assert.ok(changes.some(c => c.taskId === root.id && c.reason === 'TASK_PAUSED'), '必须广播 TASK_PAUSED')

  // 幂等
  const again = engine.pauseTaskTree(root.id, 'user-1', 'USER_PAUSE')
  assert.equal(again.length, 1)
})

test('G006-2 暂停期间开工/写入全拒绝（transition/applyEvent/complete/redeliver/dispatch）', () => {
  const { engine } = harness()
  const root = makeRoot(engine)
  engine.pauseTaskTree(root.id, 'user-1')

  assert.throws(() => engine.transition(root.id, 'WORKING', 'lead-1'), /TASK_PAUSED|已暂停/)
  assert.throws(() => engine.complete(root.id, [{ artifactId: randomUUID(), name: 'r', parts: [{ text: 'x' }] }]), /TASK_PAUSED|已暂停/)
  assert.throws(() => engine.redeliverAssign(root.id), /TASK_PAUSED|已暂停/)
  assert.throws(
    () => engine.dispatch(root, { assigneeId: 'worker-1', title: '子任务' }),
    /TASK_PAUSED|已暂停/,
  )
  // applyEvent 静默丢弃（不抛错、不写进度）
  const before = engine.get(root.id)!
  engine.applyEvent(root.id, { kind: 'artifact', artifact: { artifactId: randomUUID(), name: 'late', parts: [{ text: 'late' }] } })
  assert.equal(engine.get(root.id)!.artifacts.length, before.artifacts.length, '暂停期间的迟到 artifact 必须丢弃')
})

test('G006-3 resumeTask：清 paused + generation+1 + resume_count+1 + 重投 assign（带 resume brief）', () => {
  const { engine: concreteEngine, repos, changes } = harness()
  const root = makeRoot(concreteEngine)
  const engine: TaskEngineContract = concreteEngine
  engine.transition(root.id, 'WORKING', 'lead-1')
  const paused = engine.pauseTaskTree(root.id, 'user-1')
  const genAfterPause = engine.get(root.id)!.assignmentGeneration ?? 0

  const resumed = engine.resumeTask(root.id, 'user-1')
  assert.equal(resumed.pausedAt, undefined)
  assert.equal(resumed.resumeCount, 1)
  assert.ok((resumed.assignmentGeneration ?? 0) > genAfterPause, '恢复必须再换 generation')
  assert.ok(changes.some(c => c.taskId === root.id && c.reason === 'TASK_RESUMED'))

  // 新 assign 必须携带 resume brief 与新 lease
  const messages = repos.messages.listRecentByChannel('ch-p', 100)
  const assign = messages
    .map(m => ({ row: m, meta: JSON.parse(m.metadataJson || '{}') as Record<string, unknown> }))
    .filter(m => m.meta['x-aw-task-kind'] === 'assign')
    .at(-1)
  assert.ok(assign, '恢复后必须有 assign 投递')
  const text = (JSON.parse(assign.row.partsJson || '[]') as Array<{ text?: string }>).map(p => p.text ?? '').join(' ')
  assert.match(text, /恢复执行/)
  const meta = assign.meta
  assert.equal(meta['x-aw-assignment-generation'], resumed.assignmentGeneration)
  assert.equal(meta['x-aw-execution-lease-id'], resumed.executionLeaseId)
  assert.equal(paused.length, 1)
})

test('G006-4 恢复上限与硬上限 fail-closed', () => {
  const { engine, repos } = harness()
  const root = makeRoot(engine)
  engine.transition(root.id, 'WORKING', 'lead-1')
  // 直接写满 resume_count，模拟历史恢复过多
  repos.tasks.update(root.id, { resumeCount: MAX_TASK_RESUME })
  engine.pauseTaskTree(root.id, 'user-1')
  assert.throws(() => engine.resumeTask(root.id, 'user-1'), /TASK_RESUME_EXHAUSTED|超过上限/)

  const root2 = makeRoot(engine, '根任务2')
  engine.transition(root2.id, 'WORKING', 'lead-1')
  engine.pauseTaskTree(root2.id, 'user-1')
  repos.tasks.update(root2.id, { hardDeadlineAt: new Date(Date.now() - 60_000).toISOString() })
  assert.throws(() => engine.resumeTask(root2.id, 'user-1'), /TASK_HARD_DEADLINE|硬上限/)
})

test('G006-5 clearPause 允许人工收口且不重投', () => {
  const { engine, repos } = harness()
  const root = makeRoot(engine)
  engine.transition(root.id, 'WORKING', 'lead-1')
  engine.pauseTaskTree(root.id, 'user-1')
  const beforeMsgs = repos.messages.listRecentByChannel('ch-p', 200).length
  engine.clearPause(root.id)
  const row = repos.tasks.findById(root.id)!
  assert.equal(row.pausedAt ?? null, null)
  assert.equal(repos.messages.listRecentByChannel('ch-p', 200).length, beforeMsgs, 'clearPause 不得重投 assign')
  const done = engine.complete(root.id, [{ artifactId: randomUUID(), name: 'human-completion', parts: [{ text: '人工完成' }] }])
  assert.equal(done.state, 'COMPLETED')
})

test('G006-6 task recovery 迁移幂等（重复 init 不报错且列存在）', () => {
  const db = openWorkshopDb(':memory:')
  initWorkshopDb(db)
  initWorkshopDb(db)
  const cols = (db.prepare('PRAGMA table_info(tasks)').all() as Array<{ name: string }>).map(c => c.name)
  for (const expected of ['paused_at', 'pause_reason', 'resume_count', 'hard_deadline_at', 'client_task_id']) {
    assert.ok(cols.includes(expected), `tasks 缺列 ${expected}`)
  }
  const hitlCols = (db.prepare('PRAGMA table_info(hitl_requests)').all() as Array<{ name: string }>).map(c => c.name)
  assert.ok(hitlCols.includes('platform_session_id'), 'hitl_requests 缺 platform_session_id')
  const recoveryTable = db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name='task_recovery_attempts'`).get()
  assert.ok(recoveryTable, '缺少自动恢复尝试台账表')
})

test('G006-7 暂停 root 不占 active root：后续 root 可以继续执行', () => {
  const { engine } = harness()
  const first = makeRoot(engine, '先到根')
  engine.transition(first.id, 'WORKING', 'lead-1')
  const second = makeRoot(engine, '后到根')
  engine.transition(second.id, 'WORKING', 'lead-1')
  engine.pauseTaskTree(first.id, 'user-1')

  const queue = engine.rootQueue('ch-p')
  assert.equal(queue.activeRoot?.id, second.id, '暂停 root 不得继续占据 active root（避免饿死其他 session）')
  assert.ok(queue.queuedRoots.some(t => t.id === first.id), '暂停 root 仍应出现在队列投影里')
})

test('G006-8 恢复 root 重新排到队尾，不抢回正在执行的 root', () => {
  const { engine, repos } = harness()
  const first = makeRoot(engine, '先到根')
  engine.transition(first.id, 'WORKING', 'lead-1')
  const second = makeRoot(engine, '后到根')
  engine.transition(second.id, 'WORKING', 'lead-1')
  engine.pauseTaskTree(first.id, 'user-1')
  const secondSeq = repos.tasks.findById(second.id)!.rootQueueSeq ?? 0

  const resumed = engine.resumeTask(first.id, 'user-1')
  assert.equal(resumed.pausedAt, undefined)
  assert.ok((repos.tasks.findById(first.id)!.rootQueueSeq ?? 0) > secondSeq, '恢复必须重新排队到队尾')
  assert.equal(engine.rootQueue('ch-p').activeRoot?.id, second.id, '恢复不得打断当前 active root')
})
