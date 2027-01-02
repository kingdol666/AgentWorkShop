/**
 * 任务对象模型 — L1 数据层。
 * 定义任务状态机与任务实体的统一类型(一等公民)。
 * 仅类型定义,无运行时逻辑;供 task engine、repo 与 impl 层共同消费。
 * 权威契约见 docs/superpowers/plans/2026-08-13-agent-workshop-multi-agent.md 核心契约块。
 */
import type { A2AArtifact, A2AMessage } from './a2a'

/** 任务状态机:终态为 COMPLETED / FAILED / CANCELED */
export type TaskState
  = | 'SUBMITTED'
    | 'ASSIGNED'
    | 'WORKING'
    | 'WAITING'
    | 'COMPLETED'
    | 'FAILED'
    | 'CANCELED'

/** 工作区任务:主理人编排与下属执行的最小作业单元 */
export interface WorkspaceTask {
  id: string
  channelId: string
  /** 子任务挂主任务(主理人分解) */
  parentId?: string
  /** Channel root FIFO sequence; only root tasks carry it */
  rootQueueSeq?: number
  /** 当前负责 Agent */
  assigneeId: string
  /** 创建者(lead / 用户) */
  creatorId: string
  title: string
  description?: string
  state: TaskState
  /** 0-100,由 Agent 事件驱动 */
  progress: number
  /** PR19-P1 派生进度（只读面附加，不入库）：叶子 null；父任务=子任务等权终态锚定聚合。 */
  progressDerived?: number | null
  retryCount: number
  /** 作业成果 */
  artifacts: A2AArtifact[]
  /** 执行过程(消息/上报) */
  history: A2AMessage[]
  /** 派发路由理由(koda RouteDecision 借鉴):lead 留痕"为什么派给他" */
  routeReason?: string
  /** 群聊来源身份(仅根任务使用,用于跨标题幂等) */
  sourceChatMessageId?: string
  sourceChatDeliveryId?: string
  /** 终态/关闭原因与持久化 deadline */
  closeReason?: string
  deadlineAt?: string
  /**
   * 可恢复暂停（叠加层，不新增 TaskState）：非空 = 暂停，所有开工/写入路径必须拒绝。
   * 暂停不改 state（WORKING 仍为 WORKING），root queue 继续占位以避免自动推进。
   */
  pausedAt?: string
  pauseReason?: string
  /** 人工恢复次数（不含自动重投；自动恢复另计 auto_resume_count） */
  resumeCount?: number
  /** 不可续期硬上限（所有 root，含 mode）；到期转暂停而非直接 FAILED */
  hardDeadlineAt?: string
  /** 客户端任务幂等键（同 session 内唯一） */
  clientTaskId?: string
  /** Project 层溯源（root 与子任务继承） */
  source?: string
  projectId?: string
  projectWorkItemId?: string
  projectAttemptNo?: number
  /** Session Context：任务归属会话（root/子任务继承） */
  sessionId?: string
  traceId?: string
  /** 显式替代关系:本任务(FAILED/CANCELED 分支)被替代任务覆盖,不再阻塞父任务收口 */
  supersededByTaskId?: string
  /** 执行交接代次(§5.1;每次新分配/重分配 +1,用于拒绝旧 worker 迟到事件) */
  assignmentGeneration?: number
  /** 当前执行租约 id / 持有者 / 起止时间(§2.1) */
  executionLeaseId?: string
  executionLeaseAgentId?: string
  executionLeaseStartedAt?: string
  executionLeaseRevokedAt?: string
  createdAt: string
  updatedAt: string
}

/** 终态判定(COMPLETED / FAILED / CANCELED);membership:TERMINAL_TASK_STATES[state] */
export const TERMINAL_TASK_STATES: Partial<Record<TaskState, true>> = {
  COMPLETED: true,
  FAILED: true,
  CANCELED: true,
}

/**
 * FAILED 任务重派最小回退窗(2026-10-19 实测缺陷修复)。
 *
 * 旧调度器在任务进入 FAILED 的下一 tick 立即 reassign;worker 还没来得及消费新的
 * assign 投递,任务又被下一次重试换发 lease —— 旧投递因「旧执行代次」被丢弃,
 * 三次重试可在 0.4s 内烧完(实测 channel-task-chsmoke* 父任务 CANCELED /
 * CHILD_RETRIES_EXHAUSTED)。留出短回退窗,让新 assign 有机会真正被执行,
 * 失败也才会留下可诊断的回合历史。
 */
