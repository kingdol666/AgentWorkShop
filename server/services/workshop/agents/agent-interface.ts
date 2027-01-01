/**
 * Agent 接口层 — harness 无关统一契约。
 * 定义 Agent 元信息、运行请求/上下文、事件流、调度快照与决策、以及所有 harness impl 必须实现的 AgentInterface。
 * 仅类型定义,无运行时逻辑;供运行时层(runtime)、调度层(scheduler)与 impl 层共同消费。
 * 权威契约见 docs/superpowers/plans/2026-08-13-agent-workshop-multi-agent.md 核心契约块。
 */
import type { A2AMessage, A2AArtifact, A2AError, ChannelMail, Part } from '../types/a2a'
import type { WorkspaceTask, AgentTaskQueueView, AgentStatusView, AgentContextStats } from '../types/task'
import type { ExecutionScope } from './execution-scope'
import type { AgentPrefabBinding, AgentPrefabSelector } from '../agent-prefabs/types'
import type { AgentProcessPhase, AssistantDeltaIdentity, AssistantMessageIdentity } from '@/shared/workshop-protocol'

export interface CreateTeamMemberInput {
  name: string
  harness?: string
  config?: Record<string, unknown>
  templateId?: string
  prefab?: AgentPrefabSelector
  reason?: string
}

export interface UpdateTeamMemberPatch {
  name?: string
  config?: Record<string, unknown>
  enabled?: number
  /** Omit to preserve; null to detach; an explicit selector is rejected if already bound. */
  prefab?: AgentPrefabSelector | null
  /** Required when prefab is null; stale generations fail closed. */
  expectedBindingVersion?: string
  reason?: string
}

/** Caller-relative team roster; no tokens, configs or prefab slot values. */
export interface TeamMemberView extends Pick<AgentInfo, 'id' | 'name' | 'role' | 'harness' | 'enabled'> {
  prefabBinding: Pick<AgentPrefabBinding, 'prefabId' | 'revision' | 'contentHash'> | null
  prefabBindingVersion: string | null
  manageable: boolean
  protected: boolean
}

/** Agent 元信息:Channel 内成员声明(hook harness 类型与配置) */
export interface AgentInfo {
  id: string
  channelId: string
  name: string
  harness: string
  role: 'lead' | 'worker'
  /** 'channel_agent' | 'project_leader'（Project 层标识；不改变 role 语义） */
  agentKind?: string
  config: Record<string, unknown>
  token?: string
  /** 实例启停(1 启用 / 0 禁用;模板视图无此字段) */
  enabled?: number
  /** 来源 Agent 模板 id(成员实例专有;手工创建的成员为 null)。
   *  Agent↔工业节点绑定必须以实例 id 为主体,调用方靠它把模板映射到已部署实例。 */
  templateId?: string | null
  /** 当前成员固定的 AgentPrefab binding（null/缺省 = legacy 成员） */
  prefabBinding?: AgentPrefabBinding | null
  /** Opaque binding-only generation for stale-safe clear; never contains slot values. */
  prefabBindingVersion?: string | null
  /** 平台会话归属（session clone 非空；频道基础成员为空） */
  sessionId?: string | null
  /** clone 对应的基础成员 id（base 成员为空） */
  cloneOfAgentId?: string | null
  /** 会话内身份（session clone；base 成员为空）。lead clone 用它在会话内获得 lead 工具/提示，频道角色仍为 worker。 */
  sessionRole?: 'lead' | 'worker' | null
}

/** 运行请求:平台向 Agent 投递的一次消息输入 */
export interface AgentRunRequest {
  /** A2A 消息;任务类消息携带 taskId + metadata['x-aw-task-kind'] */
  message: A2AMessage
  taskId?: string
  /** = channelId */
  contextId: string
  fromAgentId: string | null
  toAgentId: string | null
  /** 平台记忆系统装配的历史上下文块(可选;harness 自主决定是否注入 prompt) */
  memory?: string
  /** Session Context：当前回合的会话身份与已格式化上下文块（profile 标注装配档位） */
  session?: { id: string, block: string, profile?: 'full' | 'brief' }
}

