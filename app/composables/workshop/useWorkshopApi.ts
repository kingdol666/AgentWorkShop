/**
 * Workshop API 类型化封装(P0 面:channels/agents/tasks/messages/memories/queue/runtime)。
 * 统一走 $http(Bearer cookie 注入 + envelope 解包);错误由拦截器统一 toast。
 */
import type { AepSnapshot } from '#shared/workshop-protocol'
import type { ProductView } from '#shared/dcw-protocol'
import type { AddSessionAgentInput, SessionWorkerSources } from '#shared/session-worker'

export type ChannelMode = 'generic' | 'production_line_integrated'

export interface ChannelDto {
  id: string
  name: string
  channelMode?: ChannelMode
  description?: string
  /** channel 级默认 LLM JSON(透传 llmJson;前端解析) */
  llmJson?: string
  /** channel 级作业场景 prompt(设置弹窗可编辑) */
  scenarioPrompt?: string
  leadAgentId: string | null
  workspace?: string
  enabled: number
  /** 归属用户(null = 遗留公共) */
  ownerUserId?: string | null
  /** v16 定时标志:该 channel 启用的定时计划数(>0 前端显示「定时」标签) */
  scheduledCount?: number
  /** v18 绑定产线(空/缺省=未绑定;只读扩权:成员可读该线日志/配方/历史/状态) */
  lineId?: string
  /** 下属可见会话数（null = 无权限/未挂载） */
  sessionCount?: number | null
  /** 进行中（active+closing）会话数 */
  activeSessionCount?: number | null
  canViewSessions?: boolean
  createdAt: string
  updatedAt: string
}

export interface AgentInfoDto {
  id: string
  channelId: string
  name: string
  harness: string
  role: 'lead' | 'worker'
  config: Record<string, unknown>
  token?: string
  /** 实例启停(1 启用 / 0 禁用) */
  enabled?: number
  /** 平台会话归属（session clone 非空；基础成员为空） */
  sessionId?: string | null
  cloneOfAgentId?: string | null
}

/** harness 注册表元信息(GET /workshop/harnesses;含环境可用性探测结果) */
export interface HarnessMetaDto {
  id: string
  label: string
  description: string
  /** 官网/安装入口(未安装态跳转) */
  homepage?: string
  capabilities: {
    steer: boolean
    supervise: boolean
    hitl: boolean
    terminal: boolean
    contextStats: boolean
    compact: boolean
  }
  /** 环境探测:引擎可立即使用(进程内引擎恒 true;进程型引擎 = CLI 在 PATH 中) */
  available?: boolean
  /** 该 harness 原生支持的运行 profile 控件 */
  profile?: { provider: boolean, model: boolean, effort: boolean }
  /** 工具面接入方式:bridge=平台自动挂;native=进程内直连;manual=需仓库外手工配置;none=无工具 */
  toolSurface?: 'bridge' | 'native' | 'manual' | 'none'
  /** manual 模式是否检测到已接入;null=无法机器判定 */
  toolSurfaceReady?: boolean | null
  /** manual 模式的配置指引/告警 */
  toolSurfaceHint?: string | null
  /** 进程内引擎(无外部 CLI) */
  inprocess?: boolean
  /** 进程型引擎声明将拉起的命令 */
  command?: string | null
  /** PATH 解析出的可执行文件绝对路径 */
  resolvedPath?: string | null
  /** 不可用原因(available=false 时的人话提示) */
  error?: string | null
}

export interface TaskDto {
  id: string
  channelId: string
  parentId?: string
  rootQueueSeq?: number
  assigneeId: string
  title: string
  description?: string
  state: string
  progress: number
  retryCount?: number
  /** 派发路由理由(lead 留痕的审计决策) */
  routeReason?: string
  sourceChatMessageId?: string
  sourceChatDeliveryId?: string
  /** 会话归属（会话驱动；缺省 = 频道级历史任务） */
  sessionId?: string | null
  closeReason?: string
  deadlineAt?: string
  /** 可恢复暂停：非空 = 暂停中（不改变 state） */
  pausedAt?: string
  pauseReason?: string
  resumeCount?: number
  hardDeadlineAt?: string
  history?: Array<{ messageId?: string, parts?: Array<{ text?: string }> }>
  artifacts: Array<{ artifactId: string, name?: string, parts: Array<{ text?: string }> }>
  createdAt: string
  updatedAt: string
}

/** 会话 root 队列投影（后端权威；前端不得用 Channel rootQueue 推断） */
export interface SessionRootQueueDto {
  sessionId: string
  activeRootId: string | null
  activeRoot: TaskDto | null
  queuedRoots: Array<{ task: TaskDto, position: number }>
  completedRoots: number
  channelActiveRootId: string | null
  blockedByRootId: string | null
}

export interface ChannelProductBindingsDto {
  productIds: string[]
  revision: number
  products?: ProductView[]
}

/** Channel session 的不可变产品/绑定快照标识 */
export interface ChannelSessionProductSnapshotDto {
  productId: string | null
  lineId: string | null
  bindingSnapshotHash: string
  bindingSnapshotRevision: number
}

/** 频道多会话(S1):一条会话 = 从基础成员克隆出的独立 agent 实例组(独立 runtime/记忆域) */
export interface SessionRuntimePrefabDto {
  prefabId: string
  revision: number
  slotValues: Record<string, string>
  bindingVersion: string
  contentHash: string
  name: string | null
}

/** 单个 session runtime 的有效元数据（不含 token/env/command 等启动面） */
export interface SessionRuntimeDto {
  runtimeObjectId: string
  sessionId: string
  baseAgentId: string
  agentId: string
  name: string
  role: string
  /** 有效 harness（覆盖优先） */
  harness: string
  /** clone 行原始 harness */
  baseHarness: string
  enabled: number
  revision: number
  customized: boolean
  effective: {
    provider?: string
    model?: string
    effort?: string
    runtimePrompt?: string
    prefab: SessionRuntimePrefabDto | null
  }
  /** 已持久化覆盖值；无键 = 继承，空串 = 显式不指定 */
  overrides: {
    harness?: string
    provider?: string
    model?: string
    effort?: string
    runtimePrompt?: string
    prefabBinding?: { prefabId: string, revision: number }
  }
  profileSupport: { provider: boolean, model: boolean, effort: boolean }
  channelMode: ChannelMode
  warnings: Array<{ code: string, message: string }>
  updatedAt: string | null
  updatedBy: string | null
  manageable: boolean
  teamManageable: boolean
  active: boolean
  editableFields: string[]
}

export type RuntimeBindingKindDto = 'daq' | 'dcw' | 'recipe' | 'line-recipe' | 'api'

export interface SessionRuntimeBindingDto {
  id: string
  kind: RuntimeBindingKindDto
  nodeId: string
  name: string
  unit: string
  lineId: string | null
  mode: 'auto' | 'manual'
}

export interface SessionRuntimeBindingsDto {
  channelId: string
  sessionId: string
  runtimeObjectId: string
  harness: string
  channelMode: ChannelMode
  lineId: string | null
  productId: string | null
  bindingSnapshotRevision: number
  scopeRecipes: Array<{ id: string, name: string, version: number }>
  scopeMutable: boolean
  scopeSource: 'override' | 'snapshot' | 'none'
  bindings: SessionRuntimeBindingDto[]
  resources: {
    daqNodes: Array<{ id: string, name: string, unit: string, lineId: string | null }>
    dcwNodes: Array<{ id: string, name: string, unit: string, lineId: string | null }>
    apiNodes: Array<{ id: string, name: string, unit: string, lineId: string | null }>
    recipes: Array<{ id: string, name: string, version: number, lineId: string | null, productId: string | null }>
    lines: Array<{ id: string, name: string }>
  }
  toolRefresh: 'native' | 'list_changed' | 'per_turn'
  effectiveAt: 'next_turn'
}

