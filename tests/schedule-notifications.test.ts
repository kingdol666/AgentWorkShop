/**
 * R33 Stream D3 —— 定时任务通知契约测试。
 *
 * 硬要求:
 * - run 到达真实终态(含对账/楔死兜底路径)恰好产出一条应用内通知(幂等,eventId=run id;
 *   非 FINAL 状态不产出;重复 tick/对账不重复);
 * - 楔死兜底:任务长期停在非终态(Channel 被停用无人推进)→ 超 24h 按 FAILED 收口,
 *   409 SCHEDULE_RUNNING 守卫随之解除(可删除);
 * - webhook 外送如实:未配置 = skipped;成功 = delivered;失败/SSRF 拒绝 = failed(带原因),
 *   绝不谎报已送达。
 */
import assert from 'node:assert/strict'
import { after, test, type TestContext } from 'node:test'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-sched-notify-'))
process.env.AW_DATA_DIR = join(process.env.AW_HOME, 'data')

const { openWorkshopDb } = await import('../server/services/workshop/db/database')
const { createChannelRepo } = await import('../server/services/workshop/db/channel.repo')
const { createScheduledTaskRepo } = await import('../server/services/workshop/db/scheduled-task.repo')
const { createNotificationPrefsRepo } = await import('../server/services/workshop/db/notification-prefs.repo')
const { createTaskRepo } = await import('../server/services/workshop/db/task.repo')
const { ManagerSchedules } = await import('../server/services/workshop/runtime/manager/schedules')
const { ScheduleRuntime, SCHEDULE_RUN_MAX_LIFETIME_MS } = await import('../server/services/workshop/runtime/schedule-runtime')

const owner = { id: 'notify-owner', role: 'user' }
/** repo 以真实墙上时钟落 run.startedAt:本文件统一用真实时刻驱动 fire/tick */
const realNow = (offsetMs = 0) => new Date(Date.now() + offsetMs)

interface Fixture {
  db: ReturnType<typeof openWorkshopDb>
  channels: ReturnType<typeof createChannelRepo>
  schedules: ReturnType<typeof createScheduledTaskRepo>
  tasks: ReturnType<typeof createTaskRepo>
  prefs: ReturnType<typeof createNotificationPrefsRepo>
  manager: ManagerSchedules
  channelId: string
  notificationsOf: (userId: string) => Array<{ id: string, type: string, title: string, payload: Record<string, unknown> }>
}

function fixture(t: TestContext): Fixture {
  const db = openWorkshopDb(':memory:')
  t.after(() => db.close())
  const channels = createChannelRepo(db)
  const schedules = createScheduledTaskRepo(db)
  const tasks = createTaskRepo(db)
  const prefs = createNotificationPrefsRepo(db)
  const manager = Object.assign(Object.create(ManagerSchedules.prototype) as ManagerSchedules, {
    deps: { db, repos: { channels, schedules, tasks } },
  })
  const channelId = channels.create({ name: 'notify', ownerUserId: owner.id }).id
  const notificationsOf = (userId: string) => manager.listNotifications(userId, { limit: 50 }).map(r => ({
    id: r.id,
    type: r.type,
    title: r.title,
    payload: JSON.parse(r.payloadJson || '{}') as Record<string, unknown>,
  }))
  return { db, channels, schedules, tasks, prefs, manager, channelId, notificationsOf }
}

function runtimeOf(fx: Fixture, hooks: { taskState?: (taskId: string) => string | undefined } = {}) {
  const outcomes: Array<{ state: string, error: string }> = []
  const runtime = new ScheduleRuntime({
    repo: fx.schedules,
    submitTask: async ({ scheduleId }) => ({ id: `${scheduleId.slice(0, 6)}-task` }),
    channelHasActiveTasks: () => false,
    getTaskState: hooks.taskState ?? (() => 'WORKING'),
    onRunOutcome: (input) => {
      outcomes.push({ state: input.state, error: input.error })
      fx.manager.notifyScheduleRunOutcome(input)
    },
  })
  return { runtime, outcomes }
}

