/**
 * TaskEngineCreate —— 创建与派发
 * (拆分层,承 TaskEngineUpdate;方法体与原文件逐行一致)
 */
import { TaskEngineUpdate } from './update'
import type { Part } from '../../types/a2a'
import { requiresManualRetry, TERMINAL_TASK_STATES, type WorkspaceTask } from '../../types/task'
import { AppError } from '../../../../utils/errors'
import { isSubstantiveTaskArtifact, rowToTask } from './helpers'
import { extractTaskMode, type PipelineStage } from '../execution-mode'
import { assertDispatchAllowed, rootLineage, unassignedWorkers } from './policy'
import { issueLeaseFields } from './lease'
import { rootQueueEnabled } from '../../settings'
import { assertNotLegacyRecoveryHeld } from './legacy-recovery'

export abstract class TaskEngineCreate extends TaskEngineUpdate {
  /** A stage advances only on its own assignee's delivery. Both dispatch and acceptance use this cursor. */
  protected pendingStages(parent: WorkspaceTask, stages: PipelineStage[], delivered: Iterable<WorkspaceTask>): PipelineStage[] {
    let index = 0
    for (const child of delivered) {
      const stage = stages[index]
      if (!stage) break
      if (child.state !== 'COMPLETED' || child.sessionId !== parent.sessionId || child.assigneeId === parent.assigneeId
        || child.supersededByTaskId || child.closeReason === 'HUMAN_COMPLETE') continue
      if (stage.assigneeId && child.assigneeId !== stage.assigneeId) continue
      if (!child.title.includes(stage.name)) continue
      if (child.artifacts.some(a => a.name !== 'human-completion' && isSubstantiveTaskArtifact(a))) index++
    }
    return stages.slice(index)
  }

  /** 创建任务(落库);若 parentId 存在且父任务 WORKING 则父转 WAITING */
  create(input: {
    channelId: string
    creatorId: string
    assigneeId: string
    title: string
    description?: string
    parentId?: string
    rootQueueSeq?: number | null
    parts?: Part[]
    sourceChatMessageId?: string
    sourceChatDeliveryId?: string
    /** R34-09 客户端幂等键 */
    clientTaskId?: string
    closeReason?: string
    deadlineAt?: string
    source?: string
    projectId?: string | null
    projectWorkItemId?: string | null
    projectAttemptNo?: number | null
    /** Session Context：任务归属会话（root/子任务继承） */
    sessionId?: string | null
    traceId?: string
  }): WorkspaceTask {
    if (input.parentId) {
      assertNotLegacyRecoveryHeld(this.requireTask(input.parentId))
      this.assertLegacyRecoveryAdmission(input.parentId)
    }
    else if (this.hasLegacyRecoveryHold(input.channelId)) {
      throw new AppError(409, 'LEGACY_EXECUTION_RECOVERY_REQUIRED', `Channel ${input.channelId} requires operator investigation before creating a root task`)
    }
    const row = this.repos.tasks.create({
      channelId: input.channelId,
      parentId: input.parentId ?? null,
      rootQueueSeq: input.parentId ? null : input.rootQueueSeq,
      assigneeId: input.assigneeId,
      creatorId: input.creatorId,
      title: input.title,
      description: input.description ?? null,
      state: 'SUBMITTED',
      artifacts: this.initialArtifacts(input.parts),
      history: [],
      sourceChatMessageId: input.sourceChatMessageId ?? null,
      sourceChatDeliveryId: input.sourceChatDeliveryId ?? null,
      clientTaskId: input.clientTaskId ?? null,
      closeReason: input.closeReason ?? '',
      deadlineAt: input.deadlineAt ?? null,
      source: input.source ?? 'channel',
      projectId: input.projectId ?? null,
      projectWorkItemId: input.projectWorkItemId ?? null,
      projectAttemptNo: input.projectAttemptNo ?? null,
      sessionId: input.sessionId ?? null,
      traceId: input.traceId ?? '',
      // §5.1 每次新分配产生新代次 + 新租约(创建即首个 assignment)
      ...issueLeaseFields(0, input.assigneeId),
    })
    if (input.parentId) {
      const parent = this.repos.tasks.findById(input.parentId)
      if (parent && parent.state === 'WORKING') {
        this.transition(parent.id, 'WAITING', input.creatorId)
      }
    }
    const created = rowToTask(row)
    this.hooks?.onTaskChange?.({ taskId: created.id, channelId: created.channelId, state: 'SUBMITTED', agentId: input.assigneeId, task: created })
    return created
  }

