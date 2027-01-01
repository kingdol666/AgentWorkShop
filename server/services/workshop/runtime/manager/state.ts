/**
 * ManagerState —— 运行时状态 / 依赖注入 / TaskEngine / 编年史 / 空闲反思
 *
 *
 * 原 AgentChannelManager 是单文件 god class(4600 行);这里按职责切成多层,
 * 方法体逐行原文搬运(仅 private → protected),跨层调用由 contracts 抽象契约承载。
 * 对外仍是同一个 AgentChannelManager 实例与同一套公开方法。
 */
import { ManagerContracts } from './contracts'
import type { A2AArtifact } from '../../types/a2a'
import type { ChannelBus, TaskEngine, TaskEventTask, AgentRuntime } from '../agent-runtime'
import type { ManagerDeps } from './types'
import type { TaskState, WorkspaceTask } from '../../types/task'
import type { WorkshopPermissionScope } from '../../../../../shared/workshop-protocol'
import { AgentMemory, runMemoryMaintenance, unsegmentCJK } from '../memory'
import { ChannelRuntime } from '../channel-runtime'
import type { ScheduleRuntime } from '../schedule-runtime'
import { TEAM_AGENT_ID } from '../../db/memory.repo'
import { requiresManualRetry, TERMINAL_TASK_STATES } from '../../types/task'
import { SessionLoops } from '../session-loop'
import { MOCK_SESSION_DISPATCH } from '../../agents/mock-agent'
import { TaskEngine as TaskEngineImpl } from '../task-engine'
import { getEmbeddingProvider } from '../embedding-provider'
import { log, buildMessage, resolveSessionClone, runtimeKey } from './helpers'
import { toolActivityAt } from '../../agents/host-tool-bridge'
import { settleInvocationScope } from '../permission-scope'

import { rowToMessage } from '../mailbox'
import { platformNoticeKey, newPlatformNoticeId, setPlatformNoticeSink, type PlatformNotice, type PlatformNoticeSink } from '../platform-notice'
import { fenceToMetadata } from '../task-engine/lease'
import { memorySettings, retentionSettings, channelMemoryDigestEnabled } from '../../settings'
import { parseJson } from '../../db/database'
import { createChannelSessionRepo } from '../../db/channel-session.repo'
import { isWorkProjectSession, requireBoundWorkProjectRoot } from '../../sessions/work-project-policy'
import { isAbsolute, parse, resolve } from 'node:path'
import { requireManagedSessionWorkDirectory, requireSessionWorkProjectRoot } from '../../sessions/work-directory'
import { AppError } from '../../../../utils/errors'
import { reflectExperience } from '../memory/reflector'
import { recordParameterClaim } from '../../experience/claims'
import { canProposeRecipeRun, expireUnsupportedRecipeProposals } from '../../db/improvement.repo'
import { backfillOperationEvidence } from '../../daq/provenance-evidence'
import { startCuratorScheduler, type CuratorScheduler } from '../../memory/curator/scheduler'
import { startMemoryGraphScheduler, type MemoryGraphScheduler } from '../../memory/graph/scheduler'
import { attributeMemoryInjection, cleanupInjectionLogs } from '../../memory/effect'
import { collectInterventionFact, collectTaskFact, listUnreflectedInterventions } from '../memory/reflect-collector'
import { registerInterventionAssessmentHook } from '../../aml/intervention-ledger'
import { getDcwController } from '../../dcw/dcw-controller'
import { verifyAllPending, verifyPendingInterventions } from '../../verify/blind-verifier'
import { harvestTerminalTaskMemory } from './terminal-harvest'
import { scheduleCuratorAfterTask } from '../../memory/curator/after-task'
import { extractTaskMode } from '../execution-mode'
import { budgetFor, unassignedWorkers } from '../task-engine/policy'
import { rootBudgetError } from '../task-engine/root-budget'
import { recoveryBlocker } from './worker-recovery'

/** §7.1 事件名 → 展示标签(tasks 状态机 → 设计文档事件契约) */
const EVENT_LABELS: Record<string, string> = {
  'root.created': '根任务创建',
  'root.queued': '根任务进入队列',
  'root.activated': '根任务激活执行',
  'child.dispatched': '子任务已派发',
  'child.assigned': '子任务已指派',
  'child.started': '子任务开始执行',
  'child.progress': '进度里程碑',
  'child.artifact': '交付物产出',
  'root.artifact': '交付物产出',
  'child.completed': '子任务完成',
  'child.failed': '子任务失败',
  'lead.wait': 'Lead 显式等待',
  'lead.guide': 'Lead 指引',
  'lead.reassign': '改派执行者',
  'lead.cancel': 'Lead 取消任务',
  'supervise.watchdog': '监督 watchdog',
  'harness.restarted': 'Harness 重建',
  'root.completed': '根任务完成',
  'root.failed': '根任务失败',
  'root.canceled': '根任务取消',
}

/** Lead 决策类型 → §7.1 事件名(仅这四类进记忆) */
const LEAD_DECISION_EVENTS: Record<string, string> = {
  'wait': 'lead.wait',
  'guide': 'lead.guide',
  'reassign': 'lead.reassign',
  'cancel': 'lead.cancel',
  // 项目 root 的 cancel 被治理护栏拦截时必须可见:旧实现没有该映射,
  // noteLeadDecision 静默 return —— "每 6 分钟一次无效 cancel" 在审计里完全不存在。
  'cancel-blocked': 'lead.cancel_blocked',
}
const LEAD_DECISION_LABELS: Record<string, string> = {
  'wait': 'Lead 显式等待',
  'guide': 'Lead 指引',
  'reassign': 'Lead 改派',
  'cancel': 'Lead 取消',
  'cancel-blocked': 'Lead 取消被拦截',
}

/** §7.3 ④ 记忆 outbox 最大尝试次数(超过转 failed 死信,不再每周期重放毒事件) */
const MEMORY_OUTBOX_MAX_ATTEMPTS = 5
/** §7.2 节流表容量上限(超出按 task 前缀裁剪;长跑进程内存有界) */
const TEAM_MEMORY_CHECKPOINT_CAP = 500
/** §7.3 outbox 补偿扫描周期(独立于记忆维护的 6h 周期) */
const OUTBOX_COMPENSATION_MS = 30_000
/** chat 投递崩溃恢复扫描周期(整改计划 2026-10-30 阶段2) */
const CHAT_DELIVERY_RECOVERY_MS = 15_000

export abstract class ManagerState extends ManagerContracts {
  /** Resolve the same trusted workspace as runtime-wiring. A missing session never falls back to cwd. */
  protected taskDeliveryRoot(channelId: string, sessionId: string): string {
    const session = createChannelSessionRepo(this.deps.db).findById(sessionId)
    if (!session || session.channelId !== channelId || session.status !== 'active' || session.archivedAt) {
      throw new AppError(409, 'DELIVERY_WORKSPACE_REQUIRED', '文件验收需要活动中的本频道会话。')
    }
    if (isWorkProjectSession(session)) return requireBoundWorkProjectRoot(this.deps.db, session, this.deps.dataDir)
    if (session.workDirectoryMode === 'managed') return requireManagedSessionWorkDirectory(this.deps.dataDir, session)
    const dir = this.channelWorkspace(channelId)
    const root = requireSessionWorkProjectRoot(isAbsolute(dir) ? resolve(dir) : undefined)
    if (parse(root).root === root) throw new AppError(409, 'DELIVERY_WORKSPACE_REQUIRED', '请为交付指定独立工作目录。')
    return root
  }

  protected channels = new Map<string, ChannelRuntime>()
  /** 键 = runtimeKey(channelId, 实例 id);每个实例一个独立运行时 */
  protected agentIndex = new Map<string, AgentRuntime>()
  /**
   * 正在停机卸载的实例(runtimeKey)。C-P1-1:stopAndDetach 必须在第一个 await 之前
   * 同步摘除索引并立墓碑,否则 route 的按需装载会在停机窗口命中原运行时/重建新运行时,
   * 把消息投进正在关闭的信箱(假送达 + 永久丢失)。
   */
  protected readonly stoppingAgents = new Set<string>()
  /** 频道级总线不随 ChannelRuntime 空闲卸载；只在频道删除或 manager 停机时释放。 */
  protected buses = new Map<string, ChannelBus>()
  protected abstract ensureChannelBus(channelId: string): ChannelBus | undefined
  protected taskEngine: TaskEngine | null = null
  protected readonly sessionLoops = new SessionLoops()
  /** 频道创建后的录制流挂接(插件装配):MCP/Project/模板等所有 createChannel 路径共用 */
  channelCreatedSink?: (channelId: string) => void
  /**
   * Router v3 P0：Project 层任务回调 sink（插件装配）。
   * 运行时不得反向依赖 ProjectService —— 只通过本回调把 source=project 的状态迁移
   * 交给上层；回调异常必须被吞掉，不能影响任务状态机。
   */
  protected projectTaskChangeSink?: (e: { taskId: string, channelId: string, state: string }) => void
  /**
   * H0 开工栅栏（插件装配）：project 来源任务进入 WORKING 前由 ProjectService
   * 复核项目/工作项/attempt 仍可执行。返回 false 时拒绝开工（任务保持原状态）。
   */
  protected projectTaskRunnableGuard?: (projectId: string, taskId: string) => boolean

