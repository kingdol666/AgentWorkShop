/**
 * TaskEngineUpdate —— 任务更新 / 重投递 / 投递辅助
 * (拆分层,承 TaskEngineViews;方法体与原文件逐行一致)
 */
import { TaskEngineViews } from './views'
import type { A2AArtifact, Part } from '../../types/a2a'
import type { WorkspaceTask } from '../../types/task'
import { AppError } from '../../../../utils/errors'
import { TERMINAL_TASK_STATES } from '../../types/task'
import { randomUUID } from 'node:crypto'
import { rowToTask } from './helpers'
import { fenceToMetadata, issueLeaseFields } from './lease'
import { assertNotLegacyRecoveryHeld } from './legacy-recovery'
import { extractTaskMode } from '../execution-mode'

export abstract class TaskEngineUpdate extends TaskEngineViews {
  /**
   * 修改待执行任务(title/description;lead 对 worker 队列的"改")。
   * 仅 SUBMITTED/ASSIGNED 可改(执行中/终态拒绝);
   * 作废旧 pending 投递并重发 assign,保证 assignee 队列里的任务内容与 DB 一致。
   */
  updateTask(
    taskId: string,
    patch: { title?: string, description?: string },
    by: string,
  ): WorkspaceTask {
    const task = this.requireTask(taskId)
    assertNotLegacyRecoveryHeld(task)
    this.assertLegacyRecoveryAdmission(taskId)
    if (task.state !== 'SUBMITTED' && task.state !== 'ASSIGNED') {
      throw new AppError(400, 'INVALID_STATE', `仅待执行任务可修改(${task.state} 不可改)`)
    }
    if (patch.title === undefined && patch.description === undefined) {
      return task
    }
    // 运行时类型/长度护栏:REST 与 host-tool 两条入口共用本服务边界,不能只依赖 TS 断言。
    if (patch.title !== undefined) {
      if (typeof patch.title !== 'string' || !patch.title.trim()) {
        throw new AppError(400, 'VALIDATION_ERROR', 'title 必须是非空字符串')
      }
      if (patch.title.length > 500) throw new AppError(400, 'VALIDATION_ERROR', 'title 超过 500 字符上限')
    }
    if (patch.description !== undefined) {
      if (typeof patch.description !== 'string') throw new AppError(400, 'VALIDATION_ERROR', 'description 必须是字符串')
      if (patch.description.length > 20_000) throw new AppError(400, 'VALIDATION_ERROR', 'description 超过 20000 字符上限')
    }
    if (patch.description !== undefined && patch.description !== task.description
      && (extractTaskMode(task)?.config.deliveryFiles || extractTaskMode(patch)?.config.deliveryFiles)) {
      throw new AppError(409, 'TASK_MODE_LOCKED', '已指定的文件交付清单不能通过修改正文替换。')
    }
    if ((extractTaskMode(task)?.config.industrialHandover || extractTaskMode(patch)?.config.industrialHandover)
      && ((patch.description !== undefined && patch.description !== task.description)
        || (patch.title !== undefined && patch.title !== task.title))) {
      throw new AppError(409, 'TASK_MODE_LOCKED', '交班任务请撤销后按正确的测点和目标重新提交。')
    }
    const updated = this.repos.tasks.update(taskId, {
      title: patch.title ?? task.title,
      description: patch.description !== undefined ? patch.description : task.description,
    })
    if (!updated) throw new AppError(404, 'NOT_FOUND', `任务不存在: ${taskId}`)
    // 作废旧投递 + 重发 assign(队列中的任务内容随之为新内容)
    this.repos.messages.consumePendingByTask(taskId)
    this.deliverTaskMessage({
      channelId: task.channelId,
      taskId,
      fromAgentId: by || null,
      toAgentId: task.assigneeId,
      title: updated.title,
      description: updated.description ?? undefined,
      kind: 'assign',
    })
    return rowToTask(updated)
  }

  /**
   * 刷新执行预算(排队根任务入场时调用):deadline 语义 = 执行预算而非
   * "提交后总时长",FIFO 等待不倒扣 —— 否则前序任务超时会连带把从未运行的
   * 排队任务静默判死。仅仓库补丁,不改状态、不重投递。
   */
  refreshDeadline(taskId: string, deadlineAt: string): WorkspaceTask {
    const task = this.requireTask(taskId)
    assertNotLegacyRecoveryHeld(task)
    const updated = this.repos.tasks.update(taskId, { deadlineAt })
    return updated ? rowToTask(updated) : task
  }

  /**
   * 断线重连重投:非终态任务若无 pending assign 投递(消息已被消费但任务未完成,
   * 如崩溃/异常路径),作废残留投递后向 assignee 重发 assign,由消费方终态检查保证幂等。
   */
  redeliverAssign(taskId: string): WorkspaceTask {
    const task = this.requireTask(taskId)
    assertNotLegacyRecoveryHeld(task)
    this.assertLegacyRecoveryAdmission(taskId)
    if (TERMINAL_TASK_STATES[task.state]) {
      throw new AppError(400, 'INVALID_STATE', `终态任务不可重投(${task.state})`)
    }
    if (task.pausedAt) {
      throw new AppError(409, 'TASK_PAUSED', `任务 ${taskId.slice(0, 8)} 已暂停，不能重投；请先恢复`)
    }
    this.repos.messages.consumePendingByTask(taskId)
    this.deliverTaskMessage({
      channelId: task.channelId,
      taskId: task.id,
      fromAgentId: task.creatorId || null,
      toAgentId: task.assigneeId,
      title: task.title,
      description: task.description ?? undefined,
      kind: 'assign',
    })
    return this.requireTask(taskId)
  }

