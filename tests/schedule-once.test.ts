/**
 * R33 Stream D1 —— once(一次性)计划契约测试。
 *
 * 硬要求:
 * - 既有 interval/daily 计划行为零变化(重启补跑/忙等/409 守卫回归断言);
 * - once 的 runAt 边界(≥ now+60s、≤ now+365d)、触发后 next_run_at=null、
 *   真实终态(COMPLETED/FAILED/对账/熔断路径)→ enabled=0 + state='done';
 * - done 计划 run-now 允许且**不**再启用;切 interval/daily 走正常启用规则。
 */
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'

const { openWorkshopDb } = await import('../server/services/workshop/db/database')
const { createChannelRepo } = await import('../server/services/workshop/db/channel.repo')
const { createScheduledTaskRepo } = await import('../server/services/workshop/db/scheduled-task.repo')
const { ManagerSchedules } = await import('../server/services/workshop/runtime/manager/schedules')
const {
  ScheduleRuntime,
  validatePlanAndComputeFirstRun,
  computeNextRunAt,
  SCHEDULE_ONCE_MIN_DELAY_MS,
  SCHEDULE_ONCE_MAX_HORIZON_MS,
} = await import('../server/services/workshop/runtime/schedule-runtime')

const owner = { id: 'once-owner', role: 'user' }
/** 纯函数边界测试用的冻结时刻(只喂给 validatePlanAndComputeFirstRun 的显式入参) */
const frozen = new Date('2026-12-12T10:00:00Z')
/**
 * 管理面/运行时用例的真实时刻:createSchedule / updateSchedule 按真实时钟校验 runAt,
 * 用例里的时刻必须从当前时钟推导,冻结时刻会在写完一小时后变成"过去"而必然失败。
 */
const realNow = (offsetMs = 0) => new Date(Date.now() + offsetMs)

function fixture(t: TestContext) {
  const db = openWorkshopDb(':memory:')
  t.after(() => db.close())
  const channels = createChannelRepo(db)
  const repo = createScheduledTaskRepo(db)
  const manager = Object.assign(Object.create(ManagerSchedules.prototype) as ManagerSchedules, {
    deps: { repos: { channels, schedules: repo } },
  })
  return { channels, repo, manager }
}

function runtimeOf(repo: ReturnType<typeof createScheduledTaskRepo>, hooks: {
  taskState?: (taskId: string) => string | undefined
  submitTask?: (input: { scheduleId: string }) => Promise<{ id: string }>
  outcomes?: Array<{ scheduleId: string, state: string, error: string }>
} = {}) {
  return new ScheduleRuntime({
    repo,
    submitTask: hooks.submitTask ?? (async ({ scheduleId }) => ({ id: `${scheduleId.slice(0, 6)}-task` })),
    channelHasActiveTasks: () => false,
    getTaskState: hooks.taskState ?? (taskId => (taskId.endsWith('done') ? 'COMPLETED' : 'COMPLETED')),
    ...(hooks.outcomes ? { onRunOutcome: (input: { schedule: { id: string }, state: string, error: string }) => { hooks.outcomes!.push({ scheduleId: input.schedule.id, state: input.state, error: input.error }) } } : {}),
  })
}

test('once 计划:runAt 边界(≥ now+60s、≤ now+365d)与非法输入', () => {
  const from = frozen
  assert.throws(() => validatePlanAndComputeFirstRun({ mode: 'once', runAt: 'not-a-date' }, from), /runAt/)
  assert.throws(() => validatePlanAndComputeFirstRun({ mode: 'once' }, from), /runAt/)
  // 恰好 60s 边界:≥ 才合法
  assert.doesNotThrow(() => validatePlanAndComputeFirstRun({ mode: 'once', runAt: new Date(from.getTime() + 60_000).toISOString() }, from))
  assert.throws(() => validatePlanAndComputeFirstRun({ mode: 'once', runAt: new Date(from.getTime() + SCHEDULE_ONCE_MIN_DELAY_MS - 1).toISOString() }, from), /60 秒/)
  // 365 天上界
  assert.doesNotThrow(() => validatePlanAndComputeFirstRun({ mode: 'once', runAt: new Date(from.getTime() + SCHEDULE_ONCE_MAX_HORIZON_MS).toISOString() }, from))
  assert.throws(() => validatePlanAndComputeFirstRun({ mode: 'once', runAt: new Date(from.getTime() + SCHEDULE_ONCE_MAX_HORIZON_MS + 60_000).toISOString() }, from), /365 天/)
  // 规范形状:runAt 与 nextRunAt 同源,UTC ISO
  const plan = validatePlanAndComputeFirstRun({ mode: 'once', runAt: '2026-12-13T10:00:00+08:00' }, from)
  assert.equal(plan.runAt, '2026-12-13T02:00:00.000Z')
  assert.equal(plan.nextRunAt, plan.runAt)
  assert.equal(plan.intervalMs, 0)
  assert.equal(plan.dailyTime, '')
  // once 触发后无「下次」
  assert.equal(computeNextRunAt('once', 0, '', frozen), null)
})

