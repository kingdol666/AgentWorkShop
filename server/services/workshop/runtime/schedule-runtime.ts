/**
 * ScheduleRuntime —— 定时任务执行器(v16)。
 *
 * 职责边界(与 Manager 分工):
 * - 本类只做「何时触发」与「触发后怎么记」:持有唯一的周期 timer,逐 tick 判到期、
 *   忙等守卫、调 submitTask 下发任务、维护 run 历史与计划状态机;
 * - 「任务怎么执行」完全不归本类:下发一律经 deps.submitTask(Manager.submitChannelTask),
 *   与人类从控制台提交任务同一条链路(懒装配 lead/成员、信箱、调度循环全部复用)。
 *
 * 两种触发模式:
 * - interval:固定间隔(interval_ms,下限 60s)。next_run_at = 触发时刻 + 间隔;
 * - daily:每日定点(daily_time 'HH:MM',本地时区)。错过(停机跨点)在下一个 tick 补跑一次。
 *
 * 忙等守卫(硬约束):Channel 内存在任一非终态任务 → 计划置 waiting 并跳过;
 * 待 Channel 任务全部收口后的下一个 tick 立即补触发(next_run_at 已过仍判到期)。
 * 计划自身的在途 run 未收口前绝不二次触发(state=running 先于到期判定短路)。
 */
import type { ScheduledTaskRow, ScheduledTaskRunRow } from '../db/database'
import type { ScheduledTaskRepo } from '../db/scheduled-task.repo'
import { getConfiguredTimeZone, formatIsoInTimeZone } from '@/shared/local-time.mjs'

/** 日志前缀收口(本模块不引 createLogger,保持可被 tsx 单测直跑) */
const L = { p: '[workshop.schedule]' }

/** 固定间隔下限(60s):挡住误配的高频触发打爆 Channel 任务队列 */
export const SCHEDULE_MIN_INTERVAL_MS = 60_000

/** once 模式 runAt 边界:≥ now+60s(防误建立刻触发的计划)且 ≤ now+365d */
export const SCHEDULE_ONCE_MIN_DELAY_MS = 60_000
export const SCHEDULE_ONCE_MAX_HORIZON_MS = 365 * 24 * 60 * 60 * 1000

/**
 * 在途 run 楔死兜底窗口(评审 D3):任务行长期停在非终态(如 Channel 被停用、
 * agent 被卸载,无人推进任务状态机)时,run 永远 RUNNING → 409 SCHEDULE_RUNNING
 * 守卫永久挡住删除/再启用。超过本窗口仍无终态 → 按 FAILED 收口(契约 D3;
 * 默认 24h,宽于既有「任务行消失 1h 判失败」窗口,避免误杀长任务)。
 */
export const SCHEDULE_RUN_MAX_LIFETIME_MS = 24 * 60 * 60 * 1000

/** 任务终态(与 types/task TERMINAL_TASK_STATES 同集;此处独立声明避免运行时反向依赖) */
const TERMINAL = new Set(['COMPLETED', 'FAILED', 'CANCELED'])

/** 'HH:MM'(24 小时制) */
const DAILY_TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/

export function isValidDailyTime(v: string): boolean {
  return DAILY_TIME_RE.test(v)
}

function wallClockParts(date: Date, timeZone: string): { year: number, month: number, day: number, hour: number, minute: number } {
  const values = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone, calendar: 'iso8601', numberingSystem: 'latn', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(date).filter(p => p.type !== 'literal').map(p => [p.type, p.value]))
  return { year: Number(values.year), month: Number(values.month), day: Number(values.day), hour: Number(values.hour), minute: Number(values.minute) }
}

/** 把配置时区中的本地墙上时间反解为绝对 epoch;通过前后偏移迭代处理 DST。 */
function instantForWallClock(parts: { year: number, month: number, day: number, hour: number, minute: number }, timeZone: string, reference: Date): Date {
  const wallAsUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, 0, 0)
  let guess = wallAsUtc
  for (let i = 0; i < 3; i++) {
    const actual = wallClockParts(new Date(guess), timeZone)
    const actualAsUtc = Date.UTC(actual.year, actual.month - 1, actual.day, actual.hour, actual.minute, 0, 0)
    guess += wallAsUtc - actualAsUtc
  }
  // 若 DST 跳过了该本地时刻,迭代结果可能落在过去;交给 next-day 逻辑避免重复触发。
  return new Date(guess + reference.getSeconds() * 0)
}

export function configuredTimeZone(): string {
  return getConfiguredTimeZone()
}