test('终态通知:每 run 恰好一条;非终态不产出;对账重复 tick 不重复', async (t) => {
  const fx = fixture(t)
  const view = fx.manager.createSchedule(owner, {
    // 间隔远大于测试时间窗:窗口内不会因到期重触发(只验证对账路径的通知语义)
    channelId: fx.channelId, name: 'notify-loop', title: 'x', mode: 'interval', intervalMs: 3_600_000,
  })
  let taskState: string | undefined = 'WORKING'
  const { runtime, outcomes } = runtimeOf(fx, { taskState: () => taskState })
  await runtime.fire(fx.schedules.findById(view.id)!, 'timer', realNow())
  // 非终态:任务仍在跑 → 无通知
  await runtime.tick(realNow(120_000))
  assert.equal(fx.notificationsOf(owner.id).length, 0)
  assert.equal(outcomes.length, 0)

  // 收口(COMPLETED)→ 恰好一条;再 tick 两轮不重复(幂等 + run 已不在 RUNNING 集)
  taskState = 'COMPLETED'
  await runtime.tick(realNow(240_000))
  const first = fx.notificationsOf(owner.id)
  assert.equal(first.length, 1)
  assert.equal(first[0]!.type, 'schedule')
  assert.match(first[0]!.title, /已完成/)
  const payload = first[0]!.payload
  assert.equal(payload.channelId, fx.channelId)
  assert.equal(payload.scheduleId, view.id)
  assert.equal(payload.taskId, `${view.id.slice(0, 6)}-task`)
  assert.equal(payload.sessionId, null, '无任务会话时 sessionId 为 null')
  assert.equal(payload.runState, 'COMPLETED')
  assert.equal(payload.push, 'skipped', '未配置 webhook → 如实 skipped')
  // 暂停后再对账:run 已终态,不会因重复 tick/重复 reconcile 产生第二条通知
  fx.manager.updateSchedule(view.id, owner, { enabled: 0 })
  await runtime.tick(realNow(360_000))
  await runtime.tick(realNow(480_000))
  assert.equal(fx.notificationsOf(owner.id).length, 1, '重复对账不重复通知')
})

test('楔死兜底:任务永远非终态 → 超窗 FAILED 收口,409 守卫解除,通知 FAILED', async (t) => {
  const fx = fixture(t)
  const view = fx.manager.createSchedule(owner, {
    channelId: fx.channelId, name: 'wedge', title: 'x', mode: 'interval', intervalMs: 60_000, maxConsecutiveFailures: 0,
  })
  const taskState: string | undefined = 'WORKING'
  const { runtime, outcomes } = runtimeOf(fx, { taskState: () => taskState })
  await runtime.fire(fx.schedules.findById(view.id)!, 'timer', realNow())
  // 计划翻 running → 删除/再启用被 409 挡住(既有守卫仍生效)
  assert.throws(() => fx.manager.removeSchedule(view.id, owner), (err: unknown) => {
    return (err as { code?: string }).code === 'SCHEDULE_RUNNING'
  })
  // 复现评审场景:Channel 被停用、agent 全部卸载(任务状态永不前进)且计划被暂停
  // —— pause-while-running 语义保持 state='running',run 继续由对账跟踪;
  //    24h 楔死兜底按 FAILED 收口,409 守卫随之解除。
  fx.manager.updateSchedule(view.id, owner, { enabled: 0 })
  await runtime.tick(realNow(SCHEDULE_RUN_MAX_LIFETIME_MS + 120_000))
  const run = fx.schedules.listRuns(view.id)[0]!
  assert.equal(run.state, 'FAILED')
  assert.match(run.error, /判失败/)
  assert.equal(outcomes.filter(o => o.state === 'FAILED').length, 1)
  const notifications = fx.notificationsOf(owner.id)
  assert.equal(notifications.length, 1)
  assert.equal(notifications[0]!.payload.runState, 'FAILED')
  assert.match(notifications[0]!.title, /执行失败/)
  const settledSchedule = fx.schedules.findById(view.id)!
  assert.equal(settledSchedule.state, 'disabled')
  fx.manager.removeSchedule(view.id, owner)
  assert.equal(fx.schedules.findById(view.id), undefined, '楔死收口后删除不再被 409 挡住')
})

