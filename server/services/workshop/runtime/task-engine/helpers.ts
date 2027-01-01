/**
 * TaskEngine 的模块级纯工具/常量(原 server/services/workshop/runtime/task-engine.ts 类外声明,含类体之后与类无关的部分)。
 */
import type { A2AArtifact, A2AMessage } from '../../types/a2a'
import type { TaskMetaRow } from '../../db/task.repo'
import type { TaskRow } from '../../db/database'
import type { TaskState, WorkspaceTask } from '../../types/task'
import { createLogger } from '../../logger'
import { parseJson } from '../../db/database'

export const log = createLogger('workshop.task-engine')

/** 状态机合法迁移表(§2.2);终态(COMPLETED/FAILED/CANCELED)不在表中 → 不可迁移
 *  例外:WAITING/SUBMITTED(父任务等待子任务合并)→ COMPLETED 属于正常闭环
 *  (触发条件=全部子任务终态;由 complete() 的 done-check 闸门兜底校验)。
 *  SUBMITTED → COMPLETED 修复 goal 父任务死锁:lead 派出子任务但从未显式开跑父任务时,
 *  子任务全部终态后父任务在 SUBMITTED 上永久悬挂(调度器 dispatch 规则要求无子任务、
 *  收口规则只认 WAITING/WORKING,三面都不接) */
export const TRANSITIONS: Record<TaskState, TaskState[]> = {
  SUBMITTED: ['WORKING', 'ASSIGNED', 'COMPLETED', 'CANCELED'],
  // ASSIGNED → COMPLETED:mock/rpc worker 无运行时消费 assign(任务永远停在 ASSIGNED),
  // 交付即视同接取 —— 与 SUBMITTED/WAITING → COMPLETED 的 mock 闭环例外同一口径。
  ASSIGNED: ['WORKING', 'COMPLETED', 'CANCELED'],
  WORKING: ['WAITING', 'COMPLETED', 'FAILED', 'CANCELED'],
  WAITING: ['WORKING', 'COMPLETED', 'CANCELED'],
  FAILED: ['ASSIGNED', 'CANCELED'],
  COMPLETED: [],
  CANCELED: [],
}

/** 框架过程工件：harness 回合终态 `output` 与平台 `goal-summary` 不是交付证据。
 *  `input` 是任务输入快照；`output` 只是模型最终文本的镜像，可能只是等待/进度说明
 *  （R63-3 实机：正文写“仍在执行中，等待 HITL 回执注入”却被当交付物隐式收口）。 */
const FRAMEWORK_ARTIFACT_NAMES = new Set(['input', 'output', 'goal-summary', 'file-delivery'])

export function isSubstantiveTaskArtifact(a: Pick<A2AArtifact, 'name' | 'parts'>): boolean {
  const name = typeof a.name === 'string' ? a.name : ''
  if (FRAMEWORK_ARTIFACT_NAMES.has(name)) return false
  return (a.parts ?? []).some(p => ('text' in p ? p.text.trim().length > 0 : true))
}

/** 行 → 域对象:JSON 列展开(artifacts_json → artifacts,history_json → history) */
export function rowToTask(row: TaskRow): WorkspaceTask {
  return {
    id: row.id,
    channelId: row.channelId,
    parentId: row.parentId ?? undefined,
    rootQueueSeq: row.rootQueueSeq ?? undefined,
    assigneeId: row.assigneeId,
    creatorId: row.creatorId ?? '',
    title: row.title,
    description: row.description ?? undefined,
    state: row.state as TaskState,
    progress: row.progress,
    retryCount: row.retryCount,
    artifacts: parseJson<A2AArtifact[]>(row.artifactsJson, []),
    history: parseJson<A2AMessage[]>(row.historyJson, []),
    routeReason: row.routeReason || undefined,
    sourceChatMessageId: row.sourceChatMessageId || undefined,
    sourceChatDeliveryId: row.sourceChatDeliveryId || undefined,
    closeReason: row.closeReason || undefined,
    deadlineAt: row.deadlineAt || undefined,
    pausedAt: row.pausedAt || undefined,
    pauseReason: row.pauseReason || undefined,
    resumeCount: row.resumeCount ?? 0,
    hardDeadlineAt: row.hardDeadlineAt || undefined,
    clientTaskId: row.clientTaskId || undefined,
    source: row.source,
    projectId: row.projectId || undefined,
    projectWorkItemId: row.projectWorkItemId || undefined,
    projectAttemptNo: row.projectAttemptNo ?? undefined,
    sessionId: row.sessionId ?? undefined,
    traceId: row.traceId || undefined,
    supersededByTaskId: row.supersededByTaskId || undefined,
    assignmentGeneration: row.assignmentGeneration ?? 0,
    executionLeaseId: row.executionLeaseId || undefined,
    executionLeaseAgentId: row.executionLeaseAgentId || undefined,
    executionLeaseStartedAt: row.executionLeaseStartedAt || undefined,
    executionLeaseRevokedAt: row.executionLeaseRevokedAt || undefined,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

/** 元数据行 → 域对象:免 JSON 大列解析(artifacts/history 置空,仅供调度快照/队列视图消费) */
export function rowToTaskLite(row: TaskMetaRow): WorkspaceTask {
  return {
    id: row.id,
    channelId: row.channelId,
    parentId: row.parentId ?? undefined,
    rootQueueSeq: row.rootQueueSeq ?? undefined,
    assigneeId: row.assigneeId,
    creatorId: row.creatorId ?? '',
    title: row.title,
    description: row.description ?? undefined,
    state: row.state as TaskState,
    progress: row.progress,
    retryCount: row.retryCount,
    artifacts: [],
    history: [],
    routeReason: row.routeReason || undefined,
    sourceChatMessageId: row.sourceChatMessageId || undefined,
    sourceChatDeliveryId: row.sourceChatDeliveryId || undefined,
    closeReason: row.closeReason || undefined,
    deadlineAt: row.deadlineAt || undefined,
    pausedAt: row.pausedAt || undefined,
    pauseReason: row.pauseReason || undefined,
    resumeCount: row.resumeCount ?? 0,
    hardDeadlineAt: row.hardDeadlineAt || undefined,
    clientTaskId: row.clientTaskId || undefined,
    source: row.source,
    projectId: row.projectId || undefined,
    projectWorkItemId: row.projectWorkItemId || undefined,
    projectAttemptNo: row.projectAttemptNo ?? undefined,
    sessionId: row.sessionId ?? undefined,
    traceId: row.traceId || undefined,
    supersededByTaskId: row.supersededByTaskId || undefined,
    assignmentGeneration: row.assignmentGeneration ?? 0,
    executionLeaseId: row.executionLeaseId || undefined,
    executionLeaseAgentId: row.executionLeaseAgentId || undefined,
    executionLeaseStartedAt: row.executionLeaseStartedAt || undefined,
    executionLeaseRevokedAt: row.executionLeaseRevokedAt || undefined,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

/** 任务执行历史上限(applyEvent 整列重写模型下的写放大有界化) */
export const TASK_HISTORY_CAP = 200

/** 人工 resume 上限(超过则只允许完成/终止/新建，防无限恢复) */
export const MAX_TASK_RESUME = 3
