/**
 * SessionRecoveryService —— 会话任务运行期周期对账（plan §7.3/§7.6，30s 默认）。
 *
 * 只处理**会话任务**（task.session_id 非空），频道级人工任务不在这里动。
 * 判定顺序（全部 fail-closed）：
 *  1. 终态/暂停/项目/父任务（有未终态子任务）→ 跳过；
 *  2. 有 pending/consuming assign、HITL 待批、运行时 busy → 跳过（正在做事）；
 *  3. assign 消息 dead → 直接暂停 RECOVERY_EXHAUSTED（不复活 poison task）；
 *  4. 无死信但超过 stuck 阈值且无人在跑 → 换 lease/generation 重投一次；
 *     自动重试有上限（默认 2），用尽后暂停等人工决定。
 *
 * 自动恢复次数单独记在 task_recovery_attempts，与人工 resume_count 分开；
 * 每次对账只写一条会话系统消息（不按 30s 重复刷屏）。
 */
import type { DatabaseSync } from 'node:sqlite'
import type { TaskRepo } from '../../db/task.repo'
import type { MessageRepo } from '../../db/message.repo'
import type { TaskEngine } from '../agent-runtime/types'
import { TERMINAL_TASK_STATES } from '../../types/task'

const DEFAULT_INTERVAL_MS = 30_000
const DEFAULT_STUCK_MS = 10 * 60_000
const DEFAULT_MAX_AUTO_ATTEMPTS = 2
const ACTOR = 'system:session-recovery'

export interface SessionRecoveryDeps {
  db: DatabaseSync
  tasks: TaskRepo
  messages: MessageRepo
  engine: TaskEngine
  /** 运行时是否正忙（未装配/已停止视为空闲） */
  isAgentBusy?: (channelId: string, agentId: string) => boolean
  /** 是否存在该任务的待批 HITL（不打断审批） */
  hasPendingHitl?: (taskId: string) => boolean
  /** 会话时间线系统消息 */
  appendSystemMessage?: (channelId: string, sessionId: string, text: string) => void
  now?: () => number
  stuckMs?: number
  maxAutoAttempts?: number
  intervalMs?: number
}

export interface RecoveryRunSummary {
  at: string
  reason: string
  durationMs: number
  examined: number
  reissued: number
  paused: number
  failed: number
}

export interface SessionRecoveryTaskStatus {
  taskId: string
  title: string
  state: string
  assigneeId: string
  pausedAt: string | null
  pauseReason: string | null
  updatedAt: string
  attempts: number
  lastAttemptAt: string | null
}

export interface SessionRecoveryStatus {
  sessionId: string
  running: boolean
  intervalMs: number
  stuckMs: number
  maxAutoAttempts: number
  lastRunAt: string | null
  lastDurationMs: number | null
  lastSummary: RecoveryRunSummary | null
  tasks: SessionRecoveryTaskStatus[]
}

export class SessionRecoveryService {
  private readonly now: () => number
  private readonly stuckMs: number
  private readonly maxAutoAttempts: number
  private readonly intervalMs: number
  private timer: ReturnType<typeof setInterval> | null = null
  private running = false
  private lastSummary: RecoveryRunSummary | null = null

  constructor(private readonly deps: SessionRecoveryDeps) {
    this.now = deps.now ?? (() => Date.now())
    this.stuckMs = deps.stuckMs ?? numberFromEnv('AW_SESSION_RECOVERY_STUCK_MS', DEFAULT_STUCK_MS)
    this.maxAutoAttempts = deps.maxAutoAttempts ?? numberFromEnv('AW_SESSION_RECOVERY_MAX_AUTO', DEFAULT_MAX_AUTO_ATTEMPTS)
    this.intervalMs = deps.intervalMs ?? numberFromEnv('AW_SESSION_RECOVERY_INTERVAL_MS', DEFAULT_INTERVAL_MS)
  }

  /** 启动周期对账（幂等；timer unref，不阻止进程退出） */
  start(intervalMs = this.intervalMs): void {
    if (this.timer) return
    if (process.env.AW_SESSION_RECOVERY_DISABLED === '1') {
      console.warn('[session-recovery] AW_SESSION_RECOVERY_DISABLED=1，跳过周期对账')
      return
    }
    this.timer = setInterval(() => {
      try {
        this.reconcile('timer')
      }
      catch (err) {
        console.warn('[session-recovery] 周期对账失败(不阻断服务):', err instanceof Error ? err.message : String(err))
      }
    }, intervalMs)
    this.timer.unref?.()
  }

  stop(): void {
    if (!this.timer) return
    clearInterval(this.timer)
    this.timer = null
  }

  attemptsOf(taskId: string): number {
    const row = this.deps.db.prepare(
      'SELECT attempts FROM task_recovery_attempts WHERE task_id = ?',
    ).get(taskId) as { attempts?: number } | undefined
    return Number(row?.attempts ?? 0)
  }

