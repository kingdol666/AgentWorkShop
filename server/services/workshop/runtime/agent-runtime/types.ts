/**
 * AgentRuntime 的依赖类型与对外 DTO(原 server/services/workshop/runtime/agent-runtime.ts 顶部模块级类型声明)。纯类型。
 */
import type { A2AArtifact, A2AMessage, Part } from '../../types/a2a'
import type { AgentContextStats, AgentStatusView, AgentTaskQueueView, HarnessContinuityView, SupervisionAttemptView, TaskState, WorkspaceTask } from '../../types/task'
import type { AgentEvent, AgentWorkspace } from '../../agents/agent-interface'

export interface RuntimeSessionContext {
  id: string
  block: string
  summary: string
  updatedAt: string
  turnCount: number
}

export interface TaskEventTask extends Pick<WorkspaceTask, 'pausedAt' | 'pauseReason' | 'resumeCount'> {
  id: string
  title?: string
  parentId?: string
  rootQueueSeq?: number
  assigneeId?: string
  progress?: number | null
  routeReason?: string
  closeReason?: string
  deadlineAt?: string
  retryCount?: number
  createdAt: string
  /** 会话归属（会话驱动任务线；频道级历史任务为 null/缺省） */
  sessionId?: string | null
  artifacts?: unknown[]
}

export interface ChannelBus {
  /** AgentEvent 流式广播:所有 harness 的统一事件出口(自定义协议流) */
  emit(event: AgentEvent, source: A2AMessage): void
  /** 订阅 AgentEvent 流(monitor/WS 消费);返回退订函数 */
  onEvent(fn: (event: AgentEvent, source: A2AMessage) => void): () => void
  /** 任务事件通知(状态迁移/进度变化;由 TaskEngine hooks 统一触发;task = 源头视图) */
  notifyTask(e: { taskId: string, state?: TaskState, progress?: number, agentId?: string, task?: TaskEventTask, artifactName?: string, reassignFrom?: string, reason?: string }): void
  onTaskEvent(fn: (e: { taskId: string, state?: TaskState, progress?: number, agentId?: string, task?: TaskEventTask, artifactName?: string, reassignFrom?: string, reason?: string }) => void): () => void
  /**
   * 成员状态通知(idle/busy/stopped + 队列上下文;AgentRuntime 转换处触发,事件驱动无轮询)。
   * currentTaskId/currentTaskTitle/currentTaskProgress/queuedCount/completedCount
   * 为增量字段:实时状态追踪的完整视图(lead 观察 worker 进度,防"在跑但无信号")。
   */
  notifyAgent(e: {
    agentId: string
    state: 'idle' | 'busy' | 'stopped'
    currentTaskId?: string | null
    currentTaskTitle?: string | null
    currentTaskProgress?: number | null
    queuedCount?: number
    completedCount?: number
    /** harness 上下文用量(omp 有;进程内 harness 缺省) */
    context?: AgentContextStats | null
    supervision?: SupervisionAttemptView
    /** Harness 连续性租约(§2.4/§8) */
    continuity?: HarnessContinuityView
    /** 平台会话归属（session clone 非空） */
    sessionId?: string | null
  }): void
  onAgentStatus(fn: (e: {
    agentId: string
    state: 'idle' | 'busy' | 'stopped'
    currentTaskId?: string | null
    currentTaskTitle?: string | null
    currentTaskProgress?: number | null
    queuedCount?: number
    completedCount?: number
    context?: AgentContextStats | null
    supervision?: SupervisionAttemptView
    continuity?: HarnessContinuityView
    sessionId?: string | null
  }) => void): () => void
  /** channel 内消息投递通知(route 汇流点触发;AEP a2a.message 事件源) */
  notifyMessage(message: A2AMessage): void
  onMessage(fn: (message: A2AMessage) => void): () => void
  /** 团队成员增/改/删通知(lead 自主管理或用户 REST;AEP agent.member 事件源) */
  notifyMember(e: MemberChangeEvent): void
  onMemberEvent(fn: (e: MemberChangeEvent) => void): () => void
  /**
   * v17 群聊事件通知(chat.message / chat.delivery.status / chat.member / chat.settings)。
   * 群聊事件**必须**走 channel 流(publish → seq/环形缓冲/落库/重放),
   * 因此这里只做"投递到频道总线",不涉及用户定向 —— 用户定向通知走 user-notification-hub。
   */
  notifyChat?(e: { type: string, payload: unknown }): void
  onChatEvent?(fn: (e: { type: string, payload: unknown }) => void): () => void
  /** 记忆写入通知(策展/主动沉淀;AEP memory.saved 事件源) */
  notifyMemory(e: { agentId: string, scope: 'private' | 'shared', title: string, dedupKey: string, sessionId?: string | null }): void
  onMemoryEvent(fn: (e: { agentId: string, scope: 'private' | 'shared', title: string, dedupKey: string, sessionId?: string | null }) => void): () => void
  wakeScheduler(): void
}