export interface SessionBindingDto {
  channelId: string
  sessionId: string
  channelMode: ChannelMode
  productId: string | null
  lineId: string | null
  revision: number
  overrideRevision: number
  source: 'override' | 'snapshot' | 'none'
  mutable: boolean
  recipes: Array<{ id: string, name: string, version: number }>
  products: Array<{ id: string, name: string, lineId: string }>
  recipesByProduct: Record<string, Array<{ id: string, name: string, version: number }>>
  effectiveAt: 'next_turn'
}

export interface AgentPrefabSlotDto {
  key: string
  label: string
  defaultValue?: string
  required?: boolean
  allowMemberOverride?: boolean
  maxLength?: number
}

export interface AgentPrefabSummaryDto {
  id: string
  name: string
  description?: string
  visibility: 'private' | 'public'
  headRevision: number
  archivedAt: string | null
  draft?: { prompt?: { slots?: AgentPrefabSlotDto[] } } | null
}

export interface AgentPrefabDetailDto extends AgentPrefabSummaryDto {
  revisions: Array<{ revision: number, contentHash: string, createdAt: string, createdBy: string }>
}

export interface AgentPrefabRevisionDto {
  prefabId: string
  revision: number
  contentHash: string
  draft: { prompt?: { slots?: AgentPrefabSlotDto[] } }
}

export interface ChannelSessionDto extends ChannelSessionProductSnapshotDto {
  channelMode: ChannelMode
  id: string
  /** 仅详情路由返回 */
  channelId?: string
  title: string
  status: 'active' | 'closing' | 'closed'
  /** 基础成员 id → clone 实例 id */
  memberMap: Record<string, string>
  createdBy?: string | null
  createdAt: string
  closedAt: string | null
  /** 项目任务实例（2026-11-07）：来源项目/工作项与实例类型 */
  projectId?: string | null
  projectWorkItemId?: string | null
  createdByKind?: 'user' | 'project'
  instanceKind?: 'manual' | 'task' | 'project'
  summary?: string
  lastActiveAt?: string | null
  kind?: 'manual' | 'task' | 'project'
  /** 归档时间（非空 = 不在常规清单显示，仅在设置页归档对话可见） */
  archivedAt?: string | null
  /** 会话共享（2026-12-02） */
  visibility?: 'private' | 'channel'
  ownerUserId?: string | null
  ownerName?: string
  humanMemberCount?: number
  agentCount?: number
  myRole?: 'owner' | 'member' | 'admin' | 'public' | 'invited' | null
  isMember?: boolean
  invited?: boolean
  canRead?: boolean
  canPost?: boolean
  canManage?: boolean
  canJoin?: boolean
  /** 工作目录：managed/legacy 或用户登记的 project（workProjectId 非空优先） */
  workDirectoryMode?: 'managed' | 'legacy'
  workProjectId?: string | null
  workProjectName?: string | null
  brief?: SessionBriefDto | null
}

/**
 * 会话清单行:列表端点只回 brief 的 4 个字段(currentTask/nextStep/openQuestions/
 * deliverables),完整 SessionBriefDto 只在详情/专用 brief 端点。
 * 旧类型把列表行标成完整 SessionBriefDto —— 读 summary 字段会拿到 undefined。
 */
export interface ChannelSessionSummaryDto extends Omit<ChannelSessionDto, 'brief'> {
  brief?: Pick<SessionBriefDto, 'currentTask' | 'nextStep' | 'openQuestions' | 'deliverables'> | null
  workDirectoryMode?: 'managed' | 'legacy'
  /** 用户选择的工作目录（新会话绑定；名称用于侧栏分组，路径不返回） */
  workProjectId?: string | null
  workProjectName?: string | null
}

/** 用户登记的工作目录（新会话选择器） */
export interface WorkProjectDto {
  id: string
  name: string
  rootPath: string
  updatedAt: string
  lastUsedAt: string | null
}

/** POST /sessions/start：建会话 + 首条消息/任务（会话驱动的唯一入口） */
export interface ChannelSessionPageDto {
  items: ChannelSessionSummaryDto[]
  total: number
  active: number
  closed: number
  hasMore: boolean
  nextCursor: string | null
}

export interface ChannelSessionStatsDto {
  channelId: string
  visible: boolean
  total: number
  active: number
  closed: number
}

export interface WorkspaceContextInput {
  path: string
  lineStart?: number
  lineEnd?: number
}

export interface WorkspaceMentionInput {
  path: string
  kind: 'file' | 'directory'
}

export interface StartSessionInput {
  kind: 'chat' | 'message' | 'task'
  text?: string
  title?: string
  productId?: string
  memoryPolicy?: 'session' | 'shared'
  visibility?: 'private' | 'channel'
  workProjectId?: string | null
  /** 发起会话的 Workspace(路由作用域);服务端用于会话 ↔ Workspace 绑定,旧服务端忽略 */
  workspaceId?: string
  toAgentId?: string
  clientMessageId?: string
  /** IDE 当前打开文件上下文（工作区相对路径 + 可选行号） */
  workspaceContext?: WorkspaceContextInput
  workspaceMentions?: WorkspaceMentionInput[]
  task?: {
    title: string
    description?: string
    parts?: Array<{ text: string }>
    mode?: 'goal' | 'loop' | 'pipeline'
    modeConfig?: Record<string, unknown>
    assigneeId?: string
    budget_minutes?: number
    workspaceMentions?: WorkspaceMentionInput[]
  }
}

export interface StartSessionResult {
  sessionId: string
  title: string
  members: SessionCloneMemberDto[]
  messageId?: string
  toAgentId?: string
  toAgentName?: string
  task?: TaskDto
}

/** 会话人工成员（GET /sessions/:sid/members） */
export interface SessionHumanMemberDto {
  sessionId: string
  userId: string
  name: string
  role: 'owner' | 'member'
  status: 'invited' | 'active' | 'declined' | 'left'
  invitedBy: string | null
  createdAt: string
  joinedAt: string | null
}

/** 会话 Agent 成员（clone 投影） */
export interface SessionAgentMemberDto {
  agentId: string
  name: string
  role: string
  enabled: number
}

export interface SessionMembersView {
  sessionId: string
  visibility: 'private' | 'channel'
  role: 'owner' | 'member' | 'admin' | 'public' | 'invited' | null
  isMember: boolean
  canRead: boolean
  canPost: boolean
  canManage: boolean
  canJoin: boolean
  invited: boolean
  humans: SessionHumanMemberDto[]
  agents: SessionAgentMemberDto[]
}

/** 待接受会话邀请（GET /workshop/sessions/invites） */
export interface SessionInviteDto {
  sessionId: string
  channelId: string
  channelName: string
  sessionTitle: string
  visibility: 'private' | 'channel'
  invitedBy: string | null
  invitedByName: string
  createdAt: string
}

/** 归档对话管理行（GET /workshop/sessions/archived） */
export interface ArchivedSessionDto {
  id: string
  channelId: string
  channelName: string
  title: string
  status: 'active' | 'closing' | 'closed'
  instanceKind: 'manual' | 'task' | 'project'
  createdAt: string
  closedAt: string | null
  archivedAt: string
}