  /** 装配 Project 任务回调（project service 初始化后调用；传 null 解除）。 */
  setProjectTaskChangeSink(sink: ((e: { taskId: string, channelId: string, state: string }) => void) | null): void {
    this.projectTaskChangeSink = sink ?? undefined
  }

  /** 装配 Project 任务开工栅栏（project service 初始化后调用；传 null 解除）。 */
  setProjectTaskRunnableGuard(guard: ((projectId: string, taskId: string) => boolean) | null): void {
    this.projectTaskRunnableGuard = guard ?? undefined
  }

  protected idleSweeperTimer: NodeJS.Timeout | null = null
  /**
   * Channel 配置变更的延迟重装队列(channelId → 触发原因)。
   * 配置变更必须让新运行时读到新配置,但**不得**在回合进行中/信箱有待消费消息时
   * 直接卸载(实测:改 LLM/加成员后首回合被拆掉,消息滞留到 10min 停滞看门狗才重投)。
   * 忙/有待消费 → 先入队,idle sweeper 确认空闲后统一卸载并重新装配。
   */
  protected readonly deferredChannelRecycles = new Map<string, string>()
  protected memoryTimer: NodeJS.Timeout | null = null
  /** 批次 E：Curator 定时器（单飞/可停/可配 interval；默认 30min） */
  protected curatorScheduler: CuratorScheduler | null = null
  /** Memory Graph：知识网络整理定时器（单飞/可停；默认 30min） */
  protected graphScheduler: MemoryGraphScheduler | null = null
  /** §7.3 outbox 独立补偿定时器(短周期重试;与记忆维护 6h 周期解耦) */
  protected outboxTimer: NodeJS.Timeout | null = null
  protected chatDeliveryTimer: NodeJS.Timeout | null = null
  /**
   * 全 manager 共享的向量 provider（本地 ONNX 模型优先，其次 HTTP 端点；未配置 → null 纯 FTS）。
   *
   * 必须是 getter 而不是构造期常量（2026-11-28）：记忆中心"下载→启用"本地模型是 live 操作，
   * 构造期快照会让已存活的 manager/runtime 永远持有旧 provider（实测：模型启用、回填成功，
   * 但召回仍走纯 FTS —— 向量榜一次都没参与）。getEmbeddingProvider() 按配置指纹缓存，
   * 启用/删除后自动重建。
   */
  protected get memoryEmbedder() {
    return getEmbeddingProvider()
  }

  /** 反思游标:每 agent 上次聚合的当月任务数(月度幂等增量判定) */
  protected readonly reflectCounts = new Map<string, number>()
  /** shared task digest 节流：channel/task/event bucket -> last write time */
  protected readonly teamMemoryCheckpointAt = new Map<string, number>()
  /**
   * agent 最近一次工具 invoke 时刻(REST/MCP 回程路径)。
   * C-P1-3:omp 原生/pi 扩展不经此处,必须与 host-tool-bridge 的统一活性注册表取并集
   * (见 toolActivityOf;否则默认引擎下信号恒空)。
   */
  protected readonly lastToolInvokeAt = new Map<string, number>()

  /** 调度器活性信号:两条来源取最新(REST/MCP 回程 + 全引擎分发入口打点) */
  protected toolActivityOf(agentId: string): number | null {
    const a = this.lastToolInvokeAt.get(agentId) ?? 0
    const b = toolActivityAt(agentId) ?? 0
    const at = Math.max(a, b)
    return at > 0 ? at : null
  }

  /**
   * 每个 Agent 当前正在服务的**人类发起者作用域**(§13.3)。
   * 由群聊投递(deliverChatToAgent)写入,Agent 回复(platformReply)后清除。
   * 之所以用"最近一次人类调用"而不是逐次传递:mailbox 对单个 agent 是**串行**消费
   * (claim/requeue 语义),同一时刻只有一个 run 在跑,因此不存在并发歧义;
   * 而工具调用是由 harness 侧发起的往返,逐次透传需要改协议,取本表更保守(宁可收紧)。
   */
  protected readonly activeInvocationScopes = new Map<string, WorkshopPermissionScope>()

  /** 读作用域(统一入口;所有读点经此,便于集中加失效语义) */
  protected activeScopeOf(agentId: string): WorkshopPermissionScope | null {
    return this.activeInvocationScopes.get(agentId) ?? null
  }

  /** 写作用域(人类调用投递时登记) */
  protected setInvocationScope(agentId: string, scope: WorkshopPermissionScope): void {
    this.activeInvocationScopes.set(agentId, scope)
  }

  /**
   * 清作用域。C-P1-2(2026-10-28 审查):除"回复收口"外,回合结束未产生回执
   * (模型只调工具/报错/被停)也必须清除 —— 旧实现只在 platformReply 里清,
   * 失败回合会让陈旧 scope 永久封锁该 Agent 的管理面/写面(自增强卡死)。
   * invocationId 给出时只清对应那次调用(不误删随后到达的新调用)。
   */
  protected clearInvocationScope(agentId: string, invocationId?: string | null): void {
    settleInvocationScope(this.activeInvocationScopes, agentId, invocationId)
  }

  /** v16 定时任务执行器(timer 唯一持有者;startScheduleRuntime 装配,shutdown 停止) */
  protected scheduleRuntime: ScheduleRuntime | null = null
  /**
   * 停机中/已停机标记:shutdown 会停掉全部调度循环并卸载 runtime,但懒装配
   * (channelRuntime loader / 在途定时任务 / 在飞消息)仍可能在此后重新 wireMember,
   * 挂上一个**新的** SchedulerLoop 并在 DB 关闭后继续 tick。
   * 该标记让 attachScheduler 在停机后拒绝挂载(生产无影响:停机后即进程退出)。
   */
  protected shutdownStarted = false
  /** 平台通告已消费键(tool:jobId / hitl:…;先到先得去重 + 有界化) */
  private readonly platformNoticeSeen = new Set<string>()
  /** 平台通告去重表容量上限(完成即消费的短命键;超出裁最旧) */
  private static readonly PLATFORM_NOTICE_SEEN_CAP = 2000
  /** 接线后的 sink 实现(插件通告服务 deliverPlatformNotice/claimPlatformNotice 委托目标) */
  private platformNoticeSinkImpl: PlatformNoticeSink | null = null

  /** 插件通告面(ctx.services.get('notify').deliver):委托全局 sink 实现 */
  deliverPlatformNotice(notice: PlatformNotice): boolean {
    return this.platformNoticeSinkImpl?.deliver(notice) ?? false
  }

  /** 插件通告面(ctx.services.get('notify').claim):委托全局 sink 实现 */
  claimPlatformNotice(tool: string, jobId: string): boolean {
    return this.platformNoticeSinkImpl?.claim(tool, jobId) ?? false
  }

