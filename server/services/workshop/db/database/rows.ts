/**
 * 各表行类型(Row)定义
 * (由 server/services/workshop/db/database.ts 按职责拆出;内容逐行原文搬运)
 */

export type ChannelMode = 'generic' | 'production_line_integrated'

export interface ChannelRow {
  id: string
  name: string
  description: string
  /** channel 级作业场景 prompt(注入全部成员 harness;空串 = 无场景) */
  scenarioPrompt: string
  /** channel 级默认 LLM JSON({provider,model,effort};空串 = 用引擎默认) */
  llmJson: string
  leadAgentId: string | null
  /** channel 独立工作目录(omp 子进程 cwd;空串表示未设置) */
  workspace: string
  enabled: number
  /** 归属用户(null = 遗留数据) */
  ownerUserId: string | null
  /** v17 可见性:'private'(仅成员可见) | 'public'(登录用户可发现) */
  visibility: string
  /** v17 加入策略:'open'(直接加入) | 'owner_approve'(待 owner 批准) */
  joinPolicy: string
  /** v17 HITL 审批策略:'owner_only' | 'any_member' */
  approvalPolicy: string
  /** v17 群聊开关(0 = 未开启,群聊端点一律 409) */
  chatEnabled: number
  /** v17 乐观锁版本(每次设置变更 +1) */
  version: number
  /** v18 绑定产线(空串=未绑定;只读扩权:成员可读该线日志/配方/历史/状态,写仍走节点授权) */
  lineId: string
  channelMode: ChannelMode
  createdAt: string
  updatedAt: string
}

/** channel_members 表行(v17 群成员;user_id = 全局用户系统 id) */
export interface ChannelMemberRow {
  channelId: string
  userId: string
  /** 'owner' | 'member' */
  role: string
  /** 'active' | 'left' | 'removed' | 'pending' */
  status: string
  /** 加入代数(退出再加 → +1;旧审批资格不恢复) */
  generation: number
  joinedAt: string
  leftAt: string | null
}

/** chat_messages 表行(v17 群聊事实表) */
export interface ChatMessageRow {
  id: string
  channelId: string
  /** 'user' | 'agent' | 'system' */
  senderType: string
  senderId: string
  senderName: string
  text: string
  mentionsJson: string
  replyToId: string | null
  requesterUserId: string | null
  sourceChatMessageId: string | null
  clientMessageId: string
  createdAt: string
}

/** chat_deliveries 表行(v17 群聊 → Agent mailbox 投递台账) */
export interface ChatDeliveryRow {
  id: string
  chatMessageId: string
  channelId: string
  targetAgentId: string
  mailboxMessageId: string | null
  /** pending | delivered | consumed | failed | cancelled */
  status: string
  error: string
  createdAt: string
  updatedAt: string
}

/** user_notifications 表行(v17 按 recipientUserId 定向的通知事实源) */
export interface UserNotificationRow {
  id: string
  recipientUserId: string
  channelId: string | null
  chatMessageId: string | null
  hitlKind: string | null
  hitlId: string | null
  eventId: string
  /** mention | agent_reply | hitl_request | hitl_resolved | member */
  type: string
  title: string
  body: string
  payloadJson: string
  createdAt: string
  readAt: string | null
}

/** outbox_events 表行(v17 事务内待发布事件) */
export interface OutboxEventRow {
  id: string
  aggregateType: string
  aggregateId: string
  eventType: string
  payloadJson: string
  /** pending | published | failed */
  status: string
  attempts: number
  lastError: string
  createdAt: string
  publishedAt: string | null
}