/** Session Context：平台确定性 brief（有界；不含原始 transcript） */
export interface SessionBriefDto {
  sessionId: string
  kind: 'manual' | 'task' | 'project'
  title: string
  status: string
  channelId: string
  channelName: string
  projectId: string | null
  projectName: string | null
  workItemId: string | null
  workItemTitle: string | null
  objective: string
  currentTask: { id: string, title: string, state: string, progress: number } | null
  tasks: Array<{ id: string, title: string, state: string, progress: number }>
  deliverables: Array<{ name: string, status: string, artifactId: string | null, bytes: number }>
  openQuestions: string[]
  nextStep: string
  lastActiveAt: string | null
}

export interface SessionHistoryDto {
  type: 'message' | 'task'
  id: string
  at: string
  role?: string
  name?: string
  text?: string
  state?: string
  progress?: number
}

/** 会话创建返回的克隆成员明细(clone 名含 ·session· 标记) */
export interface SessionCloneMemberDto {
  baseAgentId: string
  cloneId: string
  name: string
  role: string
}

/** runtime mailbox 消息(GET /channels/:id/messages;parts 已解析) */
export interface ChannelMessageDto {
  id: string
  channelId: string
  taskId: string | null
  sessionId?: string | null
  actorUserId?: string | null
  clientMessageId?: string | null
  fromAgentId: string | null
  toAgentId: string | null
  role: string
  parts: Array<{ text?: string }>
  metadata: Record<string, unknown>
  state: string
  createdAt: string
  consumedAt?: string | null
}

export interface MemoryRowDto {
  id: string
  channelId: string
  agentId: string
  kind: string
  title: string
  content: string
  importance: number
  accessCount: number
  createdAt: string
  /** §7.4/§8:来源任务与 root(channel memory timeline 展示所需) */
  taskId?: string | null
  rootId?: string | null
  visibility?: 'channel-shared' | 'private' | 'cross-channel'
  lastAccessedAt?: string | null
}

export interface MemorySnippetDto {
  id: string
  kind: string
  title: string
  content: string
  importance: number
  createdAt: string
  score: number
  source: 'private' | 'shared'
  /** §7.4 来源定位:Channel / root / task / 可见性 */
  channelId?: string
  taskId?: string | null
  rootId?: string | null
  visibility?: 'channel-shared' | 'private' | 'cross-channel'
}