  /** 依赖集(repos/implFactory/db)。
   *  API 作业面(ws/agent-tools/a2a card/…)需要直接读 repo —— 原先只能靠
   *  `(manager as unknown as { deps })` 断言绕过 private。这里改成 public readonly:
   *  TS 的 private 是纯类型层(擦除后运行时无差异),readonly 保证不可重绑定,
   *  既去掉断言又保持封装语义(依赖注入本身就是本类的构造契约)。 */
  constructor(readonly deps: ManagerDeps) {
    super()
    this.wirePlatformNoticeSink()
    try {
      if (this.deps.repos.improvements) expireUnsupportedRecipeProposals(this.deps.db)
    }
    catch (err) {
      log.warn('[memory] 历史配方固化候选复核失败:', err instanceof Error ? err.message : err)
    }
    // RSI 经验反射(WP-A2):干预 verdict 回填 → 蒸馏经验(进程级单点注册;学习环故障只记日志)
    registerInterventionAssessmentHook((eventId) => {
      try {
        const fact = collectInterventionFact(this.deps.db, eventId)
        if (!fact) return
        void reflectExperience(this.deps.repos.memories, this.memoryEmbedder ?? null, fact)
          .then((result) => {
            // 批次 M：经验行落定后写结构化参数主张（版本继承 head 状态，证据回指干预/DAQ）
            if (result.written && result.id) {
              try {
                recordParameterClaim(this.deps.db, { memoryId: result.id, fact })
              }
              catch (err) {
                log.warn('[memory] 参数主张写入失败:', err instanceof Error ? err.message : err)
              }
            }
          })
          .catch((err) => {
            log.warn('[memory] 干预经验反射失败:', err instanceof Error ? err.message : err)
          })
        // WP-D2:显著正效应 → 产出「配方固化」改进提案(只描述,执行仍走 recipe_update HITL)
        this.maybeProposeImprovement(fact)
      }
      catch (err) {
        log.warn('[memory] 干预经验采集失败:', err instanceof Error ? err.message : err)
      }
    })
    // 记忆衰减清理定时器(失败只记日志,绝不抛出;unref 不阻进程退出;非法/非正 env 回退默认)
    this.memoryTimer = setInterval(() => {
      try {
        runMemoryMaintenance(this.deps.repos.memories)
      }
      catch (err) {
        log.error('[memory] 维护任务异常', err)
      }
      // RSI 经验过期退休(WP-A3):expires_at 已到 → status='retired'(检索/注入层已排除)
      try {
        this.deps.repos.memories.expireSweep()
      }
      catch (err) {
        log.error('[memory] 经验过期扫描异常', err)
      }
      // 空闲反思(sleep-time compute):busy runtime 存在即整轮跳过,绝不与作业争抢
      try {
        this.reflectIdleMemories()
      }
      catch (err) {
        log.error('[memory] 反思任务异常', err)
      }
      // RSI 经验补扫(WP-A2):verdict 已回填但尚无经验行的干预台账(6h 窗口;幂等去重)
      try {
        this.reflectPendingInterventions()
      }
      catch (err) {
        log.error('[memory] 干预经验补扫异常', err)
      }
      // 批次 N2：对已过判读窗且缺快照的干预补采 DAQ 证据（限流；raw 过期如实标）
      try {
        void backfillOperationEvidence(this.deps.db, { limit: 10 }).catch(() => {})
      }
      catch { /* 补采失败不阻断维护 */ }
      // 批次 H：注入日志 90 天清理
      try {
        cleanupInjectionLogs(this.deps.db, 90)
      }
      catch { /* 清理失败不阻断维护 */ }
      // RSI 独立回读验证(WP-C1):对未验证的写入台账做设备侧复读(match/mismatch/inconclusive)
      try {
        verifyAllPending(this.deps.db, { perChannel: 20 })
      }
      catch (err) {
        log.error('[verify] 独立回读补扫异常', err)
      }
      // v17 群聊层有界化(outbox / 通知表都会随每次发言+HITL 增长;失败不影响主流程)
      this.runGroupChatMaintenance()
    }, memorySettings().maintenance_ms)
    this.memoryTimer.unref?.()
    // 批次 E：Curator 汇整（默认 30min；单飞/可停/可配；未配置/失败只记日志）
    try {
      this.curatorScheduler = startCuratorScheduler(this.deps.db)
    }
    catch (err) {
      log.warn('[memory] Curator 调度启动失败:', err instanceof Error ? err.message : err)
    }
    // Memory Graph：知识网络整理（默认 30min；单飞/可停/启动 stale run 回收）
    try {
      this.graphScheduler = startMemoryGraphScheduler(this.deps.db)
    }
    catch (err) {
      log.warn('[memory-graph] 调度启动失败:', err instanceof Error ? err.message : err)
    }
    // §7.3 ④ outbox 独立短周期消费:重试节奏不能被 6h 的 memory.maintenance_ms 拖住
    this.outboxTimer = setInterval(() => {
      try {
        this.runOutboxCompensation()
      }
      catch (err) {
        log.error('[memory] outbox 补偿 worker 异常', err)
      }
    }, OUTBOX_COMPENSATION_MS)
    this.outboxTimer.unref?.()
    // 2026-10-30 阶段2:chat 投递崩溃恢复补偿器 —— pending 且 mailbox 未落库的投递退避重投
    // (窗口=事务已提交、route 未完成;mailbox 已落库的 pending 由确定性消息 id 去重,不会重复投递)
    this.chatDeliveryTimer = setInterval(() => {
      try {
        this.recoverPendingChatDeliveries()
      }
      catch (err) {
        log.error('[chat] 投递恢复 worker 异常', err)
      }
    }, CHAT_DELIVERY_RECOVERY_MS)
    this.chatDeliveryTimer.unref?.()
  }

  /**
   * 平台通告面接线(platform-notice 全局 sink 的真实实现)。
   *
   * 投递 = 直接落 messages 表(pending):信箱关闭/Agent 未装配也不丢,下次装配
   * 按 FIFO 消费;已装配的 Agent 即时 wakeMailbox(空闲则立即起回合处理回执)。
   * 直接落库而非 mailbox.enqueue,是因为 stop() 后 mailbox.closed 会静默丢弃——
   * 恰恰是"回合已死"的孤儿场景最需要这条补送。
   * 去重:tool-result 按 tool:jobId 先到先得(status 工具轮询认领后不再补发);
   * hitl-note 低频由调用方保证。时间线可见性与 route 的 onRouted 同构(notifyMessage)。
   */
  protected wirePlatformNoticeSink(): void {
    const sink: PlatformNoticeSink = {
      claim: (tool, jobId) => {
        const key = `${tool}:${jobId}`
        if (this.platformNoticeSeen.has(key)) return false
        this.platformNoticeSeen.add(key)
        this.prunePlatformNoticeSeen()
        return true
      },
      deliver: (notice) => {
        const key = platformNoticeKey(notice)
        if (this.platformNoticeSeen.has(key)) return false
        const channelId = notice.channelId
          ?? this.deps.repos.channelAgents.findById(notice.agentId)?.channelId
          ?? null
        if (!channelId) {
          // 成员已删除/无归属 channel:无处投递,标记已消费(成员行不会复活)
          this.platformNoticeSeen.add(key)
          this.prunePlatformNoticeSeen()
          return false
        }
        const member = this.deps.repos.channelAgents.findByChannelAgent(channelId, notice.agentId)
        if (!member || member.enabled !== 1) {
          this.platformNoticeSeen.add(key)
          this.prunePlatformNoticeSeen()
          return false
        }
        const sessionId = notice.sessionId
        if (sessionId) {
          const session = createChannelSessionRepo(this.deps.db).findById(sessionId)
          if (member.sessionId !== sessionId || session?.channelId !== channelId || session.status !== 'active' || session.archivedAt) return false
        }
        const continuation = notice.kind === 'tool-result' ? notice.dcwContinuation : undefined
        const task = continuation?.active && sessionId && notice.kind === 'tool-result' && notice.taskId
          ? this.getTaskEngine().get(notice.taskId)
          : undefined
        const resume = task && continuation && task.channelId === channelId && task.sessionId === sessionId
          && task.state === 'WORKING' && !task.pausedAt && !task.supersededByTaskId
          && member.role === 'worker' && task.assigneeId === member.id && task.executionLeaseAgentId === member.id
          && !task.executionLeaseRevokedAt && !!task.executionLeaseId
          && task.executionLeaseId === continuation.executionLeaseId
          && Number.isSafeInteger(continuation.assignmentGeneration) && task.assignmentGeneration === continuation.assignmentGeneration
          ? task
          : undefined
        const header = notice.kind === 'tool-result'
          ? `[异步回执] ${notice.title}(tool=${notice.tool}, job=${notice.jobId}, 结果=${notice.ok ? '完成' : '未成功'})`
          : `[平台通告] ${notice.title}`
        const context = resume
          ? `继续原任务「${resume.title}」(ID=${resume.id})。原目标：${resume.description ?? ''}\n下方是上一次操作的最终审批回执。请核实实际结果，勿重复下发；按原目标继续汇报进度或提交交付物。\n`
          : ''
        const message = buildMessage(channelId, 'ROLE_USER', [{ text: `${context}${header}\n${notice.summary}` }], {
          ...(resume
            ? {
                'x-aw-task-kind': 'assign',
                'x-aw-task-id': resume.id,
                'x-aw-task-continuation': 'dcw-receipt',
                ...fenceToMetadata(resume),
              }
            : {}),
          'x-aw-target-agent': notice.agentId,
          'x-aw-from-label': '平台',
          'x-aw-msg-kind': notice.kind,
          ...(sessionId ? { 'x-aw-session-id': sessionId } : {}),
          ...(notice.kind === 'tool-result'
            ? {
                'x-aw-tool': notice.tool,
                'x-aw-job-id': notice.jobId,
                ...(notice.taskId ? { 'x-aw-related-task': notice.taskId } : {}),
                ...(notice.sourceMessageId ? { 'x-aw-in-reply-to': notice.sourceMessageId } : {}),
              }
            : {}),
        })
        // 落库即投递:绕过 mailbox 的 closed 闸门(stop 后的孤儿补送必须能落),
        // 消费循环重启后按 pending 认领;id 用独立前缀,与业务消息可区分
        const row = this.deps.repos.messages.create({
          id: sessionId && notice.kind === 'tool-result' ? `pn-${notice.jobId}` : newPlatformNoticeId(),
          channelId,
          sessionId: sessionId ?? null,
          taskId: resume?.id ?? null,
          // Never turn a stale receipt into a new peer instruction. Retain its audit trail.
          ...(continuation && !resume ? { state: 'consumed' as const } : {}),
          fromAgentId: null,
          toAgentId: notice.agentId,
          role: 'ROLE_USER',
          parts: message.parts,
          metadata: message.metadata,
        })
        this.platformNoticeSeen.add(key)
        this.prunePlatformNoticeSeen()
        // 时间线可见(与 route 成功后的 onRouted 同构);唤醒目标 Agent:
        // 实例可能已空闲卸载(stopAndDetach 后不在 channels 中),必须走懒装配唤醒,
        // 否则回执滞留 pending 到下一封人类消息才被处理(完成即唤醒失效)。
        try {
          this.buses.get(channelId)?.notifyMessage(rowToMessage(row))
        }
        catch { /* 广播失败不影响投递 */ }
        if (!continuation || resume) this.wakeAgent(channelId, notice.agentId)
        return true
      },
    }
    this.platformNoticeSinkImpl = sink
    setPlatformNoticeSink(sink)
  }

