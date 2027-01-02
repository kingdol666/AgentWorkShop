/**
 * ManagerWorkspace —— AgentWorkspace 能力面与 lead 根任务登记
 * (拆分层,承 ManagerRuntimeObserve)
 */
import { ManagerRuntimeObserve } from './runtime-observe'
import type { AgentInfo, AgentWorkspace } from '../../agents/agent-interface'
import type { Part } from '../../types/a2a'
import type { WorkspaceTask } from '../../types/task'
import { AWPI_CONTEXT_EXHAUSTED, AWPI_OUTPUT_LIMIT, AWPI_REPEATED_TOOL_FAILURE, HARNESS_INSUFFICIENT_QUOTA } from '../../types/task'
import type { AgentMemory } from '../memory'
import { AppError } from '../../../../utils/errors'
import { extractTaskMode } from '../execution-mode'
import { workshopSettings } from '../../settings'
import { DEFAULT_ROOT_TIMEOUT_MS } from '../../../../../shared/config/workshop-defaults'
import { declaredRootBudgetMs } from '../task-engine/root-budget'
import { activeSessionIdOfMember } from '../../agents/session-clone'
import { createChannelSessionRepo } from '../../db/channel-session.repo'
import { buildMessage } from './helpers'
import { fenceToMetadata } from '../task-engine/lease'

export abstract class ManagerWorkspace extends ManagerRuntimeObserve {
  /** Agent 自主作业能力面(绑定本实例身份与 channel,委托 manager 作业方法) */
  protected buildWorkspace(agent: AgentInfo, memory: AgentMemory): AgentWorkspace {
    const channelId = agent.channelId
    return {
      listAgents: () => this.listChannelAgents(channelId),
      listBroadcastTargets: () => this.listBroadcastTargets(channelId, agent.id),
      dispatchTask: input => this.dispatchTask(channelId, agent.id, input),
      listTasks: () => this.listTasks(channelId, agent.id),
      getTask: taskId => this.getTask(channelId, agent.id, taskId),
      reportTask: input => this.reportTask(channelId, agent.id, input),
      recordSupervisionHistory: input => this.recordSupervisionHistory(channelId, agent.id, input),
      completeTask: (taskId, artifacts) => this.completeTask(channelId, agent.id, { taskId, artifacts }),
      supersedeTask: (taskId, replacementTaskId, reason) => this.supersedeTask(channelId, agent.id, { taskId, replacementTaskId, reason }),
      cancelTask: taskId => this.cancelTask(channelId, agent.id, { taskId }),
      myQueue: () => this.myQueue(channelId, agent.id),
      queueOverview: () => this.queueOverview(channelId, agent.id),
      updateTask: (taskId, patch) => this.updateTask(channelId, agent.id, taskId, patch),
      reassignTask: async (taskId, toAgentId) => {
        // 仅限制 Agent 工具，人工核实后的 retry / reassign 仍走 manager 原入口。
        const task = this.requireTaskInScope(channelId, agent.id, taskId)
        if (task.state === 'FAILED' && task.closeReason === AWPI_OUTPUT_LIMIT) {
          throw new AppError(409, AWPI_OUTPUT_LIMIT, '模型输出被截断，请先由用户核对已执行的操作，再手动重派。')
        }
        if (task.state === 'FAILED' && task.closeReason === AWPI_CONTEXT_EXHAUSTED) {
          throw new AppError(409, AWPI_CONTEXT_EXHAUSTED, '模型上下文窗口已耗尽，请先由用户核对已执行的操作并精简上下文，再手动重派。')
        }
        if (task.state === 'FAILED' && task.closeReason === AWPI_REPEATED_TOOL_FAILURE) {
          throw new AppError(409, AWPI_REPEATED_TOOL_FAILURE, '工具重复失败，请先由用户核对执行结果和调用条件，再手动重派。')
        }
        if (task.state === 'FAILED' && task.closeReason === HARNESS_INSUFFICIENT_QUOTA) {
          throw new AppError(409, HARNESS_INSUFFICIENT_QUOTA, '模型供应商可用额度不足，请在额度恢复后由用户手动重派。')
        }
        return this.reassignTask(channelId, agent.id, taskId, toAgentId)
      },
      sendMessage: (input) => {
        const priority = input.metadata?.['x-aw-msg-priority']
        const reply = input.metadata?.['x-aw-in-reply-to']
        return this.sendA2A(channelId, agent.id, input, {
          priority: priority === 'immediate' || priority === 'task' ? priority : undefined,
          requireReply: input.metadata?.['x-aw-require-reply'] === 'true',
          inReplyTo: typeof reply === 'string' ? reply : undefined,
        })
      },
      sendCrossChannelMessage: input => this.sendCrossChannelMessage(channelId, agent.id, input),
      listOtherTeams: () => this.listOtherTeamsOverview(channelId, agent.id),
      searchOtherTeamsMemory: input => this.recallOtherTeamsMemory(channelId, agent.id, input),
      refuseTask: (taskId, reason) => this.refuseTask(channelId, agent.id, taskId, reason),
      pollMailbox: limit => this.pollMailbox(channelId, agent.id, limit),
      waitMailbox: (limit, waitMs) => this.waitMailbox(channelId, agent.id, limit ?? 10, waitMs ?? 0),
      ackMailbox: ids => Promise.resolve(this.ackMailbox(channelId, agent.id, ids)),
      listMail: opts => this.listChannelMail(channelId, agent.id, opts),
      subscribe: input => this.subscribe(channelId, agent.id, input),
      // 记忆按需抓取/主动沉淀(成员校验 + 委托本实例 AgentMemory;shared 写入即 Channel 公共域)
      recallMemory: async (input) => {
        this.requireMember(channelId, agent.id)
        const rows = await memory.recallRows(input.query, { scope: input.scope, limit: input.limit, sessionId: input.sessionId, scopeContext: input.scopeContext, asOf: input.asOf })
        // §7.4:rootId 由 manager 补齐(记忆层不查任务表)
        return rows.map((r) => {
          if (!r.taskId) return r
          const task = this.getTaskEngine().get(r.taskId)
          return { ...r, rootId: task ? (task.parentId ?? task.id) : r.taskId }
        })
      },
      saveMemory: async (input) => {
        this.requireMember(channelId, agent.id)
        const saved = await memory.save(input)
        this.buses.get(channelId)?.notifyMemory({ agentId: agent.id, scope: input.scope === 'line' || input.scope === 'global' ? 'shared' : input.scope, title: input.title, dedupKey: saved.dedupKey })
        return saved
      },
      // 跨 Channel 共享经验(WP-A4;成员可调,同 owner 授权在 manager 层)
      searchSharedExperience: async input => this.searchSharedExperience(channelId, agent.id, input),
      // 改进提案读面(WP-D2;只读,执行走 HITL)
      listImprovementProposals: async input => this.listImprovementProposals(channelId, input).map(r => ({
        id: r.id,
        kind: r.kind,
        lineId: r.lineId,
        recipeId: r.recipeId,
        sourceKind: r.sourceKind,
        sourceId: r.sourceId,
        title: r.title,
        detail: r.detail,
        status: r.status,
        decidedAt: r.decidedAt,
        createdAt: r.createdAt,
      })),
      // 会话压缩摘要入库(harvest 桥):omp 压缩产出 → 本成员 episodic-session 记忆。
      // omp 内部 session 与平台 cs-* 未打通,运行时不知道平台会话 id —— 在桥内按
      // memberMap 反查本实例所属 active 会话补齐(排除 project 恒等映射)。
      recordSessionMemory: async (input) => {
        const sessionId = input.sessionId
          ?? activeSessionIdOfMember(createChannelSessionRepo(this.deps.db).listByChannel(channelId), agent.id)
        const saved = await memory.recordSessionCompaction({ ...input, sessionId })
        this.buses.get(channelId)?.notifyMemory({ agentId: agent.id, scope: 'private', title: `会话压缩摘要(${input.summary.length}字)`, dedupKey: saved.dedupKey })
      },
      // 团队成员管理(仅 lead;manager 内二次校验角色,工具面与决策面共用)
      listTeamMembers: () => this.listTeamMembers(channelId, agent.id),
      createTeamMember: input => this.createTeamMember(channelId, agent.id, input),
      updateTeamMember: (agentId, patch) => this.updateTeamMember(channelId, agent.id, agentId, patch),
      removeTeamMember: (agentId, reason) => this.removeTeamMember(channelId, agent.id, agentId, reason),
      // 群聊/自由请求 → 可追踪根任务(仅 lead;见 AgentWorkspace.submitTask 注释)
      submitTask: input => this.submitLeadRootTask(channelId, agent.id, input),
    }
  }