export function useWorkshopApi() {
  const http = useHttp()

  return {
    // channels
    listChannels: () => http.get<{ data: ChannelDto[] }>('/workshop/channels'),
    /** `workspaceId` 指定挂载目标;缺省时服务端挂到 owner 的默认工作区 */
    createChannel: (body: { name: string, channelMode?: ChannelMode, lineId?: string, description?: string, scenarioPrompt?: string, workspace?: string, workspaceId?: string, leadAgent?: { name: string, harness: string, config?: Record<string, unknown> } }) =>
      http.post<{ data: { channelId: string, leadAgentId?: string, workspace: string, workspaceId?: string, workspaceName?: string } }>('/workshop/channels', body),
    deleteChannel: (id: string) => http.delete<{ data: unknown }>(`/workshop/channels/${id}`),
    /** 修改 Channel 实例设置(场景 prompt / 工作目录热更新;成员运行时自动回收重装配) */
    patchChannel: (id: string, body: { name?: string, channelMode?: ChannelMode, description?: string, scenarioPrompt?: string, workspace?: string, enabled?: number, llm?: { provider?: string, model?: string, effort?: string } | null }) =>
      http.request<{ data: ChannelDto }>({ method: 'PATCH', url: `/workshop/channels/${id}`, data: body }),
    /** v18 绑定/解绑产线(lineId=null = 解绑;只读扩权,成员运行时自动回收) */
    bindChannelLine: (id: string, lineId: string | null) =>
      http.request<{ data: { ok: boolean, lineId: string } }>({ method: 'PUT', url: `/workshop/channels/${id}/line`, data: { lineId } }),
    /** 读频道孪生 profile(含 executionMode 执行模式与 promptPreview) */
    getTwinProfile: (id: string) =>
      http.get<{ data: { profile: { executionMode?: 'observe' | 'manual' | 'auto', profile?: string, controlPolicy?: string }, derived: Record<string, unknown> } }>(`/workshop/channels/${id}/twin-profile`),
    /** 切换频道执行模式(observe/manual/auto;放开方向须 confirm:true,后端 400 MODE_CONFIRM_REQUIRED) */
    patchExecutionMode: (id: string, body: { mode: 'observe' | 'manual' | 'auto', confirm?: boolean }) =>
      http.request<{ data: { channelId: string, executionMode: 'observe' | 'manual' | 'auto', changed: boolean, effective: { channelMode: string, lineMode: 'auto' | 'manual' | null, bindings: { manual: number, auto: number }, suppressed: boolean } } }>({ method: 'PATCH', url: `/workshop/channels/${id}/execution-mode`, data: body }),
    /** 产线清单(绑线选择器数据源) */
    listDcwLines: () => http.get<{ data: { lines: Array<{ id: string, name: string, state?: string }> } }>('/workshop/dcw/lines?limit=200'),
    /** 频道产品绑定(乐观并发;提交完整 productIds 集合) */
    getChannelProducts: (id: string) => http.get<{ data: ChannelProductBindingsDto }>(`/workshop/channels/${id}/products`),
    putChannelProducts: (id: string, body: { expectedRevision: number, productIds: string[] }) =>
      http.put<{ data: ChannelProductBindingsDto }>(`/workshop/channels/${id}/products`, body),
    /** DCW catalog：产品选项需按 ProductView.lineId 与频道兼容产线过滤 */
    getDcwCatalog: () => http.get<{ data: { products: ProductView[] } }>('/workshop/dcw'),
    // channel sessions(S1 多会话:Channel=模板,会话=从基础成员克隆的独立实例组)
    listChannelSessions: (id: string) => http.get<{ data: ChannelSessionSummaryDto[] }>(`/workshop/channels/${id}/sessions`),
    /** 分页会话清单（按频道懒加载；cursor = createdAt|id） */
    listChannelSessionsPaged: (id: string, params: { limit?: number, status?: 'active' | 'closed' | 'all', cursor?: string | null } = {}) =>
      http.get<{ data: ChannelSessionPageDto }>(`/workshop/channels/${id}/sessions`, {
        paged: '1',
        limit: params.limit ?? 30,
        status: params.status ?? 'all',
        ...(params.cursor ? { cursor: params.cursor } : {}),
      }),
    /** 频道会话轻量计数（不做全量明细） */
    getChannelSessionStats: (id: string) =>
      http.get<{ data: ChannelSessionStatsDto }>(`/workshop/channels/${id}/sessions/stats`),
    /** 单会话详情(sid 不属于该频道 → 404) */
    getChannelSession: (id: string, sid: string) => http.get<{ data: ChannelSessionDto }>(`/workshop/channels/${id}/sessions/${sid}`),
    /** 会话 runtime 对象清单（runtimeObjectId = clone agentId；未自定义也返回 revision=0） */
    listSessionRuntime: (id: string, sid: string) =>
      http.get<{ data: { sessionId: string, items: SessionRuntimeDto[] } }>(`/workshop/channels/${id}/sessions/${sid}/runtime`),
    /** 单 runtime 对象 */
    getSessionRuntime: (id: string, sid: string, agentId: string) =>
      http.get<{ data: { runtime: SessionRuntimeDto } }>(`/workshop/channels/${id}/sessions/${sid}/runtime/${agentId}`),
    /** 修改单 runtime：expectedRevision CAS；next_turn 生效（当前回合不打断） */
    updateSessionRuntime: (id: string, sid: string, agentId: string, body: {
      expectedRevision: number
      reset?: boolean
      overrides?: {
        harness?: string | null
        provider?: string | null
        model?: string | null
        effort?: string | null
        runtimePrompt?: string | null
        prefabBinding?: { prefabId: string, revision: number, slotValues?: Record<string, string> } | null
      }
    }) =>
      http.patch<{ data: { runtime: SessionRuntimeDto, effectiveAt: 'next_turn' } }>(`/workshop/channels/${id}/sessions/${sid}/runtime/${agentId}`, body),
    /** 工业绑定摘要（只读；写入走 agent-tools/bindings，同一 agentId） */
    getSessionRuntimeBindings: (id: string, sid: string, agentId: string) =>
      http.get<{ data: SessionRuntimeBindingsDto }>(`/workshop/channels/${id}/sessions/${sid}/runtime/${agentId}/bindings`),
    /** 会话绑定范围（product/line/recipes）：创建快照基线 + 运行期覆盖 */
    getSessionBinding: (id: string, sid: string) =>
      http.get<{ data: SessionBindingDto }>(`/workshop/channels/${id}/sessions/${sid}/binding`),
    updateSessionBinding: (id: string, sid: string, body: { expectedRevision: number, reset?: boolean, productId?: string, recipeIds?: string[] }) =>
      http.patch<{ data: { binding: SessionBindingDto, effectiveAt: 'next_turn' } }>(`/workshop/channels/${id}/sessions/${sid}/binding`, body),
    /** 请求下一回合重建该运行实例（刷新装配期提示/工具面） */
    rebuildSessionRuntime: (id: string, sid: string, agentId: string) =>
      http.post<{ data: { queued: boolean, effectiveAt: 'next_turn' } }>(`/workshop/channels/${id}/sessions/${sid}/runtime/${agentId}/rebuild`, {}),
    /** Agent 工业绑定（与 town 页同一 REST 面） */
    listAgentBindings: (agentId: string) =>
      http.get<{ data: { bindings: Array<{ id: string, agentId: string, nodeId: string, kind: RuntimeBindingKindDto, mode: 'auto' | 'manual' }> } }>('/workshop/agent-tools/bindings', { agentId }),
    addAgentBinding: (body: { agentId: string, nodeId: string, kind: RuntimeBindingKindDto, mode?: 'auto' | 'manual' }) =>
      http.post<{ data: { binding: { id: string }, modeForced?: string, notice?: string } }>('/workshop/agent-tools/bindings', body),
    updateAgentBinding: (bindingId: string, body: { mode?: 'auto' | 'manual', confirm?: boolean }) =>
      http.patch<{ data: { binding: { id: string, mode: string } } }>(`/workshop/agent-tools/bindings/${bindingId}`, body),
    removeAgentBinding: (bindingId: string) =>
      http.delete<{ data: unknown }>(`/workshop/agent-tools/bindings/${bindingId}`),
    createChannelSession: (id: string, body: { title?: string, productId?: string, visibility?: 'private' | 'channel', workProjectId?: string | null }) =>
      http.post<{ data: { sessionId: string, title: string, visibility?: 'private' | 'channel', workProjectId?: string | null, members: SessionCloneMemberDto[] } }>(`/workshop/channels/${id}/sessions`, body),
    /** 用户登记的工作目录（新会话选择器；owner 视角） */
    listWorkProjects: () => http.get<{ data: { items: WorkProjectDto[] } }>('/workshop/work-projects'),
    createWorkProject: (body: { name?: string, path: string }) =>
      http.post<{ data: { id: string, name: string, rootPath: string } }>('/workshop/work-projects', body),
    renameWorkProject: (id: string, body: { name: string }) =>
      http.patch<{ data: { id: string, name: string } }>(`/workshop/work-projects/${id}`, body),
    deleteWorkProject: (id: string) => http.delete<{ data: { deleted: true } }>(`/workshop/work-projects/${id}`),
    /** 一次性打开凭据（桌面桥消费；Web 不消费） */
    revealSessionWorkspace: (id: string, sid: string) =>
      http.post<{ data: { token: string } }>(`/workshop/channels/${id}/sessions/${sid}/workspace/reveal`, {}),
    /** 会话人工成员 + clone 名册（读权限） */
    listSessionMembers: (id: string, sid: string) =>
      http.get<{ data: SessionMembersView }>(`/workshop/channels/${id}/sessions/${sid}/members`),
    /** 邀请频道成员加入会话（创建者/owner 可邀请） */
    inviteSessionMembers: (id: string, sid: string, body: { userIds: string[] }) =>
      http.post<{ data: { invited: string[], skipped: Array<{ userId: string, reason: string }> } }>(`/workshop/channels/${id}/sessions/${sid}/members/invite`, body),
    /** 加入公开会话 */
    joinChannelSession: (id: string, sid: string) =>
      http.post<{ data: { sessionId: string, title: string, visibility: 'private' | 'channel', role: string } }>(`/workshop/channels/${id}/sessions/${sid}/members/join`, {}),
    /** 离开会话（创建者不可离开） */
    leaveChannelSession: (id: string, sid: string) =>
      http.post<{ data: { left: boolean } }>(`/workshop/channels/${id}/sessions/${sid}/members/leave`, {}),
    /** 切换会话公开/私有 */
    setChannelSessionVisibility: (id: string, sid: string, body: { visibility: 'private' | 'channel' }) =>
      http.patch<{ data: { sessionId: string, visibility: 'private' | 'channel', canManage: boolean } }>(`/workshop/channels/${id}/sessions/${sid}/visibility`, body),
    /** 我的待接受会话邀请（跨频道） */
    listSessionInvites: () => http.get<{ data: { invites: SessionInviteDto[] } }>('/workshop/sessions/invites'),
    /** 会话邀请用户目录（只返回 id/name；q≥2） */
    searchUserDirectory: (q: string, limit = 10) =>
      http.get<{ data: Array<{ id: string, name: string }> }>('/workshop/users/directory', { q, limit }),
    acceptSessionInvite: (sid: string) =>
      http.post<{ data: { sessionId: string, channelId: string, workspaceId?: string | null, title: string, visibility: 'private' | 'channel', role: string, isMember: boolean, canPost: boolean } }>(`/workshop/sessions/invites/${sid}/accept`, {}),
    declineSessionInvite: (sid: string) =>
      http.post<{ data: { declined: boolean } }>(`/workshop/sessions/invites/${sid}/decline`, {}),
    /** 关闭会话(级联:在飞任务按树取消 + clone 实例停用;幂等) */
    closeChannelSession: (id: string, sid: string, body?: { reason?: string }) =>
      http.post<{ data: { canceledTasks: number, clones: string[] } }>(`/workshop/channels/${id}/sessions/${sid}/close`, body ?? {}),
    /** 改名（仅展示标题） */
    renameChannelSession: (id: string, sid: string, body: { title: string }) =>
      http.patch<{ data: { sessionId: string, title: string } }>(`/workshop/channels/${id}/sessions/${sid}`, body),
    /** 归档（active 会话会先关闭并取消在飞任务；归档后从常规清单隐藏） */
    archiveChannelSession: (id: string, sid: string) =>
      http.post<{ data: { archived: true, archivedAt: string, canceledTasks: number, clones: string[] } }>(`/workshop/channels/${id}/sessions/${sid}/archive`, {}),
    /** 恢复已归档会话（保持 closed，回到常规清单） */
    restoreChannelSession: (id: string, sid: string) =>
      http.post<{ data: { restored: true, already: boolean } }>(`/workshop/channels/${id}/sessions/${sid}/restore`, {}),
    /** 恢复归档并重新打开（closed → active，继续对话） */
    reopenChannelSession: (id: string, sid: string) =>
      http.post<{ data: { reopened: true, already: boolean } }>(`/workshop/channels/${id}/sessions/${sid}/reopen`, {}),
    /** 永久删除已归档会话（不可恢复；后端级联清理 DB + 节点绑定持久层） */
    deleteChannelSession: (id: string, sid: string) =>
      http.delete<{ data: { sessions: number, agents: number, messages: number, tasks: number, chatMessages: number, chatDeliveries: number, memories: number, clones: number } }>(`/workshop/channels/${id}/sessions/${sid}`),
    /** 归档对话管理清单（owner/admin 可见范围内） */
    listArchivedSessions: () => http.get<{ data: ArchivedSessionDto[] }>('/workshop/sessions/archived'),
    /** Session Context brief（确定性装配） */
    getSessionBrief: (id: string, sid: string) => http.get<{ data: SessionBriefDto | null }>(`/workshop/channels/${id}/sessions/${sid}/brief`),
    /** 注入 v2：prompt 前最终装配文本（分层块预览） */
    getSessionBlock: (id: string, sid: string) => http.get<{ data: { block: string | null } }>(`/workshop/channels/${id}/sessions/${sid}/brief`, { format: 'block' }),
    /** Session Context 有界历史 */
    getSessionHistory: (id: string, sid: string, limit = 80) => http.get<{ data: SessionHistoryDto[] }>(`/workshop/channels/${id}/sessions/${sid}/history`, { limit }),
    /** 手工会话发送消息（投给 @ 指名的会话成员 clone，缺省 lead clone；requireReply；idempotency key scoped to actor/session） */
    sendSessionMessage: (id: string, sid: string, body: { text: string, clientMessageId: string, toAgentId?: string, resumeOf?: string, attachmentIds?: string[], workspaceId?: string, workspaceContext?: WorkspaceContextInput, workspaceMentions?: WorkspaceMentionInput[] }) =>
      http.post<{ data: { messageId: string, toAgentId?: string, toAgentName?: string } }>(`/workshop/channels/${id}/sessions/${sid}/messages`, body),
    /** 开启对话：建会话 + 首条消息/任务（ChatGPT 式；失败自动回收空会话） */
    startSession: (id: string, body: StartSessionInput) =>
      http.post<{ data: StartSessionResult }>(`/workshop/channels/${id}/sessions/start`, body),
    /** 会话任务提交（任务行/assign 消息/子任务继承 session_id） */
    submitSessionTask: (id: string, sid: string, body: { title: string, description?: string, parts?: Array<{ text: string }>, mode?: 'goal' | 'loop' | 'pipeline', modeConfig?: Record<string, unknown>, assigneeId?: string, fromLabel?: string, budget_minutes?: number, workspaceMentions?: WorkspaceMentionInput[] }) =>
      http.post<{ data: TaskDto }>(`/workshop/channels/${id}/sessions/${sid}/tasks`, body),
    /** 人类收口会话任务：complete 级联取消子树 / terminate 取消整树 */
    resolveSessionTask: (id: string, sid: string, taskId: string, body: { action: 'complete' | 'terminate', note: string }) =>
      http.post<{ data: TaskDto }>(`/workshop/channels/${id}/sessions/${sid}/tasks/${taskId}/resolve`, body),
    /** 会话任务线（服务端按会话归属过滤；root + 子任务整棵树，正序） */
    listSessionTasks: (id: string, sid: string) =>
      http.get<{ data: TaskDto[] }>(`/workshop/channels/${id}/sessions/${sid}/tasks`),
    /** 人工暂停会话任务（可恢复叠加层，不改变 TaskState） */
    pauseSessionTask: (id: string, sid: string, taskId: string, body: { note?: string } = {}) =>
      http.post<{ data: TaskDto }>(`/workshop/channels/${id}/sessions/${sid}/tasks/${taskId}/pause`, body),
    /** 人工恢复已暂停任务（换 lease + resume brief 重投） */
    resumeSessionTask: (id: string, sid: string, taskId: string) =>
      http.post<{ data: TaskDto }>(`/workshop/channels/${id}/sessions/${sid}/tasks/${taskId}/resume`, {}),
    /** 人工中断当前回合（保留部分输出；任务回合转暂停） */
    interruptSessionTurn: (id: string, sid: string, body: { agentId?: string, reason?: string } = {}) =>
      http.post<{ data: { interrupted: boolean, agentId: string | null, messageId: string | null, taskId: string | null } }>(`/workshop/channels/${id}/sessions/${sid}/interrupt`, body),
    /** 会话 root 队列权威投影（active/queued/completed + 渠道级阻塞来源） */
    getSessionRootQueue: (id: string, sid: string) =>
      http.get<{ data: SessionRootQueueDto }>(`/workshop/channels/${id}/sessions/${sid}/root-queue`),
    listSessionWorkerSources: (id: string, sid: string) =>
      http.get<{ data: SessionWorkerSources }>(`/workshop/channels/${id}/sessions/${sid}/agent-sources`),
    /** 向活动手工会话添加 Worker（成功后下一轮懒装配独立 AgentRuntime）。 */
    addSessionAgent: (id: string, sid: string, body: AddSessionAgentInput) =>
      http.post<{ data: { member: { baseAgentId: string | null, cloneId: string, name: string, role: string }, runtime: Record<string, unknown> } }>(`/workshop/channels/${id}/sessions/${sid}/agents`, body),
    removeSessionAgent: (id: string, sid: string, cloneId: string) =>
      http.delete<{ data: { removed: boolean, cloneId: string } }>(`/workshop/channels/${id}/sessions/${sid}/agents/${cloneId}`),
    /** 会话消息流（服务端按会话归属过滤；正序返回；before+beforeId = 更早历史游标） */
    listSessionMessages: (id: string, sid: string, params: { limit?: number, before?: string, beforeId?: string } = {}) =>
      http.get<{ data: { sessionId: string, items: ChannelMessageDto[] } }>(`/workshop/channels/${id}/sessions/${sid}/messages`, params),
    /** runtime mailbox 消息清单(limit≤500;parts 已解析) */
    listChannelMessages: (id: string, limit = 200) => http.get<{ data: ChannelMessageDto[] }>(`/workshop/channels/${id}/messages`, { limit }),
    // channel agents
    listChannelAgents: (id: string) => http.get<{ data: AgentInfoDto[] }>(`/workshop/channels/${id}/agents`),
    addChannelAgent: (id: string, body: { agentId?: string, name?: string, harness?: string, role?: 'lead' | 'worker', config?: Record<string, unknown> }) =>
      http.post<{ data: AgentInfoDto }>(`/workshop/channels/${id}/agents`, body),
    updateChannelAgent: (id: string, agentId: string, body: { name?: string, harness?: string, config?: Record<string, unknown>, enabled?: 0 | 1, reason?: string }) =>
      http.request<{ data: { agentId: string, name: string, harness: string } }>({ method: 'PATCH', url: `/workshop/channels/${id}/agents/${agentId}`, data: body }),
    removeChannelAgent: (id: string, agentId: string) => http.delete<{ data: unknown }>(`/workshop/channels/${id}/agents/${agentId}`),
    /** HITL:独立中断指定成员运行时(worker/lead 均可;lead 停止同时停调度,下次任务提交自动重激活) */
    stopChannelAgent: (id: string, agentId: string) =>
      http.post<{ data: { agentId: string, stopped: boolean } }>(`/workshop/channels/${id}/agents/${agentId}/stop`, {}),
    // tasks
    listTasks: (id: string) => http.get<{ data: TaskDto[] }>(`/workshop/channels/${id}/tasks`),
    submitTask: (id: string, body: { title: string, description?: string, mode?: 'goal' | 'loop' | 'pipeline', modeConfig?: Record<string, unknown>, assigneeId?: string, fromLabel?: string, budget_minutes?: number, parts?: Array<{ text: string }> }) =>
      http.post<{ data: TaskDto }>(`/workshop/channels/${id}/tasks`, body),
    // messages(注入即时消息/队列消息;fromLabel = 人类发送者显示名)
    injectMessage: (id: string, body: { toAgentId: string, text: string, priority?: 'immediate' | 'task', requireReply?: boolean, fromLabel?: string }) =>
      http.post<{ data: unknown }>(`/workshop/channels/${id}/messages`, body),
    // memories
    listAgentMemories: (id: string, agentId: string) => http.get<{ data: MemoryRowDto[] }>(`/workshop/channels/${id}/agents/${agentId}/memories`),
    searchMemories: (id: string, agentId: string, body: { query: string, scope?: 'auto' | 'private' | 'shared', limit?: number }) =>
      http.post<{ data: MemorySnippetDto[] }>(`/workshop/channels/${id}/agents/${agentId}/memories/search`, body),
    saveMemory: (id: string, agentId: string, body: { title: string, content: string, importance?: number, dedupKey?: string, scope?: 'private' | 'shared' }) =>
      http.post<{ data: unknown }>(`/workshop/channels/${id}/agents/${agentId}/memories`, body),
    listTeamMemories: (id: string) => http.get<{ data: MemoryRowDto[] }>(`/workshop/channels/${id}/memories`),
    // queue / runtime
    queueOverview: (id: string) => http.get<{ data: Array<{ agentId: string, name: string, state: string, currentTaskId: string | null, queuedCount: number, completedCount: number }> }>(`/workshop/channels/${id}/queue`),
    runtimeStatus: () => http.get<{ data: { wiredAgents: string[], activeChannels: string[] } }>('/workshop/runtime'),
    // 定时任务(v16:绑定 Channel 的周期任务;interval 固定间隔 / daily 每日定点;R33:once 一次性)
    listSchedules: () => http.get<{ data: ScheduleDto[] }>('/workshop/schedules'),
    createSchedule: (body: ScheduleCreateBody) =>
      http.post<{ data: ScheduleDto }>('/workshop/schedules', body),
    updateSchedule: (id: string, body: ScheduleUpdateBody) =>
      http.request<{ data: ScheduleDto }>({ method: 'PATCH', url: `/workshop/schedules/${id}`, data: body }),
    deleteSchedule: (id: string) => http.delete<{ data: unknown }>(`/workshop/schedules/${id}`),
    /** 手动立即执行(与 timer 同路径;Channel 忙 → 409) */
    runSchedule: (id: string) => http.post<{ data: { runId: string, taskId?: string } }>(`/workshop/schedules/${id}/run`, {}),
    listScheduleRuns: (id: string, limit = 50) => http.get<{ data: ScheduleRunDto[] }>(`/workshop/schedules/${id}/runs`, { limit }),
    /** harness 注册表(引擎下拉/能力徽标;与 factory/manager 校验同源) */
    listHarnesses: () => http.get<{ data: { harnesses: HarnessMetaDto[] } }>('/workshop/harnesses'),
    /** harness 已配置的 LLM provider/model 目录(引擎官方目录面,5 分钟缓存) */
    listHarnessProviders: (harness: string) =>
      http.get<{ data: { catalog: { providers: Array<{ id: string, models: Array<{ id: string, efforts: string[], defaultEffort?: string }> }>, effortMode: 'levels' | 'freetext' | 'unsupported', note?: string } } }>(`/workshop/harnesses/${harness}/providers`),
    // tasks detail / lifecycle(P1 抽屉)
    /** §8:任务详情必须带 channelId —— 后端据此拒绝跨 Channel 串详情 */
    getTask: (taskId: string, channelId?: string) =>
      http.get<{ data: TaskDto }>(`/workshop/tasks/${taskId}`, channelId ? { channelId } : undefined),
    cancelTask: (taskId: string) => http.post<{ data: TaskDto }>(`/workshop/tasks/${taskId}/cancel`, {}),
    /** HITL:重试 FAILED 任务(优先原 assignee,否则队列最短空闲 worker) */
    retryTask: (taskId: string) => http.post<{ data: TaskDto }>(`/workshop/tasks/${taskId}/retry`, {}),
    /** HITL:统一应答路由(omp-dialog/dcw-approval/codex-approval/opencode-permission/dsh-permission) */
    respondHitl: (body: { kind: string, id: string, confirmed?: boolean, cancelled?: boolean, value?: string, answers?: Array<{ id?: string, answer: string }>, response?: string, comment?: string }) =>
      http.post<{ data: { ok: boolean, kind: string, id: string } }>('/workshop/hitl/respond', body),
    // 说明:v17 群聊 / 成员 / 用户通知不在此声明客户端封装 —— 它们由
    // `app/stores/workshop/{chat,notifications}.ts` 直接调用(那两个 store 才是唯一事实源与
    // 幂等收敛点)。此前这里曾并列一套同名 axios 封装,零调用点且各自的 envelope 类型
    // (interceptor 已解包 vs 取出 res.data)互相矛盾,属"同一批 URL 两条并存链路",
    // 已删除以免后人误用。新增群聊端点请加到对应 store,不要再回到本文件。
    // agent 模板库(P1;v10 用户隔离:private 仅本人,public 全员可用,内置只读)
    listTemplates: () => http.get<{ data: AgentTemplateDto[] }>('/workshop/agents'),
    /** AgentPrefab 可见清单（会话 runtime 编辑器的 prefab 下拉） */
    listAgentPrefabs: () => http.get<{ data: { prefabs: AgentPrefabSummaryDto[] } }>('/workshop/agent-prefabs'),
    /** 草稿 + 发布 revision 列表 */
    getAgentPrefab: (id: string) => http.get<{ data: AgentPrefabDetailDto }>(`/workshop/agent-prefabs/${id}`),
    /** 指定不可变 revision 的 prompt slots（绑定历史 revision 前展示） */
    getAgentPrefabRevision: (id: string, revision: number) =>
      http.get<{ data: AgentPrefabRevisionDto }>(`/workshop/agent-prefabs/${id}/revisions/${revision}`),
    createTemplate: (body: { name: string, harness: string, config?: Record<string, unknown>, visibility?: 'private' | 'public' }) =>
      http.post<{ data: AgentTemplateDto }>('/workshop/agents', body),
    updateTemplate: (id: string, body: { name?: string, harness?: string, config?: Record<string, unknown>, enabled?: number, visibility?: 'private' | 'public' }) =>
      http.request<{ data: AgentTemplateDto }>({ method: 'PATCH', url: `/workshop/agents/${id}`, data: body }),
    deleteTemplate: (id: string) => http.delete<{ data: unknown }>(`/workshop/agents/${id}`),
    // teams(P1 编组库;v10 可见性)
    listTeams: () => http.get<{ data: TeamDto[] }>('/workshop/teams'),
    createTeam: (body: { name: string, description?: string, visibility?: 'private' | 'public', plugins?: Array<{ name: string, enabled: boolean }> }) => http.post<{ data: TeamDto }>('/workshop/teams', body),
    updateTeam: (id: string, body: { name?: string, description?: string, visibility?: 'private' | 'public' }) =>
      http.request<{ data: TeamDto }>({ method: 'PATCH', url: `/workshop/teams/${id}`, data: body }),
    deleteTeam: (id: string) => http.delete<{ data: unknown }>(`/workshop/teams/${id}`),
    addTeamMember: (id: string, body: { agentId: string, role?: 'lead' | 'worker' }) =>
      http.post<{ data: TeamDto }>(`/workshop/teams/${id}/members`, body),
    removeTeamMember: (id: string, templateId: string) => http.delete<{ data: TeamDto }>(`/workshop/teams/${id}/members/${templateId}`),
    deployTeam: (teamId: string, channelId: string) => http.post<{ data: unknown }>(`/workshop/teams/${teamId}/deploy`, { channelId }),
    // channel 模板库(v10:场景 + 工作目录 + 成员组合;实例化一键建 channel)
    listChannelTemplates: () => http.get<{ data: ChannelTemplateDto[] }>('/workshop/channel-templates'),
    createChannelTemplate: (body: { name: string, description?: string, scenarioPrompt?: string, workspace?: string, lead?: ChannelTemplateDto['lead'], members?: ChannelTemplateMemberDto[], visibility?: 'private' | 'public' }) =>
      http.post<{ data: ChannelTemplateDto }>('/workshop/channel-templates', body),
    captureChannelTemplate: (body: { channelId: string, name: string, description?: string, visibility?: 'private' | 'public' }) =>
      http.post<{ data: ChannelTemplateDto }>('/workshop/channel-templates/from-channel', body),
    updateChannelTemplate: (id: string, body: { name?: string, description?: string, scenarioPrompt?: string, workspace?: string, visibility?: 'private' | 'public' }) =>
      http.request<{ data: ChannelTemplateDto }>({ method: 'PATCH', url: `/workshop/channel-templates/${id}`, data: body }),
    deleteChannelTemplate: (id: string) => http.delete<{ data: unknown }>(`/workshop/channel-templates/${id}`),
    /** 复制 Channel 模板 → 新私有副本(场景/工作目录/lead/成员含 Prefab 绑定全量照搬;属主=操作者) */
    cloneChannelTemplate: (id: string, name?: string) =>
      http.post<{ data: ChannelTemplateDto }>(`/workshop/channel-templates/${id}/clone`, { name }),
    instantiateChannelTemplate: (id: string, name?: string, options?: { enableKnowledgeBase?: boolean, channelMode?: ChannelMode }) =>
      http.post<{ data: { channelId: string, workspace: string, agentCount: number, leadAgentId?: string } }>(`/workshop/channel-templates/${id}/instantiate`, { name, ...options }),
    /** 从 Channel 模板实例化并挂载到 workspace(替代"挂载已有 Channel") */
    mountChannelTemplate: (wsId: string, tplId: string, name?: string) =>
      http.post<{ data: { channelId: string, workspace: string, agentCount: number, leadAgentId?: string } }>(`/workshop/workspaces/${wsId}/channel-templates/${tplId}`, { name }),
    // channel 成员的 harness 终端会话(rpc-ui 镜像;lanes 控制面板数据源)
    listChannelTerminals: (id: string) => http.get<{ data: TerminalSessionDto[] }>(`/workshop/channels/${id}/terminals`),
    // plugins(插件管理:清单为顶层 plugins key,非信封;启停 admin + 热重载;健康走插件自注册 /health)
    listPlugins: () => http.get<{ data: { plugins?: WorkshopPluginDto[], failures?: Array<{ source: string, error: string }>, initedAt?: string | null } }>('/workshop/plugins'),
    enablePlugin: (name: string) => http.post<{ data?: { ok?: boolean, enabled?: boolean } }>(`/workshop/plugins/${name}/enable`, {}),
    disablePlugin: (name: string) => http.post<{ data?: { ok?: boolean, enabled?: boolean } }>(`/workshop/plugins/${name}/disable`, {}),
    /** 插件健康检测(原始返回,非信封:rag-bridge 看 backend.ok && web.ok,diag-bridge 看 remote.status==='ok') */
    pluginHealth: (name: string) => http.get<Record<string, unknown>>(`/plugins/${name}/health`),
    // 团队(Channel)级插件开关(channel_plugins 表;source=default 表示未显式配置,默认全启用)
    listChannelPlugins: (id: string) =>
      http.get<{ data?: { plugins?: ChannelPluginStateDto[], source?: 'explicit' | 'default' } }>(`/workshop/channels/${id}/plugins`),
    putChannelPlugins: (id: string, body: { plugins: Array<{ name: string, enabled: boolean }> }) =>
      http.put<{ data?: { plugins?: ChannelPluginStateDto[], source?: 'explicit' | 'default' } }>(`/workshop/channels/${id}/plugins`, body),
    // AgentTeam 级插件开关(同表 team 作用域;部署 deploy 时传导到目标 channel)
    listTeamPlugins: (id: string) =>
      http.get<{ data?: { plugins?: ChannelPluginStateDto[], source?: 'explicit' | 'default' } }>(`/workshop/teams/${id}/plugins`),
    putTeamPlugins: (id: string, body: { plugins: Array<{ name: string, enabled: boolean }> }) =>
      http.put<{ data?: { plugins?: ChannelPluginStateDto[], source?: 'explicit' | 'default' } }>(`/workshop/teams/${id}/plugins`, body),
    // 工具目录与 Channel 级选择(2026-10-20)
    listTools: () => http.get<{ data?: GlobalToolViewDto }>('/workshop/tools'),
    getTool: (name: string) => http.get<{ data?: GlobalToolDto }>(`/workshop/tools/${name}`),
    syncTools: () => http.post<{ data?: { builtin: number, plugin: number, total: number, unavailable: number, at: string } }>('/workshop/tools/sync', {}),
    listChannelTools: (id: string) => http.get<{ data?: ChannelToolViewDto }>(`/workshop/channels/${id}/tools`),
    putChannelTools: (id: string, body: { disabledSkillIds?: string[], mode: 'all' | 'selected', tools: Array<{ name: string, enabled: boolean }> }) =>
      http.put<{ data?: ChannelToolViewDto }>(`/workshop/channels/${id}/tools`, body),
    resetChannelTools: (id: string) =>
      http.post<{ data?: ChannelToolViewDto }>(`/workshop/channels/${id}/tools/reset`, {}),
  }
}