  /** 通告去重表有界化(长跑进程内存有界;裁最旧) */
  private prunePlatformNoticeSeen(): void {
    if (this.platformNoticeSeen.size <= ManagerState.PLATFORM_NOTICE_SEEN_CAP) return
    for (const k of this.platformNoticeSeen) {
      this.platformNoticeSeen.delete(k)
      if (this.platformNoticeSeen.size <= ManagerState.PLATFORM_NOTICE_SEEN_CAP) break
    }
  }

  /**
   * 群聊层周期性有界化(与记忆维护同一定时器,零额外 timer):
   *  ① outbox 补偿:把滞留的 pending 行重新发布(发布阶段崩溃/漏标时的事实源收敛);
   *  ② outbox 保留:删除已 published 且超过保留期的行,防表无界增长;
   *  ③ 通知保留:删除已读且超过保留期的通知(**未读永不删**,见 repo 注释)。
   *
   * 全程只读/删自身数据,失败仅记日志 —— 维护任务绝不能影响正常收发。
   */
  protected runGroupChatMaintenance(): void {
    const now = Date.now()
    // ① outbox 补偿(§7.3 后台消费环;见 runOutboxCompensation)
    this.runOutboxCompensation()
    // ② outbox 保留期(默认与事件保留期同源:已发布行留够排障窗口后回收)
    try {
      const days = retentionSettings().events_days
      const cutoff = new Date(now - days * 86_400_000).toISOString()
      const removed = this.outboxRepo.sweepPublished(cutoff)
      if (removed > 0) log.info(`[chat] outbox 保留期清理 ${removed} 行(已发布 >${days}d)`)
      // 死信同样有界化:failed 行超过保留期后回收,避免毒事件永久占表
      const deadLettered = this.outboxRepo.sweepFailed?.(cutoff) ?? 0
      if (deadLettered > 0) log.info(`[chat] outbox 死信清理 ${deadLettered} 行(failed >${days}d)`)
    }
    catch (err) {
      log.error('[chat] outbox 保留期清理异常', err)
    }
    // ③ 通知保留期(仅已读)
    try {
      const days = retentionSettings().events_days
      const cutoff = new Date(now - days * 86_400_000).toISOString()
      const removed = this.notificationRepo.sweepRead(cutoff)
      if (removed > 0) log.info(`[chat] 已读通知保留期清理 ${removed} 行(>${days}d)`)
    }
    catch (err) {
      log.error('[chat] 通知保留期清理异常', err)
    }
  }

  // ===== 运行时装配 =====

  /**
   * outbox 补偿扫描(§7.3 后台消费环)。
   *
   * 单列出来是因为**重试节奏不能跟 retention 定时器走**:`memory.maintenance_ms`
   * 默认 6 小时,一次失败要等 6 小时才重试;本方法由独立的短周期 worker
   * (OUTBOX_COMPENSATION_MS,默认 30s)驱动,失败留痕与死信判定即时生效。
   */
  protected runOutboxCompensation(): void {
    try {
      const stalled = this.outboxRepo.listPending(200)
      for (const ev of stalled) {
        const payload = parseJson<Record<string, unknown>>(ev.payloadJson, {})
        const channelId = typeof payload.channelId === 'string' ? payload.channelId : null
        if (!channelId) continue
        if (ev.eventType === 'memory.team-task') {
          void this.processTeamTaskMemoryOutbox(ev.id, payload).catch(err => this.markMemoryOutboxFailure(ev.id, err))
        }
        else if (ev.eventType === 'chat.message' && typeof payload.chatMessageId === 'string') {
          this.publishChatMessage(channelId, payload.chatMessageId)
        }
        else if (ev.eventType === 'chat.delivery.status' && typeof payload.deliveryId === 'string') {
          this.publishChatDelivery(channelId, payload.deliveryId)
        }
      }
    }
    catch (err) {
      log.error('[chat] outbox 补偿扫描异常', err)
    }
  }

  /** outbox 状态聚合(§11 memory_outbox_pending/failed;读失败一律返回空计数,不阻断监控) */
  protected outboxCounts(): Record<string, number> {
    try {
      return this.outboxRepo.counts()
    }
    catch {
      return {}
    }
  }

  /**
   * 按需装配频道(lead 运行时 + SchedulerLoop,幂等)。实现位于装配层
   * `ManagerRuntimeWiring.ensureChannelActive`;基类只声明,调用点在任务事件钩子里。
   */
  protected abstract ensureChannelActive(channelId: string): void

  /**
   * 会话时间线：root 任务完成 → 落一条「任务结果」行。实现位于 ManagerA2A
   * （消息域）；基类只声明，调用点在任务状态事件的统一钩子里。
   */
  protected abstract publishSessionTaskResult(channelId: string, taskId: string): { messageId: string } | null

  protected abstract appendSessionSystemMessage(channelId: string, sessionId: string, text: string): void

  /** 会话领队走信箱。先等所有兄弟任务落定，再处理没有正常交付回执的最后一项。 */
  private settleSessionParent(channelId: string, sessionId: string, parentId: string, humanCompletion?: WorkspaceTask): void {
    const engine = this.getTaskEngine()
    const parent = engine.get(parentId)
    if (!parent || parent.parentId || parent.channelId !== channelId || parent.sessionId !== sessionId
      || parent.source === 'project' || parent.pausedAt || (parent.state !== 'WAITING' && parent.state !== 'WORKING')) return
    const lead = this.deps.repos.channelAgents.findByChannelAgent(channelId, parent.assigneeId)
    if (!lead || lead.sessionId !== sessionId || lead.sessionRole !== 'lead') return
    const children = this.deps.repos.tasks.listChildrenMeta(channelId, parentId).filter(child => !child.supersededByTaskId)
    if (children.some(child => !TERMINAL_TASK_STATES[child.state as TaskState] || child.closeReason === 'HUMAN_COMPLETE_CASCADE')) return
    if (lead.harness !== 'mock') {
      // Session roots are owned by a clone, so the base scheduler cannot retry a failed child.
      const blocked = children.find(c => c.sessionId === sessionId && (c.state === 'CANCELED' || c.state === 'FAILED'))
      if (blocked) {
        const config = extractTaskMode(parent)?.config
        const required = config?.requiredWorkerIds
        if (required?.length && !config?.industrialHandover
          && children.every(c => c.sessionId === sessionId && c.state !== 'CANCELED'
            && (c.state !== 'FAILED' || (required.includes(c.assigneeId) && !requiresManualRetry(c.closeReason))))
          && !recoveryBlocker(this.deps.db, lead)) {
          const budget = budgetFor(this.deps.repos.tasks, parent)
          const needed = unassignedWorkers(required, sessionId, children)
          // 已有替代交付时即使名额用尽也允许显式关联；不重置根预算，不自动重试任何动作。
          if (!rootBudgetError(parent) && (!needed.length || (budget.descendants + needed.length <= budget.limits.descendants
            && budget.depth < budget.limits.depth && budget.canceled < budget.limits.canceled))) {
            if (parent.state === 'WAITING') {
              const failed = engine.get(blocked.id)
              if (failed) {
                engine.onChildCompleted(failed)
                this.wakeAgent(channelId, parent.assigneeId)
              }
            }
            // 最后一席成功时 onChildCompleted 已投递验收回合，不重复唤醒。
            return
          }
        }
        if (blocked.state === 'CANCELED') engine.cancelTree(parentId, 'system', 'SESSION_CHILD_CANCELED')
        else engine.timeoutTree(parentId, 'system', blocked.closeReason || 'SESSION_CHILD_FAILED')
        this.appendSessionSystemMessage(channelId, sessionId,
          `子任务「${blocked.title}」未能交付（${blocked.closeReason || blocked.state}），已停止父任务「${parent.title}」。请核对已执行的操作后再决定是否重派。`)
      }
      else if (humanCompletion && parent.state === 'WAITING') {
        engine.onChildCompleted(humanCompletion)
        this.wakeAgent(channelId, parent.assigneeId)
      }
      return
    }
    const rejected = children.find(child => child.routeReason === MOCK_SESSION_DISPATCH
      && child.sessionId === sessionId && child.creatorId === parent.assigneeId
      && (child.state === 'FAILED' || child.state === 'CANCELED'))
    if (!rejected) {
      // 人工完成子任务直接走 transition，须补发模拟领队的验收回合。
      if (humanCompletion && children.some(child => child.routeReason === MOCK_SESSION_DISPATCH)) {
        engine.onChildCompleted(humanCompletion)
        this.wakeAgent(channelId, parent.assigneeId)
      }
      return
    }
    const worker = this.deps.repos.channelAgents.findByChannelAgent(channelId, rejected.assigneeId)
    if (worker?.harness !== 'mock' || worker.sessionId !== sessionId || worker.sessionRole !== 'worker') return
    if (rejected.state === 'FAILED') engine.timeoutTree(parentId, 'system', 'MOCK_CHILD_FAILED')
    else engine.cancelTree(parentId, 'system', 'MOCK_CHILD_CANCELED')
  }