/** Agent 自主作业能力面(MCP 工具子集,进程内直调) */
export interface AgentWorkspace {
  /** 列出本 Channel 同事 */
  listAgents(): Promise<AgentInfo[]>
  /**
   * (可选)广播目标面:会话成员只投本会话最终实例，基础成员可作频道级广播。
   * 未实现时调用方回退 `listAgents()`(测试替身/单实现不破)。
   */
  listBroadcastTargets?(senderAgentId: string): Promise<AgentInfo[]>
  /**
   * (仅 lead)把一次**人类请求**升级为可追踪的根任务,归属 Lead 自己。
   *
   * 为什么需要它:`dispatch_task` 强制要求 `parent_task_id`,因此从**群聊**收到的
   * 专业请求原先无法被拆解 —— Lead 只能回一句话,或干等人类另去"任务"入口再提交一次。
   * 有了本方法,Lead 可以把群聊里的一句需求登记成根任务,再按需 dispatch 子任务、
   * 逐项验收、以有序总结 complete 根任务,最后把结论回给提问者。
   *
   * 语义:创建 SUBMITTED 根任务(assignee = 调用方 lead 自己,creator = lead),
   * **不**向自己投递 assign 消息(lead 正在回合内,无需自我唤醒;后续由调度器按
   * "lead 名下未规划根任务"触发 supervise 继续分解或直接作答)。
   */
  submitTask(input: { title: string, description?: string, parts?: Part[], sourceChatMessageId?: string, sourceChatDeliveryId?: string, budgetMinutes?: number }): Promise<WorkspaceTask>
  /** 任务分发(仅 lead;创建子任务并指派) */
  dispatchTask(input: { parentTaskId?: string, assigneeId: string, title: string, description?: string, parts?: Part[], routeReason?: string }): Promise<WorkspaceTask>
  /** 查看同 Channel 任务列表(含同事) */
  listTasks(): Promise<WorkspaceTask[]>
  /** 查看指定任务详情 */
  getTask(taskId: string): Promise<WorkspaceTask>
  /** 上报进度/成果 */
  reportTask(input: { taskId: string, progress?: number, artifact?: A2AArtifact, message?: string }): Promise<WorkspaceTask>
  /** (lead 内部)监督回合的工具事件落任务历史;不走进度上报面,不对 REST/MCP 开放 */
  recordSupervisionHistory(input: { taskId: string, message: string }): Promise<WorkspaceTask>
  /** 完成任务 */
  completeTask(taskId: string, artifacts?: A2AArtifact[]): Promise<WorkspaceTask>
  /** (lead)显式替代:把 FAILED/CANCELED 子任务分支标记为被 replacement 覆盖(收口前置处置) */
  supersedeTask(taskId: string, replacementTaskId: string, reason?: string): Promise<WorkspaceTask>
  /** 查看自己的任务队列(待执行 FIFO / 执行中 / 已完成)——每个 agent 自己的任务管理系统 */
  myQueue(): Promise<AgentTaskQueueView>
  /** (lead)全员状态 + 队列总览:统一调度与最优调配的观察面 */
  queueOverview(): Promise<AgentStatusView[]>
  /** (lead/creator)修改待执行任务(title/description;执行中/终态拒绝) */
  updateTask(taskId: string, patch: { title?: string, description?: string }): Promise<WorkspaceTask>
  /** (lead)重新指派任务:待执行(SUBMITTED/ASSIGNED)或 FAILED 可调配到其他 worker */
  reassignTask(taskId: string, toAgentId: string): Promise<WorkspaceTask>
  /** 取消任务 */
  cancelTask(taskId: string): Promise<WorkspaceTask>
  /** 点对点发消息给同事 */
  sendMessage(input: { toAgentId: string, parts: Part[], metadata?: Record<string, unknown> }): Promise<A2AMessage>
  /**
   * (仅 lead)跨 Channel 点对点:直投目标 channel 的 lead mailbox(沿用 mailbox/route 机制)。
   * 权限:发送方必须是本 channel 的 lead;目标 channel 与本 channel 须同主且启用、有 lead。
   */
  sendCrossChannelMessage(input: { toChannelId: string, parts: Part[], requireReply?: boolean, inReplyTo?: string }): Promise<{
    messageId: string
    toChannelId: string
    toChannelName: string
    toLeadAgentId: string
  }>
  /** (仅 lead)其他团队概览:同主其余 channel 的场景任务(进行中/近期完成)——跨团队协同的观察面。
   *  同步返回:唯一实现(manager.listOtherTeamsOverview)与工具桥直调方(manager.invokeAgentWorkspaceTool)均按数组消费;
   *  声明为 Promise 会与实现漂移(await 同步值仍合法,故异步消费方不受影响)。 */
  listOtherTeams(): Array<{
    channelId: string
    name: string
    description: string
    leadName: string | null
    /** 团队共享域知识量(>0 表示有可检索的作业结论) */
    sharedMemories: number
    activeTasks: Array<{ id: string, title: string, state: string }>
    recentCompleted: Array<{ title: string }>
  }>
  /**
   * 跨 Channel 共享记忆检索(**仅 Leader**;其他 Channel 的 __team__ 公共域,只读)。
   * §7.4:DTO 必须自描述来源 Channel / root / task / 时间 / 可见性。
   */
  searchOtherTeamsMemory(input: { query: string, limit?: number }): Array<{
    channelId: string
    channelName: string
    title: string
    content: string
    importance: number
    createdAt: string
    taskId?: string | null
    rootId?: string | null
    visibility?: 'channel-shared' | 'private' | 'cross-channel'
  }>
  /**
   * 拒绝指派给自己的任务(能力/范畴不匹配):任务置 FAILED(调度器改派他人),
   * 并向派发方(任务创建者,缺省 channel lead)回执拒绝原因。
   */
  refuseTask(taskId: string, reason: string): Promise<{ task: WorkspaceTask, notifiedTo: string | null }>
  /** 拉取自己 mailbox 未消费消息 */
  pollMailbox(limit?: number): Promise<A2AMessage[]>
  /** 长轮询只读快照。运行时附带不可序列化的同步认领函数，调用者仅可展示成功认领的消息。 */
  waitMailbox(limit?: number, waitMs?: number): Promise<A2AMessage[] & { claimForTurn?: () => A2AMessage[] }>
  /** 确认消费自己 mailbox 的协作消息(读即取;任务指派不经此确认,由执行循环处理) */
  ackMailbox(messageIds: string[]): Promise<void>
  /** (lead)Channel 邮件全览:全部 agent 间消息(含已消费),按时间倒序;可选按参与方过滤 */
  listMail(opts?: { limit?: number, agentId?: string }): Promise<ChannelMail[]>
  /**
   * 记忆按需抓取(search_memory 工具桥):混合检索(FTS+向量)本人私有域 + Channel 公共域。
   * scope: auto=私有+公共(默认;sessionId 命中加分) / private / shared / session=仅当前会话行;
   * sessionId = 运行时当前会话(工具桥注入)。返回结构化片段(综合分排序)。
   */
  recallMemory(input: {
    query: string
    scope?: 'auto' | 'private' | 'shared' | 'session'
    limit?: number
    sessionId?: string | null
    /** RSI 作用域上下文(WP-A3):缺省按频道产线绑定自动解析 */
    scopeContext?: { lineId?: string | null, productId?: string | null }
    /** 批次 K：as-of 回看（ISO；缺省=当前） */
    asOf?: string | null
  }): Promise<Array<{
    id: string
    kind: string
    title: string
    content: string
    importance: number
    createdAt: string
    score: number
    source: 'private' | 'shared'
    /** §7.4 来源定位:Channel / root / task / session / 可见性 */
    channelId?: string
    taskId?: string | null
    sessionId?: string | null
    rootId?: string | null
    visibility?: 'channel-shared' | 'private' | 'cross-channel'
    /** RSI 经验元信息(WP-A3;非经验行带默认值) */
    outcome?: string
    status?: string
    scopeKind?: string
    scopeKey?: string
  }>>
  /**
   * 记忆主动沉淀(save_memory 工具桥):Agent 作业中总结的可复用经验/结论。
   * scope='private' → 本人记忆库;scope='shared' → Channel 公共记忆域(全员可检索);
   * sessionId 给定时记忆带会话作用域(session 档检索可命中)。
   */
  saveMemory(input: {
    title: string
    content: string
    importance?: number
    scope: 'private' | 'shared' | 'line' | 'global'
    dedupKey?: string
    sessionId?: string | null
    /** line/global 经验条目的证据锚点(WP-A4;必填,否则拒绝) */
    taskId?: string | null
  }): Promise<{ scope: 'private' | 'shared' | 'line' | 'global', dedupKey: string }>
  /**
   * 改进提案读面（WP-D2；只读）：本 channel 的「带证据候选」（改配方/入知识/补 runbook）。
   * 执行永远走各自 HITL 工具，本方法不产生任何写动作。
   */
  listImprovementProposals?(input: { status?: 'pending' | 'accepted' | 'rejected' | 'expired', limit?: number }): Promise<Array<{
    id: string
    kind: string
    lineId: string
    recipeId: string
    sourceKind: string
    sourceId: string
    title: string
    detail: string
    status: string
    decidedAt: string | null
    createdAt: string
  }>>
  /**
   * 跨 Channel 共享经验检索(WP-A4;成员可调,只读):同 owner 频道的 experience 行,
   * 按 line/product/global 作用域锚定;仅返回 active/validated(候选经验不外泄)。
   */
  searchSharedExperience?(input: {
    query: string
    scope: 'line' | 'product' | 'global'
    scopeKey?: string
    limit?: number
  }): Promise<Array<{
    channelId: string
    channelName: string
    title: string
    content: string
    outcome: string
    status: string
    scopeKind: string
    scopeKey: string
    importance: number
    createdAt: string
    taskId: string | null
    visibility: 'channel-shared' | 'private' | 'cross-channel'
  }>>
  /**
   * 会话压缩摘要入库(harvest 桥;omp compaction 产出的会话摘要 → 本成员持久记忆)。
   * 平台 70% 主动压缩与 omp 原生 auto-compaction 双路统一经此落库(episodic-session)。
   */
  recordSessionMemory?(input: { summary: string, tokensBefore?: number, tokensAfter?: number, reason?: string, sessionId?: string | null }): Promise<void>
  /** 订阅同事产出 */
  subscribe(input: { agentIds?: string[] }): Promise<void>
  /** 只读、相对于当前调用者的管理名册；旧 workspace 实现可以不提供。 */
  listTeamMembers?(): Promise<TeamMemberView[]>
  /** (lead)在本 channel 内新建 worker，可选绑定已发布的 prefab。 */
  createTeamMember(input: CreateTeamMemberInput): Promise<AgentInfo>
  /** (lead)只更新自己创建的 worker。 */
  updateTeamMember(agentId: string, patch: UpdateTeamMemberPatch): Promise<AgentInfo>
  /** (lead)只移除自己创建的 worker；回收未终态任务。 */
  removeTeamMember(agentId: string, reason?: string): Promise<{ recycledTasks: string[] }>
}