  /** 单会话恢复状态（REST 观察面） */
  statusForSession(channelId: string, sessionId: string): SessionRecoveryStatus {
    const rows = this.deps.db.prepare(
      `SELECT t.id AS taskId, t.title, t.state, t.assignee_id AS assigneeId,
              t.paused_at AS pausedAt, t.pause_reason AS pauseReason, t.updated_at AS updatedAt,
              COALESCE(r.attempts, 0) AS attempts, r.last_attempt_at AS lastAttemptAt
         FROM tasks t LEFT JOIN task_recovery_attempts r ON r.task_id = t.id
        WHERE t.channel_id = ? AND t.session_id = ?
          AND t.state NOT IN ('COMPLETED','FAILED','CANCELED')
        ORDER BY t.created_at ASC, t.rowid ASC`,
    ).all(channelId, sessionId) as unknown as SessionRecoveryTaskStatus[]
    return {
      sessionId,
      running: this.running,
      intervalMs: this.intervalMs,
      stuckMs: this.stuckMs,
      maxAutoAttempts: this.maxAutoAttempts,
      lastRunAt: this.lastSummary?.at ?? null,
      lastDurationMs: this.lastSummary?.durationMs ?? null,
      lastSummary: this.lastSummary,
      tasks: rows.map(row => ({
        ...row,
        attempts: Number(row.attempts ?? 0),
        pausedAt: row.pausedAt ?? null,
        pauseReason: row.pauseReason ?? null,
        lastAttemptAt: row.lastAttemptAt ?? null,
      })),
    }
  }

  /** 单次对账（同步；timer 与手动调用互斥，后者返回上一次结果） */
  reconcile(reason = 'timer'): RecoveryRunSummary {
    if (this.running) {
      return this.lastSummary ?? emptySummary(this.now(), reason)
    }
    this.running = true
    const startedAt = this.now()
    let examined = 0
    let reissued = 0
    let paused = 0
    let failed = 0
    try {
      for (const row of this.deps.tasks.listNonTerminal()) {
        if (!row.sessionId) continue
        if (TERMINAL_TASK_STATES[row.state as keyof typeof TERMINAL_TASK_STATES]) continue
        if (row.pausedAt) continue
        if (row.projectId) continue
        if (row.state !== 'ASSIGNED' && row.state !== 'WORKING') continue
        const openChildren = this.deps.tasks.listChildrenMeta(row.channelId, row.id)
          .some(child => !TERMINAL_TASK_STATES[child.state as keyof typeof TERMINAL_TASK_STATES])
        if (openChildren) continue
        examined += 1
        try {
          if (this.deps.messages.hasPendingAssign(row.id)) continue
          if (this.deps.hasPendingHitl?.(row.id)) continue
          if (this.deps.isAgentBusy?.(row.channelId, row.assigneeId)) continue
          const dead = this.deps.messages.hasDeadByTask(row.id)
          const updated = Date.parse(row.updatedAt)
          const age = this.now() - updated
          if (!dead && (!Number.isFinite(age) || age < this.stuckMs)) continue
          const attempts = this.attemptsOf(row.id)
          if (dead || attempts >= this.maxAutoAttempts) {
            this.deps.engine.pauseTaskTree(row.id, ACTOR, 'RECOVERY_EXHAUSTED')
            this.recordAttempt(row, attempts, dead ? 'dead-assign' : 'retry-exhausted')
            this.system(row.channelId, row.sessionId, dead
              ? `任务「${row.title}」的投递已进入死信，已暂停等待人工处置（不会自动重放）`
              : `任务「${row.title}」自动恢复已达上限（${this.maxAutoAttempts} 次），已暂停等待人工处置`)
            paused += 1
            continue
          }
          this.deps.engine.autoReissueAssign(row.id, ACTOR, dead ? 'dead-assign' : 'stuck-turn')
          this.recordAttempt(row, attempts + 1, dead ? 'dead-assign' : 'stuck-turn')
          this.system(row.channelId, row.sessionId,
            `检测到任务「${row.title}」执行中断，已自动恢复第 ${attempts + 1} 次（lease 已轮换）`)
          reissued += 1
        }
        catch (err) {
          failed += 1
          console.warn(`[session-recovery] 任务 ${row.id.slice(0, 8)} 对账失败:`, err instanceof Error ? err.message : String(err))
        }
      }
    }
    finally {
      this.running = false
    }
    const summary: RecoveryRunSummary = {
      at: new Date(startedAt).toISOString(),
      reason,
      durationMs: this.now() - startedAt,
      examined,
      reissued,
      paused,
      failed,
    }
    this.lastSummary = summary
    return summary
  }

  private recordAttempt(row: { id: string, channelId: string, sessionId: string | null }, attempts: number, reason: string): void {
    this.deps.db.prepare(
      `INSERT INTO task_recovery_attempts (task_id, channel_id, session_id, attempts, last_attempt_at, last_reason)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(task_id) DO UPDATE SET
         attempts = excluded.attempts,
         last_attempt_at = excluded.last_attempt_at,
         last_reason = excluded.last_reason`,
    ).run(row.id, row.channelId, row.sessionId, attempts, new Date(this.now()).toISOString(), reason)
  }

  private system(channelId: string, sessionId: string | null, text: string): void {
    if (!sessionId) return
    try {
      this.deps.appendSystemMessage?.(channelId, sessionId, text)
    }
    catch (err) {
      console.warn('[session-recovery] 写入恢复系统消息失败(不阻断):', err instanceof Error ? err.message : String(err))
    }
  }
}

function numberFromEnv(name: string, fallback: number): number {
  const raw = Number(process.env[name])
  return Number.isFinite(raw) && raw > 0 ? raw : fallback
}

function emptySummary(at: number, reason: string): RecoveryRunSummary {
  return { at: new Date(at).toISOString(), reason, durationMs: 0, examined: 0, reissued: 0, paused: 0, failed: 0 }
}

export function createSessionRecoveryService(deps: SessionRecoveryDeps): SessionRecoveryService {
  return new SessionRecoveryService(deps)
}