  /**
   * 周期对账自动恢复（SessionRecoveryService 专用）：
   * 换 generation + 新 lease 后重投 assign，旧 worker 迟到事件因 fence 不匹配被丢弃。
   * 不计入人工 resume_count（自动恢复有独立台账与上限）。
   */
  autoReissueAssign(taskId: string, by: string, reason = 'stuck-turn'): WorkspaceTask {
    const task = this.requireTask(taskId)
    assertNotLegacyRecoveryHeld(task)
    this.assertLegacyRecoveryAdmission(taskId)
    if (TERMINAL_TASK_STATES[task.state]) {
      throw new AppError(400, 'INVALID_STATE', `终态任务不可自动恢复(${task.state})`)
    }
    if (task.pausedAt) {
      throw new AppError(409, 'TASK_PAUSED', `任务 ${taskId.slice(0, 8)} 已暂停，不能自动恢复`)
    }
    const updated = this.repos.tasks.update(taskId, {
      ...issueLeaseFields((task.assignmentGeneration ?? 0) + 1, task.assigneeId),
    })
    if (!updated) throw new AppError(404, 'NOT_FOUND', `任务不存在: ${taskId}`)
    this.repos.messages.consumePendingByTask(taskId)
    this.deliverTaskMessage({
      channelId: task.channelId,
      taskId,
      fromAgentId: by || null,
      toAgentId: task.assigneeId,
      title: task.title,
      description: task.description ?? undefined,
      kind: 'assign',
      extraParts: [{ text: `【自动恢复】检测到执行中断（${reason}）。lease 已轮换，请从当前任务状态继续；重复执行前先核对已有副作用。` }],
    })
    return this.requireTask(taskId)
  }

  /** 任务投递消息的文本 parts:title + 可选 description */
  protected taskParts(title: string, description?: string): Part[] {
    const parts: Part[] = [{ text: title }]
    if (description) parts.push({ text: description })
    return parts
  }

  protected handoffLead(parentId: string, worker: string): string | undefined {
    const parent = this.requireTask(parentId)
    const config = extractTaskMode(parent)?.config
    if (config?.requireHandoffAck && config.requiredWorkerIds?.includes(worker)) return parent.assigneeId
  }

  protected handoffInstruction(lead: string) {
    return `交付前必须调用 send_message_to_agent(to_agent_id=${lead}, require_reply=true, message=本次结果和核对依据)。发送成功后直接 complete_task，不必等待回复。`
  }

  /** 向指定 agent 投递任务语义消息(assign/cancel/child-completed 统一入口) */
  protected deliverTaskMessage(input: {
    channelId: string
    taskId: string
    fromAgentId: string | null
    toAgentId: string
    title: string
    description?: string
    kind: 'assign' | 'cancel' | 'child-completed'
    childTaskId?: string
    pendingHandoffs?: { worker: string, id: string }[]
    /** 追加 parts（如 resume brief），置于 title/description 之后 */
    extraParts?: Part[]
  }): void {
    const metadata: Record<string, unknown> = {
      'x-aw-task-kind': input.kind,
      'x-aw-task-id': input.taskId,
    }
    if (input.pendingHandoffs?.length) metadata['x-aw-pending-handoffs'] = input.pendingHandoffs
    if (input.childTaskId) metadata['x-aw-child-task-id'] = input.childTaskId
    // §5.1:任务消息携带 generation/lease,worker 回合原样回传;运行时据此丢弃
    // 重新分配之后到达的旧 worker 事件( fencing)。
    const task = this.repos.tasks.findById(input.taskId)
    if (task) Object.assign(metadata, fenceToMetadata(rowToTask(task)))
    if (task?.sessionId) metadata['x-aw-session-id'] = task.sessionId
    const parts = [...this.taskParts(input.title, input.description), ...(input.extraParts ?? [])]
    if (input.kind === 'assign' && task?.parentId) {
      const lead = this.handoffLead(task.parentId, input.toAgentId)
      if (lead) {
        parts.push({ text: this.handoffInstruction(lead) })
        metadata['x-aw-handoff-lead'] = lead
      }
    }
    this.repos.messages.create({
      channelId: input.channelId,
      taskId: input.taskId,
      sessionId: task?.sessionId ?? null,
      fromAgentId: input.fromAgentId,
      toAgentId: input.toAgentId,
      role: 'ROLE_USER',
      parts,
      metadata,
    })
  }

  /** 初始成果:提交时附带 parts 作为首个 artifact(无 parts 则为空) */
  protected initialArtifacts(parts?: Part[]): A2AArtifact[] {
    if (!parts || parts.length === 0) return []
    return [{ artifactId: randomUUID(), name: 'input', parts }]
  }
}