/** hitl_requests 表行(v17 HITL 持久化事实源) */
export interface HitlRequestRow {
  id: string
  /** providerKind:omp-dialog | dcw-approval | codex-approval | ... */
  kind: string
  /** question | approval(§8 分开建模) */
  requestType: string
  nativeRequestId: string
  channelId: string
  agentId: string
  agentName: string
  sessionId: string
  /** 平台会话（cs-…；NULL = 未知/旧行） —— 与上方引擎会话分开 */
  platformSessionId?: string | null
  harness: string
  mode: string
  title: string
  detail: string
  optionsJson: string
  questionsJson: string
  schemaJson: string
  /** pending|resolving|answered|approved|rejected|cancelled|expired|failed|delivery_unknown|reconciling */
  status: string
  /** owner_only | any_member */
  policy: string
  policySnapshotJson: string
  policyVersion: number
  decisionId: string | null
  responderUserId: string | null
  decisionJson: string
  /** 引擎原生确认成功 = 1(否则 0;§8 步骤 7) */
  nativeConfirmed: number
  error: string
  createdAt: string
  updatedAt: string
  resolvedAt: string | null
  expiresAt: string | null
}

/** users 表行(用户级隔离身份) */
export interface UserRow {
  id: string
  name: string
  /** 用户管理 token(Bearer;区别于 agent 实例 token) */
  token: string
  createdAt: string
}

/** channel_events 表行(AEP 事件持久化) */
export interface ChannelEventRow {
  id: number
  channelId: string
  seq: number
  type: string
  at: string
  agentId: string | null
  taskId: string | null
  /** 平台会话归属（null = Channel 级事件） */
  sessionId?: string | null
  payloadJson: string
}

/** workspaces 表行(服务端持久化 Workspace;按 owner 隔离) */
export interface WorkspaceRow {
  id: string
  ownerUserId: string
  name: string
  createdAt: string
}

/** agents 表行(全局 Agent 模板,无 channel 绑定) */
export interface AgentRow {
  id: string
  name: string
  harness: string
  configJson: string
  enabled: number
  /** 可见性:'private' 仅属主 | 'public' 全员可读可用(owner NULL = 内置,恒 public 不可变更) */
  visibility: string
  /** 归属用户(null = 内置公共模板) */
  ownerUserId: string | null
  createdAt: string
  updatedAt: string
}

/** teams 表行(AgentTeam:Agent 模板的编组,可整体部署到 channel) */
export interface TeamRow {
  id: string
  name: string
  description: string
  /** 可见性:'private' 仅属主 | 'public' 全员可读可用(owner NULL = 内置,恒 public 不可变更) */
  visibility: string
  /** 归属用户(null = 内置公共模板) */
  ownerUserId: string | null
  createdAt: string
  updatedAt: string
}

/**
 * channel_templates 表行(Channel 模板:场景 + 工作目录 + 成员组合)。
 * membersJson 元素:{templateId, role} 引用 Agent 模板 | {inline:{name,harness,config}, role} 内联定义。
 */
export interface ChannelTemplateRow {
  id: string
  name: string
  description: string
  scenarioPrompt: string
  workspace: string
  leadJson: string
  membersJson: string
  visibility: string
  ownerUserId: string | null
  createdAt: string
  updatedAt: string
}

/** team_members 表行(team × agent 模板 成员关系;role 为部署时采用的实例角色) */
export interface TeamMemberRow {
  teamId: string
  templateId: string
  role: string
  createdAt: string
}

/**
 * 记忆类别:episodic-task/episodic-peer/episodic-session/episodic-team-task(harvest 族,
 * 参与过期+淘汰)/ semantic(知识,免衰减)/ experience(RSI 经验,带证据链与生命周期)/
 * brief/chronicle/reflection(策展层,免向量化免维护)。TEXT 自由列(无 CHECK),联合类型仅约束调用面。
 */
export type MemoryKind
  = | 'episodic-task'
    | 'episodic-peer'
    | 'episodic-session'
    | 'episodic-team-task'
    /** 人类↔Agent 对话回合摘要（回合零 LLM；会话域，可检索，默认不进自动注入） */
    | 'episodic-dialog'
    | 'semantic'
    | 'experience'
    | 'brief'
    | 'chronicle'
    | 'reflection'
    /** Curator 汇整出的连续结构化文档（知识手册/参数手册） */
    | 'curated'

