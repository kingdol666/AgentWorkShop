import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test, type TestContext } from 'node:test'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'

const { openWorkshopDb } = await import('../server/services/workshop/db/database')
const { createChannelRepo } = await import('../server/services/workshop/db/channel.repo')
const { createScheduledTaskRepo } = await import('../server/services/workshop/db/scheduled-task.repo')
const { ManagerSchedules } = await import('../server/services/workshop/runtime/manager/schedules')
const { ScheduleRuntime } = await import('../server/services/workshop/runtime/schedule-runtime')

const owner = { id: 'schedule-owner', role: 'user' }
const otherAdmin = { id: 'not-the-owner', role: 'admin' }
const runningConflict = { status: 409, code: 'SCHEDULE_RUNNING' }
const scopeViolation = { status: 403, code: 'SCOPE_VIOLATION' }
const now = new Date('2026-12-12T10:00:00Z')

function fixture(t: TestContext) {
  const db = openWorkshopDb(':memory:')
  t.after(() => db.close())
  const channels = createChannelRepo(db)
  const repo = createScheduledTaskRepo(db)
  // Exercise the real management methods and auth guards without booting agent runtimes.
  const manager = Object.assign(Object.create(ManagerSchedules.prototype) as ManagerSchedules, {
    deps: { repos: { channels, schedules: repo } },
  })
  const create = (name: string) => manager.createSchedule(owner, {
    channelId: channels.create({ name, ownerUserId: owner.id }).id,
    name, title: name, mode: 'interval', intervalMs: 60_000,
  })
  return { manager, repo, create }
}