  protected getTaskEngine(): TaskEngine {
    if (!this.taskEngine) {
      const factory = this.deps.taskEngineFactory ?? (r => new TaskEngineImpl(r, {
        onTaskChange: (e) => {
          // TaskEngine revokes the database lease on every negative terminal transition,
          // including recursive settlement. Stop exactly that lease before publishing it.
          // A successful complete_task must still return its receipt to the current turn.
          if ((e.state === 'FAILED' || e.state === 'CANCELED') && e.task?.executionLeaseId
            && e.task.assignmentGeneration != null && e.task.executionLeaseAgentId === e.task.assigneeId) {
            this.agentIndex.get(runtimeKey(e.channelId, e.task.assigneeId))?.abortTask(e.taskId, {
              generation: e.task.assignmentGeneration,
              leaseId: e.task.executionLeaseId,
            })
          }
          // 全字段转发(含 progress):TaskEngine 内部进度变化(applyEvent 分块折算 /
          // complete 置 100)须经总线 → WS task.progress 实时同步,否则前端实体进度滞后
          this.buses.get(e.channelId)?.notifyTask({
            taskId: e.taskId,
            state: e.state,
            progress: e.progress,
            agentId: e.agentId,
            task: e.task,
            artifactName: e.artifactName,
            reassignFrom: e.reassignFrom,
            reason: e.reason,
          })
          // Router v3 P0：Project 来源任务的终态/开工 → 项目侧 durable 回调（try/catch 隔离）。
          if (e.task?.source === 'project' && e.state) {
            try {
              this.projectTaskChangeSink?.({ taskId: e.taskId, channelId: e.channelId, state: e.state })
            }
            catch { /* 项目回调失败不得影响任务状态机 */ }
          }
          // 会话时间线：root 任务完成 → 落一条「任务结果」行（worker → 人类）。
          // 人类 @worker 下发任务时成果只存在 artifact，时间线此前完全看不到回复
          // （2026-11-29 实测）。事件型行幂等、不经信箱、不触发任何回合。
          if (e.state === 'COMPLETED') {
            try {
              this.publishSessionTaskResult(e.channelId, e.taskId)
            }
            catch (err) {
              log.error('[session] 任务结果落时间线失败(不影响任务状态机):', err)
            }
          }
          // 失败/取消终态的记忆沉淀兜底：worker 回合被中断（cancel/watchdog abort）时
          // processMessage 的沉淀面整体被跳过，任务树取消 / ROOT_TIMEOUT / 成员裁撤收口
          // 也根本不经过回合路径 —— 这些终态此前一条记忆行都不留，RSI 闭环里「失败
          // 教训」一环缺失。在统一迁移钩子补齐 harvest（与 execute.ts complete 的
          // recordTaskMemory 同语义；recordTaskOutcome 幂等 upsert，与回合落定路径
          // 重复触发无害）。判定与运行时解析抽在 terminal-harvest.ts（可单测）。
          if (e.task && (e.state === 'FAILED' || e.state === 'CANCELED')) {
            harvestTerminalTaskMemory(this.channels.get(e.channelId)?.getAgents(), e.task, e.state)
          }
          // 子任务可能在暂停时终止，恢复根时也要重新检查。等整棵树同步迁移完毕再处理，避免递归收口。
          const parentId = e.reason === 'TASK_RESUMED' && !e.task?.parentId
            ? e.taskId
            : e.state && TERMINAL_TASK_STATES[e.state] ? e.task?.parentId : undefined
          if (parentId && e.task?.sessionId && e.task.source !== 'project' && e.task.closeReason !== 'HUMAN_COMPLETE_CASCADE') {
            const { sessionId } = e.task
            const owner = this.getTaskEngine().get(parentId)
            const humanCompletion = e.task.parentId && e.state === 'COMPLETED' && e.task.closeReason === 'HUMAN_COMPLETE' ? e.task : undefined
            queueMicrotask(() => {
              try {
                const current = this.getTaskEngine().get(parentId)
                if (!owner || !current || current.assigneeId !== owner.assigneeId
                  || current.assignmentGeneration !== owner.assignmentGeneration || current.executionLeaseId !== owner.executionLeaseId) return
                this.settleSessionParent(e.channelId, sessionId, parentId, humanCompletion)
              }
              catch (err) {
                log.error('[session] 子任务收口失败:', err)
              }
            })
          }
          // 任何终态（含 ROOT_TIMEOUT/内部树取消）都撤销该任务的待审批卡，避免已结束
          // 任务的迟到回执被误当成仍可执行；按原租约匹配，不碰重派后的新审批。
          if (e.state && TERMINAL_TASK_STATES[e.state]) {
            this.sessionLoops.settle(e.taskId, e.state)
            const task = e.task ?? this.getTaskEngine().get(e.taskId)
            if (task) {
              void import('../../agents/tool-approvals').then(({ getToolApprovals }) => {
                getToolApprovals().cancelPendingForTask(task.id, `任务已收口(${e.state}),审批失效,指令未执行`, {
                  agentId: task.assigneeId,
                  ...(task.assignmentGeneration != null ? { assignmentGeneration: task.assignmentGeneration } : {}),
                  ...(task.executionLeaseId ? { executionLeaseId: task.executionLeaseId } : {}),
                })
              }).catch(() => { /* approval service may be absent in reduced test spaces */ })
            }
          }
          // 知识汇整的"最佳时机"（2026-11-28）：任务成功收口后 45s 内安排一次去抖的
          // 即时汇整 —— 默认 Curator 30 分钟一轮 + 图谱 60s 首轮延迟意味着首个真实
          // 任务之后的下一次作业拿不到 L0.5 手册。代价有界：单频道去抖、仅当无手册或
          // 手册超 10 分钟时才触发、单飞由 runCuratorForChannel 保证、异常全静默。
          if (e.state === 'COMPLETED' && e.channelId) {
            try {
              scheduleCuratorAfterTask(this.deps.db, e.channelId)
            }
            catch { /* 汇整调度失败不影响任务状态机 */ }
          }
          // 事件驱动调度:任务状态变化即唤醒该频道调度循环(空闲退避即刻恢复快节奏)。
          //
          // ⚠️ 只 wake 不够:lead 运行时因空闲被清扫卸载后 `cr.scheduler` 会被置空
          // (见 runtime-wiring.attachScheduler 注释),此后新建的根任务只落库,
          // `scheduler?.wake()` 变成空操作 —— 任务永久停在 SUBMITTED,直到
          // ROOT_TIMEOUT(~18 分钟)被判 FAILED(实测复现:mock Channel 第一条根任务
          // COMPLETED,后续两条一直 SUBMITTED;omp Channel 同样如此)。
          // `reviveScheduler` 只在"lead 正在被装配"的窗口里被调用,没有别的事件会重建
          // 调度循环,所以这里补上**重新挂载**的分支:没有 scheduler 就按需装配 lead +
          // 调度循环(ensureChannelActive 幂等;频道停用/无 lead 时内部直接返回)。
          const cr = this.channels.get(e.channelId)
          if (cr && e.state && TERMINAL_TASK_STATES[e.state] && e.task && !e.task.parentId) {
            const next = this.getTaskEngine().activeRootOf(e.channelId)
            // 唤醒已装配的会话实例。未装配的实例由既有的信箱恢复机制接管。
            if (next?.sessionId && next.assigneeId) cr.getAgents().find(agent => agent.agentId === next.assigneeId)?.wakeMailbox()
          }
          if (cr?.scheduler) cr.scheduler.wake()
          else if (e.state === 'SUBMITTED' || e.state === 'ASSIGNED') ((this as unknown) as { ensureChannelActive: (channelId: string) => void }).ensureChannelActive(e.channelId)
        },
        deliveryRoot: task => task.sessionId ? this.taskDeliveryRoot(task.channelId, task.sessionId) : undefined,
        resolveSessionAssignee: (task, agentId) => {
          if (!task.sessionId) return agentId
          const session = createChannelSessionRepo(this.deps.db).findById(task.sessionId)
          if (session?.channelId !== task.channelId || session.status !== 'active') {
            throw new AppError(409, 'SESSION_CLOSED', '任务所属会话已关闭或不可用')
          }
          const map = parseJson<Record<string, string>>(session.memberMapJson, {})
          const target = resolveSessionClone(map, agentId)
          if (!target || this.deps.repos.channelAgents.findByChannelAgent(task.channelId, target)?.enabled !== 1) {
            throw new AppError(409, 'SESSION_MEMBER_UNAVAILABLE', '任务目标不属于该会话或已停用')
          }
          return target
        },
        guardProjectTaskStart: (task) => {
          if (!task.projectId) return true
          return this.projectTaskRunnableGuard?.(task.projectId, task.id) ?? true
        },
      }))
      this.taskEngine = factory({ tasks: this.deps.repos.tasks, messages: this.deps.repos.messages })
    }
    return this.taskEngine
  }

  protected ensureChannelRuntime(channelId: string): ChannelRuntime {
    let cr = this.channels.get(channelId)
    if (!cr) {
      cr = new ChannelRuntime(channelId, {
        taskEngine: this.getTaskEngine(),
        subscriptionRepo: this.deps.repos.subscriptions,
        channelAgents: this.deps.repos.channelAgents,
      // 路由成功 → 总线通知(a2a.message 帧):经 runtime 回调统一收口,
      // 调度器直呼 channelRuntime.route 的消息同样可见
      }, msg => this.buses.get(channelId)?.notifyMessage(msg))
      cr.setLoader(id => this.ensureAgentRuntime(channelId, id))
      this.ensureChannelBus(channelId)
      this.channels.set(channelId, cr)
    }
    return cr
  }

