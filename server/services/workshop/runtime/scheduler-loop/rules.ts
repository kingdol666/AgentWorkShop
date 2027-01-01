/**
 * SchedulerLoopRules —— 规则引擎:快照 → 调度决策
 * (拆分层,承 SchedulerLoopSnapshot;方法体与原文件逐行一致)
 */
import { SchedulerLoopSnapshot } from './snapshot'
import type { SchedulerDecision } from './types'
import type { SupervisionDecision, SupervisionSnapshot } from '../../agents/agent-interface'
import { getToolApprovals } from '../../agents/tool-approvals'
import { failedRetryReady, requiresManualRetry, TERMINAL_TASK_STATES } from '../../types/task'
import { isSubstantiveTaskArtifact } from '../task-engine/helpers'

export abstract class SchedulerLoopRules extends SchedulerLoopSnapshot {
  /** 内置规则引擎兜底(harness 无关) */
  protected ruleEngine(snapshot: SupervisionSnapshot): SchedulerDecision[] {
    const decisions: SupervisionDecision[] = []
    const { tasks, members, now } = snapshot
    this.refreshIdle(members, now)
    // 本轮可用空闲 worker 池:dispatch/reassign 消费后即从池中移除,
    // 保证一轮内不会把多个任务重复分给同一个"看似空闲"的 worker(其状态尚未翻 busy)。
    const pool = members.filter(m => m.role === 'worker' && m.state === 'idle')

    // 任务按 createdAt ASC 迭代(list 顺序)= 外部提交 FIFO:先提交先分解先分发。
    for (const task of tasks) {
      if (this.legacyBlocked(task.id)) continue
      // FAILED 且 retryCount<3:优先换人重试;仅剩原 assignee 空闲(如单 worker channel)
      // → 由原 assignee 重试(reassign 到自己,走 FAILED→ASSIGNED 恢复);无人可用 → 保留 FAILED
      // 留给父任务收口规则(直接 cancel FAILED 会撞终态 409——实测曾是每 tick 空转的死代码)。
      if (task.state === 'FAILED') {
        // Roots are Lead-owned orchestration records. A failed root is surfaced to Lead/user;
        // never auto-assign a root to a worker as if it were a child execution.
        if (!task.parentId) continue
        // ROOT_TIMEOUT 已是超时收口结果,不能被恢复规则重新派发。
        if (task.closeReason === 'ROOT_TIMEOUT') continue
        // 回退窗:worker 尚未消费本次 FAILED 后重投的 assign 时不再抢先换 lease,
        // 否则 3 次重试会在 0.4s 内全部变成「旧执行代次」丢弃(实测)。
        if (!failedRetryReady(task, now)) continue
        if (task.retryCount < 3) {
          const other = this.pickWorker(pool, now, task.assigneeId)
          if (other) {
            decisions.push({ kind: 'reassign', taskId: task.id, toAgentId: other.agentId })
          }
          else {
            const same = this.pickWorker(pool, now)
            if (same && same.agentId === task.assigneeId) {
              decisions.push({ kind: 'reassign', taskId: task.id, toAgentId: same.agentId })
            }
            // 无人可用:保持 FAILED(子任务终态),由下方父任务收口规则整体坍缩,
            // 防止 WAITING 父任务永挂(用户可对 FAILED 根任务显式重试)。
          }
        }
        // retryCount≥3:重试预算耗尽,保持 FAILED,交父任务收口规则(不再空转 cancel)。
      }
    }

    // WAITING 父任务收口:全部子任务已终态、无一 COMPLETED(全部重试耗尽/被取消)
    // → 整树坍缩为 CANCELED。没有这条规则,"子任务 FAILED×3 + 父任务 WAITING"会
    // 永久挂死(实测:规则引擎对 FAILED 子任务发的 cancel 决策撞 TaskEngine 终态
    // 409 从未生效,父任务等不到任何终态迁移,调度器每个 tick 重复空转)。
    // 有 COMPLETED 子任务(部分成果可收)或仍有非终态子任务时不在此收口 ——
    // 交给 lead 的监督回合判定(接受部分成果/补发/改派)。
    for (const task of tasks) {
      if (this.legacyBlocked(task.id)) continue
      if (task.state !== 'WAITING') continue
      const children = tasks.filter(t => t.parentId === task.id)
      if (children.length === 0 || children.some(c => !TERMINAL_TASK_STATES[c.state])) continue
      const anyCompleted = children.some(c => c.state === 'COMPLETED')
      const allExhausted = children.every(c => c.state === 'CANCELED'
        || (c.state === 'FAILED' && (requiresManualRetry(c.closeReason) || (c.retryCount ?? 0) >= 3)))
      if (!anyCompleted && allExhausted) {
        decisions.push({ kind: 'cancel', taskId: task.id, reason: 'CHILD_RETRIES_EXHAUSTED' })
      }
    }

    // WORKING 停滞检测:progress 停滞超过 stallMs → notify 催一次;再超时 → cancel。
    // 活跃度感知:assignee 正 busy(执行中,含多轮协作/等待回执的长任务)不算"被遗弃"——
    // 看门狗不回收 busy(取消忙碌中的回合是破坏性的)。
    // 但 busy 且 progress 长期不变(progressSeen 基线)代表"在跑但无产出信号",
    // 用 progressSeen 独立追踪:给 lead 发一次 notify 提醒介入(可见性修复:杜绝
    //  worker 自己觉得在跑、lead 却毫无感知)。是否 cancel 由 lead(supervise)判断,
    // 规则引擎对 busy 不强制取消 —— 只留可见信号,不做破坏性动作。
    const assigneeState = new Map(this.channelRuntime.getAgents().map(a => [a.agentId, a.getState()]))
    for (const task of tasks) {
      if (this.legacyBlocked(task.id)) continue
      if (task.state !== 'WORKING') continue
      // 暂停是 paused_at 叠加层：暂停任务不得被停滞规则催办或自动收口（plan §7.2）。
      if (task.pausedAt) continue
      // 工具调用即活性:最近 stallMs 内有工具invoke的任务视为健康推进,刷新基线并跳过看门狗。
      // 真实 LLM worker 的长工具链(真实 PLC 写+等待回读)不更新 progress 数字,且回合间隙
      // runtime 会短暂 idle——仅凭 progress 停滞会把健康任务误回收(实测 live-line 闭环任务
      // 交付物已含 CLOSEDLOOP-OK 却被Canceled)。真停滞(无工具活动+无进度)仍走 notify→cancel。
      const lastTool = this.toolActivityOf?.(task.assigneeId) ?? 0
      const toolActive = lastTool > 0 && now - lastTool <= this.stallMs
      // 异步审批释放了运行回合，成员可呈 idle，此时由审批自身的超时机制负责收敛。
      if (toolActive || getToolApprovals().hasUnsettledDcwForTask(task)) {
        this.lastProgress.set(task.id, { progress: task.progress, at: now })
        this.progressSeen.set(task.id, { progress: task.progress, at: now })
        this.notified.delete(task.id)
        continue
      }
      if (assigneeState.get(task.assigneeId) === 'busy') {
        // busy 且 progress 长期不变:催一次 lead 介入(notify 到 assignee 本人,请其推进/汇报);
        // 尚未到基准时间或 progress 已变 → 刷新基线
        const seen = this.progressSeen.get(task.id)
        if (seen && seen.progress === task.progress && now - seen.at > this.stallMs) {
          if (!this.notified.has(task.id)) {
            this.notified.add(task.id)
            decisions.push({
              kind: 'notify',
              toAgentId: task.assigneeId,
              parts: [{ text: `任务「${task.title}」进度 ${task.progress}% 已 ${Math.round((now - seen.at) / 1000)}s 未变化,请确认是否仍在推进;若卡住请说明阻塞并请求协助` }],
            })
          }
          // 已催过一次仍无变化:不重复催(避免每 tick 打扰),把最终裁决交给 lead
        }
        else {
          this.notified.delete(task.id)
          this.lastProgress.set(task.id, { progress: task.progress, at: now })
        }
        continue
      }
      const prev = this.lastProgress.get(task.id)
      if (!prev || prev.progress !== task.progress) {
        this.lastProgress.set(task.id, { progress: task.progress, at: now })
        continue
      }
      if (now - prev.at <= this.stallMs) continue
      if (!this.notified.has(task.id)) {
        this.notified.add(task.id)
        this.lastProgress.set(task.id, { progress: task.progress, at: now })
        decisions.push({
          kind: 'notify',
          toAgentId: task.assigneeId,
          parts: [{ text: `任务「${task.title}」停滞超过 ${this.stallMs}ms,请推进` }],
        })
      }
      else {
        this.notified.delete(task.id)
        this.lastProgress.delete(task.id)
        // 交回裁决:这里**不能无条件 cancel**。
        // 直接派发给 worker 的任务(无父任务)是由 worker 自己调 complete_task 收口的;
        // 它的回合结束时若漏了这一步,任务会停在 WORKING,assignee 也不再 busy ——
        // 旧实现直接 cancel,把**已经产出的交付物一起作废**(实测:omp worker 干到
        // progress=90、产物齐全,却因没走收口动作被整单取消;换成真实 harness lead 时
        // 由 lead 的监督回合兜住,所以只在 mock/规则引擎这条路径上暴露)。
        // 现在按"有没有真干过活"分流:干过 → 收口(成果保留);没干过 → 仍然取消(防永挂)。
        // 2026-10-30 修复:快照 artifacts 是监督投影(listForSupervision),子任务分支只含
        // COMPLETED(selectActiveSupervisionArtifacts 硬条件)→ WORKING 子任务恒
        // artifacts=[],didWork 恒 false → 分流对子任务是死代码,有交付物仍被整单取消;
        // 而 WORKING 根任务 artifacts 恒可见 → 停滞时被规则引擎自动 complete,违反
        // "恢复引擎绝不自动验收父任务"不变量(本文件末尾注释)。改为:判定点现读该任务
        // 全行 artifacts(单行,绕开投影裁剪);根任务一律不做破坏性/越权收口,只重复上报。
        if (!task.parentId) {
          this.lastProgress.set(task.id, { progress: task.progress, at: now })
          decisions.push({
            kind: 'notify',
            toAgentId: task.assigneeId,
            parts: [{ text: `根任务「${task.title}」停滞且进度长期无变化 —— 请立即检查并处置(验收收口/继续推进/说明阻塞);恢复引擎不会代你验收或取消根任务` }],
          })
          continue
        }
        const fresh = (this.lead.taskEngine as { get?: (id: string) => typeof task | undefined }).get?.(task.id)
        const didWork = ((fresh ?? task).artifacts ?? []).some(isSubstantiveTaskArtifact)
        decisions.push(didWork ? { kind: 'complete', taskId: task.id } : { kind: 'cancel', taskId: task.id })
      }
    }

    // Parent tasks are never auto-accepted by the recovery engine. A COMPLETED child
    // means only that its worker submitted a deliverable; the lead must inspect the
    // bounded artifacts in the next supervision snapshot and explicitly complete,
    // reassign, or dispatch a revision. The same rule applies to goal/pipeline parents.

    return decisions
  }
}