/** 团队成员变更事件(lead 执行中自主管理成员或用户 REST 操作;AEP agent.member 载荷) */
export interface MemberChangeEvent {
  op: 'added' | 'updated' | 'removed'
  agentId: string
  name: string
  role: 'lead' | 'worker'
  harness: string
  enabled?: number
  /** 实例 config(含 systemPromptPrefix 场景提示词;added/updated 时携带,removed 可空) */
  config?: Record<string, unknown>
  /** 操作发起方:'lead:<agentId>' 或 'user' */
  by: string
  reason?: string
  /** 平台会话归属（session clone 变更非空） */
  sessionId?: string | null
}

/** Parts → 纯文本(text 片段拼接;记忆召回查询与回复收集共用) */
export interface TaskEngine {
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
    sessionId?: string | null
    traceId?: string
  }): WorkspaceTask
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
    sessionId?: string | null
    traceId?: string
  }): { task: WorkspaceTask, created: boolean }
  rootQueue(channelId: string): { activeRoot: WorkspaceTask | null, queuedRoots: WorkspaceTask[], completedRoots: WorkspaceTask[] }
  activeRootOf(channelId: string): WorkspaceTask | null
  dispatch(
    parent: WorkspaceTask,
    input: { assigneeId: string, title: string, description?: string, parts?: Part[], routeReason?: string },
  ): WorkspaceTask
  transition(taskId: string, state: TaskState, by: string): WorkspaceTask
  applyEvent(taskId: string, event: AgentEvent, fence?: { generation?: number | null, leaseId?: string | null }): void
  /** §5.1 执行代次栅栏:事件是否属于任务当前 assignment(无栅栏/无 lease → 放行) */
  assertAssignmentFence(taskId: string, fence?: { generation?: number | null, leaseId?: string | null }): boolean
  /** Block held legacy task trees and roots behind them. */
  isLegacyRecoveryBlocked(taskId: string): boolean
  hasLegacyRecoveryHold(channelId: string): boolean
  /** 运维处置面:恢复保留清单(含树内消息计数)与显式释放(审计留痕,不自动重放) */
  listLegacyRecoveryHolds(): Array<{ taskId: string, channelId: string, assigneeId: string, title: string, state: string, closeReason: string, createdAt: string, messages: { pending: number, consuming: number, dead: number } }>
  disposeLegacyRecoveryHold(taskId: string, actor: { id: string, name?: string }, note?: string): { released: string[], requeued: number, unblockedPending: number }
  list(channelId: string): WorkspaceTask[]
  get(taskId: string): WorkspaceTask | undefined
  complete(taskId: string, artifacts?: A2AArtifact[]): WorkspaceTask
  /** 显式替代:FAILED/CANCELED 分支被 replacement 覆盖(父任务收口前置处置;整改计划 2026-10-30 阶段1) */
  supersede(taskId: string, replacementTaskId: string, by: string, reason?: string): WorkspaceTask
  reassign(taskId: string, toAgentId: string, reason?: string): WorkspaceTask
  /** §5.2 运行中重分配(WORKING/WAITING;撤销旧 lease + generation+1 + 新 assign) */
  reassignRunning(taskId: string, toAgentId: string, by: string, reason?: string): { task: WorkspaceTask, previousAssigneeId: string }
  /** 修改待执行任务(title/description)+ 刷新 assignee 队列投递 */
  updateTask(taskId: string, patch: { title?: string, description?: string }, by: string): WorkspaceTask
  cancel(taskId: string, by: string, reason?: string): WorkspaceTask
  cancelTree(taskId: string, by: string, reason?: string): WorkspaceTask[]
  pauseTaskTree(taskId: string, by: string, reason?: string): WorkspaceTask[]
  resumeTask(taskId: string, by: string): WorkspaceTask
  timeoutTree(taskId: string, by: string, reason?: string): WorkspaceTask[]
  /** 刷新根任务执行预算（入场/审批宽限/按进度续期；只更新 deadline，不改状态） */
  refreshDeadline?(taskId: string, deadlineAt: string): WorkspaceTask
  onChildCompleted(child: WorkspaceTask): void
  /** 断线重连重投:非终态任务无 pending assign 时向 assignee 重发(restore 用) */
  redeliverAssign(taskId: string): WorkspaceTask
  /** 周期对账自动恢复：换 generation/lease 后重投（不计人工 resume_count） */
  autoReissueAssign(taskId: string, by: string, reason?: string): WorkspaceTask
  /** 单 agent 任务队列视图(待执行 FIFO / 执行中 / 已完成) */
  queueViewOf(channelId: string, agentId: string): AgentTaskQueueView
  /** 批量队列视图(一次查询聚合全 channel;调度快照热路径) */
  queueViewsOf(channelId: string): Map<string, AgentTaskQueueView>
  /** 批量队列视图 lite 版(元数据投影,免 artifacts/history 大列解析;调度快照热路径) */
  queueViewsOfLite(channelId: string): Map<string, AgentTaskQueueView>
  /** 任务列表 lite 版(元数据投影;调度决策/规则引擎仅消费 id/state/parent/进度/标题) */
  listLite(channelId: string): WorkspaceTask[]
  /** 调度监督快照(轻量元数据 + 有界已完成 worker 交付物)。 */
  listForSupervision(channelId: string, leadAgentId: string): WorkspaceTask[]
}