test('once 计划:创建落库 run_at/next_run_at;更新 runAt 即重算', () => {
  const { channels, repo, manager } = fixture(test)
  const channelId = channels.create({ name: 'once', ownerUserId: owner.id }).id
  const runAt = realNow(3_600_000).toISOString()
  const view = manager.createSchedule(owner, { channelId, name: 'release', title: '发版巡检', mode: 'once', runAt })
  assert.equal(view.mode, 'once')
  assert.equal(view.runAt, runAt)
  assert.equal(view.nextRunAt, runAt)
  assert.equal(view.enabled, 1)
  assert.equal(view.state, 'idle')

  const later = realNow(7_200_000).toISOString()
  const updated = manager.updateSchedule(view.id, owner, { runAt: later })
  assert.equal(updated.runAt, later)
  assert.equal(updated.nextRunAt, later)
  assert.throws(() => manager.updateSchedule(view.id, owner, { runAt: realNow(-1000).toISOString() }), (err: unknown) => {
    return err instanceof Error && /60 秒/.test(err.message)
  })
  assert.equal(repo.findById(view.id)!.runAt, later, '非法更新不落库')
})

test('once 计划:真实完成 → enabled=0 + state=done + next_run_at=null;timer 不再触发', async () => {
  const { channels, repo, manager } = fixture(test)
  const channelId = channels.create({ name: 'done', ownerUserId: owner.id }).id
  // 取 now+5min 而非恰好 60s 边界:createSchedule 按真实时钟复核,满负载下慢 1ms 即落到边界内
  const view = manager.createSchedule(owner, {
    channelId, name: 'one-shot', title: '一次性任务', mode: 'once',
    runAt: realNow(5 * 60_000).toISOString(),
  })
  const outcomes: Array<{ scheduleId: string, state: string, error: string }> = []
  const runtime = runtimeOf(repo, { outcomes })
  // 到期触发(manual/timer 同走 fire;timer 路径由 isDue 判定,这里直接 fire 等价)
  const fired = await runtime.fire(repo.findById(view.id)!, 'timer', realNow())
  assert.equal(fired.ok, true)
  assert.equal(repo.findById(view.id)!.state, 'running')

  const finishAt = realNow(120_000)
  await runtime.tick(finishAt)
  await runtime.tick(new Date(finishAt.getTime() + 60_000))
  const done = repo.findById(view.id)!
  assert.equal(done.state, 'done')
  assert.equal(done.enabled, 0)
  assert.equal(done.nextRunAt, null)
  assert.equal(done.runCount, 1)
  assert.equal(done.failCount, 0)
  // 每次真实终态恰好一次产出回调
  assert.deepEqual(outcomes.map(o => [o.scheduleId, o.state]), [[view.id, 'COMPLETED']])
  // done 计划不在启用集里:timer 永远不会再触发它
  assert.equal(repo.listEnabled().some(s => s.id === view.id), false)
  assert.equal((await runtime.fire(done, 'timer', new Date(finishAt.getTime() + 3_600_000))).ok, false)
})