/** 经验结果极性:positive/negative=有 verdict 背书;unknown=无证据叙述(anecdotal);neutral=未评估 */
export type MemoryOutcome = 'positive' | 'negative' | 'neutral' | 'unknown'

/**
 * 经验生命周期:candidate(待验证,line/global 写入默认)→ validated(过门/多任务复认)
 * → retired(过期或劣化回滚);contested=与既有条目数值矛盾(两条并存显式化)。
 */
export type MemoryStatus = 'active' | 'candidate' | 'validated' | 'contested' | 'retired'

/** 可共享作用域粒度:session 仅会话 / channel 本频道 / line 同产线 / product 同产品 / global 全局 */
export type MemoryScopeKind = 'session' | 'channel' | 'line' | 'product' | 'global'

/** agent_memories 表行(content 为已 CJK 切分存储文本;agentId='__team__' 为团队共享行) */
export interface MemoryRow {
  id: string
  channelId: string
  agentId: string
  kind: MemoryKind
  title: string
  /** 去重键(搜索投影含;写侧 upsert 用;可选:历史行兼容) */
  dedupKey?: string
  /** 标题分词(FTS 存储列;搜索投影含) */
  titleFts?: string
  content: string
  importance: number
  taskId: string | null
  /** 诞生时的 session 作用域(''=channel 级;session 档检索按此过滤) */
  sessionId: string
  accessCount: number
  lastAccessedAt: string | null
  createdAt: string
  /** 经验证据链(RSI;老行经迁移获得默认值):极性 / 证据 JSON / 作用域 / 生命周期 / 过期时刻 */
  outcome?: MemoryOutcome
  evidenceJson?: string
  scopeKind?: MemoryScopeKind
  scopeKey?: string
  status?: MemoryStatus
  expiresAt?: string | null
  /** 归属（NULL=遗留公共；共享区/产线/产品可见性以 owner 为界） */
  ownerUserId?: string | null
  /** 作者：agent 自产 / human 人工 / system 治理 */
  authorKind?: 'agent' | 'human' | 'system'
  authorId?: string
  /** 乐观锁版本（人工覆写/回滚/证据合并 +1） */
  revision?: number
  /** 置顶（人工条目的注入优先级） */
  pinned?: number
  updatedAt?: string
  /** 软删（NULL=未删；30 天后可硬删） */
  deletedAt?: string | null
  deletedBy?: string | null
  deleteReason?: string | null
  /** 来源深链（task/run/intervention/ontology 的 JSON 引用） */
  originRef?: string
  /** 时序有效性（批次 K）：valid_from/valid_to/recorded_at/superseded_by */
  validFrom?: string | null
  validTo?: string | null
  recordedAt?: string | null
  supersededBy?: string | null
}
export interface ChannelAgentCreationSource {
  createdByKind: 'system' | 'user' | 'leader'
  /** Lead 创建时为认证过的频道成员实例 id；不以模板 id 表示归属。 */
  createdById: string | null
  createdVia: string
  createdReason: string
}

/** channel_agents 表行(Channel 中的 Agent 实例:独立身份 id + 复制自模板的字段) */
export interface ChannelAgentRow extends ChannelAgentCreationSource {
  id: string
  channelId: string
  templateId: string | null
  name: string
  harness: string
  configJson: string
  /** AgentPrefabBinding JSON（'' = 旧成员无绑定；与自由 config_json 分离） */
  prefabBindingJson?: string
  role: string
  /** 'channel_agent' | 'project_leader'（Project 层角色标识；role 仍为 lead/worker） */
  agentKind: string
  /** 平台会话归属（session clone 非空；频道基础成员为空） */
  sessionId?: string | null
  /** clone 对应的基础成员 id（base 成员为空） */
  cloneOfAgentId?: string | null
  /** session 内角色（lead/worker；base 成员为空） */
  sessionRole?: 'lead' | 'worker' | null
  /** R33 Agent 个性化 JSON（'' = 未设置，按默认生效；会话 clone 运行时跟随基础成员） */
  personalizationJson?: string
  token: string
  enabled: number
  createdAt: string
  updatedAt: string
}