  /** 来源消息幂等的根任务入口；同 source 永远返回 canonical root。 */
  createOrGetRoot(input: {
    channelId: string
    creatorId: string
    assigneeId: string
    title: string
    description?: string
    parts?: Part[]
    sourceChatMessageId: string
    sourceChatDeliveryId?: string
    deadlineAt?: string
    source?: string
    projectId?: string | null
    projectWorkItemId?: string | null
    projectAttemptNo?: number | null
    /** Session Context：任务归属会话 */
    sessionId?: string | null
    traceId?: string
  }): { task: WorkspaceTask, created: boolean } {
    if (this.hasLegacyRecoveryHold(input.channelId)) {
      throw new AppError(409, 'LEGACY_EXECUTION_RECOVERY_REQUIRED', `Channel ${input.channelId} requires operator investigation before creating a root task`)
    }
    const result = this.repos.tasks.createOrGetRoot({
      channelId: input.channelId,
      creatorId: input.creatorId,
      assigneeId: input.assigneeId,
      title: input.title,
      description: input.description,
      artifacts: this.initialArtifacts(input.parts),
      sourceChatMessageId: input.sourceChatMessageId,
      sourceChatDeliveryId: input.sourceChatDeliveryId,
      deadlineAt: input.deadlineAt,
      source: input.source ?? 'channel',
      projectId: input.projectId ?? null,
      projectWorkItemId: input.projectWorkItemId ?? null,
      projectAttemptNo: input.projectAttemptNo ?? null,
      sessionId: input.sessionId ?? null,
      traceId: input.traceId ?? '',
      ...issueLeaseFields(0, input.assigneeId),
    })
    const task = rowToTask(result.row)
    if (result.created) {
      this.hooks?.onTaskChange?.({ taskId: task.id, channelId: task.channelId, state: 'SUBMITTED', agentId: input.assigneeId, task })
    }
    return { task, created: result.created }
  }