/** 单角色资格(OK / ROLE_DENIED / PROFILE_DENIED / WRITE_GUARD / …) */
export interface ToolEligibilityDto {
  eligible: boolean
  reason: string
  message: string
}

/** Channel 工具视图行(GET /workshop/channels/:id/tools) */
export interface ChannelToolDto {
  name: string
  label: string
  description: string
  source: 'builtin' | 'plugin' | 'mcp'
  plugin: string | null
  pluginScope: string | null
  group: string
  roles: Array<'lead' | 'worker'>
  parameters: Record<string, unknown>
  available: boolean
  channelEnabled: boolean
  eligibility: { lead: ToolEligibilityDto, worker: ToolEligibilityDto }
  effective: { lead: boolean, worker: boolean }
}

export interface ChannelToolViewDto {
  disabledSkillIds?: string[]
  skills?: Array<{ id: string, name: string, origin?: string }>
  channelId: string
  mode: 'all' | 'selected'
  source: 'default' | 'explicit'
  updatedBy: string
  updatedAt: string | null
  stats: {
    total: number
    available: number
    eligibleLead: number
    eligibleWorker: number
    effectiveLead: number
    effectiveWorker: number
    blocked: number
    channelDisabled: number
  }
  tools: ChannelToolDto[]
}

/** 全局工具目录行(GET /workshop/tools) */
export interface GlobalToolDto extends Omit<ChannelToolDto, 'channelEnabled' | 'eligibility' | 'effective'> {
  firstSeenAt: string
  updatedAt: string
  definitionHash: string
  channels: Array<{ id: string, name: string, mode: 'all' | 'selected', enabled: boolean }>
}