/** messages 表行 */
export interface MessageRow {
  id: string
  channelId: string
  taskId: string | null
  sessionId: string | null
  actorUserId: string | null
  clientMessageId: string | null
  fromAgentId: string | null
  toAgentId: string | null
  role: string
  partsJson: string
  metadataJson: string
  /** P3-4:'dead' = 重投次数达上限(3),永不再投递(审计可见) */
  state: 'pending' | 'consuming' | 'consumed' | 'dead'
  /** P3-4:steer 失败重投计数(requeue 时 +1) */
  attempts: number
  createdAt: string
  consumedAt: string | null
}

/** subscriptions 表行(channel_id + agent_id + target_agent_id 复合主键) */
export interface SubscriptionRow {
  channelId: string
  agentId: string
  targetAgentId: string
  createdAt: string
}

/** tasks 表行 */
export interface TaskRow {
  id: string
  channelId: string
  parentId: string | null
  rootQueueSeq: number | null
  assigneeId: string
  creatorId: string | null
  title: string
  description: string | null
  state: string
  progress: number
  retryCount: number
  artifactsJson: string
  historyJson: string
  routeReason: string
  sourceChatMessageId: string | null
  sourceChatDeliveryId: string | null
  closeReason: string | null
  deadlineAt: string | null
  /** 可恢复暂停（非空 = 暂停；不新增 TaskState） */
  pausedAt?: string | null
  pauseReason?: string | null
  resumeCount?: number
  /** 不可续期硬上限（所有 root，含 mode） */
  hardDeadlineAt?: string | null
  /** 客户端任务幂等键 */
  clientTaskId?: string | null
  /** Project 层溯源：channel|project|chat|schedule */
  source: string
  projectId: string | null
  projectWorkItemId: string | null
  projectAttemptNo: number | null
  sessionId: string | null
  traceId: string
  /** 显式替代关系:本任务(FAILED/CANCELED)被 replacement 覆盖 */
  supersededByTaskId?: string | null
  /** 执行交接代次(§5.1;每次重分配 +1) */
  assignmentGeneration: number
  /** 当前执行租约(§5.1/§5.2;旧 worker 迟到事件据此丢弃) */
  executionLeaseId: string | null
  executionLeaseAgentId: string | null
  executionLeaseStartedAt: string | null
  executionLeaseRevokedAt: string | null
  createdAt: string
  updatedAt: string
}

/** scheduled_tasks 表行(v16 定时任务) */
export interface ScheduledTaskRow {
  id: string
  channelId: string
  name: string
  title: string
  description: string
  /** 'interval' 固定间隔 | 'daily' 每日定点 | 'once' 一次性(R33) */
  mode: string
  intervalMs: number
  /** 'HH:MM'(本地时区;daily 模式生效) */
  dailyTime: string
  /** once 模式触发时刻(ISO instant UTC;interval/daily 恒为空串) */
  runAt: string
  enabled: number
  /** idle|waiting|running|disabled|failed|done(R33:once 触发并收口后的终态) */
  state: string
  lastRunAt: string | null
  nextRunAt: string | null
  lastTaskId: string | null
  runCount: number
  failCount: number
  consecutiveFailures: number
  maxConsecutiveFailures: number
  ownerUserId: string | null
  createdAt: string
  updatedAt: string
}

/** scheduled_task_runs 表行(v16 定时任务运行历史) */
export interface ScheduledTaskRunRow {
  id: string
  scheduleId: string
  /** 'timer' 周期触发 | 'manual' 手动立即执行 */
  triggerKind: string
  taskId: string | null
  /** RUNNING|COMPLETED|FAILED */
  state: string
  error: string
  startedAt: string
  endedAt: string | null
}

/**
 * 打开(或创建)workshop 数据库并完成初始化。
 * path 传 ':memory:' 即为内存库(测试用);落盘库由上层决定路径。
 */