  // ===== RSI 经验反射(WP-A2;学习环:失败只记日志,绝不影响任务流)=====

  /** 任务终态 → 经验蒸馏(证据:任务/判据/失败分类;异步 fire-and-forget) */
  protected reflectTaskTerminal(channelId: string, taskId: string): void {
    try {
      const task = this.getTaskEngine().get(taskId)
      if (!task) return
      // 批次 H：任务终态归因（同 task 只计一次；无注入不产生统计）
      try {
        attributeMemoryInjection(this.deps.db, taskId, task.state === 'COMPLETED')
      }
      catch { /* 归因失败不影响学习环 */ }
      const fact = collectTaskFact(this.deps.db, {
        channelId,
        taskId,
        agentId: task.assigneeId ?? 'system:task',
      })
      if (!fact) return
      const industrialScopeEnabled = (this as unknown as { channelModeForAgent?: (id: string) => string }).channelModeForAgent?.(fact.agentId) === 'production_line_integrated'
      void reflectExperience(this.deps.repos.memories, this.memoryEmbedder ?? null, fact, { industrialScopeEnabled }).catch((err) => {
        log.warn('[memory] 任务经验反射失败:', err instanceof Error ? err.message : err)
      })
      // WP-C1：任务终态先补扫本频道待验证写入并归属到该任务（定时器全库补扫之外的即时路径）。
      // 学习环失败不影响任务流；归属仅用于 L1/C4 取数，不改变判定口径。
      try {
        verifyPendingInterventions(this.deps.db, channelId, { limit: 20, taskId, sinceIso: task.createdAt })
      }
      catch { /* 单频道验证失败不阻断任务终态 */ }
    }
    catch (err) {
      log.warn('[memory] 任务经验采集失败:', err instanceof Error ? err.message : err)
    }
  }

  /** 干预 verdict 补扫(verdict 回填钩子之外的兜底;dedupKey 保证幂等) */
  protected reflectPendingInterventions(): void {
    const since = new Date(Date.now() - 30 * 86_400_000).toISOString()
    for (const eventId of listUnreflectedInterventions(this.deps.db, { sinceIso: since, limit: 50 })) {
      try {
        const fact = collectInterventionFact(this.deps.db, eventId)
        if (!fact) continue
        void reflectExperience(this.deps.repos.memories, this.memoryEmbedder ?? null, fact)
          .then((result) => {
            if (result.written && result.id) {
              try {
                recordParameterClaim(this.deps.db, { memoryId: result.id, fact })
              }
              catch { /* 主张写入失败不影响补扫 */ }
            }
          })
          .catch(() => {})
        this.maybeProposeImprovement(fact)
      }
      catch { /* 单行失败不阻断批量 */ }
    }
  }

  /**
   * WP-D2：显著正效应 → 配方固化提案。
   * 纪律：回读、keep 和目标方向一致的统计证据齐备才产提案；提案只是候选，
   * 执行仍必须走 recipe_update 的 HITL 审批链（本方法绝不直接写配方）。
   */
  protected maybeProposeImprovement(fact: ReturnType<typeof collectInterventionFact>): void {
    if (!fact || fact.source !== 'intervention') return
    const repo = this.deps.repos.improvements
    if (!repo) return
    try {
      const sourceId = fact.recipeRunId ? `run:${fact.recipeRunId}` : fact.eventId
      if (!canProposeRecipeRun(this.deps.db, fact)) {
        expireUnsupportedRecipeProposals(this.deps.db, { sourceId })
        return
      }
      let recipeId = fact.recipeId ?? ''
      if (!recipeId && fact.recipeRunId) {
        try {
          recipeId = getDcwController().listRuns().find(r => r.id === fact.recipeRunId)?.recipeId ?? ''
        }
        catch { recipeId = '' }
      }
      if (!recipeId) return
      repo.create({
        kind: 'recipe_update',
        channelId: fact.channelId,
        lineId: fact.lineId ?? '',
        recipeId,
        sourceKind: 'intervention',
        // 同一次配方试验/下发(run)多节点事件共用一个提案，避免一批 5 节点生成 5 条重复候选
        sourceId,
        title: `配方固化候选：${fact.nodeName ?? '节点'} ${fact.fromValue ?? '?'}→${fact.toValue ?? '?'}`,
        detail: `判定 ${fact.verdict}，effect=${fact.effect ?? '?'}；建议用 recipe_update 固化（需 HITL 审批）`,
        evidence: {
          interventionEventId: fact.eventId,
          ...(fact.recipeRunId ? { recipeRunId: fact.recipeRunId } : {}),
          ...(fact.effect !== null && fact.effect !== undefined ? { metrics: { effect: fact.effect } } : {}),
          ...(fact.criterion ? { criterion: fact.criterion } : {}),
        },
      })
    }
    catch (err) {
      log.warn('[memory] 改进提案写入失败:', err instanceof Error ? err.message : err)
    }
  }

  /** 改进提案列表(WP-D2;工具/REST 读面;旧脚手架缺省仓储时返回空) */
  listImprovementProposals(channelId: string, opts: { status?: 'pending' | 'accepted' | 'rejected' | 'expired', limit?: number } = {}) {
    return this.deps.repos.improvements?.listByChannel(channelId, opts) ?? []
  }

  protected async processTeamTaskMemoryOutbox(eventId: string, payload: Record<string, unknown>): Promise<void> {
    const channelId = typeof payload.channelId === 'string' ? payload.channelId : ''
    const taskId = typeof payload.taskId === 'string' ? payload.taskId : ''
    const title = typeof payload.title === 'string' ? payload.title : `任务 ${taskId.slice(0, 8)}`
    const event = typeof payload.event === 'string' ? payload.event : '任务事件'
    const state = typeof payload.state === 'string' ? payload.state : 'WORKING'
    const assigneeId = typeof payload.assigneeId === 'string' ? payload.assigneeId : undefined
    const progress = typeof payload.progress === 'number' ? payload.progress : undefined
    const summary = typeof payload.summary === 'string' ? payload.summary : undefined
    const dedupKey = typeof payload.dedupKey === 'string' ? payload.dedupKey : `team-task-event:${taskId}:${event}`
    const importance = typeof payload.importance === 'number' ? payload.importance : undefined
    if (!channelId || !taskId) return
    const mem = new AgentMemory(this.deps.repos.memories, { channelId, agentId: TEAM_AGENT_ID })
    await mem.appendTeamTaskProgress({
      taskId,
      title,
      event,
      state,
      assigneeId,
      progress,
      summary,
      dedupKey,
      importance,
      eventType: typeof payload.eventType === 'string' ? payload.eventType : undefined,
      nodeRole: payload.nodeRole === 'root' || payload.nodeRole === 'child' ? payload.nodeRole : undefined,
      rootId: typeof payload.rootId === 'string' ? payload.rootId : undefined,
      rootTitle: typeof payload.rootTitle === 'string' ? payload.rootTitle : undefined,
      artifact: typeof payload.artifact === 'string' ? payload.artifact : undefined,
      nextStep: typeof payload.nextStep === 'string' ? payload.nextStep : undefined,
      at: typeof payload.at === 'string' ? payload.at : undefined,
    })
    this.outboxRepo.markPublishedIfPending(eventId)
  }

  // ===== §7.1 过程记忆事件契约 =====

  /**
   * 任务节点角色 + 根任务归属(§7.1 root.* / child.* 事件身份)。
   * 旧实现从 state 反推自然语言,子任务的 SUBMITTED 被错标成"根任务进入队列"。
   */
  protected eventNode(task: { parentId?: string, id: string, title?: string, channelId: string }): { nodeRole: 'root' | 'child', rootId: string, rootTitle: string } {
    if (!task.parentId) return { nodeRole: 'root', rootId: task.id, rootTitle: task.title ?? '' }
    const rootRow = this.deps.repos.tasks.findById(task.parentId)
    return { nodeRole: 'child', rootId: rootRow?.id ?? task.parentId, rootTitle: rootRow?.title ?? '' }
  }