/**
 * 计算下一次触发时刻(配置 IANA 时区;interval 仍按绝对 elapsed ms)。
 * @returns ISO 字符串;参数非法返回 null(调用方按「无下次」处理)
 */
export function computeNextRunAt(
  mode: 'interval' | 'daily' | 'once',
  intervalMs: number,
  dailyTime: string,
  from: Date,
  timeZone = getConfiguredTimeZone(),
): string | null {
  if (mode === 'interval') {
    if (!Number.isFinite(intervalMs) || intervalMs < SCHEDULE_MIN_INTERVAL_MS) return null
    return formatIsoInTimeZone(new Date(from.getTime() + intervalMs), timeZone)
  }
  if (mode === 'daily') {
    const m = dailyTime.match(DAILY_TIME_RE)
    if (!m) return null
    const current = wallClockParts(from, timeZone)
    const hh = Number(m[1])
    const mm = Number(m[2])
    const candidate = instantForWallClock({ year: current.year, month: current.month, day: current.day, hour: hh, minute: mm }, timeZone, from)
    if (candidate.getTime() <= from.getTime()) {
      const nextWall = new Date(Date.UTC(current.year, current.month - 1, current.day + 1, hh, mm, 0, 0))
      return formatIsoInTimeZone(instantForWallClock({ year: nextWall.getUTCFullYear(), month: nextWall.getUTCMonth() + 1, day: nextWall.getUTCDate(), hour: hh, minute: mm }, timeZone, from), timeZone)
    }
    return formatIsoInTimeZone(candidate, timeZone)
  }
  // once:一次性计划触发后无「下次」(首触发时刻在创建/修改时由 runAt 直接落库)
  return null
}

/** 计划触发输入(管理面校验后的规范形状) */
export interface SchedulePlanInput {
  mode: 'interval' | 'daily' | 'once'
  intervalMs?: number
  dailyTime?: string
  /** once 模式触发时刻(ISO instant;interval/daily 忽略) */
  runAt?: string
}

/** 校验计划参数并计算首个 next_run_at(创建/修改共用;非法抛错文案面向 API) */
export function validatePlanAndComputeFirstRun(input: SchedulePlanInput, from: Date): { intervalMs: number, dailyTime: string, runAt: string, nextRunAt: string | null } {
  if (input.mode === 'interval') {
    const intervalMs = input.intervalMs ?? 0
    if (!Number.isFinite(intervalMs) || intervalMs < SCHEDULE_MIN_INTERVAL_MS) {
      throw new Error(`固定间隔至少 ${Math.floor(SCHEDULE_MIN_INTERVAL_MS / 1000)} 秒`)
    }
    return { intervalMs, dailyTime: '', runAt: '', nextRunAt: computeNextRunAt('interval', intervalMs, '', from) }
  }
  if (input.mode === 'daily') {
    const dailyTime = (input.dailyTime ?? '').trim()
    if (!isValidDailyTime(dailyTime)) throw new Error('每日定点时刻须为合法 HH:MM(24 小时制)')
    return { intervalMs: 0, dailyTime, runAt: '', nextRunAt: computeNextRunAt('daily', 0, dailyTime, from) }
  }
  if (input.mode === 'once') {
    const raw = (input.runAt ?? '').trim()
    const at = raw ? Date.parse(raw) : Number.NaN
    if (!raw || Number.isNaN(at)) throw new Error('once 模式需要合法的 runAt(ISO 时间戳)')
    if (at < from.getTime() + SCHEDULE_ONCE_MIN_DELAY_MS) throw new Error('runAt 至少须在 60 秒之后')
    if (at > from.getTime() + SCHEDULE_ONCE_MAX_HORIZON_MS) throw new Error('runAt 不能超过 365 天')
    const runAt = new Date(at).toISOString()
    return { intervalMs: 0, dailyTime: '', runAt, nextRunAt: runAt }
  }
  throw new Error('mode 只支持 interval(固定间隔)、daily(每日定点)或 once(一次性)')
}