/** 执行上下文:平台注入的只读能力(Agent 的"手脚") */
export interface AgentRunContext {
  agentId: string
  channelId: string
  /** Agent 在 Channel 内的角色(lead 可 dispatch) */
  role: 'lead' | 'worker'
  workspace: AgentWorkspace
  signal: AbortSignal
  /** Trusted lease scope supplied by the runtime for an assigned task or root. */
  executionScope?: ExecutionScope
  /** 平台记忆块(supervise 路径注入;run 路径用 AgentRunRequest.memory) */
  memory?: string
  /** Session Context：当前 supervision/run 的会话身份与上下文块（profile 标注装配档位） */
  session?: { id: string, block: string, profile?: 'full' | 'brief' }
}

/** 统一事件流(对齐 A2A StreamResponse):run() 逐条产出的五变体 */
export type AgentEvent
  = | { kind: 'status', status: { state: string, message?: A2AMessage, timestamp: string, phase?: AgentProcessPhase } & AssistantMessageIdentity }
    | { kind: 'message', message: A2AMessage }
    | { kind: 'artifact', artifact: A2AArtifact, append?: boolean, lastChunk?: boolean, totalChunks?: number }
    | { kind: 'error', error: A2AError }
    | { kind: 'done', final?: { taskId?: string } }
    /** LLM 流式增量(P2:omp text_delta 透出;AEP agent.delta 事件源;不进 taskEngine) */
    | { kind: 'delta', delta: { text: string } & AssistantDeltaIdentity }
    /**
     * LLM 思考增量(thinking_delta 透出;runtime 聚合节流后以 AEP agent.thinking 快照下发;
     * 不进 taskEngine/回执聚合)。`end` 标记一个思考段结束。
     */
    | { kind: 'thinking', thinking: { text: string, end?: boolean } }
    /** 用户中断回合（保留部分输出，写 resume_of 供续跑） */
    | { kind: 'interrupted', interrupted: { messageId: string, reason: string, partialText?: string, resumeOfMessageId?: string | null, taskId?: string | null } }