  /** 人类直派和会话 Lead 自建根共用投递链路，进入同一个 FIFO 和租约校验。 */
  protected routeAssignedRoot(task: WorkspaceTask, parts: Part[], metadata?: Record<string, unknown>): void {
    const message = buildMessage(task.channelId, 'ROLE_USER', parts, {
      ...metadata,
      'x-aw-task-kind': 'assign',
      'x-aw-task-id': task.id,
      ...(task.sessionId ? { 'x-aw-session-id': task.sessionId } : {}),
      ...fenceToMetadata(task),
    })
    message.taskId = task.id
    if (!this.route(task.channelId, message).includes(task.assigneeId)) {
      this.getTaskEngine().transition(task.id, 'CANCELED', 'system')
      throw new AppError(502, 'DELIVERY_FAILED', `任务指派未能投递到 ${task.assigneeId.slice(0, 8)} 的信箱,请重试`)
    }
  }

  /** Lead 把人类请求升级为可追踪的根任务。基础 Lead 由调度器驱动，clone 由会话信箱驱动。 */
  protected async submitLeadRootTask(
    channelId: string,
    callerAgentId: string,
    input: { title: string, description?: string, parts?: Part[], sourceChatMessageId?: string, sourceChatDeliveryId?: string, budgetMinutes?: number },
  ): Promise<WorkspaceTask> {
    const caller = this.requireMember(channelId, callerAgentId)
    if (caller.role !== 'lead') {
      throw new AppError(403, 'ROLE_FORBIDDEN', '仅 lead 可将请求登记为根任务(submit_task)')
    }
    const sessionId = caller.sessionId ?? undefined
    if (caller.enabled !== 1 || (sessionId && activeSessionIdOfMember(
      createChannelSessionRepo(this.deps.db).listByChannel(channelId), callerAgentId,
    ) !== sessionId)) {
      throw new AppError(409, 'SESSION_MEMBER_UNAVAILABLE', '调用方已停用或不属于活跃会话')
    }
    const title = String(input.title ?? '').trim()
    if (!title) throw new AppError(400, 'BAD_REQUEST', 'submit_task 需要非空 title')
    // Router v3 P2：项目成员 Channel 存在未派发/未终态工作项时，禁止 lead 自建 root。
    // 否则 lead 会凭项目上下文提前开工（实测策划/美术/开发都自建过同名 root，
    // 绕过 Project Leader 路由与 handoff，产生无血缘成果）。项目派发的 root 由
    // submitProjectRoot 创建，不受此闸门影响。
    const pendingProjectWork = this.deps.db.prepare(
      `SELECT w.id, w.title FROM project_work_items w
       JOIN project_channels pc ON pc.project_id = w.project_id AND pc.channel_id = w.channel_id AND pc.status = 'active'
       JOIN projects p ON p.id = w.project_id AND p.status = 'active'
       WHERE w.channel_id = ? AND w.state IN ('DRAFT','BLOCKED','REWORK','DISPATCHING','DISPATCHED','RUNNING')
       ORDER BY w.created_at ASC LIMIT 1`,
    ).get(channelId) as { id: string, title: string } | undefined
    if (pendingProjectWork) {
      throw new AppError(409, 'PROJECT_ROUTE_PENDING', `项目工作项「${pendingProjectWork.title}」尚未派发/执行；禁止 lead 自建 root，请等待 Project Leader 路由或直接执行项目 root`)
    }
    // 预算:lead 可显式声明 budgetMinutes —— 长工业链路(如 8 步巡检)在 15min 默认预算下
    // 会被预算处决(实测 2026-10-06);未声明沿用 root_timeout_ms。上限 6h 防滥用。
    // 2026-11-30 评审:mode 根([mode:*] 描述)此前无条件不给 deadline → 显式声明的
    // 预算被丢弃;改为「声明了预算就给 deadline」,未声明保持原语义。
    const budgetMs = declaredRootBudgetMs(input.budgetMinutes)
      ?? Math.max(10_000, Number(workshopSettings().root_timeout_ms ?? DEFAULT_ROOT_TIMEOUT_MS))
    if (extractTaskMode(input)?.config.deliveryFiles) {
      throw new AppError(400, 'INVALID_DELIVERY_SCOPE', '交付文件清单只能由会话用户通过 modeConfig 指定。')
    }
    const isModeDescription = /^\[mode:(goal|loop|pipeline)\]/.test(input.description ?? '')
    const deadlineAt = !isModeDescription || input.budgetMinutes != null
      ? new Date(Date.now() + Math.max(10_000, budgetMs)).toISOString()
      : undefined

    const root = {
      channelId,
      sessionId,
      creatorId: callerAgentId,
      assigneeId: callerAgentId,
      title,
      description: input.description,
      parts: input.parts,
      deadlineAt,
    }
    const engine = this.getTaskEngine()
    let task: WorkspaceTask
    if (input.sourceChatMessageId) {
      // 聊天重投只按来源消息键幂等。不能把其他会话内已有的根返回给调用方。
      const result = engine.createOrGetRoot({
        ...root,
        sourceChatMessageId: input.sourceChatMessageId,
        sourceChatDeliveryId: input.sourceChatDeliveryId,
      })
      if (!result.created) return this.requireTaskInScope(channelId, callerAgentId, result.task.id)
      task = result.task
    }
    else {
      // 无来源键的历史入口仅复用同一成员、同一会话、内容完全相同的在途请求。
      const existing = engine.list(channelId).find(t =>
        !t.parentId && !t.sourceChatMessageId && t.sessionId === sessionId
        && t.creatorId === callerAgentId && t.assigneeId === callerAgentId
        && t.title === title && t.description === input.description
        && JSON.stringify(t.artifacts.find(a => a.name === 'input')?.parts ?? []) === JSON.stringify(input.parts ?? [])
        && t.state !== 'COMPLETED' && t.state !== 'FAILED' && t.state !== 'CANCELED')
      if (existing) return existing
      task = engine.create(root)
    }
    if (sessionId) {
      this.routeAssignedRoot(task, input.parts?.length ? input.parts : [{ text: [title, input.description].filter(Boolean).join('\n') }])
      this.wakeAgent(channelId, callerAgentId)
    }
    this.ensureChannelRuntime(channelId).wakeScheduler()
    return task
  }

  // ===== 用户面(用户级隔离;管理 API 凭证 = 用户 token)=====
}
