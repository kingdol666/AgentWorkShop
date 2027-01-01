/**
 * ManagerTasks —— 任务作业面:提交/派发/验收/队列/HITL
 * (拆分层,承 ManagerChannelTemplates)
 */
import { ManagerChannelTemplates } from './channel-templates'
import { parseTargetBand } from '../../verify/goal-completion'
import { handoverInstructions } from '../../verify/industrial-handover'
import { deliveryFilesSchema, verifyDelivery } from '../../verify/file-delivery'
import { resolveObservation, prepareHandover } from '../../verify/industrial-handover-runtime'
import type { A2AArtifact, Part } from '../../types/a2a'
import { TERMINAL_TASK_STATES } from '../../types/task'
import type { AgentStatusView, AgentTaskQueueView, WorkspaceTask, TaskState } from '../../types/task'
import type { ExecutionMode } from '../../agents/agent-interface'
import type { ModeConfig } from '../execution-mode'
import type { TaskPatch } from '../../db/task.repo'
import { AppError } from '../../../../utils/errors'
import { assertProjectRootCancelAllowed } from '../../projects/root-cancel-guard'

import { assertHarnessUsable } from '../../agents/harness-availability'
import { buildMessage, rowToTask, resolveSessionClone } from './helpers'
import { assertRootBudgetActive, declaredRootBudgetMs, resolveRootTask, ROOT_APPROVAL_GRACE_MS, ROOT_BUDGET_MAX_MS } from '../task-engine/root-budget'
import { audit } from '../../ops/ops'
import { collaborationInstructions, encodeTaskMode, extractTaskMode, isGoalSummaryArtifact } from '../execution-mode'
import { parseJson } from '../../db/database'
import { randomUUID } from 'node:crypto'
import { workshopSettings } from '../../settings'
import { DEFAULT_ROOT_TIMEOUT_MS } from '../../../../../shared/config/workshop-defaults'
import { assertDispatchAllowed } from '../task-engine/policy'
import { fenceToMetadata } from '../task-engine/lease'
import { assertNotLegacyRecoveryHeld } from '../task-engine/legacy-recovery'
import { currentExecutionScope } from '../../agents/execution-scope'
import { getToolApprovals } from '../../agents/tool-approvals'
import { createChannelSessionRepo } from '../../db/channel-session.repo'
import { activeSessionOfMember } from '../../agents/session-clone'
import { RECOVERY_BRIEF, recoveryBlocker } from './worker-recovery'

export abstract class ManagerTasks extends ManagerChannelTemplates {
  verifyTaskDelivery(task: WorkspaceTask, actor: { id: string, role: string }) {
    const paths = extractTaskMode(task)?.config.deliveryFiles
    if (!task.sessionId || task.parentId || !paths) {
      throw new AppError(409, 'DELIVERY_NOT_RECORDED', '此任务没有指定需要复核的文件。')
    }
    this.requireSessionManageable(task.channelId, task.sessionId, actor)
    return verifyDelivery(this.taskDeliveryRoot(task.channelId, task.sessionId), task, paths)
  }

  /** 任务配置只能引用执行单元内的 worker。将基础 id 固定到本会话实例，禁止改投其他会话。 */
  private resolveModeWorkers(
    channelId: string, sessionId: string | null, memberMap: Record<string, string>,
    assigneeId: string, mode: ExecutionMode | undefined, config: ModeConfig,
  ): ModeConfig {
    const resolveWorker = (id: string): string => {
      const target = sessionId ? resolveSessionClone(memberMap, id) : id
      const row = typeof target === 'string' && target ? this.deps.repos.channelAgents.findByChannelAgent(channelId, target) : null
      if (!row || row.id === assigneeId || row.enabled !== 1 || (row.sessionId ?? null) !== sessionId
        || (row.sessionRole ?? row.role) !== 'worker') {
        throw new AppError(409, 'TASK_WORKER_UNAVAILABLE', `任务所需成员不是本执行单元中可用的独立 worker: ${id}`)
      }
      assertHarnessUsable(row.harness, parseJson<Record<string, unknown>>(row.configJson, {}))
      return row.id
    }
    if (config.requireHandoffAck && !config.requiredWorkerIds?.length) {
      throw new AppError(400, 'INVALID_WORKER_REQUIREMENT', '要求交接确认时须显式指定 requiredWorkerIds')
    }
    if (config.requiredWorkerIds) {
      const owner = this.requireMember(channelId, assigneeId)
      if (mode !== 'goal' || !sessionId || owner.sessionRole !== 'lead' || owner.sessionId !== sessionId
        || owner.enabled !== 1 || !config.requiredWorkerIds.length || config.completionPolicy === 'no-deliverable') {
        throw new AppError(400, 'INVALID_WORKER_REQUIREMENT', '指定成员交付仅适用于会话 Lead 负责、需要交付物的 goal 根任务')
      }
      const requiredWorkerIds = [...new Set(config.requiredWorkerIds.map(resolveWorker))]
      const limit = Math.max(1, Number(workshopSettings().max_descendants_per_root ?? 6))
      if (requiredWorkerIds.length > limit) {
        throw new AppError(409, 'TASK_QUOTA_EXCEEDED', `指定 ${requiredWorkerIds.length} 名成员至少需要同等数量的子任务，当前总预算为 ${limit}。请缩减成员数或调整子任务预算。`)
      }
      return { ...config, requiredWorkerIds }
    }
    if (mode === 'pipeline' && config.stages) {
      if (config.stages.some(s => s.assigneeId)) {
        const owner = this.requireMember(channelId, assigneeId)
        if (owner.enabled !== 1 || owner.role !== 'lead' || (owner.sessionId ?? null) !== sessionId) {
          throw new AppError(400, 'INVALID_PIPELINE_OWNER', '指定成员的流水线须由本执行单元的 Lead 负责')
        }
      }
      return { ...config, stages: config.stages.map(s => s.assigneeId ? { ...s, assigneeId: resolveWorker(s.assigneeId) } : s) }
    }
    return config
  }