export const FAILED_RETRY_BACKOFF_MS = 2000

/** 本轮可能已执行写工具，输出被截断后须由用户确认，不能自动重放。 */
export const AWPI_OUTPUT_LIMIT = 'AWPI_OUTPUT_LIMIT'
/**
 * 模型上下文窗口耗尽（2027-01-02 实机：提示词 + 工具定义 + 一个规划回合到达配置窗口的 96%，
 * pi 按窗口夹紧 max_tokens 到 1，供应商以 length 结束而输出仅 1 token）。与输出截断同样须人工
 * 核对后重试，不自动重放。
 */
export const AWPI_CONTEXT_EXHAUSTED = 'AWPI_CONTEXT_EXHAUSTED'
export const AWPI_REPEATED_TOOL_FAILURE = 'AWPI_REPEATED_TOOL_FAILURE'
export const HARNESS_INSUFFICIENT_QUOTA = 'HARNESS_INSUFFICIENT_QUOTA'

/** 这些失败的前序动作可能已经生效，自动重放既无益也可能重复写入。 */
export function requiresManualRetry(reason: unknown): boolean {
  return reason === AWPI_OUTPUT_LIMIT || reason === AWPI_CONTEXT_EXHAUSTED || reason === AWPI_REPEATED_TOOL_FAILURE || reason === HARNESS_INSUFFICIENT_QUOTA
}

/**
 * 供应商速率限制（普通 429 / too many requests / throttling）：可按退避重试，与额度耗尽
 * （insufficient_quota，由 quotaFailure 收口）和鉴权失败（401/403）严格区分。
 * 修复前限流原文含 "api_key: …" 会被 auth 正则命中，连续三次即触发熔断。
 */
export function isRateLimitFailure(status: number | null | undefined, message: string): boolean {
  if (status === 429) return true
  return /(?:^|\D)429(?!\d)|rate[_ ]?limit|too many requests|throttl/i.test(message)
}