export interface GlobalToolViewDto {
  lastSyncedAt: string | null
  stats: { total: number, builtin: number, plugin: number, available: number, disabledByChannels: number }
  tools: GlobalToolDto[]
}

/** 平台插件清单条目(GET /workshop/plugins;顶层 plugins key,兼容 {code,data} 信封) */
export interface WorkshopPluginDto {
  name: string
  version?: string
  description?: string
  scope?: string
  /** 内置插件(桥接插件) */
  builtin?: boolean
  enabled?: boolean
  hasClient?: boolean
  routes?: Array<{ method: string, path: string }>
  /** 装载失败原因 */
  error?: string | null
}

/** 团队(Channel)插件开关条目(GET/PUT /workshop/channels/:id/plugins) */
export interface ChannelPluginStateDto {
  name: string
  description?: string
  builtin?: boolean
  /** 该团队对此插件的开关 */
  enabled: boolean
}

/** harness 终端会话视图(GET /workshop/channels/:id/terminals) */
export interface TerminalSessionDto {
  pid: number
  agentId: string | null
  channelId: string | null
  name: string | null
  role: 'lead' | 'worker' | null
  harness: string
  alive: boolean
  running: boolean
  streaming: boolean
  startedAt: number
}

/** Agent 模板详情(全局;instances = 已克隆实例去向;v10 用户隔离字段) */
export interface AgentTemplateDto {
  id: string
  name: string
  harness: string
  config: Record<string, unknown>
  enabled: number
  /** 可见性:'private' 仅本人 | 'public' 全员可读可用 */
  visibility: 'private' | 'public'
  /** 内置模板(公开只读,任何人不可修改删除) */
  isBuiltin: boolean
  /** 归属用户(null = 内置) */
  ownerUserId: string | null
  /** 归属用户名(列表接口附注;'system' = 内置) */
  ownerName?: string | null
  /** WP3:列表只回 token 尾 4 位;全量仅在 rotate-token 响应一次性返回 */
  instances: Array<{ id: string, channelId: string, role: 'lead' | 'worker', tokenTail: string }>
  createdAt: string
  updatedAt: string
}

