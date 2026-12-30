/**
 * ManagerWorkspace —— AgentWorkspace 能力面与 lead 根任务登记
 * (拆分层,承 ManagerRuntimeObserve)
 */
import { ManagerRuntimeObserve } from './runtime-observe'
import type { AgentInfo, AgentWorkspace } from '../../agents/agent-interface'
import type { Part } from '../../types/a2a'
import type { WorkspaceTask } from '../../types/task'
import { AWPI_OUTPUT_LIMIT } from '../../types/task'
import type { AgentMemory } from '../memory'
import { AppError } from '../../../../utils/errors'
import { workshopSettings } from '../../settings'
import { DEFAULT_ROOT_TIMEOUT_MS } from '../../../../../shared/config/workshop-defaults'
import { declaredRootBudgetMs } from '../task-engine/root-budget'
import { activeSessionIdOfMember } from '../../agents/session-clone'
import { createChannelSessionRepo } from '../../db/channel-session.repo'

export abstract class ManagerWorkspace extends ManagerRuntimeObserve {
  /** Agent 自主作业能力面(绑定本实例身份与 channel,委托 manager 作业方法) */
  protected buildWorkspace(agent: AgentInfo, memory: AgentMemory): AgentWorkspace {
    const channelId = agent.channelId
    return {
      listAgents: () => this.listChannelAgents(channelId),
      listBroadcastTargets: senderAgentId => this.listBroadcastTargets(channelId, senderAgentId),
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
        return this.reassignTask(channelId, agent.id, taskId, toAgentId)
      },
      sendMessage: input => this.sendA2A(channelId, agent.id, input),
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

  /**
   * Lead 把一次人类请求升级为**可追踪的根任务**(归属 Lead 自己)。
   *
   * 与 `submitChannelTask` 的差别(为什么不能复用):
   *  - `submitChannelTask` 是**人类入口**:router 层已鉴权,且会向 assignee 投递 assign 消息、
   *    做重复标题拦截;它的 assignee 缺省是 lead,但也可被显式指定为 worker(人类直发)。
   *  - 本方法是**Agent 入口**:调用方必须是本 channel 的 lead,任务归属 lead 自己,
   *    且**不投递 assign 消息** —— lead 此刻就在回合里,自我唤醒只会造成一次空转回合;
   *    分解/作答由调度器随后按"lead 名下未规划根任务"触发 supervise 继续(见
   *    SchedulerLoop.shouldSupervise 的 hasUnplannedLeadRoot)。
   *
   * 幂等:同标题未终态根任务已存在时直接返回既有任务(Lead 重试/重复思考不产生重复作业)。
   */
  protected async submitLeadRootTask(
    channelId: string,
    callerAgentId: string,
    input: { title: string, description?: string, parts?: Part[], sourceChatMessageId?: string, sourceChatDeliveryId?: string, budgetMinutes?: number },
  ): Promise<WorkspaceTask> {
    const caller = this.requireMember(channelId, callerAgentId)
    if (caller.role !== 'lead') {
      throw new AppError(403, 'ROLE_FORBIDDEN', '仅 lead 可将请求登记为根任务(submit_task)')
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
    const isModeDescription = /^\[mode:(goal|loop|pipeline)\]/.test(input.description ?? '')
    const deadlineAt = !isModeDescription || input.budgetMinutes != null
      ? new Date(Date.now() + Math.max(10_000, budgetMs)).toISOString()
      : undefined

    // sourceChatMessageId 是 canonical root identity。createOrGetRoot 在 repo 层以
    // partial unique index 做最终并发闸门；即使 Lead 改标题或重复 submit，仍返回原 root。
    if (input.sourceChatMessageId) {
      const result = this.getTaskEngine().createOrGetRoot({
        channelId,
        creatorId: callerAgentId,
        assigneeId: callerAgentId,
        title,
        description: input.description,
        parts: input.parts,
        sourceChatMessageId: input.sourceChatMessageId,
        sourceChatDeliveryId: input.sourceChatDeliveryId,
        deadlineAt,
      })
      this.ensureChannelRuntime(channelId).wakeScheduler()
      return result.task
    }

    // 兼容无来源 ID 的历史入口：仅拦截同标题在途 root。新的 chat 入口不应缺失 source ID。
    const existing = this.getTaskEngine().list(channelId).find(t =>
      !t.parentId
      && t.title === title
      && t.state !== 'COMPLETED' && t.state !== 'FAILED' && t.state !== 'CANCELED')
    if (existing) return existing
    const task = this.getTaskEngine().create({
      channelId,
      creatorId: callerAgentId,
      assigneeId: callerAgentId,
      title,
      description: input.description,
      parts: input.parts,
      deadlineAt,
    })
    this.ensureChannelRuntime(channelId).wakeScheduler()
    return task
  }

  // ===== 用户面(用户级隔离;管理 API 凭证 = 用户 token)=====
}