  /**
   * 关键过程摘要：状态迁移与进度里程碑进入 Channel shared memory(§7.1/§7.2)。
   *
   * §11 回滚开关 channel_memory_digest_enabled=false 时整体停写(异常回滚用),
   * 任务主流程与 outbox 表结构不变。
   */
  protected recordTeamTaskEvent(channelId: string, e: { taskId: string, state?: TaskState, progress?: number, task?: TaskEventTask, artifactName?: string, reassignFrom?: string, reason?: string }): void {
    // RSI 经验反射(WP-A2):任务终态 → 蒸馏一条带证据的经验。
    // 与团队摘要开关解耦(摘要回滚不影响学习),且异步不阻塞任务事件链。
    if (e.state && TERMINAL_TASK_STATES[e.state]) this.reflectTaskTerminal(channelId, e.taskId)
    if (!channelMemoryDigestEnabled()) return
    const task = e.task ?? this.getTaskEngine().get(e.taskId)
    if (!task) return
    const now = Date.now()
    const terminal = e.state ? !!TERMINAL_TASK_STATES[e.state] : false
    const node = this.eventNode({ ...task, channelId })
    // §7.1 事件名(与设计文档逐字一致)+ 展示用中文标签。
    // 两条覆盖:① 新 root 若排在已有 active root 之后 → root.queued(而非 root.created);
    // ② artifact 事件独立成 child.artifact / root.artifact 语义(交付物必须可见)。
    let eventType = this.canonicalEventType(e.state, node.nodeRole, e.reassignFrom !== undefined)
    if (e.artifactName && (e.state === undefined || e.state === 'WORKING')) {
      eventType = node.nodeRole === 'root' ? 'root.artifact' : 'child.artifact'
    }
    else if (eventType === 'root.created') {
      const active = this.getTaskEngine().activeRootOf(channelId)
      if (active && active.id !== e.taskId) eventType = 'root.queued'
    }
    if (!eventType) return
    const event = EVENT_LABELS[eventType] ?? eventType
    const milestone = typeof e.progress === 'number' ? Math.floor(e.progress / 10) * 10 : 0
    // §7.2「同一事件类型 30 秒内最多写一次」:节流键只含事件类型(不含里程碑),
    // 里程碑只进 dedupKey —— 否则任务 30s 内从 10% 跳到 90% 会写 8 行。
    const throttleKey = `${channelId}:${e.taskId}:${eventType}`
    const previous = this.teamMemoryCheckpointAt.get(throttleKey) ?? 0
    if (!terminal && now - previous < 30_000) return
    this.teamMemoryCheckpointAt.set(throttleKey, now)
    this.pruneTeamMemoryCheckpoints(e.taskId)
    const bucket = terminal ? 'terminal' : `${eventType}:${milestone}`
    const payload = {
      channelId,
      taskId: e.taskId,
      rootId: node.rootId,
      rootTitle: node.rootTitle,
      nodeRole: node.nodeRole,
      eventType,
      title: task.title ?? `任务 ${e.taskId.slice(0, 8)}`,
      event,
      state: e.state ?? 'WORKING',
      assigneeId: task.assigneeId,
      progress: e.progress ?? task.progress ?? undefined,
      // §7.2「结论」:交付物摘要优先 → 关闭原因 → 路由理由
      summary: this.taskConclusion(task) || task.closeReason || task.routeReason || undefined,
      artifact: e.artifactName,
      nextStep: terminal ? undefined : this.taskNextStep(e.state, node.nodeRole),
      at: new Date().toISOString(),
      dedupKey: `team-task-event:${e.taskId}:${bucket}`,
      importance: terminal ? (e.state === 'COMPLETED' ? 0.85 : 0.6) : 0.5,
    }
    const eventId = `memory.team-task:${channelId}:${payload.dedupKey}`
    this.outboxRepo.enqueue({ aggregateType: 'task', aggregateId: e.taskId, eventType: 'memory.team-task', eventId, payload })
    void this.processTeamTaskMemoryOutbox(eventId, payload).catch((err) => {
      // §7.3 ④ 失败必须留痕 + 可重试:写 last_error 与 attempts,超过阈值转 failed 死信。
      this.markMemoryOutboxFailure(eventId, err)
    })
    // §7.2 root 终态写一条 canonical summary(交付物/结论),与过程行分列
    if (terminal && node.nodeRole === 'root') {
      this.recordTeamTaskTerminal(channelId, { taskId: e.taskId, state: e.state, task })
    }
    if (terminal) this.refreshChronicle(channelId)
  }

  /** §7.1 事件名派生(设计文档逐字口径) */
  protected canonicalEventType(state: TaskState | undefined, nodeRole: 'root' | 'child', reassigned: boolean): string | null {
    switch (state) {
      case 'SUBMITTED': return nodeRole === 'root' ? 'root.created' : 'child.dispatched'
      case 'ASSIGNED': return reassigned ? 'lead.reassign' : 'child.assigned'
      case 'WORKING': return nodeRole === 'root' ? 'root.activated' : 'child.started'
      case 'WAITING': return 'child.completed'
      case 'COMPLETED': return nodeRole === 'root' ? 'root.completed' : 'child.completed'
      case 'FAILED': return nodeRole === 'root' ? 'root.failed' : 'child.failed'
      case 'CANCELED': return nodeRole === 'root' ? 'root.canceled' : 'lead.cancel'
      default: return null
    }
  }