  /**
   * 人类向 channel 提交任务(HITL 控制面入口):
   *  - 缺省 assigneeId → 自动路由 lead(原行为);
   *  - 指定 assigneeId(Composer @ 某成员)→ 直发该成员:任务 create→ASSIGNED,
   *    assign 消息直投其信箱(不经 lead 调度,人类即此刻的调度者);
   *  - fromLabel(登录用户名)盖章 x-aw-from-label → 时间线以"用户章"渲染发送者。
   */
  async submitChannelTask(input: {
    channelId: string
    title: string
    description?: string
    parts?: Part[]
    mode?: ExecutionMode
    modeConfig?: ModeConfig
    /** HITL 直发目标(缺省 lead);须为本 channel 启用成员 */
    assigneeId?: string
    /** 人类发送者显示名(时间线归属) */
    fromLabel?: string
    /** 根任务执行预算(分钟;缺省沿用 workshop.root_timeout_ms;上限 6h) */
    budgetMinutes?: number
    /** 可信 Agent 入口的发起者；用户提交保持空值。 */
    creatorAgentId?: string
    /** 附加到直派 assign 消息的元数据（如 Composer 工作区路径选择）。 */
    messageMetadata?: Record<string, unknown>
    /**
     * 会话归属（2026-12-02 会话驱动）：
     *  - 显式传入时任务行、assign 消息、后续子任务统一继承该 session；
     *  - 缺省时若 assignee 是会话 clone，按持久化成员关系自动派生（任务行不再丢 session_id）；
     *  - 传入 session 时 assignee 可为该会话的 clone 或基础成员（基础成员自动映射到 clone）。
     */
    sessionId?: string
    /** R34-09 客户端幂等键:同频道+同会话+同键重复提交返回既有根任务;跨会话归属冲突 409 */
    clientTaskId?: string
  }, loop?: {
    replay: boolean
    submitNext: (assigneeId: string, clientTaskId: string) => Promise<WorkspaceTask>
  }): Promise<WorkspaceTask> {
    const channel = this.deps.repos.channels.findById(input.channelId)
    if (!channel || !channel.leadAgentId) {
      throw new AppError(400, 'NO_LEAD_AGENT', `channel ${input.channelId} 无 lead,请先创建 lead`)
    }
    if (channel.enabled !== 1) {
      throw new AppError(403, 'CHANNEL_DISABLED', `channel ${input.channelId} 已禁用`)
    }
    if (this.getTaskEngine().hasLegacyRecoveryHold(input.channelId)) {
      throw new AppError(409, 'LEGACY_EXECUTION_RECOVERY_REQUIRED', '频道存在待核查的历史任务,暂不接收新任务')
    }
    this.ensureChannelActive(input.channelId)
    // 标题是展示字段不是身份：不同请求允许同标题并排入队；chat 重投由来源消息键幂等。
    // HITL 直发目标校验 + 容错寻址(id/名字/唯一前缀;人类输入名字即可直发)
    let assigneeId = channel.leadAgentId
    if (input.assigneeId && input.assigneeId !== channel.leadAgentId) {
      assigneeId = this.resolveMemberRef(input.channelId, input.assigneeId).id
    }
    // 会话作用域：显式 session 优先；否则按 assignee 的 clone 关系派生。
    // 任务行必须落 session_id —— 否则会话任务线只能靠 assignee 反推，
    // 历史任务与成员变更后会出现归属丢失（2026-12-02 会话驱动改造）。
    const sessionRows = createChannelSessionRepo(this.deps.db).listByChannel(input.channelId)
    let sessionId = input.sessionId ?? null
    let memberMap: Record<string, string> = {}
    if (sessionId) {
      const sessionRow = sessionRows.find(row => row.id === sessionId)
      if (!sessionRow) throw new AppError(404, 'NOT_FOUND', `会话不存在或不属于当前 Channel: ${sessionId}`)
      if (sessionRow.status !== 'active') throw new AppError(409, 'SESSION_CLOSED', '会话已关闭，不能继续下发任务')
      memberMap = parseJson<Record<string, string>>(sessionRow.memberMapJson, {})
      const cloneIds = new Set(Object.values(memberMap))
      // 基础成员 → 本会话 clone；clone 原样保留；其余成员拒绝（防止跨会话串线）
      if (!cloneIds.has(assigneeId)) {
        const mapped = memberMap[assigneeId]
        if (!mapped || !cloneIds.has(mapped)) {
          throw new AppError(409, 'SESSION_MEMBER_UNAVAILABLE', '任务目标不属于该会话的成员实例')
        }
        assigneeId = mapped
      }
    }
    else {
      const session = activeSessionOfMember(sessionRows, assigneeId)
      sessionId = session?.id ?? null
      if (session) memberMap = parseJson<Record<string, string>>(session.memberMapJson, {})
    }
    // R34-09 clientTaskId 幂等:同频道+同会话+同键 → 复用既有根;键被别的会话占用 → 409 归属冲突。
    if (input.clientTaskId) {
      const existing = this.deps.repos.tasks.findRootByClientTaskId(input.channelId, input.clientTaskId)
      if (existing) {
        if (loop?.replay) throw new AppError(409, 'LOOP_ROOT_CONFLICT', '循环重放不能复用已有任务键')
        if (existing.sessionId !== (sessionId ?? null)) {
          throw new AppError(409, 'PROJECT_SOURCE_CONFLICT', 'clientTaskId 已绑定其他会话,拒绝复用')
        }
        return rowToTask(existing)
      }
    }
    // 任务执行前强校验:收件引擎不可用直接 409(不留「已创建即失败」的幽灵任务)
    const assigneeRow = this.deps.repos.channelAgents.findByChannelAgent(input.channelId, assigneeId)
    if (assigneeRow) assertHarnessUsable(assigneeRow.harness, parseJson<Record<string, unknown>>(assigneeRow.configJson, {}))
    if (input.mode === 'loop') {
      const cfg = input.modeConfig ?? {}
      const finiteIterations = Number.isFinite(cfg.maxIterations) && Number(cfg.maxIterations) > 0
      const finiteDuration = Number.isFinite(cfg.maxDurationMs) && Number(cfg.maxDurationMs) > 0
      if (!finiteIterations && !finiteDuration) {
        throw new AppError(400, 'LOOP_BUDGET_REQUIRED', 'loop 模式必须提供有限的 maxIterations 或 maxDurationMs')
      }
    }
    if (/^\[mode:goal\](?:\[required-workers:[^\]]*\](?:\[handoff-ack\])?)?\[handover:/.test(input.description ?? '')) {
      throw new AppError(400, 'INVALID_HANDOVER', '请通过 modeConfig.industrialHandover 提交工况交班配置。')
    }
    const handover = input.modeConfig?.industrialHandover
    const files = input.modeConfig?.deliveryFiles
    const mode = input.mode ?? (input.modeConfig?.requiredWorkerIds || handover || files ? 'goal' : undefined)
    if (files !== undefined) {
      if (!sessionId || mode !== 'goal' || handover || input.modeConfig?.completionPolicy === 'no-deliverable'
        || !deliveryFilesSchema.safeParse(files).success) {
        throw new AppError(400, 'INVALID_DELIVERY_SCOPE', '请在独立的会话 goal 任务中指定有效的交付文件清单。')
      }
      this.taskDeliveryRoot(input.channelId, sessionId)
    }
    if (handover) {
      if (mode !== 'goal' || input.modeConfig?.completionPolicy === 'no-deliverable') {
        throw new AppError(400, 'INVALID_HANDOVER', '工况交班只支持需交付的 goal 根任务。')
      }
      if (parseTargetBand([input.title, input.description, input.modeConfig?.goalCriteria].join('\n'))) {
        throw new AppError(400, 'INVALID_HANDOVER', '请分开提交工况交班和目标±容差的达标验收任务，交班目标仅通过配置传入。')
      }
      resolveObservation(assigneeId, sessionId, handover, this.channelSessionScopeOfAgent(input.channelId, assigneeId), channel.ownerUserId)
    }
    const config = this.resolveModeWorkers(input.channelId, sessionId, memberMap, assigneeId, mode, input.modeConfig ?? {})
    const description = mode
      ? encodeTaskMode(mode, config, input.description ?? '')
      : input.description
    if (!files && extractTaskMode({ description })?.config.deliveryFiles) {
      throw new AppError(400, 'INVALID_DELIVERY_SCOPE', '请使用 modeConfig.deliveryFiles 指定交付文件。')
    }
    // 预算:人类入口可显式声明 budget_minutes —— 多阶段/HITL 工业链路在 15min
    // 默认预算下会被处决(2026-11-29 实测:90min 种子任务因 zod strip 仍按默认执行)。
    // 未声明沿用 root_timeout_ms;上限 6h 防滥用。
    // 2026-11-30 评审:mode 根此前无条件不给 deadline,而 composer 永远带 mode →
    // 显式声明的 budget_minutes 算完即丢;改为「声明了预算就给 deadline」。
    const budgetMs = declaredRootBudgetMs(input.budgetMinutes)
      ?? Math.max(10_000, Number(workshopSettings().root_timeout_ms ?? DEFAULT_ROOT_TIMEOUT_MS))
    const deadlineAt = !input.mode || input.budgetMinutes != null
      ? new Date(Date.now() + Math.max(10_000, budgetMs)).toISOString()
      : undefined
    // 仅自动循环重放需拒绝同名在途根，人工新请求按 clientTaskId 幂等。
    if (loop?.replay) {
      const normTitle = (s: string) => s.replace(/\s+/g, '')
      if (this.deps.repos.tasks.listRoots(input.channelId).some(r =>
        !TERMINAL_TASK_STATES[r.state as TaskState] && r.assigneeId === assigneeId
        && normTitle(r.title) === normTitle(input.title))) {
        throw new AppError(409, 'LOOP_ROOT_CONFLICT', '循环重放不能复用同名活动任务')
      }
    }
    let task = this.getTaskEngine().create({
      channelId: input.channelId,
      creatorId: input.creatorAgentId ?? '',
      assigneeId,
      title: input.title,
      description,
      parts: input.parts,
      // 一切 parentId 为空的任务都是 root,必须拿到 FIFO 序号(§2.1 UNIQUE(channel_id, root_queue_seq)):
      // 旧实现在「人类直发 worker」时显式传 null,导致该 root 被 rootQueue 的
      // `root_queue_seq IS NOT NULL` 过滤掉 —— activeRootId 变 null,FIFO 准入闸门
      // 与调度器 activeRoot 守卫同时失效,而前端仍把它当 active 显示。
      rootQueueSeq: undefined,
      deadlineAt,
      sessionId,
      clientTaskId: input.clientTaskId ?? undefined,
    })
    // 会话根由信箱在 FIFO 入场后转 WORKING；排队期间保持 SUBMITTED，执行预算从入场起算。
    if (!sessionId && assigneeId !== channel.leadAgentId) {
      task = this.getTaskEngine().transition(task.id, 'ASSIGNED', 'system')
    }
    // Lead-owned root tasks are scheduler inputs, not assign messages. Routing an
    // `x-aw-task-kind=assign` message to the Lead immediately wakes its AgentRuntime
    // and transitions the root to WORKING before FIFO admission can run; when two
    // roots are submitted together, the later root then appears to execute in
    // parallel with the active root. Keep the user payload in the task's input
    // artifact and let SchedulerLoop admit the root in root_queue_seq order.
    if (assigneeId === channel.leadAgentId) {
      this.ensureChannelRuntime(input.channelId).wakeScheduler()
      return task
    }

    // 不能只在任务表保存阶段/协作约束。会话 Lead 的首次模型回合从 assign 的 parts 取正文。
    const brief = [input.title, input.description ?? ''].filter(Boolean).join('\n')
    const parts = input.parts?.length ? [...input.parts] : [{ text: brief }]
    const instructions = collaborationInstructions(mode === 'pipeline' ? { stages: config.stages } : { requiredWorkerIds: config.requiredWorkerIds, requireHandoffAck: config.requireHandoffAck })
    if (instructions) parts.push({ text: instructions })
    if (files) parts.push({ text: `完成前逐项核对会话工作区内的文件：${JSON.stringify(files)}。提交后由平台核验并记录文件摘要。如需修订请使用正式任务。` })
    if (config.requiredWorkerIds?.length && assigneeRow) {
      const blocker = recoveryBlocker(this.deps.db, assigneeRow)
      parts.push({ text: blocker ? `${blocker}可正常首次派发。若成员失败请报告阻塞，不要改标题重派。` : RECOVERY_BRIEF })
    }
    if (handover) parts.push({ text: handoverInstructions(handover) })
    this.routeAssignedRoot(task, parts, {
      ...input.messageMetadata,
      ...(input.fromLabel ? { 'x-aw-from-label': input.fromLabel } : {}),
    })
    // 仅为已成功投递的新根登记循环，幂等命中、文本中的模式标记都不能启动循环。
    if (sessionId && input.mode === 'loop' && !input.creatorAgentId && loop && !loop.replay) {
      this.sessionLoops.register(task, input.modeConfig ?? {}, loop.submitNext)
    }
    this.wakeAgent(input.channelId, assigneeId)
    this.ensureChannelRuntime(input.channelId).wakeScheduler()
    return task
  }