/** AgentTeam 详情(v10 用户隔离字段) */
export interface TeamDto {
  id: string
  name: string
  description?: string
  visibility: 'private' | 'public'
  isBuiltin: boolean
  ownerUserId: string | null
  ownerName?: string | null
  members: Array<{ templateId: string, name: string, harness: string, role: 'lead' | 'worker', addedAt: string }>
  createdAt: string
  updatedAt: string
}

/** Channel 模板成员条目(引用 Agent 模板或内联定义) */
export type ChannelTemplateMemberDto
  = | { templateId: string, role: 'lead' | 'worker' }
    | { inline: { name: string, harness: string, config?: Record<string, unknown> }, role: 'lead' | 'worker' }

/** Channel 模板详情(场景 + 工作目录 + 成员组合;v10) */
export interface ChannelTemplateDto {
  id: string
  name: string
  description: string
  scenarioPrompt: string
  workspace: string
  lead: { name: string, harness: string, config?: Record<string, unknown> } | null
  members: ChannelTemplateMemberDto[]
  visibility: 'private' | 'public'
  isBuiltin: boolean
  ownerUserId: string | null
  ownerName?: string | null
  /** 模板支持「知识库集成」选项(实例化时可启停 rag-bridge 插件) */
  knowledgeBaseCapable?: boolean
  createdAt: string
  updatedAt: string
}