test('schedule edit locks the Channel selector without removing it from creation', () => {
  const page = readFileSync(new URL('../app/pages/workshop/schedules.vue', import.meta.url), 'utf8')
  const selector = page.match(/<a-select\b[^>]*v-model:value="form\.channelId"[^>]*>/)?.[0]
  assert.ok(selector)
  assert.match(selector, /:disabled="!!editingId"/)
  assert.match(page, /api\.createSchedule\(\{\s*channelId: form\.channelId,/)
  // 编辑只发送表单体:频道不在请求体里(类型层即不含 channelId,编辑时选择器只读)
  assert.match(page, /api\.updateSchedule\(editingId\.value, body\)/)
  const patch = page.match(/const body: Omit<ScheduleCreateBody, 'channelId'> = \{([^}]+)\}/)?.[1]
  assert.ok(patch)
  assert.doesNotMatch(patch, /channelId/)
})

test('schedule UI allows pausing an enabled running schedule and keeps the running badge while it drains', () => {
  const page = readFileSync(new URL('../app/pages/workshop/schedules.vue', import.meta.url), 'utf8')
  const toggle = page.match(/<a-switch\b[^>]*>/)?.[0]
  assert.ok(toggle)
  assert.match(toggle, /:disabled="\(record as ScheduleDto\)\.state === 'running' && \(record as ScheduleDto\)\.enabled !== 1"/)
  assert.match(page, /if \(s\.state === 'running'\)[\s\S]*?if \(s\.enabled !== 1\)/)
  assert.match(page, /<div\b[^>]*v-if="\(record as ScheduleDto\)\.enabled === 1"[^>]*>\s*\{\{ t\('sched\.nextRun'\) \}\}/)
})

for (const terminalState of ['COMPLETED', 'FAILED'] as const) {
  test(`pausing an in-flight schedule records its real ${terminalState} outcome and suppresses the overdue run`, async (t) => {
    const { manager, repo, create } = fixture(t)
    const schedule = create('Inspection')
    let taskState = 'WORKING'
    let submissions = 0
    const runtime = new ScheduleRuntime({
      repo,
      submitTask: async () => {
        submissions++
        return { id: 'inspection-task' }
      },
      channelHasActiveTasks: () => false,
      getTaskState: () => taskState,
    })
    const { runId } = await runtime.fire(repo.findById(schedule.id)!, 'manual', now)
    assert.ok(runId)

    assert.throws(() => manager.updateSchedule(schedule.id, otherAdmin, { enabled: 0 }), scopeViolation)
    const paused = manager.updateSchedule(schedule.id, owner, { enabled: 0, title: 'Next inspection', maxConsecutiveFailures: 1 })
    assert.equal(paused.enabled, 0)
    assert.equal(paused.state, 'running')
    assert.equal(paused.title, 'Next inspection')
    assert.equal(paused.channelId, schedule.channelId)
    assert.throws(() => manager.updateSchedule(schedule.id, owner, { enabled: 1 }), runningConflict)
    assert.throws(() => manager.removeSchedule(schedule.id, owner), runningConflict)
    assert.equal((await runtime.fire(repo.findById(schedule.id)!, 'manual', now)).reason, 'already_running')

    const overdue = new Date(now.getTime() + 120_000)
    await runtime.tick(overdue)
    const [activeRun] = repo.listRuns(schedule.id)
    assert.equal(activeRun?.id, runId)
    assert.equal(activeRun?.state, 'RUNNING')
    assert.equal(activeRun?.taskId, 'inspection-task')
    assert.equal(activeRun?.endedAt, null)
    assert.equal(repo.findById(schedule.id)?.failCount, 0)

    taskState = terminalState
    await runtime.tick(overdue)
    await runtime.tick(new Date(overdue.getTime() + 120_000))
    const [finishedRun] = repo.listRuns(schedule.id)
    assert.equal(finishedRun?.id, runId)
    assert.equal(finishedRun?.state, terminalState)
    assert.equal(finishedRun?.taskId, 'inspection-task')
    assert.ok(finishedRun?.endedAt)
    assert.equal(finishedRun?.error, terminalState === 'FAILED' ? 'channel 任务终态 FAILED' : '')
    const finished = repo.findById(schedule.id)!
    assert.equal(finished.state, 'disabled')
    assert.equal(finished.enabled, 0)
    assert.equal(finished.failCount, terminalState === 'FAILED' ? 1 : 0)
    assert.equal(finished.runCount, 1)
    assert.equal(submissions, 1)
    assert.equal((await runtime.fire(finished, 'manual', overdue)).reason, 'disabled')
    assert.equal(manager.updateSchedule(schedule.id, owner, { enabled: 1 }).state, 'idle')
  })
}

test('schedule deletion preserves the in-flight run even before a task ID is attached', async (t) => {
  const { manager, repo, create } = fixture(t)
  const schedule = create('Report')
  const submission = Promise.withResolvers<{ id: string }>()
  const runtime = new ScheduleRuntime({
    repo,
    submitTask: () => submission.promise,
    channelHasActiveTasks: () => false,
    getTaskState: () => 'COMPLETED',
  })
  const firing = runtime.fire(repo.findById(schedule.id)!, 'manual', now)
  try {
    const paused = manager.updateSchedule(schedule.id, owner, { enabled: 0 })
    assert.equal(paused.state, 'running')
    assert.equal(paused.enabled, 0)
    assert.equal(repo.listRuns(schedule.id)[0]?.taskId, null)
    assert.throws(() => manager.removeSchedule(schedule.id, otherAdmin), scopeViolation)
    assert.throws(() => manager.removeSchedule(schedule.id, owner), runningConflict)
    assert.equal(repo.listRuns(schedule.id)[0]?.state, 'RUNNING')
  }
  finally {
    submission.resolve({ id: 'report-task' })
    await firing
  }

  await runtime.tick(now)
  assert.equal(repo.listRuns(schedule.id)[0]?.state, 'COMPLETED')
  assert.equal(repo.listRuns(schedule.id)[0]?.taskId, 'report-task')
  manager.removeSchedule(schedule.id, owner)
  assert.equal(repo.findById(schedule.id), undefined)
  assert.deepEqual(repo.listRuns(schedule.id), [])
})

test('timer skips schedules paused, deleted, or manually started while another submission is pending', async (t) => {
  const { manager, repo, create } = fixture(t)
  let offset = 0
  const createDue = (name: string) => {
    const { id } = create(name)
    repo.update(id, { nextRunAt: new Date(now.getTime() - 5000 + offset++).toISOString() })
    return id
  }
  createDue('First')
  const pausedId = createDue('Paused')
  const manualId = createDue('Manual')
  const deletedId = createDue('Deleted')
  createDue('Still due')
  const firstStarted = Promise.withResolvers<undefined>()
  const firstSubmitted = Promise.withResolvers<{ id: string }>()
  const submitted: string[] = []
  const runtime = new ScheduleRuntime({
    repo,
    submitTask: async ({ title }) => {
      submitted.push(title)
      if (title !== 'First') return { id: `${title}-task` }
      firstStarted.resolve(undefined)
      return firstSubmitted.promise
    },
    channelHasActiveTasks: () => false,
    getTaskState: () => 'WORKING',
  })

  const tick = runtime.tick(now)
  await firstStarted.promise
  try {
    manager.updateSchedule(pausedId, owner, { enabled: 0 })
    manager.removeSchedule(deletedId, owner)
    assert.equal((await runtime.fire(repo.findById(manualId)!, 'manual', now)).ok, true)
  }
  finally {
    firstSubmitted.resolve({ id: 'first-task' })
    await tick
  }
  assert.deepEqual(submitted, ['First', 'Manual', 'Still due'])
  assert.equal(repo.findById(pausedId)?.state, 'disabled')
  assert.equal(repo.findById(deletedId), undefined)
  assert.deepEqual(repo.listRuns(manualId).map(run => run.triggerKind), ['manual'])
})