  /**
   * 项目派发：只创建 Channel root task（assignee=Channel lead），不投 assign 消息，
   * 由 Channel SchedulerLoop 按 FIFO 接取；source key 幂等，deadline 用项目预算。
   */
  async submitProjectRoot(input: {
    projectId: string
    workItemId: string
    attemptNo: number
    sourceKey: string
    traceId?: string
    channelId: string
    /** 任务实例 Channel 的 lead（缺省 = Channel lead；项目任务实例路径显式传入） */
    assigneeId?: string
    /** Session Context：任务归属会话（任务实例 Channel 的 active session） */
    sessionId?: string
    title: string
    description?: string
    parts?: Part[]
    execBudgetMinutes?: number
  }): Promise<{ task: WorkspaceTask, created: boolean }> {
    const channel = this.deps.repos.channels.findById(input.channelId)
    if (!channel || !channel.leadAgentId) {
      throw new AppError(400, 'NO_LEAD_AGENT', `channel ${input.channelId} 无 lead,请先创建 lead`)
    }
    if (channel.enabled !== 1) throw new AppError(403, 'CHANNEL_DISABLED', `channel ${input.channelId} 已禁用`)
    if (this.getTaskEngine().hasLegacyRecoveryHold(input.channelId)) {
      throw new AppError(409, 'LEGACY_EXECUTION_RECOVERY_REQUIRED', '频道存在待核查的历史任务,暂不接收新任务')
    }
    this.ensureChannelActive(input.channelId)
    const assigneeId = input.assigneeId ?? channel.leadAgentId
    const assigneeRow = this.deps.repos.channelAgents.findByChannelAgent(input.channelId, assigneeId)
    if (!assigneeRow || assigneeRow.enabled !== 1) {
      throw new AppError(400, 'NO_LEAD_AGENT', `channel ${input.channelId} 执行成员不存在或已停用: ${assigneeId}`)
    }
    assertHarnessUsable(assigneeRow.harness, parseJson<Record<string, unknown>>(assigneeRow.configJson, {}))
    const budgetMs = Math.max(10_000, Number(input.execBudgetMinutes ?? 60) * 60_000)
    const deadlineAt = new Date(Date.now() + budgetMs).toISOString()
    const { task, created } = this.getTaskEngine().createOrGetRoot({
      channelId: input.channelId,
      creatorId: `project:${input.projectId}`,
      assigneeId,
      title: input.title,
      description: input.description,
      parts: input.parts,
      sourceChatMessageId: input.sourceKey,
      deadlineAt,
      source: 'project',
      projectId: input.projectId,
      projectWorkItemId: input.workItemId,
      projectAttemptNo: input.attemptNo,
      sessionId: input.sessionId ?? null,
      traceId: input.traceId ?? '',
    })
    // 幂等命中时不能把别的项目/工作项 root 当成自己的。
    if (task.projectId !== input.projectId || task.projectWorkItemId !== input.workItemId) {
      throw new AppError(409, 'PROJECT_SOURCE_CONFLICT', 'source key 已对应其他项目/工作项，拒绝复用')
    }
    this.ensureChannelRuntime(input.channelId).wakeScheduler()
    // Router v3：项目 root 不能只依赖 SchedulerLoop 的隐性 wake（omp 冷启动/lead 重载窗口里
    // 实测 SUBMITTED 滞留到 D1 10min 兜底）。创建即投递 task-scoped assign 消息，让 lead
    // 通过 mailbox 消费循环稳健入场；D1 仍保留为兜底。
    if (created) {
      const brief = [input.title, input.description ?? ''].filter(Boolean).join('\n')
      const assign = buildMessage(
        input.channelId,
        'ROLE_USER',
        [{ text: brief || input.title }],
        {
          'x-aw-target-agent': task.assigneeId,
          'x-aw-msg-priority': 'immediate',
          'x-aw-task-kind': 'assign',
          'x-aw-task-id': task.id,
          ...fenceToMetadata(task),
          'x-aw-from-label': '项目派发',
          ...(input.sessionId ? { 'x-aw-session-id': input.sessionId } : {}),
        },
      )
      assign.taskId = task.id
      this.route(input.channelId, assign)
      this.wakeAgent(input.channelId, task.assigneeId)
    }
    return { task, created }
  }