test('楔死兜底对 once 计划同样生效:唯一一轮收口为 done', async (t) => {
  const fx = fixture(t)
  const view = fx.manager.createSchedule(owner, {
    channelId: fx.channelId, name: 'wedge-once', title: 'x', mode: 'once',
    // 60s 是创建校验的下界;压线会因毫秒级时钟推进偶发 400。此处测楔死兜底,取宽裕值。
    runAt: realNow(120_000).toISOString(),
  })
  const { runtime } = runtimeOf(fx, { taskState: () => 'WORKING' })
  await runtime.fire(fx.schedules.findById(view.id)!, 'timer', realNow())
  assert.throws(() => fx.manager.removeSchedule(view.id, owner), (err: unknown) => {
    return (err as { code?: string }).code === 'SCHEDULE_RUNNING'
  })
  await runtime.tick(realNow(SCHEDULE_RUN_MAX_LIFETIME_MS + 120_000))
  const row = fx.schedules.findById(view.id)!
  assert.equal(row.state, 'done')
  assert.equal(row.enabled, 0)
  fx.manager.removeSchedule(view.id, owner)
})

async function listenAsync(server: Server): Promise<number> {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  return (server.address() as AddressInfo).port
}

test('webhook 外送:真实送达 → push=delivered;连续 500 → push=failed(3 次尝试)', async (t) => {
  process.env.AW_ALLOW_PRIVATE_OUTBOUND = '1' // 本地假接收端在环回;显式开白(与生产口径一致,须运维显式开启)
  const seenDeliveries: Array<{ path: string, body: Record<string, unknown> }> = []
  let mode = 'ok'
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (chunk: Buffer) => {
      body += chunk
    })
    req.on('end', () => {
      seenDeliveries.push({ path: req.url ?? '', body: JSON.parse(body || '{}') as Record<string, unknown> })
      if (mode === 'ok') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end('{"errcode":0}')
      }
      else {
        res.writeHead(500)
        res.end('boom')
      }
    })
  })
  t.after(() => {
    server.close()
    delete process.env.AW_ALLOW_PRIVATE_OUTBOUND
  })
  const port = await listenAsync(server)

  const fx = fixture(t)
  fx.prefs.set(owner.id, `http://127.0.0.1:${port}/hook`)
  const view = fx.manager.createSchedule(owner, {
    channelId: fx.channelId, name: 'push', title: 'x', mode: 'interval', intervalMs: 60_000,
  })
  let taskState: string | undefined = 'COMPLETED'
  const { runtime } = runtimeOf(fx, { taskState: () => taskState })
  await runtime.fire(fx.schedules.findById(view.id)!, 'timer', realNow())
  await runtime.tick(realNow(120_000))
  await waitFor(() => seenDeliveries.length > 0)
  const delivery = seenDeliveries[0]!
  assert.equal(delivery.path, '/hook')
  assert.equal(delivery.body.kind, 'schedule')
  assert.match(String(delivery.body.text), /已完成/)
  assert.equal((delivery.body as { scheduleId?: string }).scheduleId, view.id)
  await waitFor(async () => {
    const rows = fx.notificationsOf(owner.id)
    return rows.length === 1 && rows[0]!.payload.push === 'delivered'
  })
  const okRow = fx.notificationsOf(owner.id)[0]!
  assert.equal(okRow.payload.push, 'delivered')
  assert.equal(typeof okRow.payload.pushStatus, 'number')

  // 失败路径:接收端持续 500 → ≤3 次尝试,push=failed + 原因;绝不写 delivered
  seenDeliveries.length = 0
  mode = 'fail'
  taskState = 'FAILED'
  await runtime.fire(fx.schedules.findById(view.id)!, 'manual', realNow(240_000))
  await runtime.tick(realNow(360_000))
  await waitFor(async () => {
    const rows = fx.notificationsOf(owner.id).filter(n => n.payload.runState === 'FAILED')
    return rows.length === 1 && rows[0]!.payload.push !== 'pending'
  }, 20000)
  assert.equal(seenDeliveries.length, 3, '失败外送最多 3 次尝试')
  const failedRow = fx.notificationsOf(owner.id).find(n => n.payload.runState === 'FAILED')!
  assert.equal(failedRow.payload.push, 'failed')
  assert.match(String(failedRow.payload.pushError ?? ''), /500|非 2xx/)
})