  /** 主理人分解:创建子任务(ASSIGNED)+ 向 assignee 投递 assign 消息 + 父任务转 WAITING */
  dispatch(
    parent: WorkspaceTask,
    input: { assigneeId: string, title: string, description?: string, parts?: Part[], routeReason?: string },
  ): WorkspaceTask {
    // TaskEngine is the common dispatch boundary for recovery holds.
    parent = this.requireTask(parent.id)
    if (extractTaskMode(input)?.config.deliveryFiles) {
      throw new AppError(400, 'INVALID_DELIVERY_SCOPE', '子任务不能声明根任务的交付文件清单。')
    }
    assertNotLegacyRecoveryHeld(parent)
    if (this.isLegacyRecoveryBlocked(parent.id)) {
      throw new AppError(409, 'LEGACY_EXECUTION_RECOVERY_REQUIRED', `Task ${parent.id} is blocked by an earlier recovery hold`)
    }
    // 暂停叠加层：暂停树内不得继续拆解派发。
    if (parent.pausedAt) {
      throw new AppError(409, 'TASK_PAUSED', `父任务 ${parent.id.slice(0, 8)} 已暂停，不能派发子任务`)
    }
    // TaskEngine 是所有派发入口的最终预算闸门；Manager/host tool 的提示不能替代它。
    const budget = assertDispatchAllowed(this.repos.tasks, parent)
    // 2026-10-30 修复(引擎直调路径的状态前置):manager.dispatchTask 有「终态先拒 +
    // SUBMITTED/ASSIGNED 先接取」前置(manager/tasks.ts:199-210),但调度器
    // execute('dispatch') 直调引擎时绕过它 —— 父任务为 ASSIGNED(人类直发 worker 的
    // 根任务未被接取)时,子任务已创建/assign 已外投,末尾 ASSIGNED→WAITING 才抛
    // INVALID_TRANSITION(不在 TRANSITIONS)→ 孤儿子任务;父停留 ASSIGNED 不参与
    // WAITING 收口,预算一到 timeoutTree 连带处决正常执行的子树。
    // 与 manager 同口径:终态先拒(任何副作用之前),SUBMITTED/ASSIGNED 先接取 WORKING。
    if (TERMINAL_TASK_STATES[parent.state]) {
      throw new AppError(409, 'TASK_TERMINAL',
        `父任务 ${parent.id.slice(0, 8)} 已终态(${parent.state}),无法再派发子任务;请另起根任务,或对失败分支用 reassign/supersede 处置`)
    }
    const assigneeId = this.hooks?.resolveSessionAssignee?.(parent, input.assigneeId) ?? input.assigneeId
    // 根任务 FIFO：只有当前 active root 可以继续拆解；后续 roots 先排队。
    // §11 回滚开关 root_queue_enabled=false 时退回多根并发(不改变 source 幂等与预算)。
    const activeRoot = rootQueueEnabled() ? this.activeRootOf(parent.channelId) : null
    const lineage = rootLineage(this.repos.tasks, parent)
    if (activeRoot && lineage.root?.rootQueueSeq != null && lineage.root.id !== activeRoot.id) {
      throw new AppError(409, 'ROOT_QUEUED', `根任务 ${lineage.root.id.slice(0, 8)} 尚未轮到执行；当前 active root=${activeRoot.id.slice(0, 8)}`)
    }
    // 判重下沉(单一入口守卫:REST / LLM 工具 / 调度器直通统一遵守):
    // 同父同标题在途子任务 → 409,快照滞后引发的重复派发在此收口(省 token 不重跑)。
    // 子任务直查(listChildrenMeta;idx_tasks_parent 支撑),免全 channel 扫描。
    const norm = (t: string): string => t.replace(/\s+/g, ' ').trim().toLowerCase()
    const siblings = this.repos.tasks.listChildrenMeta(parent.channelId, parent.id)
    const siblingRow = siblings.find(r => norm(r.title) === norm(input.title)
      && r.state !== 'COMPLETED' && r.state !== 'CANCELED' && r.state !== 'FAILED')
    if (siblingRow) {
      throw new AppError(409, 'DUPLICATE_DISPATCH', `子任务 "${input.title}" 已在执行中(状态 ${siblingRow.state},指派 ${siblingRow.assigneeId?.slice(0, 8) ?? '?'}),不要重复派发`)
    }
    const { stages, requiredWorkerIds } = extractTaskMode(parent)?.config ?? {}
    if (parent.sessionId && requiredWorkerIds?.length) {
      if (siblings.some(t => !t.supersededByTaskId && t.state === 'FAILED' && requiresManualRetry(t.closeReason))) {
        throw new AppError(409, 'MANUAL_RETRY_REQUIRED', '失败分支须由人工核对已执行的操作，请停止派发并报告阻塞。')
      }
      const missing = unassignedWorkers(requiredWorkerIds, parent.sessionId, siblings)
      const retry = requiredWorkerIds.includes(assigneeId)
        && siblings.find(t => t.assigneeId === assigneeId && t.state === 'FAILED' && !t.supersededByTaskId)
      if (retry && !missing.includes(assigneeId)) {
        throw new AppError(409, 'REPLACEMENT_PENDING', `该成员已有在途任务或正式交付，请核实覆盖关系后用 supersede_task 处置 ${retry.id}，不要改标题重复派发。`)
      }
      if (budget.descendants + 1 + missing.filter(id => id !== assigneeId).length > budget.limits.descendants) {
        throw new AppError(409, 'TASK_QUOTA_EXCEEDED', '须为每个尚未交付且无在途任务的指定成员保留一个名额，当前预算不足。请先核对失败分支与剩余额度。')
      }
    }
    if (stages?.some(stage => stage.assigneeId)) {
      if (siblings.some(row => !row.supersededByTaskId && !TERMINAL_TASK_STATES[row.state as WorkspaceTask['state']])) {
        throw new AppError(409, 'PIPELINE_STAGE_ACTIVE', '上一阶段尚未交付，不能提前派发下一阶段')
      }
      const accepted = siblings.filter(row => row.state === 'COMPLETED').map(row => this.requireTask(row.id))
      const next = this.pendingStages(parent, stages, accepted)[0]
      if (next && (!input.title.includes(next.name) || (next.assigneeId && next.assigneeId !== assigneeId))) {
        throw new AppError(409, 'PIPELINE_STAGE_ORDER', `当前阶段为「${next.name}」，标题须含阶段名，执行人：${next.assigneeId ?? '可用 worker'}`)
      }
    }
    if (parent.state === 'SUBMITTED' || parent.state === 'ASSIGNED') {
      this.transition(parent.id, 'WORKING', parent.assigneeId)
    }
    const child = this.repos.tasks.create({
      channelId: parent.channelId,
      parentId: parent.id,
      assigneeId,
      creatorId: parent.assigneeId,
      title: input.title,
      description: input.description ?? null,
      state: 'ASSIGNED',
      artifacts: this.initialArtifacts(input.parts),
      history: [],
      routeReason: input.routeReason ?? '',
      // Project 上下文必须传播到所有子任务：project-origin 写策略/审计/回溯都依赖它。
      source: parent.source ?? 'channel',
      projectId: parent.projectId ?? null,
      projectWorkItemId: parent.projectWorkItemId ?? null,
      projectAttemptNo: parent.projectAttemptNo ?? null,
      sessionId: parent.sessionId ?? null,
      traceId: parent.traceId ?? '',
      ...issueLeaseFields(0, assigneeId),
    })
    this.deliverTaskMessage({
      channelId: parent.channelId,
      taskId: child.id,
      fromAgentId: parent.assigneeId,
      toAgentId: assigneeId,
      title: input.title,
      description: input.description,
      kind: 'assign',
    })
    // 父任务若非 WAITING 则转 WAITING(等待子任务)
    const freshParent = this.repos.tasks.findById(parent.id)
    if (freshParent && freshParent.state !== 'WAITING') {
      this.transition(parent.id, 'WAITING', parent.assigneeId)
    }
    const created = rowToTask(child)
    this.hooks?.onTaskChange?.({ taskId: created.id, channelId: created.channelId, state: 'ASSIGNED', agentId: assigneeId, task: created })
    return created
  }
}