const CREDENTIAL_PAIR = /\b(api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret|authorization|bearer)\s*[:=]\s*["']?[A-Za-z0-9._-]{8,}/gi
const BEARER_SCHEME = /\bBearer\s+[A-Za-z0-9._-]{8,}/gi

/**
 * 供应商错误文本去标识：限流/鉴权错误常回显密钥标识、token 或 Authorization 头。
 * 只替换凭据值本身，保留可核对的错误类别与原文其余部分（任务 history / 事件 / 日志共用）。
 */
export function redactProviderError(text: string): string {
  return text.replace(CREDENTIAL_PAIR, '$1:[redacted]').replace(BEARER_SCHEME, 'Bearer [redacted]')
}

/** FAILED 任务是否已过重派回退窗(updatedAt 不可解析时放行,避免历史数据永久卡死) */
export function failedRetryReady(task: { updatedAt: string, closeReason?: string }, now = Date.now()): boolean {
  if (requiresManualRetry(task.closeReason)) return false
  const at = Date.parse(task.updatedAt)
  return !Number.isFinite(at) || now - at >= FAILED_RETRY_BACKOFF_MS
}

/**
 * 单 Agent 任务队列视图(每个 AgentRuntime 自己的任务管理系统)。
 * DB tasks 表是唯一事实源;本视图为派生只读投影,不持有第二份状态:
 *  - queued:待执行队列(FIFO,createdAt ASC;含 SUBMITTED/ASSIGNED)
 *  - current:执行中任务(WORKING;空闲时 undefined)
 *  - completed:已完成任务(COMPLETED)
 *  WAITING(已分解等待子任务)不计入 queued——它由子任务推进,不由本 agent 主动执行。
 */
export interface AgentTaskQueueView {
  agentId: string
  channelId: string
  queued: WorkspaceTask[]
  current?: WorkspaceTask
  completed: WorkspaceTask[]
}

/**
 * 根任务队列视图(§2.2)。后端统一派生 —— 前端不得自行推导 active root,
 * 否则前后端会对「谁在跑」给出相反结论。
 */
export interface RootQueueView {
  activeRootId: string | null
  activeRoot: WorkspaceTask | null
  /** 排队中的 roots(不含 active);`position` 从 2 起,1 恒为 active */
  queuedRoots: Array<{ task: WorkspaceTask, position: number }>
  /** 已终态 root 计数 */
  completedRoots: number
  activeRootCount: number
  queuedRootCount: number
}

/** harness 上下文用量快照(omp harness 有;进程内 harness 无 → 字段缺省) */
export interface AgentContextStats {
  /** 最近已知上下文 tokens(≈ prompt 规模) */
  usedTokens: number
  /** 模型上下文窗口(未知为 null,percent 同为 null) */
  contextWindow: number | null
  /** 占窗口比例 0-1(窗口未知为 null) */
  percent: number | null
  /** harness 正在压缩会话 */
  compacting: boolean
}

export interface SupervisionAttemptView {
  attemptId: string | null
  /** 归属(§2.3 channel_id / lead_agent_id;前端展示与审计) */
  channelId?: string
  leadAgentId?: string
  state: 'IDLE' | 'RUNNING' | 'WATCHDOG_SIGNALED' | 'WAITING_FOR_RESULT' | 'DECISION_APPLIED' | 'ABORT_REQUESTED' | 'ABORTED'
  startedAt: string | null
  watchdogAt: string | null
  /** 监督回合落定时刻(§2.3 completed_at) */
  completedAt?: string | null
  /** 本轮决策依据的快照修订号(= 调度 tick;§2.3 snapshot_revision) */
  snapshotRevision?: number | null
  activeRootId: string | null
  watchdogCount: number
  /** 最近一次 watchdog/监督信号时刻(§2.3 last_signal_at) */
  lastSignalAt?: string | null
  /** 最近一次 Lead 决策类型 wait|guide|reassign|cancel|complete|…(§2.3/§8「Lead 最后决策」) */
  lastDecisionKind?: string | null
}

/**
 * Harness 连续性租约只读 DTO(§2.4)。
 * 只暴露观测字段 —— 不含凭据、不含内部 prompt;`continuityMode` 来自 registry,
 * 一次性 CLI 如实标 `per_turn`,平台不虚假承诺同进程复用。
 */
export interface HarnessContinuityView {
  leaseId: string
  agentId: string
  channelId: string
  harness: string
  continuityMode: 'persistent' | 'per_turn'
  /** harness 子进程 pid(进程内引擎为 null) */
  pid: number | null
  /** harness 会话/线程身份(§2.4 session_id / thread_id;未探测到为 null) */
  sessionId: string | null
  /** 本租约内进程/会话被复用的回合数(§11 harness_reuse_count) */
  reuseCount: number
  /** 当前仍持有的非终态任务(§6.1 卸载闸门依据) */
  activeTaskIds: string[]
  startedAt: string
  lastUsedAt: string
  /** 空闲宽限到期时刻(此刻之前即便 idle 也不卸载) */
  idleGraceUntil: string | null
  /** 最近一次 Harness 重建原因(§6.2 last_restart_reason) */
  lastRestartReason: string | null
  lastRestartAt: string | null
  /** 本租约生命周期内重建次数 */
  restartCount: number
  /** 按原因聚合的重启计数(§11 harness_restart_count_by_reason) */
  harnessRestartCounts: Record<string, number>
}

/** Agent 实时状态视图(状态管理机制:idle/busy/stopped + 队列上下文) */
export interface AgentStatusView {
  agentId: string
  channelId: string
  role: 'lead' | 'worker'
  name: string
  state: 'idle' | 'busy' | 'stopped'
  /** 执行中的任务 id(空闲时 null) */
  currentTaskId: string | null
  /** 执行中任务的标题(空闲时 null;lead 观察 worker 在干什么,不必去翻任务表) */
  currentTaskTitle: string | null
  /** 执行中任务的进度 0-100(空闲/未上报进度时 null;lead 据此判断 worker 是否在推进) */
  currentTaskProgress: number | null
  /** 待执行队列长度(实时) */
  queuedCount: number
  /** 已完成任务数 */
  completedCount: number
  /** harness 上下文用量(omp 有;进程内 harness/未知时缺省) */
  context?: AgentContextStats
  supervision?: SupervisionAttemptView
  /** Harness 连续性租约(§2.4/§8;只读观测面) */
  continuity?: HarnessContinuityView
  /** 平台会话归属（session clone 非空；频道基础成员为空） */
  sessionId?: string | null
}
