import { randomUUID } from 'node:crypto'
import type { TaskState, WorkspaceTask } from '../types/task'
import { TERMINAL_TASK_STATES } from '../types/task'
import { runWithExecutionScope } from '../agents/execution-scope'
import { createLogger } from '../logger'
import type { ModeConfig } from './execution-mode'

const log = createLogger('workshop.session-loop')

interface PendingLoop {
  channelId: string
  sessionId: string
  timer?: ReturnType<typeof setTimeout>
  expiry?: ReturnType<typeof setTimeout>
  completed: () => void
}

/** 会话根走信箱，不能交给基础 lead 的频道级循环器。每个循环只跟踪自己当前的一轮。 */
export class SessionLoops {
  private readonly pending = new Map<string, PendingLoop>()

  register(root: WorkspaceTask, config: ModeConfig, submit: (assigneeId: string, clientTaskId: string) => Promise<WorkspaceTask>): void {
    if (!root.sessionId || root.parentId || root.creatorId || root.source === 'project' || this.pending.has(root.id)) return
    const interval = Math.min(86_400_000, Math.max(100, Math.floor(config.intervalMs ?? 60_000)))
    const limit = config.maxIterations == null ? Infinity : Math.min(10_000, Math.floor(config.maxIterations))
    const deadline = config.maxDurationMs == null ? Infinity : Date.now() + Math.min(86_400_000, config.maxDurationMs)
    if (!(limit > 1 && Date.now() + interval < deadline) || (!Number.isFinite(limit) && !Number.isFinite(deadline))) return

    let id = root.id
    let iteration = 1
    const loop: PendingLoop = {
      channelId: root.channelId,
      sessionId: root.sessionId,
      completed: () => {
        if (loop.timer) return
        if (Date.now() + interval >= deadline) {
          this.stopTask(id)
          return
        }
        // 不继承上轮 Agent 租约。重新走原提交者的会话权限、成员、预算和 FIFO 准入。
        loop.timer = runWithExecutionScope(undefined, () => setTimeout(async () => {
          if (this.pending.get(id) !== loop) return
          if (Date.now() >= deadline) {
            this.stopTask(id)
            return
          }
          // 每轮独立生成不可预测的键，调用方不能通过公开的根 ID 预占下一轮。
          const clientTaskId = `loop:${randomUUID()}`
          iteration++
          try {
            const next = await submit(root.assigneeId, clientTaskId)
            // 等待提交时可能已关闭会话或停机，不得重新登记。
            if (this.pending.get(id) !== loop) return
            // 只接受本轮新建、归属未变的根。
            if (iteration >= limit || this.pending.has(next.id) || next.clientTaskId !== clientTaskId || next.sessionId !== root.sessionId
              || next.channelId !== root.channelId || next.assigneeId !== root.assigneeId || next.parentId || TERMINAL_TASK_STATES[next.state]) {
              this.stopTask(id)
              return
            }
            this.pending.delete(id)
            id = next.id
            loop.timer = undefined
            this.pending.set(id, loop)
          }
          catch (err) {
            if (this.pending.get(id) === loop) this.stopTask(id)
            log.warn(`会话循环 ${root.id} 已停止:`, err instanceof Error ? err.message : err)
          }
        }, interval))
        loop.timer.unref?.()
      },
    }
    this.pending.set(id, loop)
    if (Number.isFinite(deadline)) {
      // 暂停中的根可能长期不再产生终态事件，限时到点仍须释放重放请求。
      loop.expiry = setTimeout(() => this.stopTask(id), deadline - Date.now())
      loop.expiry.unref?.()
    }
  }

  stopTask(id: string): boolean {
    const loop = this.pending.get(id)
    if (!loop) return false
    clearTimeout(loop.timer)
    clearTimeout(loop.expiry)
    return this.pending.delete(id)
  }

  settle(id: string, state: TaskState): void {
    const loop = this.pending.get(id)
    if (!loop) return
    if (state === 'COMPLETED') loop.completed()
    else if (TERMINAL_TASK_STATES[state]) this.stopTask(id)
  }

  stop(channelId?: string, sessionId?: string): void {
    for (const [id, loop] of this.pending) {
      if ((channelId && loop.channelId !== channelId) || (sessionId && loop.sessionId !== sessionId)) continue
      this.stopTask(id)
    }
  }
}