  /** §7.2「结论」:交付物文本优先(deliverable/summary → 首个非 input 交付物) */
  protected taskConclusion(task: TaskEventTask): string {
    const artifacts = (task.artifacts ?? []) as A2AArtifact[]
    const preferred = artifacts.filter(a => a.name === 'deliverable' || a.name === 'summary')
    const source = preferred.length > 0 ? preferred : artifacts.filter(a => a.name !== 'input')
    return source
      .flatMap(a => a.parts)
      .map(p => ('text' in p ? p.text : ''))
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 300)
  }

  /** §7.2「下一步」:把当前状态翻译成可执行的下一步提示(确定性,无 LLM 成本) */
  protected taskNextStep(state: TaskState | undefined, nodeRole: 'root' | 'child'): string | undefined {
    if (nodeRole === 'root') {
      if (state === 'SUBMITTED') return '等待 Lead 规划并派发子任务'
      if (state === 'WORKING') return 'Lead 派发/验收中'
      return undefined
    }
    if (state === 'ASSIGNED' || state === 'SUBMITTED') return '等待 worker 接取执行'
    if (state === 'WORKING') return '等待 worker 交付,Lead 随后验收'
    if (state === 'FAILED') return 'Lead 需改派或向用户报告阻塞'
    return undefined
  }

  /** §7.2/§11 节流表有界化:同一 task 只保留最近 8 个事件桶,任务终态后整体清理 */
  protected pruneTeamMemoryCheckpoints(taskId: string): void {
    if (this.teamMemoryCheckpointAt.size <= TEAM_MEMORY_CHECKPOINT_CAP) return
    const prefix = `:${taskId}:`
    const keys = [...this.teamMemoryCheckpointAt.keys()].filter(k => k.includes(prefix))
    if (keys.length <= 8) return
    for (const k of keys.slice(0, keys.length - 8)) this.teamMemoryCheckpointAt.delete(k)
  }

  /** §7.3 ④ outbox 失败留痕:未超阈值 → pending 重排(带 last_error);超阈值 → failed 死信 */
  protected markMemoryOutboxFailure(eventId: string, err: unknown): void {
    const message = err instanceof Error ? err.message : String(err)
    log.error('[memory] team-task 过程摘要失败:', err)
    try {
      const row = this.outboxRepo.findById(eventId)
      // markFailed/reschedule 均自增 attempts —— 用现有 attempts 判定是否进入死信
      if (row && row.attempts + 1 >= MEMORY_OUTBOX_MAX_ATTEMPTS) this.outboxRepo.markFailed(eventId, message)
      else this.outboxRepo.reschedule(eventId, message)
    }
    catch (inner) {
      log.error('[memory] outbox 失败留痕异常:', inner)
    }
  }

  /**
   * 监督信号落共享记忆(§7.1 supervise.watchdog)。
   * watchdog 是非破坏信号 —— 这里只记录,不触碰任何任务状态。
   */
  protected recordSupervisionSignal(e: {
    agentId: string
    channelId: string
    attemptId: string | null
    kind: 'watchdog'
    activeRootId: string | null
    snapshotRevision: number | null
    watchdogCount: number
    at: string
  }): void {
    if (!channelMemoryDigestEnabled()) return
    const root = e.activeRootId ? this.getTaskEngine().get(e.activeRootId) : undefined
    const payload: Record<string, unknown> = {
      channelId: e.channelId,
      taskId: e.activeRootId ?? `supervision:${e.agentId}`,
      rootId: e.activeRootId ?? undefined,
      rootTitle: root?.title ?? '',
      nodeRole: 'root',
      eventType: 'supervise.watchdog',
      title: root?.title ?? `Lead 监督回合(${e.agentId.slice(0, 8)})`,
      event: '监督 watchdog',
      state: root?.state ?? 'WORKING',
      assigneeId: e.agentId,
      summary: `Lead 监督回合超过观察阈值(第 ${e.watchdogCount} 次,tick=${e.snapshotRevision ?? '-'})。这是观察信号,不是取消:任务状态未变,Lead 仍可 wait/guide/reassign/cancel/complete。`,
      nextStep: '等待 Lead 基于真实 worker 进度给出显式决策',
      at: e.at,
      dedupKey: `supervise-watchdog:${e.channelId}:${e.agentId}:${e.attemptId ?? 'na'}:${e.watchdogCount}`,
      importance: 0.55,
    }
    const eventId = `memory.supervise:${e.channelId}:${payload.dedupKey}`
    this.outboxRepo.enqueue({ aggregateType: 'agent', aggregateId: e.agentId, eventType: 'memory.team-task', eventId, payload })
    void this.processTeamTaskMemoryOutbox(eventId, payload).catch(err => this.markMemoryOutboxFailure(eventId, err))
  }

  /** Harness 重建落共享记忆(§7.1 harness.restarted / §6.2 lastRestartReason) */
  protected recordHarnessRestartEvent(e: { agentId: string, channelId: string, harness: string, reason: string, at: string }): void {
    // lead 的 harness 因进程死亡重建时,被外部中止的回合可能遗留未规划的 SUBMITTED 根
    // (旧回合的 supervise 请求已消费、快照指纹不变 → 无事件再唤醒)。lead 重建即补一次
    // 调度唤醒(幂等;无 scheduler 则按需重挂),不让根任务只能等 ROOT_TIMEOUT 判死。
    try {
      if (this.deps.repos.channels.findById(e.channelId)?.leadAgentId === e.agentId) {
        const cr = this.channels.get(e.channelId)
        if (cr?.scheduler) cr.scheduler.wake()
        else this.ensureChannelActive(e.channelId)
      }
    }
    catch { /* 恢复路径绝不阻断重建记账 */ }
    if (!channelMemoryDigestEnabled()) return
    const payload: Record<string, unknown> = {
      channelId: e.channelId,
      taskId: `harness:${e.agentId}`,
      eventType: 'harness.restarted',
      title: `Harness 重建(${e.harness})`,
      event: 'Harness 重建',
      state: 'WORKING',
      assigneeId: e.agentId,
      summary: `Harness 会话/进程已重建,原因 ${e.reason}。队列与任务状态不变,后续回合在新会话中继续。`,
      nextStep: '等待下一回合在同一 Runtime 上继续(不创建新 root,不改队列顺序)',
      at: e.at,
      dedupKey: `harness-restart:${e.channelId}:${e.agentId}:${e.at}`,
      importance: 0.5,
    }
    const eventId = `memory.harness:${e.channelId}:${payload.dedupKey}`
    this.outboxRepo.enqueue({ aggregateType: 'agent', aggregateId: e.agentId, eventType: 'memory.team-task', eventId, payload })
    void this.processTeamTaskMemoryOutbox(eventId, payload).catch(err => this.markMemoryOutboxFailure(eventId, err))
  }

  /**
   * Lead 决策落共享记忆(§7.1 lead.wait / lead.guide / lead.reassign / lead.cancel)。
   * 由 SchedulerLoop 在每个决策执行后回调;不做节流 —— 决策本身就是低频关键事件。
   */
  protected recordLeadDecision(channelId: string, e: { agentId: string, decision: string, taskId?: string, toAgentId?: string, reason?: string, rootId?: string }): void {
    if (!channelMemoryDigestEnabled()) return
    const eventType = LEAD_DECISION_EVENTS[e.decision]
    if (!eventType) return
    const task = e.taskId ? this.getTaskEngine().get(e.taskId) : undefined
    const node = task ? this.eventNode(task) : undefined
    const at = new Date().toISOString()
    const detail = e.decision === 'wait'
      ? `Lead 显式等待:${e.reason || '(未说明)'}`
      : e.decision === 'guide'
        ? `Lead 指引 ${e.toAgentId?.slice(0, 8) ?? '?'}:${e.reason || '(见消息)'}`
        : e.decision === 'cancel-blocked'
          ? `Lead 取消被治理护栏拦截(项目 root 属 owner 决定):${e.reason || '(未说明)'}`
          : `Lead ${e.decision} ${e.taskId?.slice(0, 8) ?? '?'}${e.toAgentId ? ` → ${e.toAgentId.slice(0, 8)}` : ''}${e.reason ? `:${e.reason}` : ''}`
    const payload: Record<string, unknown> = {
      channelId,
      taskId: e.taskId ?? `lead-decision:${e.agentId}`,
      rootId: e.rootId ?? node?.rootId,
      rootTitle: node?.rootTitle,
      nodeRole: node?.nodeRole,
      eventType,
      title: task?.title ?? `Lead 决策(${e.agentId.slice(0, 8)})`,
      event: LEAD_DECISION_LABELS[e.decision] ?? e.decision,
      state: task?.state ?? 'WORKING',
      assigneeId: e.toAgentId ?? e.agentId,
      summary: detail,
      at,
      dedupKey: `${eventType}:${channelId}:${e.taskId ?? e.agentId}:${at}`,
      importance: 0.55,
    }
    const eventId = `memory.lead:${channelId}:${payload.dedupKey}`
    this.outboxRepo.enqueue({ aggregateType: 'task', aggregateId: e.taskId ?? e.agentId, eventType: 'memory.team-task', eventId, payload })
    void this.processTeamTaskMemoryOutbox(eventId, payload).catch(err => this.markMemoryOutboxFailure(eventId, err))
  }

  /**
   * 团队历史沉淀(任务终态)§7.2 canonical summary + 团队编年史滚动重写。
   * ① team-task 共享行(deliverable 结论,全员可检索);② 编年史最近 12 条终态轨迹。
   * 旧实现里本函数是**死代码**,root 的 canonical summary 从未落库 —— 这里在终态分支接回。
   */
  protected recordTeamTaskTerminal(channelId: string, e: { taskId: string, state?: TaskState, task?: TaskEventTask }): void {
    if (!e.state || !TERMINAL_TASK_STATES[e.state]) return
    try {
      const completed = e.state === 'COMPLETED'
      const task = e.task
      const title = task?.title ?? `任务 ${e.taskId.slice(0, 8)}`
      // 成果提取与 AgentMemory.recordTaskOutcome 同口径(deliverable/summary 优先)
      const artifacts = (task?.artifacts ?? []) as A2AArtifact[]
      const preferred = artifacts.filter(a => a.name === 'deliverable' || a.name === 'summary')
      const source = preferred.length > 0 ? preferred : artifacts
      const deliverable = source
        .flatMap(a => a.parts)
        .map(p => ('text' in p ? p.text : ''))
        .join(' ')
        .trim()
      const content = completed
        ? (deliverable || title)
        : `任务「${title}」${e.state === 'CANCELED' ? '已取消' : '未完成'}${deliverable ? `;已有进展: ${deliverable.slice(0, 200)}` : ''}`
      const mem = new AgentMemory(this.deps.repos.memories, { channelId, agentId: TEAM_AGENT_ID })
      void mem.appendTeamTaskRecord({
        taskId: e.taskId,
        title,
        content,
        importance: completed ? 0.8 : 0.55,
      }).catch((err) => { log.error('[memory] team-task 沉淀失败:', err) })
      this.refreshChronicle(channelId)
    }
    catch (err) {
      log.error('[memory] 团队任务沉淀异常:', err)
    }
  }

  /** 团队编年史滚动重写(最近 12 条终态任务;chronicle:<channelId> 幂等单行;免向量化) */
  protected refreshChronicle(channelId: string): void {
    try {
      const terminal = this.getTaskEngine().list(channelId)
        .filter(t => TERMINAL_TASK_STATES[t.state])
        .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
        .slice(0, 12)
      if (terminal.length === 0) return
      const entries = terminal.map((t) => {
        const stamp = t.updatedAt.slice(5, 16).replace('T', ' ')
        const deliverable = t.artifacts
          .flatMap(a => a.parts)
          .map(p => ('text' in p ? p.text : ''))
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 60)
        const state = t.state === 'COMPLETED' ? '完成' : t.state === 'FAILED' ? '失败' : '取消'
        return `${stamp} [${state}] ${t.title} — ${t.assigneeId.slice(0, 8)}${deliverable ? `(${deliverable})` : ''}`
      })
      new AgentMemory(this.deps.repos.memories, { channelId, agentId: TEAM_AGENT_ID })
        .upsertChronicle(entries.join('\n'))
    }
    catch (err) {
      log.error('[memory] 编年史刷新失败:', err)
    }
  }

  /**
   * 空闲反思(sleep-time compute,零 LLM):当月 episodic-task 增量 ≥ 阈值时,
   * 聚合标题+结论成 semantic 反思行(月度 dedupKey 幂等;FTS 可检索,免向量化)。
   */
  protected reflectIdleMemories(): void {
    for (const rt of this.agentIndex.values()) {
      if (rt.getState() === 'busy') return
    }
    const trigger = memorySettings().reflect_trigger
    const month = new Date().toISOString().slice(0, 7)
    const memories = this.deps.repos.memories
    for (const agentId of memories.listMemoryAgentIds()) {
      // 条件下推到 SQL:原先拉 limit=1_000_000 全量再 JS filter,代价随记忆总量无上限增长。
      // 这里按 (agent, kind, 当月) 精确取行 —— 返回量与实际增量同阶,且内存不随历史膨胀。
      const rows = memories.listByAgentKindMonth(agentId, 'episodic-task', month)
      const prev = this.reflectCounts.get(agentId) ?? 0
      if (rows.length < trigger || rows.length <= prev) continue
      // 行可能跨 channel(历史迁移):按 channel 分组,各组建反思
      const byChannel = new Map<string, typeof rows>()
      for (const r of rows) {
        const list = byChannel.get(r.channelId) ?? []
        list.push(r)
        byChannel.set(r.channelId, list)
      }
      for (const [channelId, list] of byChannel) {
        const lines = list.slice(0, 20).map(r => `- ${r.title}:${unsegmentCJK(r.content).slice(0, 60)}`)
        new AgentMemory(this.deps.repos.memories, { channelId, agentId })
          .upsertReflection({ month, content: [`当月 ${list.length} 项任务经验聚合:`, ...lines].join('\n') })
      }
      this.reflectCounts.set(agentId, rows.length)
      log.info(`[memory] 反思蒸馏:agent=${agentId.slice(0, 8)} 当月 ${rows.length} 项任务已聚合`)
    }
  }
}