/** ScheduleRuntime 依赖(manager 注入;全部收窄为最小面,便于单测替身) */
export interface ScheduleRuntimeDeps {
  repo: ScheduledTaskRepo
  /** 向 channel 提交任务(= Manager.submitChannelTask;与人类提交同链路)。
   *  scheduleId 用于自动化会话复用锚（同一计划复用同一 active session）。 */
  submitTask: (input: { scheduleId: string, channelId: string, ownerUserId: string | null, title: string, description?: string }) => Promise<{ id: string }>
  /** Channel 是否有未收口任务(忙等守卫的事实源) */
  channelHasActiveTasks: (channelId: string) => boolean
  /** 任务状态读取(run 收口对账;任务已不存在返回 undefined) */
  getTaskState: (taskId: string) => string | undefined
  /** run 到达真实终态(含对账/熔断/楔死兜底路径)时的产出回调(通知面;缺省无产出) */
  onRunOutcome?: (input: { schedule: ScheduledTaskRow, run: ScheduledTaskRunRow, state: 'COMPLETED' | 'FAILED', error: string }) => void
  /** tick 周期(env WORKSHOP_SCHEDULE_TICK_MS 可覆写;缺省 10s) */
  tickMs?: number
}

/** fire 结果(manual 触发映射 REST 语义) */
export interface FireResult {
  ok: boolean
  reason?: 'channel_busy' | 'already_running' | 'disabled'
  runId?: string
  taskId?: string
  error?: string
}