test('webhook 不跟随重定向:3xx 目标未经出站护栏校验 → push=failed 且不重试', async (t) => {
  process.env.AW_ALLOW_PRIVATE_OUTBOUND = '1'
  const hits = { hook: 0, redirected: 0 }
  let redirectTarget = ''
  const server = createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      if (req.url === '/hook') {
        hits.hook++
        res.writeHead(307, { location: redirectTarget })
        res.end()
      }
      else {
        hits.redirected++
        res.writeHead(200)
        res.end('{}')
      }
    })
  })
  t.after(() => {
    server.close()
    delete process.env.AW_ALLOW_PRIVATE_OUTBOUND
  })
  const port = await listenAsync(server)
  redirectTarget = `http://127.0.0.1:${port}/redirected`

  const fx = fixture(t)
  fx.prefs.set(owner.id, `http://127.0.0.1:${port}/hook`)
  const view = fx.manager.createSchedule(owner, {
    channelId: fx.channelId, name: 'redirect', title: 'x', mode: 'interval', intervalMs: 3_600_000,
  })
  const { runtime } = runtimeOf(fx, { taskState: () => 'COMPLETED' })
  await runtime.fire(fx.schedules.findById(view.id)!, 'timer', realNow())
  await runtime.tick(realNow(120_000))
  await waitFor(async () => {
    const rows = fx.notificationsOf(owner.id)
    return rows.length === 1 && rows[0]!.payload.push !== 'pending'
  })
  const row = fx.notificationsOf(owner.id)[0]!
  assert.equal(row.payload.push, 'failed')
  assert.match(String(row.payload.pushError ?? ''), /重定向/)
  await new Promise(r => setTimeout(r, 300))
  assert.equal(hits.hook, 1, '重定向是配置错误:不重试')
  assert.equal(hits.redirected, 0, '不把 POST 跟到未经校验的目标')
})

test('未配置外送 → skipped;私网/环回目标被 SSRF 防护拒绝 → push=failed(不出网)', async (t) => {
  delete process.env.AW_ALLOW_PRIVATE_OUTBOUND
  const fx = fixture(t)
  // 显式配置了环回地址(未开白)→ 校验拒绝,连一次 fetch 都不发生
  fx.prefs.set(owner.id, 'http://127.0.0.1:9/hook')
  const view = fx.manager.createSchedule(owner, {
    channelId: fx.channelId, name: 'ssrf', title: 'x', mode: 'interval', intervalMs: 60_000,
  })
  const { runtime } = runtimeOf(fx, { taskState: () => 'COMPLETED' })
  await runtime.fire(fx.schedules.findById(view.id)!, 'timer', realNow())
  await runtime.tick(realNow(120_000))
  await waitFor(() => {
    const rows = fx.notificationsOf(owner.id)
    return rows.length === 1 && rows[0]!.payload.push !== 'pending'
  })
  const row = fx.notificationsOf(owner.id)[0]!
  assert.equal(row.payload.push, 'failed')
  assert.match(String(row.payload.pushError ?? ''), /SSRF|拒绝|内网|环回/)
  // skipped 基线:另一用户未配置 → push=skipped
  const otherChannel = fx.channels.create({ name: 'skip', ownerUserId: 'skip-user' }).id
  const otherView = fx.manager.createSchedule({ id: 'skip-user', role: 'user' }, {
    channelId: otherChannel, name: 'skip-run', title: 'x', mode: 'interval', intervalMs: 60_000,
  })
  const runtime2 = new ScheduleRuntime({
    repo: fx.schedules,
    submitTask: async ({ scheduleId }) => ({ id: `${scheduleId.slice(0, 6)}-task` }),
    channelHasActiveTasks: () => false,
    getTaskState: () => 'COMPLETED',
    onRunOutcome: input => fx.manager.notifyScheduleRunOutcome(input),
  })
  await runtime2.fire(fx.schedules.findById(otherView.id)!, 'timer', realNow())
  await runtime2.tick(realNow(120_000))
  const skipped = fx.notificationsOf('skip-user')
  assert.equal(skipped.length, 1)
  assert.equal(skipped[0]!.payload.push, 'skipped')
})