/** 调度快照:SchedulerLoop 每次 tick 喂给 lead 的团队观察 */
export interface SupervisionSnapshot {
  tick: number
  now: number
  /** 全 channel 任务摘要 */
  tasks: WorkspaceTask[]
  /** FIFO 根任务协调：只有 activeRoot 可被 Lead 规划，queued roots 只读 */
  activeRootId?: string | null
  queuedRootIds?: string[]
  /** 成员状态(含队列上下文与实时进度,供 lead 做最优调配与停滞识别) */
  members: {
    agentId: string
    sessionId?: string
    name: string
    role: 'lead' | 'worker'
    state: 'idle' | 'busy' | 'stopped'
    /** 待执行队列长度(快照时刻) */
    queued?: number
    /** 执行中任务 id(空闲时 null) */
    currentTaskId?: string | null
    /** 执行中任务标题(lead 观察 worker 在干什么,不必翻任务表) */
    currentTaskTitle?: string | null
    /** 执行中任务进度 0-100(空闲/未上报为 null;lead 据此判断是否在推进) */
    currentTaskProgress?: number | null
    /** 已完成任务数 */
    completedCount?: number
    /** 忙碌但进度长期停滞(超 stallMs 未变)→ lead 应介入(notify/reassign/cancel) */
    stalled?: boolean
  }[]
  /** 每个父任务未完成的子任务数 */
  pendingChildren: Record<string, number>
  /**
   * 最近 Channel 邮件(倒序,最新在前;调度循环注入,默认截取最近 20 条)。
   * 含 worker 间点对点通信/回执——lead 据此判断"结果是否已被某 worker 产出",
   * 避免把已完成工作重新派发造成浪费。
   */
  mail?: ChannelMail[]
}