export class ScheduleRuntime {
  private timer: ReturnType<typeof setInterval> | null = null
  /** 防重入:正在执行的 tick 不叠加 */
  private ticking = false
  private tickSoonHandle: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly deps: ScheduleRuntimeDeps) {}

  start(): void {
    if (this.timer) return
    const tickMs = this.deps.tickMs ?? 10_000
    this.timer = setInterval(() => {
      void this.tick()
    }, tickMs)
    // 不阻进程退出(与 manager 内其他定时器同纪律)
    this.timer.unref?.()
    console.log(`${L.p} 定时任务运行时已启动(tick=${tickMs}ms)`)
    // 启动即 tick 一次:补跑停机期间错过的到期计划(catch-up)
    void this.tick()
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
    if (this.tickSoonHandle) {
      clearTimeout(this.tickSoonHandle)
      this.tickSoonHandle = null
    }
  }

  /** CRUD 后即刻感知(去抖:同周期内多次触发只补一次) */
  tickSoon(): void {
    if (this.tickSoonHandle) return
    this.tickSoonHandle = setTimeout(() => {
      this.tickSoonHandle = null
      void this.tick()
    }, 250)
    this.tickSoonHandle.unref?.()
  }

  /**
   * 单 tick:① 对账在途 run(任务终态 → run 收口 + 计划回 idle/熔断);
   * ② 逐计划判到期 → 忙等守卫 → 触发。
   */
  async tick(now: Date = new Date()): Promise<void> {
    if (this.ticking) return
    this.ticking = true
    try {
      await this.reconcileRunning(now)
      for (const { id } of this.deps.repo.listEnabled()) {
        // 前一个计划的异步提交期间，本计划可能已停用、删除或手动触发。
        const schedule = this.deps.repo.findById(id)
        if (!schedule || schedule.enabled !== 1 || schedule.state === 'running') continue
        if (!this.isDue(schedule, now)) continue
        if (this.deps.channelHasActiveTasks(schedule.channelId)) {
          if (schedule.state !== 'waiting') {
            this.deps.repo.update(schedule.id, { state: 'waiting' })
          }
          continue
        }
        // waiting → 触发瞬间直接翻 running(守卫刚放行,不等下一个 tick)
        await this.fire(schedule, 'timer', now)
      }
    }
    catch (err) {
      console.error(`${L.p} tick 异常(下个 tick 继续):`, err)
    }
    finally {
      this.ticking = false
    }
  }

  /** 到期判定:next_run_at 缺失(历史数据)时按 last_run_at/created_at 推导一次并回填 */
  private isDue(schedule: ScheduledTaskRow, now: Date): boolean {
    let next = schedule.nextRunAt
    if (!next) {
      // once:无推导式,唯一合法的首触发时刻就是 runAt 本身
      const computed = schedule.mode === 'once'
        ? (schedule.runAt && !Number.isNaN(Date.parse(schedule.runAt)) ? schedule.runAt : null)
        : (() => {
            const base = schedule.lastRunAt ?? schedule.createdAt
            return computeNextRunAt(
              schedule.mode as 'interval' | 'daily',
              schedule.intervalMs,
              schedule.dailyTime,
              new Date(base),
            )
          })()
      // 参数已损坏(无法推导)→ 停用并留痕,避免每 tick 空转
      if (!computed) {
        this.deps.repo.update(schedule.id, { enabled: 0, state: 'failed' })
        console.warn(`${L.p} 计划「${schedule.name}」(${schedule.id.slice(0, 8)})参数无效,已自动停用`)
        return false
      }
      this.deps.repo.update(schedule.id, { nextRunAt: computed })
      next = computed
    }
    return new Date(next).getTime() <= now.getTime()
  }

  /**
   * 对账在途 run:任务终态 → run 收口;计划状态机推进(成功回 idle / 失败计数熔断)。
   * 崩溃恢复:run 还在但任务行已消失(库被清/渠道级联)→ 超过 1 小时判 FAILED 收口。
   */
  private async reconcileRunning(now: Date): Promise<void> {
    for (const run of this.deps.repo.listRunningRuns()) {
      const schedule = this.deps.repo.findById(run.scheduleId)
      if (!schedule) {
        // 计划已删(FK CASCADE 正常不会留 run;旧库无 FK 兜底)
        this.deps.repo.finishRun(run.id, { state: 'FAILED', error: '计划已删除' })
        continue
      }
      if (schedule.state !== 'running') {
        // 计划已被手动改状态/停用:run 孤儿,直接收口不推进计划(终态仍如实产出通知)
        this.deps.repo.finishRun(run.id, { state: 'FAILED', error: '计划在途状态被外部变更' })
        this.emitOutcome(schedule.id, run.id, 'FAILED', '计划在途状态被外部变更')
        continue
      }
      if (run.taskId) {
        const state = this.deps.getTaskState(run.taskId)
        if (state && !TERMINAL.has(state)) {
          // 楔死兜底(D3):任务行长期非终态(如 Channel 被停用致 agent 全部卸载,无人推进)
          // → 超窗按 FAILED 收口,解除 409 SCHEDULE_RUNNING 对删除/再启用的永久阻塞。
          if (now.getTime() - new Date(run.startedAt).getTime() > SCHEDULE_RUN_MAX_LIFETIME_MS) {
            const err = `任务长期无终态(超 ${Math.round(SCHEDULE_RUN_MAX_LIFETIME_MS / 3_600_000)} 小时判失败)`
            this.deps.repo.finishRun(run.id, { taskId: run.taskId, state: 'FAILED', error: err })
            this.finalizeFailure(this.deps.repo.findById(schedule.id) ?? schedule, err)
            this.emitOutcome(schedule.id, run.id, 'FAILED', err)
          }
          continue // 任务还在跑,等下一个 tick
        }
        if (state === 'COMPLETED') {
          this.deps.repo.finishRun(run.id, { taskId: run.taskId, state: 'COMPLETED' })
          this.finalizeSuccess(schedule)
          this.emitOutcome(schedule.id, run.id, 'COMPLETED', '')
          continue
        }
        const err = state
          ? `channel 任务终态 ${state}`
          : (run.startedAt && now.getTime() - new Date(run.startedAt).getTime() > 3_600_000
              ? '任务记录已不存在(超 1 小时判失败)'
              : '')
        if (err) {
          this.deps.repo.finishRun(run.id, { taskId: run.taskId, state: 'FAILED', error: err })
          this.finalizeFailure(schedule, err)
          this.emitOutcome(schedule.id, run.id, 'FAILED', err)
        }
        // err 为空 = 任务行短暂不可读(竞态),下个 tick 重试
        continue
      }
      // 无 taskId 且长时间 RUNNING:提交悬死(进程曾崩溃于提交中)→ 收口
      if (now.getTime() - new Date(run.startedAt).getTime() > 3_600_000) {
        this.deps.repo.finishRun(run.id, { state: 'FAILED', error: '任务提交悬死(超 1 小时)' })
        this.finalizeFailure(schedule, '任务提交悬死')
        this.emitOutcome(schedule.id, run.id, 'FAILED', '任务提交悬死')
      }
    }
  }

  /** run 终态产出(通知面;回调异常绝不反噬调度主流程) */
  private emitOutcome(scheduleId: string, runId: string, state: 'COMPLETED' | 'FAILED', error: string): void {
    if (!this.deps.onRunOutcome) return
    try {
      const schedule = this.deps.repo.findById(scheduleId)
      const run = this.deps.repo.findRun(runId)
      if (!schedule || !run) return
      this.deps.onRunOutcome({ schedule, run, state, error })
    }
    catch (err) {
      console.error(`${L.p} run 终态产出回调失败(不影响调度):`, err instanceof Error ? err.message : err)
    }
  }

  /**
   * 触发一次(手动 run-now 与 timer 共用主路径):
   * 建 run → 计划翻 running/计数推进 → submitTask 下发 → 失败当场收口。
   * 成功路径的 run 收口由 reconcileRunning 在任务终态后完成。
   */
  async fire(schedule: ScheduledTaskRow, triggerKind: 'timer' | 'manual', now: Date = new Date()): Promise<FireResult> {
    if (schedule.state === 'running') return { ok: false, reason: 'already_running' }
    // done 的 once 计划只允许**手动**再跑一次,且不再启用(契约 D1);timer 永不触碰 done 计划
    const isDoneOnceManual = triggerKind === 'manual' && schedule.mode === 'once' && schedule.state === 'done'
    if (schedule.enabled !== 1 && !isDoneOnceManual) return { ok: false, reason: 'disabled' }
    // manual 也要过忙等守卫(timer 路径已过;此处保证两路语义一致)
    if (this.deps.channelHasActiveTasks(schedule.channelId)) {
      if (triggerKind === 'manual') {
        // 计划置 waiting:用户能直观看到"在等 Channel 收口";到期判定不受影响
        this.deps.repo.update(schedule.id, { state: 'waiting' })
      }
      return { ok: false, reason: 'channel_busy' }
    }
    const run = this.deps.repo.createRun({ scheduleId: schedule.id, triggerKind })
    const nextRunAt = computeNextRunAt(
      schedule.mode as 'interval' | 'daily',
      schedule.intervalMs,
      schedule.dailyTime,
      now,
    )
    this.deps.repo.update(schedule.id, {
      state: 'running',
      lastRunAt: now.toISOString(),
      nextRunAt,
      runCount: schedule.runCount + 1,
    })
    try {
      const task = await this.deps.submitTask({
        scheduleId: schedule.id,
        channelId: schedule.channelId,
        ownerUserId: schedule.ownerUserId,
        title: schedule.title,
        description: schedule.description,
      })
      // run 行保持 RUNNING 仅回填 taskId(ended_at 不动),收口统一走 reconcileRunning(任务终态后)
      this.deps.repo.attachTask(run.id, task.id)
      this.deps.repo.update(schedule.id, { lastTaskId: task.id })
      this.deps.repo.pruneRuns(schedule.id)
      console.log(`${L.p} 计划「${schedule.name}」已触发(${triggerKind})→ channel ${schedule.channelId.slice(0, 8)} 任务 ${task.id.slice(0, 8)}`)
      return { ok: true, runId: run.id, taskId: task.id }
    }
    catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      this.deps.repo.finishRun(run.id, { state: 'FAILED', error: message })
      this.finalizeFailure(this.deps.repo.findById(schedule.id) ?? schedule, message)
      this.emitOutcome(schedule.id, run.id, 'FAILED', message)
      console.error(`${L.p} 计划「${schedule.name}」触发失败:`, message)
      return { ok: false, error: message, runId: run.id }
    }
  }

  /** 成功收口:连续失败清零，已停用则不再调度;once 计划本轮真实完成 → done(契约 D1)。 */
  private finalizeSuccess(schedule: ScheduledTaskRow): void {
    if (schedule.mode === 'once') {
      this.deps.repo.update(schedule.id, { enabled: 0, state: 'done', consecutiveFailures: 0 })
      return
    }
    this.deps.repo.update(schedule.id, { state: schedule.enabled === 1 ? 'idle' : 'disabled', consecutiveFailures: 0 })
  }

  /** 失败收口:记录实际失败；仅对仍启用的计划执行熔断;once 计划唯一一轮已走完 → done。 */
  private finalizeFailure(schedule: ScheduledTaskRow, error: string): void {
    const consecutive = schedule.consecutiveFailures + 1
    const enabled = schedule.enabled === 1
    const tripped = enabled && schedule.maxConsecutiveFailures > 0 && consecutive >= schedule.maxConsecutiveFailures
    if (schedule.mode === 'once') {
      // once 无「下一轮重试」语义:真实结果(失败)即终态 done,不再保留 failed 熔断态
      this.deps.repo.update(schedule.id, {
        state: 'done',
        enabled: 0,
        failCount: schedule.failCount + 1,
        consecutiveFailures: consecutive,
      })
      return
    }
    this.deps.repo.update(schedule.id, {
      state: !enabled ? 'disabled' : tripped ? 'failed' : 'idle',
      failCount: schedule.failCount + 1,
      consecutiveFailures: consecutive,
      ...(tripped ? { enabled: 0 } : {}),
    })
    if (tripped) {
      console.warn(`${L.p} 计划「${schedule.name}」连续失败 ${consecutive} 次,已熔断停用: ${error}`)
    }
  }
}