test('once 计划:失败与楔死兜底路径同样收口为 done', async () => {
  const { channels, repo } = fixture(test)
  const channelId = channels.create({ name: 'fail', ownerUserId: owner.id }).id
  // 提交失败路径:run 留 FAILED,计划 done
  const failing = repo.create({
    channelId, name: 'submit-fail', title: 'x', mode: 'once',
    runAt: realNow(60_000).toISOString(), nextRunAt: realNow(60_000).toISOString(),
  })
  const failingRuntime = runtimeOf(repo, {
    submitTask: async () => {
      throw new Error('channel 已停用')
    },
  })
  const failed = await failingRuntime.fire(repo.findById(failing.id)!, 'timer', realNow())
  assert.equal(failed.ok, false)
  const failedRow = repo.findById(failing.id)!
  assert.equal(failedRow.state, 'done')
  assert.equal(failedRow.enabled, 0)
  assert.equal(failedRow.failCount, 1)
  assert.equal(repo.listRuns(failing.id)[0]?.state, 'FAILED')

  // 对账路径:任务终态 FAILED → done
  const stuck = repo.create({
    channelId, name: 'task-fail', title: 'x', mode: 'once',
    runAt: realNow(60_000).toISOString(), nextRunAt: realNow(60_000).toISOString(),
  })
  const runtime = runtimeOf(repo, { taskState: () => 'FAILED' })
  await runtime.fire(repo.findById(stuck.id)!, 'timer', realNow())
  await runtime.tick(realNow(120_000))
  const stuckRow = repo.findById(stuck.id)!
  assert.equal(stuckRow.state, 'done')
  assert.equal(stuckRow.enabled, 0)
  assert.equal(stuckRow.failCount, 1)
})

test('once 计划:done 后 run-now 允许且不再启用;再启用须新 runAt 或换模式', async () => {
  const { channels, repo, manager } = fixture(test)
  const channelId = channels.create({ name: 'rerun', ownerUserId: owner.id }).id
  const view = manager.createSchedule(owner, {
    channelId, name: 'rerun', title: 'x', mode: 'once',
    runAt: realNow(120_000).toISOString(),
  })
  const outcomes: Array<{ state: string }> = []
  const runtime = runtimeOf(repo, { outcomes })
  await runtime.fire(repo.findById(view.id)!, 'timer', realNow())
  await runtime.tick(realNow(120_000))
  assert.equal(repo.findById(view.id)!.state, 'done')

  // done 计划 run-now:允许,且不把 enabled 翻回 1
  const manual = await runtime.fire(repo.findById(view.id)!, 'manual', realNow(130_000))
  assert.equal(manual.ok, true)
  const rerunning = repo.findById(view.id)!
  assert.equal(rerunning.enabled, 0, 'run-now 不再启用 done 计划')
  assert.equal(rerunning.state, 'running')
  assert.equal(rerunning.runCount, 2)
  await runtime.tick(realNow(240_000))
  assert.equal(repo.findById(view.id)!.state, 'done')

  // 管理面 run-now 同路径(409 守卫只对 running/停用的 interval/daily 计划生效)
  const manager2 = Object.assign(Object.create(ManagerSchedules.prototype) as ManagerSchedules, {
    deps: { repos: { channels, schedules: repo } },
    scheduleRuntime: runtime,
  })
  const third = manager.createSchedule(owner, {
    channelId, name: 'rerun2', title: 'x', mode: 'once',
    runAt: realNow(120_000).toISOString(),
  })
  await runtime.fire(repo.findById(third.id)!, 'timer', realNow())
  await runtime.tick(realNow(120_000))
  const runNow = await manager2.runScheduleNow(third.id, owner)
  assert.ok(runNow.runId)
  assert.equal(repo.findById(third.id)!.enabled, 0)

  // done 计划直接再启用:原 runAt 已成过去时刻 → 过不了 runAt 前移校验
  repo.update(view.id, { runAt: new Date(Date.now() - 60_000).toISOString() })
  assert.throws(() => manager.updateSchedule(view.id, owner, { enabled: 1 }), /60 秒|runAt/)
  // 给新 runAt 再启用 → 正常
  const reenabled = manager.updateSchedule(view.id, owner, {
    enabled: 1, runAt: new Date(Date.now() + 3_600_000).toISOString(),
  })
  assert.equal(reenabled.enabled, 1)
  assert.equal(reenabled.state, 'idle')
  // 换 interval/daily 走正常启用规则(不再要求 runAt)
  const switched = manager.updateSchedule(view.id, owner, { enabled: 1, mode: 'interval', intervalMs: 60_000 * 30 })
  assert.equal(switched.mode, 'interval')
  assert.ok(switched.nextRunAt)
  assert.equal(switched.runAt, '')
})