export interface SupervisionOptions {
  signal?: AbortSignal
  /** Watchdog threshold reached; must be observational and must not abort the turn. */
  onWatchdog?: (at: number) => void
}

/** 调度决策:lead 对快照的回应(空数组 = 本轮无动作) */
export type SupervisionDecision
  = | { kind: 'dispatch', parentTaskId?: string, assigneeId: string, title: string, description?: string, parts?: Part[] }
    | { kind: 'wait', rootId?: string, reason?: string }
    | { kind: 'guide', taskId: string, toAgentId: string, message: string }
    | { kind: 'reassign', taskId: string, toAgentId: string, reason?: string }
    | { kind: 'cancel', taskId: string, reason?: string }
    | { kind: 'complete', taskId: string, artifacts?: A2AArtifact[] }
    | { kind: 'notify', toAgentId: string, parts: Part[] }
    | ({ kind: 'spawn_agent' } & CreateTeamMemberInput)
    | ({ kind: 'update_agent', agentId: string, enabled?: boolean } & Omit<UpdateTeamMemberPatch, 'enabled'>)
    | { kind: 'remove_agent', agentId: string, reason?: string }
/** 执行模式:channel 任务提交时选择 */
export type ExecutionMode = 'goal' | 'loop' | 'pipeline'

/** 消息优先级:immediate 实时注入(steer);task 任务队列(等当前任务结束消费) */
export type MessagePriority = 'immediate' | 'task'