  async dispatchTask(
    channelId: string,
    callerAgentId: string,
    input: {
      parentTaskId?: string
      assigneeId: string
      title: string
      description?: string
      parts?: Part[]
      routeReason?: string
    },
  ): Promise<WorkspaceTask> {
    const caller = this.requireMember(channelId, callerAgentId)
    if (caller.role !== 'lead') {
      throw new AppError(403, 'SCOPE_VIOLATION', '仅 lead 可 dispatch 任务')
    }
    const assignee = this.deps.repos.channelAgents.findByChannelAgent(channelId, input.assigneeId)
    if (!assignee) {
      throw new AppError(403, 'SCOPE_VIOLATION', 'assignee 不在本 channel')
    }
    // 执行前强校验:worker 引擎未安装 → 报错回 lead(可改派),不产生必败子任务
    assertHarnessUsable(assignee.harness, parseJson<Record<string, unknown>>(assignee.configJson, {}))
    currentExecutionScope()?.assertActive()
    let task: WorkspaceTask
    if (input.parentTaskId) {
      const parent = this.requireTaskInScope(channelId, callerAgentId, input.parentTaskId)
      // 预算租约:过期根不得再派发新子任务(2026-11-29 实测:到期 52s 后仍派子任务)
      try {
        assertRootBudgetActive(id => this.getTaskEngine().get(id), parent.id)
      }
      catch (err) {
        throw new AppError(409, 'ROOT_BUDGET_EXHAUSTED', err instanceof Error ? err.message : String(err))
      }
      // 防重复派发守卫(确定性,不依赖 LLM 纪律):同父任务下同标题子任务
      //  - 在途(非终态)→ 拒绝,告知等待现有执行(省 token 不重跑)
      //  - 已完成且有交付 → 拒绝,直接附上既有成果预览(lead 可引用,不必重做)
      const norm = (s: string): string => s.replace(/\s+/g, ' ').trim().toLowerCase()
      const siblings = this.getTaskEngine().list(channelId).filter(t => t.parentId === input.parentTaskId)
      const required = extractTaskMode(parent)?.config.requiredWorkerIds
      if (required?.length && parent.sessionId) {
        if (parent.assigneeId !== callerAgentId || caller.sessionId !== parent.sessionId) {
          throw new AppError(403, 'SCOPE_VIOLATION', '仅本会话根任务 Lead 可派发指定成员任务')
        }
        const failed = siblings.some(t => t.state === 'FAILED' && required.includes(t.assigneeId) && !t.supersededByTaskId)
        if (failed) {
          const blocker = recoveryBlocker(this.deps.db, caller)
          if (blocker) throw new AppError(409, 'RECOVERY_TOOL_UNAVAILABLE', `${blocker}请报告失败分支，勿重复派发。`)
        }
      }
      const dupTitle = (t: WorkspaceTask): boolean => norm(t.title) === norm(input.title)
      const inFlight = siblings.find(t => dupTitle(t) && !['COMPLETED', 'CANCELED', 'FAILED'].includes(t.state))
      if (inFlight) {
        throw new AppError(409, 'DUPLICATE_DISPATCH', `子任务 "${input.title}" 已在执行中(状态 ${inFlight.state},指派 ${inFlight.assigneeId?.slice(0, 8) ?? '?'})。不要重复派发——等待其完成;若内容有差异请换一个能区分意图的标题。`)
      }
      const done = siblings.find(t => dupTitle(t) && t.state === 'COMPLETED' && t.artifacts.length > 0)
      if (done) {
        const preview = done.artifacts[0]?.parts
          ?.map(p => ('text' in p ? p.text : ''))
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 300) ?? ''
        throw new AppError(409, 'DUPLICATE_DISPATCH', `子任务 "${input.title}" 已完成并交付(任务 ${done.id})。已有成果:${preview || '(见任务详情)'}。直接引用该成果即可,不要重复派发相同工作。`)
      }
      // 父任务接取:dispatch 的合法前置状态是 WORKING/WAITING。
      //  - 人类任务入口提交的根任务初态 ASSIGNED,由运行时消费 assign 投递时接取 → WORKING;
      //  - lead 经 submit_task 登记的根任务初态停在 SUBMITTED，等调度器或会话信箱接取。
      // 于是 lead 在同一回合里 submit_task → dispatch_task 时父任务仍是 SUBMITTED,
      // 旧实现会走到 TaskEngine.dispatch 的后半段才 transition(WAITING):
      // 非法迁移 SUBMITTED → WAITING 抛出,而**子任务此时已落库**(dispatch 先建子后迁父),
      // 留下"SUBMITTED 父任务下挂孤儿子任务"的脏状态,子任务也永远不会被验收。
      // 与 SchedulerLoop.execute('dispatch') 的 SUBMITTED → WORKING 保持同一口径:
      // 由 lead 先接取父任务,再分解。此处前置校验,后续 dispatch 不再可能抛迁移异常。
      // 终态父任务先拒(任何副作用之前):COMPLETED/CANCELED 没有出边,FAILED 只能 → ASSIGNED,
      // 三者都到不了 WAITING —— 若不先拒,dispatch 会先建子任务再抛迁移异常,同样留下孤儿。
      if (parent.state === 'COMPLETED' || parent.state === 'CANCELED' || parent.state === 'FAILED') {
        const why = parent.state === 'COMPLETED' ? '已完成' : parent.state === 'CANCELED' ? '已取消' : '已判失败'
        throw new AppError(409, 'TASK_TERMINAL',
          `父任务 ${parent.id.slice(0, 8)} ${why},无法再派发子任务(状态机无 WAITING 出边);`
          + (parent.state === 'FAILED' ? '请先 reassign_task 重试,或另起根任务' : '请另起一个根任务'),
        )
      }
      // 预算必须在父任务状态副作用之前检查；超限不能留下 WORKING 父任务。
      assertDispatchAllowed(this.deps.repos.tasks, parent)
      const dispatchParent = parent.state === 'SUBMITTED' || parent.state === 'ASSIGNED'
        ? this.getTaskEngine().transition(parent.id, 'WORKING', callerAgentId)
        : parent
      task = this.getTaskEngine().dispatch(dispatchParent, {
        assigneeId: input.assigneeId,
        title: input.title,
        description: input.description,
        parts: input.parts,
        routeReason: input.routeReason,
      })
      this.wakeAgent(channelId, task.assigneeId)
    }
    else {
      let rootAssignee = input.assigneeId
      if (caller.sessionId) {
        const session = createChannelSessionRepo(this.deps.db).findById(caller.sessionId)
        if (session) {
          try {
            const map = JSON.parse(session.memberMapJson || '{}') as Record<string, string>
            rootAssignee = resolveSessionClone(map, input.assigneeId) ?? input.assigneeId
          }
          catch { /* invalid member map falls through to validated channel member */ }
        }
      }
      task = this.getTaskEngine().create({
        channelId,
        creatorId: callerAgentId,
        assigneeId: rootAssignee,
        title: input.title,
        description: input.description,
        parts: input.parts,
        sessionId: caller.sessionId ?? null,
      })
      task = this.getTaskEngine().transition(task.id, 'ASSIGNED', callerAgentId)
      // 简报兜底(与 submitChannelTask 直派同口径):lead 派发若只给 title/description
      // 而无 parts,assign 消息正文为空,worker 回合失去任务简报。
      const childBrief = [input.title, input.description ?? ''].filter(Boolean).join('\n')
      const message = buildMessage(channelId, 'ROLE_USER', [
        ...(input.parts ?? []),
        ...(childBrief && !(input.parts ?? []).length ? [{ text: childBrief }] : []),
      ], {
        'x-aw-task-kind': 'assign',
        'x-aw-task-id': task.id,
        'x-aw-from-agent': callerAgentId,
        ...(caller.sessionId ? { 'x-aw-session-id': caller.sessionId } : {}),
        ...fenceToMetadata(task),
      })
      message.taskId = task.id
      const delivered = this.route(channelId, message)
      if (!delivered.includes(task.assigneeId)) {
        // 投递失败补偿:子任务回收终态(父任务等全部子任务终态后由调度器重新决策)
        this.getTaskEngine().transition(task.id, 'CANCELED', callerAgentId)
        throw new AppError(502, 'DELIVERY_FAILED', `子任务指派未能投递到 ${task.assigneeId.slice(0, 8)} 的信箱,请重试或改派`)
      }
    }
    return task
  }

  /**
   * 任务拒绝(assignee 认为任务超出自己能力/作业范畴时主动退回):
   *  - 任务置 FAILED(调度器将按重试规则改派他人,而非本 Agent 硬扛或静默搁置);
   *  - 回执拒绝通知:优先发任务创建者(本 channel 成员),否则 channel lead ——
   *    有发送人就必须让对方知道"为什么被拒",防止错发任务石沉大海。
   */
  async refuseTask(
    channelId: string,
    refuserId: string,
    taskId: string,
    reason: string,
  ): Promise<{ task: WorkspaceTask, notifiedTo: string | null }> {
    this.requireMember(channelId, refuserId)
    const engine = this.getTaskEngine()
    const task = engine.get(taskId)
    if (!task || task.channelId !== channelId) {
      throw new AppError(404, 'NOT_FOUND', `任务不存在或不在本 channel: ${taskId}`)
    }
    if (task.assigneeId !== refuserId) {
      throw new AppError(403, 'SCOPE_VIOLATION', `只能拒绝指派给自己的任务(assignee=${task.assigneeId.slice(0, 8)})`)
    }
    if (task.state === 'WAITING') {
      throw new AppError(400, 'INVALID_TRANSITION', 'WAITING 父任务(有子任务/阶段在执行)不可整体拒绝;请拒绝对应的子任务,父任务会按子任务结果汇总')
    }
    const trimmedReason = reason.trim()
    if (!trimmedReason) throw new AppError(400, 'BAD_REQUEST', '拒绝必须说明原因(reason)')

    // 2026-10-30 修复(诚实回执对齐):终态任务此前「跳过迁移但照发拒绝回执+照报成功」
    // —— lead 据「请改派」回执会对已收口任务重复派发(双倍执行/双倍产线操作)。
    // completeTask/cancelTask 对终态都显式 409,唯独 refuse 沿用旧静默路径;
    // 迟到回合的拒绝必须显式失败,不能污染调度。
    if (TERMINAL_TASK_STATES[task.state]) {
      throw new AppError(409, 'TASK_TERMINAL',
        `任务 ${taskId.slice(0, 8)} 已终态(${task.state}),拒绝无效 —— 该任务已收口,这不是你的错误,请勿再处理,继续处理队列下一项`)
    }

    let current = task
    {
      // 状态机需经 WORKING 到 FAILED(SUBMITTED/ASSIGNED 直达 FAILED 非法)
      if (current.state === 'SUBMITTED' || current.state === 'ASSIGNED') {
        current = engine.transition(taskId, 'WORKING', refuserId)
      }
      if (current.state !== 'FAILED') {
        current = engine.transition(taskId, 'FAILED', refuserId)
      }
      // 拒绝理由进任务历史(审计留痕)
      this.deps.repos.tasks.update(taskId, {
        history: [...current.history, {
          messageId: randomUUID(),
          contextId: channelId,
          role: 'ROLE_AGENT' as const,
          parts: [{ text: `[任务拒绝] ${refuserId.slice(0, 8)}:${trimmedReason}` }],
        }],
      })
    }

    // 回执对象:任务创建者(仍为本 channel 在册成员)优先,fallback channel lead
    const members = this.deps.repos.channelAgents.listByChannel(channelId).filter(m => m.enabled === 1)
    const notifyTo = members.find(m => m.id === task.creatorId)?.id
      ?? members.find(m => m.role === 'lead')?.id
      ?? null
    if (notifyTo && notifyTo !== refuserId) {
      const message = buildMessage(channelId, 'ROLE_AGENT', [{
        text: `【任务拒绝回执】任务「${task.title}」(${taskId.slice(0, 8)}) 已被 ${refuserId.slice(0, 8)} 拒绝。原因:${trimmedReason}。请改派给能力匹配的成员,或取消该任务。`,
      }], {
        'x-aw-target-agent': notifyTo,
        'x-aw-from-agent': refuserId,
        'x-aw-msg-priority': 'immediate',
      })
      const delivered = this.route(channelId, message)
      return { task: engine.get(taskId) ?? current, notifiedTo: delivered.includes(notifyTo) ? notifyTo : null }
    }
    return { task: engine.get(taskId) ?? current, notifiedTo: null }
  }

  async reportTask(
    channelId: string,
    callerAgentId: string,
    input: { taskId: string, progress?: number, artifact?: A2AArtifact, message?: string },
  ): Promise<WorkspaceTask> {
    const task = this.requireTaskInScope(channelId, callerAgentId, input.taskId)
    assertNotLegacyRecoveryHeld(task)
    if (this.getTaskEngine().isLegacyRecoveryBlocked(task.id)) {
      throw new AppError(409, 'LEGACY_EXECUTION_RECOVERY_REQUIRED', `Task ${task.id} requires operator investigation`)
    }
    if (task.assigneeId !== callerAgentId) {
      throw new AppError(403, 'SCOPE_VIOLATION', '仅 assignee 可上报任务')
    }
    // 终态设防:进度/交付物/历史是任务活性信号,终态任务(COMPLETED/FAILED/CANCELED)
    // 不得再写 —— 否则状态数据被污染(如 cancel 后迟到回合继续长出"新进度"),
    // 破坏"所有执行都标记 state"的数据状态驱动不变量
    if (task.state === 'COMPLETED' || task.state === 'FAILED' || task.state === 'CANCELED') {
      return task
    }
    const patch: TaskPatch = {}
    if (input.progress !== undefined) patch.progress = input.progress
    if (input.artifact) patch.artifacts = [...task.artifacts, input.artifact]
    if (input.message) {
      patch.history = [
        ...task.history,
        { messageId: randomUUID(), contextId: task.channelId, role: 'ROLE_AGENT' as const, parts: [{ text: input.message }] },
      ].slice(-200)
    }
    currentExecutionScope()?.assertActive()
    const updated = this.deps.repos.tasks.update(input.taskId, patch)
    const next = rowToTask(updated!)
    this.notifyTask(task.channelId, { taskId: task.id, progress: next.progress, agentId: callerAgentId })
    return next
  }

  /**
   * Lead 监督回合(supervise)的工具事件只写任务历史,不走进度/交付物。
   * 不复用 reportTask:那条面的「仅 assignee」限制针对的是进度/成果上报,且对 REST/MCP 开放;
   * 而监督对象是频道当前的开放根任务 —— 根任务改派给 worker 后 lead 不再是 assignee,
   * 此前每个工具事件都被 403(2026-12-08 实测:一次工具调用刷两条 error,lead 的工具时序全部丢失)。
   * 本方法仅频道 lead 可用,不对 Agent 的 REST/MCP 面开放;终态设防与 reportTask 一致。
   */
  async recordSupervisionHistory(
    channelId: string,
    callerAgentId: string,
    input: { taskId: string, message: string },
  ): Promise<WorkspaceTask> {
    const task = this.requireTaskInScope(channelId, callerAgentId, input.taskId)
    if (this.getTaskEngine().isLegacyRecoveryBlocked(task.id)) return task
    if (this.requireMember(channelId, callerAgentId).role !== 'lead') {
      throw new AppError(403, 'SCOPE_VIOLATION', '仅频道 lead 可记录监督历史')
    }
    if (task.state === 'COMPLETED' || task.state === 'FAILED' || task.state === 'CANCELED') return task
    const text = String(input.message ?? '').trim()
    if (!text) return task
    currentExecutionScope()?.assertActive()
    const updated = this.deps.repos.tasks.update(input.taskId, {
      history: [
        ...task.history,
        { messageId: randomUUID(), contextId: task.channelId, role: 'ROLE_AGENT' as const, parts: [{ text }] },
      ].slice(-200),
    })
    return rowToTask(updated!)
  }

  /**
   * 审批落定后的根预算宽限（P0-1 剩余）：批准动作还没执行完时 deadline 已到，
   * 给一个短窗避免“刚批完就超时”。只延长已有 deadline，不复活终态根；
   * 仍受根预算硬上限（createdAt + ROOT_BUDGET_MAX_MS）约束。
   */
  grantRootBudgetGrace(taskId: string, graceMs = ROOT_APPROVAL_GRACE_MS): WorkspaceTask | null {
    if (!taskId) return null
    const engine = this.getTaskEngine()
    const task = engine.get(taskId)
    if (!task) return null
    const root = resolveRootTask(id => engine.get(id), taskId)
    if (!root || TERMINAL_TASK_STATES[root.state] || !root.deadlineAt) return null
    const deadline = Date.parse(root.deadlineAt)
    if (!Number.isFinite(deadline)) return null
    const now = Date.now()
    const target = now + Math.max(60_000, graceMs)
    if (deadline >= target) return root
    const created = Date.parse(root.createdAt)
    const cap = Number.isFinite(created) ? Math.max(created + ROOT_BUDGET_MAX_MS, deadline) : Number.POSITIVE_INFINITY
    if (cap <= now) return root
    const next = engine.refreshDeadline
      ? engine.refreshDeadline(root.id, new Date(Math.min(target, cap)).toISOString())
      : root
    audit({
      actor: 'system',
      actorName: 'budget',
      actorKind: 'system',
      action: 'task.budget_grace',
      kind: 'system',
      targetKind: 'workspace-task',
      targetId: root.id,
      summary: `审批落定后的预算宽限：根任务 ${root.id.slice(0, 8)} 延至 ${next.deadlineAt}`,
      detail: { taskId, reason: 'approval', from: root.deadlineAt, to: next.deadlineAt },
    })
    return next
  }

  async completeTask(
    channelId: string,
    callerAgentId: string,
    input: { taskId: string, artifacts?: A2AArtifact[] },
  ): Promise<WorkspaceTask> {
    const task = this.requireTaskInScope(channelId, callerAgentId, input.taskId)
    if (task.assigneeId !== callerAgentId) {
      throw new AppError(403, 'SCOPE_VIOLATION', '仅 assignee 可完成任务')
    }
    // 终态幂等:已完成 → 原样返回(重复 complete 不炸);
    // 已取消/失败 → 语义化错误(非裸状态机异常),调用方可据此引导继续下一项
    if (task.state === 'COMPLETED') return task
    if (task.state === 'CANCELED' || task.state === 'FAILED') {
      throw new AppError(409, 'TASK_TERMINAL', `任务 ${input.taskId.slice(0, 8)} 已被平台${task.state === 'CANCELED' ? '取消' : '判定失败'},不能再标记完成;请继续处理队列下一项`)
    }
    // 完成是收口，不是新的派发/写入：预算已耗尽时仍允许提交完成（租约有效性照查）。
    currentExecutionScope()?.assertActive({ allowBudgetExhausted: true })
    if (getToolApprovals().hasUnsettledDcwForTask(task)) {
      throw new AppError(409, 'DCW_RECEIPT_PENDING', '本任务的数控审批或执行尚未结束，请等待最终回执后再完成任务。')
    }
    const handover = extractTaskMode(task)?.config.industrialHandover
    let artifacts = input.artifacts
    if (handover) {
      if (parseTargetBand([task.title, task.description].join('\n'))) {
        throw new AppError(409, 'INVALID_HANDOVER', '工况交班不可替代目标达标验收。')
      }
      artifacts = await prepareHandover(task.id, handover,
        () => resolveObservation(callerAgentId, task.sessionId ?? null, handover, this.channelSessionScopeOfAgent(channelId, callerAgentId),
          this.deps.repos.channels.findById(channelId)?.ownerUserId),
        artifacts)
      currentExecutionScope()?.assertActive({ allowBudgetExhausted: true })
      const live = this.requireTaskInScope(channelId, callerAgentId, task.id)
      if (live.assigneeId !== callerAgentId || live.description !== task.description || getToolApprovals().hasUnsettledDcwForTask(live)) {
        throw new AppError(409, 'HANDOVER_CHANGED', '交班期间任务或数控审批已变化，请复核。')
      }
    }
    const completed = this.getTaskEngine().complete(input.taskId, artifacts)
    // goal 保底合成产物广播(goal 模式父任务且 lead 未自带总结时,taskEngine 追加了
    // 平台合成的 goal-summary;以 goal-summary 语义 + artifactId 差集识别,幂等不重复广播)
    const knownIds = new Set([
      ...task.artifacts.map(a => a.artifactId),
      ...(input.artifacts ?? []).map(a => a.artifactId),
    ])
    for (const artifact of completed.artifacts) {
      if ((isGoalSummaryArtifact(artifact) || artifact.name === 'file-delivery' || (handover && artifact.metadata?.['x-aw-handover'])) && !knownIds.has(artifact.artifactId)) {
        this.runtimeOf(channelId, callerAgentId)?.emitExternal({ kind: 'artifact', artifact }, callerAgentId)
      }
    }
    if (completed.parentId) {
      this.getTaskEngine().onChildCompleted(completed)
      const parent = this.getTaskEngine().get(completed.parentId)
      if (parent) this.wakeAgent(completed.channelId, parent.assigneeId)
    }
    return completed
  }

  /** 显式替代(整改计划阶段1/F1):lead 把 FAILED/CANCELED 分支标记为被 replacement 覆盖。
   *  权限与 completeTask 同口径:仅父任务 assignee(lead)可处置分支收口。 */
  async supersedeTask(
    channelId: string,
    callerAgentId: string,
    input: { taskId: string, replacementTaskId: string, reason?: string },
  ): Promise<WorkspaceTask> {
    const task = this.requireTaskInScope(channelId, callerAgentId, input.taskId)
    if (!task.parentId) {
      throw new AppError(400, 'INVALID_STATE', '仅子任务分支可被替代')
    }
    const parent = this.requireTaskInScope(channelId, callerAgentId, task.parentId)
    if (parent.assigneeId !== callerAgentId) {
      throw new AppError(403, 'SCOPE_VIOLATION', '仅父任务 assignee(lead)可标记替代')
    }
    const scope = currentExecutionScope()
    scope?.assertActive()
    if (scope && scope.taskId !== parent.id) {
      throw new AppError(403, 'SCOPE_VIOLATION', '失败分支不属于当前执行租约')
    }
    const replacement = this.requireTaskInScope(channelId, callerAgentId, input.replacementTaskId)
    if (replacement.channelId !== channelId) {
      throw new AppError(403, 'SCOPE_VIOLATION', '替代任务不在本频道作用域内')
    }
    const result = this.getTaskEngine().supersede(input.taskId, input.replacementTaskId, callerAgentId, input.reason)
    this.wakeAgent(channelId, parent.assigneeId)
    return result
  }

  async cancelTask(
    channelId: string,
    callerAgentId: string,
    input: { taskId: string },
  ): Promise<WorkspaceTask> {
    const task = this.requireTaskInScope(channelId, callerAgentId, input.taskId)
    const caller = this.requireMember(channelId, callerAgentId)
    const isLead = caller.role === 'lead'
    const isCreator = task.creatorId === callerAgentId
    if (!isLead && !isCreator) {
      throw new AppError(403, 'SCOPE_VIOLATION', '仅 lead/creator 可取消任务')
    }
    // 终态护栏(诚实回执):对**已完成/已失败**的任务取消必须明确失败,而不是静默返回
    // 原任务 —— 调用方(前端/HITL/Agent 工具)会据此以为"取消成功了",而任务其实早已收口。
    // 已 CANCELED 的任务重复取消仍按幂等成功处理(与 TaskEngine.cancel 的既有语义一致)。
    if (task.state === 'COMPLETED' || task.state === 'FAILED') {
      throw new AppError(409, 'TASK_TERMINAL', `任务 ${input.taskId.slice(0, 8)} 已处于终态 ${task.state},不能取消`)
    }
    // PR16 治理护栏（纯函数共用）：lead 对项目来源 root 的取消一律拒绝（owner 豁免入口另走 REST）。
    assertProjectRootCancelAllowed(
      task as { source?: string | null, parentId?: string | null, creatorId?: string | null },
      { role: caller.role, agentId: callerAgentId },
    )
    const canceledTasks = this.getTaskEngine().cancelTree(input.taskId, callerAgentId, isLead ? 'LEAD_CANCEL' : 'USER_CANCEL')
    for (const canceled of canceledTasks) {
      this.runtimeOf(channelId, canceled.assigneeId)?.abortTask(canceled.id)
      if (canceled.assignmentGeneration != null && canceled.executionLeaseId) {
        try {
          getToolApprovals().cancelPendingForTask(canceled.id, '任务已取消,审批失效,指令未执行', {
            agentId: canceled.assigneeId,
            assignmentGeneration: canceled.assignmentGeneration,
            executionLeaseId: canceled.executionLeaseId,
          })
        }
        catch { /* 审批面未装配时仍保留任务取消语义 */ }
      }
      this.wakeAgent(channelId, canceled.assigneeId)
    }
    return this.getTaskEngine().get(input.taskId)!
  }

  /**
   * H0 内部治理取消：ProjectService 在 terminate / cancelWorkItem / 派发回滚时调用。
   * 调用方已完成 owner/system 授权，这里不再做调用者权限判定；取消任务树并
   * 对每个被取消任务发 abort（abort 只是中断信号，是否已停止由 runtime 回执观测）。
   * 已 COMPLETED/FAILED 的根不重复取消，但返回空数组；已 CANCELED 的根为幂等空操作。
   */
  cancelTaskTreeInternal(taskId: string, by: string, reason: string): WorkspaceTask[] {
    const task = this.getTaskEngine().get(taskId)
    if (!task) return []
    if (task.state === 'COMPLETED' || task.state === 'FAILED') return []
    const canceled = this.getTaskEngine().cancelTree(taskId, by, reason)
    for (const c of canceled) {
      this.runtimeOf(c.channelId, c.assigneeId)?.abortTask(c.id)
      this.wakeAgent(c.channelId, c.assigneeId)
    }
    return canceled
  }

  /**
   * HITL:前端独立中断指定成员运行时(worker 或 lead)。
   *  - worker:强制 stop + detach(中断当前 run/杀子进程),成员行保留 enabled=1,
   *    后续任务投递按需重新装配(interrupt 语义,不删成员)。
   *  - lead:stopAndDetach 内部同时停 SchedulerLoop;channel 恢复活跃由
   *    下次任务提交(ensureChannelActive)自动重装配 lead + 调度器。
   * 变更经 AEP agent.member(op=updated) 广播回流前端。
   */
  async stopAgentRuntime(channelId: string, agentId: string, by = 'user'): Promise<{ agentId: string, stopped: boolean }> {
    const m = this.deps.repos.channelAgents.findByChannelAgent(channelId, agentId)
    if (!m) throw new AppError(404, 'NOT_FOUND', `成员不存在: ${agentId}`)
    await this.stopAndDetach(channelId, agentId)
    this.notifyMember(channelId, {
      op: 'updated',
      agentId,
      name: m.name,
      role: m.role as 'lead' | 'worker',
      harness: m.harness,
      enabled: m.enabled,
      by,
      reason: 'HITL stop',
    })
    return { agentId, stopped: true }
  }

  /**
   * HITL:用户重试 FAILED 任务(lead/worker 任务均可)。
   * 优先原 assignee(仍在本 channel 且启用),否则选队列最短的空闲 worker;
   * 无可用承接者 → 400 NO_WORKER。重试后经调度循环重新投递执行。
   */
  async retryTask(channelId: string, callerAgentId: string, taskId: string): Promise<WorkspaceTask> {
    const task = this.requireTaskInScope(channelId, callerAgentId, taskId)
    if (task.state !== 'FAILED') {
      throw new AppError(400, 'INVALID_STATE', `仅 FAILED 任务可重试(当前 ${task.state})`)
    }
    let target = this.deps.repos.channelAgents.findByChannelAgent(channelId, task.assigneeId)
    if (!target || target.enabled !== 1) {
      const receiver = this.pickReceiverWorker(channelId, '')
      if (!receiver) throw new AppError(400, 'NO_WORKER', '无可用 worker 承接重试任务')
      target = this.deps.repos.channelAgents.findByChannelAgent(channelId, receiver)!
    }
    const updated = this.getTaskEngine().reassign(taskId, target.id)
    this.wakeAgent(channelId, updated.assigneeId)
    return updated
  }

  async listTasks(channelId: string, callerAgentId: string): Promise<WorkspaceTask[]> {
    const caller = this.requireMember(channelId, callerAgentId)
    return this.deps.repos.tasks.listByChannel(channelId)
      .filter(row => !caller.sessionId || row.sessionId === caller.sessionId)
      .map(rowToTask)
  }

  async getTask(channelId: string, callerAgentId: string, taskId: string): Promise<WorkspaceTask> {
    return this.requireTaskInScope(channelId, callerAgentId, taskId)
  }

  /** 自己的任务队列视图(待执行 FIFO / 执行中 / 已完成)——每个 agent 的任务管理系统入口 */
  async myQueue(channelId: string, callerAgentId: string): Promise<AgentTaskQueueView> {
    this.requireMember(channelId, callerAgentId)
    return this.getTaskEngine().queueViewOf(channelId, callerAgentId)
  }

  /** 全员实时状态 + 队列总览(lead 统一调度/最优调配的观察面) */
  async queueOverview(channelId: string, callerAgentId: string): Promise<AgentStatusView[]> {
    const caller = this.requireMember(channelId, callerAgentId)
    const cr = this.channels.get(channelId)
    const wired = new Map((cr?.getAgents() ?? []).map(a => [a.agentId, a]))
    return this.deps.repos.channelAgents.listByChannel(channelId)
      .filter(m => m.enabled === 1 && (!caller.sessionId || caller.sessionId === m.sessionId))
      .map((m) => {
        const runtime = wired.get(m.id)
        if (runtime) return { ...runtime.getStatus(), role: m.sessionRole ?? runtime.role }
        // 未装配(懒加载)成员:状态按 idle,队列视图仍来自 tasks 表
        const view = this.getTaskEngine().queueViewOf(channelId, m.id)
        return {
          agentId: m.id,
          channelId,
          role: (m.sessionRole ?? m.role) as 'lead' | 'worker',
          name: m.name,
          state: 'idle' as const,
          currentTaskId: view.current?.id ?? null,
          currentTaskTitle: view.current?.title ?? null,
          currentTaskProgress: view.current?.progress != null ? view.current.progress : null,
          queuedCount: view.queued.length,
          completedCount: view.completed.length,
        }
      })
  }

  /** 修改待执行任务(lead 对 worker 队列的"改";仅待执行态可改)+ 唤醒 assignee 消费新投递 */
  async updateTask(
    channelId: string,
    callerAgentId: string,
    taskId: string,
    patch: { title?: string, description?: string },
  ): Promise<WorkspaceTask> {
    const task = this.requireTaskInScope(channelId, callerAgentId, taskId)
    const caller = this.requireMember(channelId, callerAgentId)
    if (caller.role !== 'lead' && task.creatorId !== callerAgentId) {
      throw new AppError(403, 'SCOPE_VIOLATION', '仅 lead/创建者可修改任务')
    }
    if (patch.description !== undefined && patch.description !== task.description) {
      const mode = extractTaskMode(task)
      if (mode?.config.industrialHandover || mode?.config.requiredWorkerIds?.length || mode?.config.stages?.length) {
        throw new AppError(409, 'TASK_MODE_LOCKED', '不能通过改写任务描述移除交付要求或阶段安排')
      }
    }
    const updated = this.getTaskEngine().updateTask(taskId, patch, callerAgentId)
    this.wakeAgent(channelId, updated.assigneeId)
    return updated
  }

  /**
   * 重新指派(lead 的"调配")+ 唤醒新 assignee。
   * §5.2:运行中(WORKING/WAITING)任务允许显式重分配 —— 撤销旧 lease、generation+1、
   * 新 worker 收新 assign,并对旧 worker 执行 task-local abort(只影响该任务)。
   * 待执行/失败任务走原路径(reassign)。
   */
  async reassignTask(
    channelId: string,
    callerAgentId: string,
    taskId: string,
    toAgentId: string,
  ): Promise<WorkspaceTask> {
    this.requireTaskInScope(channelId, callerAgentId, taskId) // 校验任务在调用方作用域内
    const caller = this.requireMember(channelId, callerAgentId)
    if (caller.role !== 'lead') {
      throw new AppError(403, 'SCOPE_VIOLATION', '仅 lead 可调配任务')
    }
    const target = this.resolveMemberRef(channelId, toAgentId)
    const current = this.getTaskEngine().get(taskId)
    if (current && (current.state === 'WORKING' || current.state === 'WAITING')) {
      const { task, previousAssigneeId } = this.getTaskEngine().reassignRunning(taskId, target.id, callerAgentId, 'LEAD_REASSIGN')
      if (task.assignmentGeneration === current.assignmentGeneration) return task
      this.runtimeOf(channelId, previousAssigneeId)?.abortTask?.(taskId)
      if (current.assignmentGeneration != null && current.executionLeaseId) {
        try {
          getToolApprovals().cancelPendingForTask(taskId, '任务已重派,旧审批失效,指令未执行', {
            agentId: previousAssigneeId,
            assignmentGeneration: current.assignmentGeneration,
            executionLeaseId: current.executionLeaseId,
          })
        }
        catch { /* 审批面未装配时仍保留重派语义 */ }
      }
      this.wakeAgent(channelId, task.assigneeId)
      return task
    }
    const updated = this.getTaskEngine().reassign(taskId, target.id, 'LEAD_REASSIGN')
    this.wakeAgent(channelId, updated.assigneeId)
    return updated
  }

  /**
   * 会话化任务提交（实现在 ManagerA2A）：无 sessionId 先建会话再派发。
   * reopen 等任务域入口经此保证新根必落会话。
   */
  protected abstract submitChannelConversationTask(input: {
    channelId: string
    actor: { id: string, role: string }
    sessionId?: string
    productId?: string
    title: string
    description?: string
    parts?: Part[]
    mode?: ExecutionMode
    modeConfig?: ModeConfig
    assigneeId?: string
    fromLabel?: string
    budgetMinutes?: number
  }): Promise<WorkspaceTask>

  /**
   * 重开终态根任务(2026-10-05 机制补位):创建承接新根,替代"改标题重派"。
   * - 仅根任务、仅 FAILED/CANCELED(COMPLETED 拒绝);description 头部 [reopen:<id8>] 标记溯源;
   * - 同源在途重开单已存在(非终态根描述含同标记)→ 409 防多根再生;
   * - 走会话化提交:自动获得 lead 校验/判重/FIFO 排队/新预算(reopen≠重试,预算全新)。
   */
  async reopenTask(input: {
    channelId: string
    taskId: string
    title?: string
    description?: string
    fromLabel?: string
    /** 会话驱动(2026-12-10):reopen 必须落会话;缺省回退频道 owner */
    actor?: { id: string, role: string }
  }): Promise<WorkspaceTask> {
    const origin = this.deps.repos.tasks.findById(input.taskId)
    if (!origin || origin.channelId !== input.channelId) {
      throw new AppError(404, 'NOT_FOUND', `任务不存在: ${input.taskId}`)
    }
    if (origin.parentId) throw new AppError(400, 'INVALID_STATE', '仅根任务可 reopen(子任务请重派其根)')
    if (origin.state !== 'FAILED' && origin.state !== 'CANCELED') {
      throw new AppError(409, 'INVALID_STATE', `任务状态 ${origin.state} 不可 reopen(仅 FAILED/CANCELED)`)
    }
    const marker = `[reopen:${origin.id.slice(0, 8)}]`
    const inFlight = this.deps.repos.tasks.listRoots(input.channelId).find(r =>
      !TERMINAL_TASK_STATES[r.state as TaskState]
      && (r.description ?? '').includes(marker))
    if (inFlight) {
      throw new AppError(409, 'ROOT_REOPEN_IN_FLIGHT', `该任务已有在途重开单(根 ${inFlight.id.slice(0, 8)}),防多根再生;等待其终态后再试`)
    }
    const description = `${marker} ${input.description ?? origin.description ?? ''}`.trim()
    // 重开时的 assignee 必须映射回基础成员：origin.assigneeId 通常是原会话 clone；
    // 原会话已关闭时 clone 行已 enabled=0，直接投递会 404 MEMBER_NOT_FOUND。
    // 基础 id 在新会话里会再解析成新 clone；基础行也不存在时交给新会话默认 lead。
    const originAgent = origin.assigneeId
      ? this.deps.repos.channelAgents.findByChannelAgent(input.channelId, origin.assigneeId)
      : undefined
    const reopenAssigneeId = originAgent
      ? (originAgent.cloneOfAgentId ?? originAgent.id)
      : undefined
    // 会话驱动:优先续用原会话(active);否则为这次重开新建会话(任务行/assign 必带 session_id)。
    if (origin.sessionId) {
      const originSession = createChannelSessionRepo(this.deps.db).findById(origin.sessionId)
      if (originSession?.channelId === input.channelId && originSession.status === 'active') {
        return this.submitChannelTask({
          channelId: input.channelId,
          title: input.title ?? origin.title,
          description,
          assigneeId: reopenAssigneeId,
          fromLabel: input.fromLabel ?? 'reopen',
          sessionId: origin.sessionId,
        })
      }
    }
    const channel = this.deps.repos.channels.findById(input.channelId)
    const actor = input.actor ?? (channel?.ownerUserId ? { id: channel.ownerUserId, role: 'user' } : undefined)
    if (!actor) throw new AppError(409, 'CHANNEL_OWNER_REQUIRED', '重开任务需要会话所有者')
    return this.submitChannelConversationTask({
      channelId: input.channelId,
      actor,
      title: input.title ?? origin.title,
      description,
      assigneeId: reopenAssigneeId,
      fromLabel: input.fromLabel ?? 'reopen',
    })
  }
}