after(() => { /* 环境变量在各自用例内清理 */ })

// ===== 偏好服务(GET|PATCH /api/workshop/notification-prefs、POST …/test 的单一事实源)=====
// 路由是薄壳;校验/持久化/测试外送在 notify/notification-prefs-service(可在 nitro 之外直测)。

const { getNotificationPrefs, setNotificationPrefs, sendNotificationTest } = await import('../server/services/workshop/notify/notification-prefs-service')

test('偏好服务:https-only + SSRF 拒绝 + 保存/读取/清除 + 测试端点真实结果', async (t) => {
  const db = openWorkshopDb(':memory:')
  t.after(() => {
    db.close()
    delete process.env.AW_ALLOW_PRIVATE_OUTBOUND
  })
  const userId = 'prefs-user-1'

  // 明文 http → 400(https-only;协议检查先于 SSRF,不发起任何网络动作)
  await assert.rejects(
    () => setNotificationPrefs(db, userId, 'http://example.com/hook'),
    (err: unknown) => (err as { code?: string }).code === 'BAD_REQUEST' && /https/.test((err as Error).message),
  )
  // 环回目标(未开私网白名单)→ 400(字面 IP 直判,不经 DNS,不出网)
  delete process.env.AW_ALLOW_PRIVATE_OUTBOUND
  await assert.rejects(
    () => setNotificationPrefs(db, userId, 'https://127.0.0.1:9/hook'),
    (err: unknown) => (err as { code?: string }).code === 'BAD_REQUEST' && /内网|环回|拒绝/.test((err as Error).message),
  )
  // 被拒后偏好保持未配置(零变更)
  assert.deepEqual(getNotificationPrefs(db, userId), { webhookUrl: '' })

  // 未配置时 test → 400 WEBHOOK_NOT_CONFIGURED
  await assert.rejects(
    () => sendNotificationTest(db, userId),
    (err: unknown) => (err as { code?: string }).code === 'WEBHOOK_NOT_CONFIGURED',
  )

  // 正向:显式开私网白名单(测试环境口径;生产必须运维显式开启)→ 保存 https 私网地址(字面 IP,无 DNS)
  process.env.AW_ALLOW_PRIVATE_OUTBOUND = '1'
  assert.deepEqual(await setNotificationPrefs(db, userId, 'https://10.0.0.5/hook'), { webhookUrl: 'https://10.0.0.5/hook' })
  assert.deepEqual(getNotificationPrefs(db, userId), { webhookUrl: 'https://10.0.0.5/hook' })

  // test 端点的外送结果口径(ok:true/status/ok:false+error)由 pushWebhookPayload 提供,
  // 已在上方「webhook 外送」用例里经 manager 路径(同一 helper)对本地假接收端如实验证。
  assert.deepEqual(await setNotificationPrefs(db, userId, ''), { webhookUrl: '' })
})

async function waitFor(predicate: () => boolean, timeoutMs = 5000): Promise<void> {
  const start = Date.now()
  while (true) {
    if (await predicate()) return
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timeout')
    await new Promise(r => setTimeout(r, 50))
  }
}