/** AgentInterface:所有 harness impl 的唯一契约 */
export interface AgentInterface {
  /** 标准流式返回:输入一次,产出统一事件流 */
  run(request: AgentRunRequest, ctx: AgentRunContext): AsyncIterable<AgentEvent>
  /** lead 调度决策(可选,仅 role='lead' 时被 SchedulerLoop 调用) */
  supervise?(snapshot: SupervisionSnapshot, ctx: AgentRunContext, opts?: SupervisionOptions): Promise<SupervisionDecision[]>
  /** Supervision watchdog/hard-stop policy; watchdog never implies task cancel. */
  getSupervisionPolicy?(): { watchdogMs: number, hardTimeoutMs: number }
  /**
   * 实时消息注入:将文本注入正在运行的 omp 会话。
   * 返回送达模式:'steer' = 已注入流式会话(同轮可见,可安全标记消费);
   * 'deferred' = 未能注入(回合被工具阻塞/空闲/发送失败)——消息保持 pending,
   * 由 poll_messages 即时取走或消费循环起回合处理。
   */
  steer?(text: string): Promise<'steer' | 'deferred'>
  init?(config: { agent: AgentInfo, channelId: string }): Promise<void>
  dispose?(): Promise<void>
  /**
   * 可选:harness 会话身份(设计文档 §2.4 `session_id / thread_id`)。
   * 无会话概念的引擎(一次性 CLI)返回 null —— 平台据此如实展示连续性能力。
   */
  getSessionId?(): string | null
  /**
   * 可选:消费一次「上次 Harness 重建原因」(§6.2 lastRestartReason)。
   * harness 在重建 client/进程时记录原因(PROMPT_FAIL / RPC_BROKEN / PROCESS_EXIT /
   * TURN_STALLED / SERVER_RESTART),运行时取出后清空,用于连续性审计与共享记忆。
   */
  takeHarnessRestartReason?(): string | null
  /**
   * 可选:harness 进程资源信息(运行时资源监控用)。
   * 进程内 harness(mock/claude)无外部进程 → 不实现返回 null。
   */
  getProcessInfo?(): { pid: number, alive: boolean, command: string } | null
  /**
   * 可选:强制终止 harness 进程(不等优雅退出)。
   * 终止后调用方(manager)应随之 stop 对应的 AgentRuntime。
   */
  killProcess?(): void
  /**
   * 可选:harness 进程存活校准(manager sweeper 周期性调用)。
   * OS 级存活探针:系统休眠/强杀后子进程 exit 事件可能不达父进程,alive 标记失真;
   * 探到进程已死时收敛为已退出,让在途回合归位、下一回合自动重生子进程。
   */
  reconcileProcess?(): void
  /**
   * 可选:harness 上下文用量快照(omp;被动缓存值,无探测 RPC)。
   * 进程内 harness(mock/claude)不实现 → getStatus 不透出 context 字段。
   */
  getContextStats?(): AgentContextStats | null
  /** Manual compaction eligibility (engine settings and protocol support). */
  canCompactContext?(): boolean
  /** Resolve only if the engine confirms a compaction. */
  compactContext?(): Promise<void>
  /**
   * 可选:回合落定后的后台钩子(post-settle 上下文压缩检查)。
   * 实现方自守卫(仅回合间隙发起、异常不抛出);调用方 AgentRuntime 在信箱无排队消息时调用。
   */
  onTurnSettled?(): Promise<void>
  /**
   * 可选:harness 无关工具直调面(REST agent-tools / stdio MCP 桥回程)。
   * 实现方走共享 host-tool-bridge 分发;未实现时上层回退 workspace 协作工具族。
   */
  dispatchHostTool?(toolName: string, args: Record<string, unknown>): Promise<{ text: string, isError?: boolean }>
  /**
   * 可选:HITL 应答传导(人类经 /api/workshop/hitl/respond 裁决引擎侧审批/权限请求)。
   * outcome:confirmed=true 应答通过 / cancelled=true 人工放弃 / value=文本应答 /
   * response=引擎原生选项(如 opencode once|always|reject)。未实现 → 上层 409。
   */
  respondHitl?(kind: string, id: string, outcome: {
    confirmed?: boolean
    cancelled?: boolean
    value?: string
    response?: string
    comment?: string
  }): Promise<void>
}