/** AepSnapshot 的轻量 REST 对齐(WS 未连时兜底刷新;实际从 WS channel.snapshot 取) */
export type { AepSnapshot }

// 群聊/通知相关 DTO(ChatPermissionsDto / ChatSendResultDto / ChannelChatSettingsRowDto /
// NotificationPageDto)原先声明在此,但其唯一消费者是 `stores/workshop/{chat,notifications}.ts`,
// 该文件的同名封装已删除 —— 为避免"同一契约两处声明、改一处漏一处"的漂移,
// 这些类型随封装一起移除;需要时请从 store 导入。

/** 定时任务计划模式(v16 interval/daily;R33 once = 在 runAt 触发一次后置 done) */
export type ScheduleMode = 'interval' | 'daily' | 'once'

export interface ScheduleCreateBody {
  channelId: string
  name: string
  title: string
  description?: string
  mode: ScheduleMode
  intervalMs?: number
  dailyTime?: string
  /** once 模式的触发时刻(UTC ISO;服务端要求 now+60s ~ now+365d) */
  runAt?: string
  maxConsecutiveFailures?: number
}

export type ScheduleUpdateBody = Omit<ScheduleCreateBody, 'channelId' | 'name' | 'title' | 'mode'> & {
  name?: string
  title?: string
  mode?: ScheduleMode
  enabled?: 0 | 1
}

/** 定时任务计划(v16;服务端 ScheduleView 投影) */
export interface ScheduleDto {
  id: string
  channelId: string
  channelName: string
  name: string
  title: string
  description: string
  /** 'interval' 固定间隔 | 'daily' 每日定点 | 'once' 一次性 */
  mode: ScheduleMode
  intervalMs: number
  /** 'HH:MM'(daily;本地时区) */
  dailyTime: string
  /** once 模式的触发时刻(UTC ISO);其它模式为空 */
  runAt?: string | null
  enabled: number
  /** idle 待命 | waiting 等 Channel 收口 | running 触发在途 | disabled 已停用 | failed 熔断 | done 一次性已触发 */
  state: string
  /** 触发后落点的自动化会话(服务端在提供时返回;供「打开会话」直达) */
  sessionId?: string | null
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

/** 定时任务运行历史行(v16) */
export interface ScheduleRunDto {
  id: string
  scheduleId: string
  /** 'timer' 周期触发 | 'manual' 手动执行 */
  triggerKind: string
  taskId: string | null
  /** RUNNING | COMPLETED | FAILED */
  state: string
  error: string
  startedAt: string
  endedAt: string | null
}