/**
 * AgentRuntime 的结构契约(ChannelRuntime/SchedulerLoop 消费的最小接口)。
 */
export interface AgentRuntimeLike {
  readonly agentId: string
  readonly role: 'lead' | 'worker'
  readonly agentKind?: string
  readonly channelId: string
  readonly name: string
  /** 投递消息;返回 false = 信箱已关闭(停机窗口),调用方必须如实上报未送达 */
  enqueue(message: A2AMessage): boolean
  getState(): 'idle' | 'busy' | 'stopped'
  /** 实时状态视图(idle/busy/stopped + 当前任务 + 队列长度) */
  getStatus(): AgentStatusView
  /** 本 agent 的任务队列视图(待执行 FIFO / 执行中 / 已完成) */
  getQueueView(): AgentTaskQueueView
  abortCurrent(reason?: string): void
  /** 仅中止仍在执行指定任务的当前 run;不影响其它任务或 supervise 回合 */
  abortTask?(taskId: string): boolean
  wakeMailbox(): void
  stop(): Promise<void>
  /** 平台侧合成事件出口(如 SchedulerLoop 汇总成果);转发 ChannelBus.emit 走统一事件流 */
  emitExternal(event: AgentEvent, fromAgentId?: string): void
  /** 当前监督尝试状态(用于 watchdog/UI/审计) */
  getSupervisionStatus?(): SupervisionAttemptView
  /** 实时消息注入:busy 时通过 impl.steer 注入 omp 会话;idle 时入 mailbox 队列 */
  injectSteer(message: A2AMessage): void
  /** Agent 能力面(调度器执行成员管理决策用;AgentRuntime 始终提供) */
  readonly workspace?: AgentWorkspace
}