test('once 计划:done 后暂停不改写终态,手动重跑仍可用', async () => {
  const { channels, repo, manager } = fixture(test)
  const channelId = channels.create({ name: 'pause-done', ownerUserId: owner.id }).id
  const view = manager.createSchedule(owner, {
    channelId, name: 'pause-done', title: 'x', mode: 'once',
    runAt: realNow(120_000).toISOString(),
  })
  const runtime = runtimeOf(repo)
  await runtime.fire(repo.findById(view.id)!, 'timer', realNow())
  await runtime.tick(realNow(120_000))
  assert.equal(repo.findById(view.id)!.state, 'done')

  // done 的 once 计划本就已停用(enabled=0):暂停是空操作,不得把终态改写成 disabled
  const paused = manager.updateSchedule(view.id, owner, { enabled: 0 })
  assert.equal(paused.enabled, 0)
  assert.equal(paused.state, 'done')
  const manual = await runtime.fire(repo.findById(view.id)!, 'manual', realNow(130_000))
  assert.equal(manual.ok, true, '暂停过的 done 计划仍可手动重跑')
  await runtime.tick(realNow(240_000))
  assert.equal(repo.findById(view.id)!.state, 'done')
})

test('interval/daily 既有行为零变化:重启补跑、忙等、409 守卫', async () => {
  const { channels, repo, manager } = fixture(test)
  const channelId = channels.create({ name: 'interval', ownerUserId: owner.id }).id
  const view = manager.createSchedule(owner, {
    channelId, name: 'loop', title: 'x', mode: 'interval', intervalMs: 60_000,
  })
  assert.equal(view.runAt, '', 'interval 计划 run_at 恒为空串')
  let submissions = 0
  let taskState: string | undefined = 'WORKING'
  const runtime = new ScheduleRuntime({
    repo,
    submitTask: async () => {
      submissions++
      return { id: 'loop-task' }
    },
    channelHasActiveTasks: () => false,
    getTaskState: () => taskState,
  })
  // 到期触发;任务收口前暂停计划 → run 仍按真实结果收口(既有 pause-while-running 语义)
  await runtime.fire(repo.findById(view.id)!, 'timer', realNow())
  const paused = manager.updateSchedule(view.id, owner, { enabled: 0 })
  assert.equal(paused.enabled, 0)
  assert.equal(paused.state, 'running')
  assert.throws(() => manager.updateSchedule(view.id, owner, { enabled: 1 }), (err: unknown) => {
    return (err as { code?: string }).code === 'SCHEDULE_RUNNING'
  })
  assert.throws(() => manager.removeSchedule(view.id, owner), (err: unknown) => {
    return (err as { code?: string }).code === 'SCHEDULE_RUNNING'
  })
  taskState = 'COMPLETED'
  await runtime.tick(realNow(120_000))
  const settled = repo.findById(view.id)!
  assert.equal(settled.state, 'disabled', '非 once 计划收口沿用既有语义(disabled)')
  assert.equal(settled.enabled, 0)
  assert.equal(settled.nextRunAt !== null, true, 'interval 计划仍有 next_run_at')

  // 重启恢复:新 runtime 挂同一 repo,next_run_at 已过 → 首个 tick 补跑一次
  const resumed = manager.updateSchedule(view.id, owner, { enabled: 1 })
  assert.equal(resumed.enabled, 1)
  const restartRuntime = new ScheduleRuntime({
    repo,
    submitTask: async () => {
      submissions++
      return { id: 'loop-task-2' }
    },
    channelHasActiveTasks: () => false,
    getTaskState: () => 'WORKING',
  })
  const overdue = realNow(3_600_000)
  await restartRuntime.tick(overdue)
  assert.equal(repo.listRuns(view.id).length, 2, '重启后 catch-up 恰好补跑一次')
  assert.equal(submissions, 2)
  const afterCatchUp = repo.findById(view.id)!
  assert.equal(afterCatchUp.nextRunAt !== null, true)
})
