/**
 * AgentRuntimeState —— 运行时状态 / 队列视图 / 中断与 steer 注入
 * (拆分层,承 AgentRuntimeContracts;方法体与原文件逐行一致)
 */
import { AgentRuntimeContracts } from './contracts'
import type { A2AMessage } from '../../types/a2a'
import { isHumanReplyRequest } from '../../types/a2a'
import type { AgentEvent, AgentInfo, AgentInterface, AgentWorkspace } from '../../agents/agent-interface'
import type { AgentMemory } from '../memory'
import type { AgentStatusView, AgentTaskQueueView, HarnessContinuityView, SupervisionAttemptView } from '../../types/task'
import { TERMINAL_TASK_STATES } from '../../types/task'
import type { ChannelBus, TaskEngine } from './types'
import type { Mailbox } from '../mailbox'
import { fenceFromMetadata, type ExecutionFence } from '../task-engine/lease'
import { log } from './helpers'
import { randomUUID } from 'node:crypto'
import { harnessContinuityMode } from '../../agents/registry'

export abstract class AgentRuntimeState extends AgentRuntimeContracts {
  readonly agentId: string
  readonly role: 'lead' | 'worker'
  readonly agentKind: string
  /** harness id(能力判定用;父类构造期由 AgentInfo 固化) */
  readonly harnessId: string
  readonly channelId: string
  readonly name: string
  protected state: 'idle' | 'busy' | 'stopped' = 'idle'
  /** 回合失败重投计数(每消息;进程内存,重启由 resetConsuming 重新给机会) */
  protected runErrorRetries = new Map<string, number>()
  /** harness 连败串(分类熔断;成功回合复位,冷却窗后半开放行探测) */
  protected harnessFailStreak: import('./harness-failure').HarnessFailStreak | null = null
  /** 正在执行的任务 id(run 期间;空闲时 null) */
  protected currentTaskId: string | null = null
  protected currentTaskFence?: ExecutionFence
  protected supervisionFence?: ExecutionFence
  /** 成员实例配置快照(provider/model 用于供应商预算冷却键;不参与治理判定) */
  protected agentConfig: Record<string, unknown> = {}
  /** poll_messages 阻塞等待数(waitPending 活动计数;>0 = 有轮询在等,实时消息留信箱由其取走) */
  protected pollWaiters = 0
  private readonly polledByTurn = new WeakMap<AbortSignal, Set<string>>()
  /** run 与 supervise 互斥锁(promise 链) */
  protected execLock: Promise<void> = Promise.resolve()
  protected execLockDepth = 0
  private activeAbortController: AbortController | null = null
  protected turnGeneration = 0
  protected get abortController(): AbortController | null { return this.activeAbortController }

  protected set abortController(controller: AbortController | null) {
    if (controller) this.turnGeneration += 1
    this.activeAbortController = controller
  }

  protected loopPromise: Promise<void> | null = null
  /** stop() 的单次收尾 promise；manager shutdown 必须等它完成后才可关闭 DB。 */
  protected stopPromise: Promise<void> | null = null
  /** 回合收尾后的异步 harness 清理，必须纳入 stop 的等待屏障。 */
  protected postSettlePromise: Promise<void> | null = null
  /** Steer callbacks may settle messages after the consume loop has exited. */
  protected readonly steerPromises = new Set<Promise<void>>()
  protected started = false
  protected supervisionAttempt: SupervisionAttemptView = {
    attemptId: null, state: 'IDLE', startedAt: null, watchdogAt: null, activeRootId: null, watchdogCount: 0,
    completedAt: null, snapshotRevision: null, lastSignalAt: null, lastDecisionKind: null,
  }

  /**
   * Harness 连续性租约(§2.4)。Runtime 层持有,对前端以只读 DTO 暴露。
   *  - persistent harness:进程/会话跨回合复用 → reuseCount 递增;
   *  - per_turn harness:每回合新进程,如实标记但不假装复用;
   *  - 任何进程/会话身份变化都记录 lastRestartReason(§6.2)。
   */
  protected readonly continuity: HarnessContinuityView & { everUsed: boolean } = {
    leaseId: randomUUID(),
    agentId: '',
    channelId: '',
    harness: '',
    continuityMode: 'per_turn',
    pid: null,
    sessionId: null,
    reuseCount: 0,
    activeTaskIds: [],
    startedAt: new Date().toISOString(),
    lastUsedAt: new Date().toISOString(),
    idleGraceUntil: null,
    lastRestartReason: null,
    lastRestartAt: null,
    restartCount: 0,
    harnessRestartCounts: {},
    everUsed: false,
  }

  /** 上一次回合结束时留下的失败原因(用于给 Harness 重建归因) */
  protected pendingHarnessFailure: string | null = null

  /** 当前正在执行的回合消息 id（interrupt 关联 / resume-of） */
  protected currentTurnMessageId: string | null = null
  /** 用户主动中断标记（与运行时停机/任务 abort 区分） */
  protected turnInterruptReason: string | null = null

  /** Session Context：每个 session 一个 runtime 侧上下文对象（clone agent 1 个；共享 agent 可多个） */
  protected readonly sessionContexts = new Map<string, import('./types').RuntimeSessionContext>()

  constructor(
    agent: AgentInfo,
    protected impl: AgentInterface,
    protected deps: {
      mailbox: Mailbox
      taskEngine: TaskEngine
      bus: ChannelBus
      workspace: AgentWorkspace
      memory?: AgentMemory
      /** R34 资料空间清单（有界：空间名/文档数/状态；正文必须经 kb_space_search）。 */
      spaceManifest?: (channelId: string, sessionId: string | null) => string
      /** Active clone membership, independent of the industrial binding snapshot. */
      trustedSessionId?: string | null
      channelSessionScope?: import('../../agents/host-tool-bridge').ChannelSessionExecutionScope | null
      /** 平台代投(落时间线+广播):人类 requireReply 的回执 —— 人类无信箱,emitExternal 只广播不落库。
       *  v17:额外携带全链路关联 ID(sourceChatMessageId/requesterUserId/replyToId/deliveryId),
       *  由 manager 的适配层写入群聊事实表(chat_messages)并自动 @提问者。 */
      platformReply?: (input: {
        text: string
        inReplyTo: string
        toLabel: string
        /** Agent 身份(群聊回复的 senderId/senderName) */
        agentId?: string
        agentName?: string
        channelId?: string
        /** 源群聊消息 id(Agent 回复关联的唯一锚点) */
        sourceChatMessageId?: string
        /** 提问者稳定用户 id(服务端从入站 metadata 读取,不是"最近发言者") */
        requesterUserId?: string
        /** 回复目标消息 id(= sourceChatMessageId;显式传递便于契约自描述) */
        replyToId?: string
        /** 投递台账 id(闭环留痕) */
        deliveryId?: string
        /** Session Context：回执归属会话 */
        sessionId?: string
      }) => void
      /**
       * C-P1-2(2026-10-28 审查):回合落定回调 —— **无论是否产生回执**都触发。
       * manager 据此收口"人类发起者作用域":失败回合(只调工具/报错/被停)不会再走
       * platformReply,旧实现让 scope 永久驻留并封锁该 Agent 的管理面/写面。
       */
      onInvocationSettled?: (e: { agentId: string, deliveryId: string | null, replied: boolean }) => void
      /**
       * 人工中断回合的部分输出持久化（plan §7.1）：落 ROLE_AGENT 消息 +
       * x-aw-interrupted/x-aw-resume-of 元数据；返回新消息 id（供 resume 关联）。
       */
      persistInterruptedTurn?: (input: { agentId: string, channelId: string, sessionId?: string | null, taskId?: string | null, messageId: string, partialText: string, reason: string }) => string | null
      /**
       * 监督信号回调(§7.1 supervise.watchdog):watchdog 触发时把结构化信号交给
       * manager 落 Channel 共享记忆。平台侧回调,不改变 watchdog 的非破坏语义。
       */
      onSupervisionSignal?: (e: {
        agentId: string
        channelId: string
        attemptId: string | null
        kind: 'watchdog'
        activeRootId: string | null
        snapshotRevision: number | null
        watchdogCount: number
        at: string
      }) => void
      /** Session Context：按 sessionId 取平台装配的上下文块（null = 非 session 消息） */
      sessionContext?: (sessionId: string) => { block: string, summary: string } | null
      /** Resolve the user-invoked skill for this turn without storing its instructions in the mailbox. */
      sessionSkillPrompt?: (message: A2AMessage) => Promise<string | undefined>
      /** Harness 重建回调(§7.1 harness.restarted):记录 lastRestartReason 后同步落共享记忆 */
      onHarnessRestart?: (e: {
        agentId: string
        channelId: string
        harness: string
        reason: string
        at: string
      }) => void
      /** Verify a scoped session still allows a new turn after any queue wait. */
      runtimeCanStartDelivery?: () => boolean
      /**
       * 会话级 runtime 覆盖：下一回合消息入口检查 revision。
       * 返回 true 时 consumeLoop 把当前消息放回队列后热切换，当前回合不执行旧配置。
       */
      runtimeReloadRequested?: () => boolean
      /**
       * 会话级 runtime 热切换（manager 单飞）。
       * true=新 runtime 已接管；false=没有替换（旧循环必须继续/重试）。
       */
      hotReloadRuntime?: () => Promise<boolean>
    },
  ) {
    super()
    this.agentId = agent.id
    this.role = agent.role
    this.agentKind = agent.agentKind ?? 'channel_agent'
    this.harnessId = agent.harness
    this.channelId = agent.channelId
    this.name = agent.name
    this.agentConfig = agent.config ?? {}
    this.continuity.agentId = agent.id
    this.continuity.channelId = agent.channelId
    this.continuity.harness = agent.harness
    this.continuity.continuityMode = harnessContinuityMode(agent.harness)
    // 工作区即时可用:impl 的 workspace 原本在首个 run() 才注入,此前 REST 直调
    // host 工具(agent-tools/invoke)会拿到 null →「workspace 未就绪」。
    // 装配期即绑定(与 run() 注入的是同一对象,语义等价)。
    const attach = (this.impl as { attachWorkspace?: (ws: AgentWorkspace) => void }).attachWorkspace
    if (typeof attach === 'function') attach.call(this.impl, deps.workspace)
  }

  /** 可信会话工作目录(runtime 配置注入的 cwd);仅用于工作目录导出等可信定位。 */
  get workspaceRoot(): string | null {
    const cwd = this.agentConfig.cwd
    return typeof cwd === 'string' && cwd.trim() ? cwd.trim() : null
  }

  /** 投递消息;idle 时立即唤醒消费。返回 false = 信箱已关闭(停机窗口),消息未落地。 */
  enqueue(message: A2AMessage): boolean {
    return this.deps.mailbox.enqueue(message)
  }

  getState(): 'idle' | 'busy' | 'stopped' {
    return this.state
  }

  /** 实时状态视图:idle/busy/stopped + 当前任务 + 队列 + harness 上下文用量 */
  getStatus(): AgentStatusView {
    const queue = this.getQueueView()
    const current = queue.current ?? (this.currentTaskId ? this.deps.taskEngine.get(this.currentTaskId) : undefined)
    const context = this.impl.getContextStats?.() ?? undefined
    return {
      agentId: this.agentId,
      channelId: this.channelId,
      role: this.role,
      name: this.name,
      state: this.state,
      currentTaskId: current?.id ?? null,
      // 进度/标题透出:lead 观察 worker 是否在推进(progress 空闲/未上报时为 null)
      currentTaskTitle: current?.title ?? null,
      currentTaskProgress: current?.progress != null ? current.progress : null,
      queuedCount: queue.queued.length,
      completedCount: queue.completed.length,
      ...(context ? { context } : {}),
      supervision: this.supervisionAttempt,
      continuity: this.getContinuity(),
      sessionId: this.deps.trustedSessionId ?? null,
    }
  }

  getSupervisionStatus(): SupervisionAttemptView { return { ...this.supervisionAttempt } }

  /**
   * §6.1 是否存在**在飞**的监督尝试。
   * 注意与 state 的区别:attempt 落定后 state 回到 IDLE(审计信息保留在
   * lastDecisionKind/completedAt),DECISION_APPLIED/ABORTED 只是瞬时态。
   */
  hasActiveSupervisionAttempt(): boolean {
    const s = this.supervisionAttempt.state
    return s !== 'IDLE' && s !== 'DECISION_APPLIED' && s !== 'ABORTED'
  }

  /** Harness 连续性租约只读视图(§2.4;每次读取刷新活跃任务集,保证闸门判据是最新的) */
  getContinuity(): HarnessContinuityView {
    const { everUsed: _everUsed, ...view } = this.continuity
    return { ...view, activeTaskIds: this.nonTerminalTaskIds() }
  }

  /**
   * 取/刷新某 session 的 runtime 上下文对象。
   *
   * 为什么按需而非常驻全量：共享 agent 可能服务多个 session，但一次只跑一个回合；
   * 上下文块由平台 SessionContextService 确定性装配，runtime 只做缓存与 turn 计数。
   */
  getSessionContext(sessionId: string): import('./types').RuntimeSessionContext | null {
    const fresh = this.deps.sessionContext?.(sessionId)
    if (!fresh) return null
    const prev = this.sessionContexts.get(sessionId)
    const entry: import('./types').RuntimeSessionContext = {
      id: sessionId,
      block: fresh.block,
      summary: fresh.summary,
      updatedAt: new Date().toISOString(),
      turnCount: (prev?.turnCount ?? 0) + 1,
    }
    this.sessionContexts.set(sessionId, entry)
    return entry
  }

  /** 当前/最近 session 的只读观测（状态面板用）。 */
  getRuntimeSessions(): Array<import('./types').RuntimeSessionContext> {
    return [...this.sessionContexts.values()]
  }

  /**
   * Harness 连续性租约的回合观测(每次 run/supervise 起点调用)。
   *  - pid 未变 → reuseCount+1(进程/会话被真实复用);
   *  - pid 变化/从无到有(且此前用过)→ 记录一次重建原因;
   *  - sessionId 由 harness 提供时同步(§2.4 session identity)。
   */
  protected noteHarnessUse(): void {
    const info = this.impl.getProcessInfo?.() ?? null
    const pid = info?.pid ?? null
    const prevPid = this.continuity.pid
    const now = new Date().toISOString()
    if (pid !== null && prevPid !== null && pid !== prevPid) {
      this.recordHarnessRestart(this.impl.takeHarnessRestartReason?.() ?? this.pendingHarnessFailure ?? 'PROCESS_EXIT', now)
    }
    else if (pid !== null && prevPid === null && this.continuity.everUsed) {
      this.recordHarnessRestart(this.impl.takeHarnessRestartReason?.() ?? this.pendingHarnessFailure ?? 'PROCESS_EXIT', now)
    }
    else if (pid !== null && pid === prevPid) {
      this.continuity.reuseCount += 1
    }
    this.continuity.everUsed = true
    this.continuity.pid = pid
    this.continuity.sessionId = this.impl.getSessionId?.() ?? this.continuity.sessionId
    this.continuity.lastUsedAt = now
    this.pendingHarnessFailure = null
  }

  /** 记录一次 Harness 重建(§6.2 lastRestartReason / §11 harness_restart_count_by_reason) */
  protected recordHarnessRestart(reason: string, at = new Date().toISOString()): void {
    this.continuity.lastRestartReason = reason
    this.continuity.lastRestartAt = at
    this.continuity.restartCount += 1
    this.continuity.harnessRestartCounts[reason] = (this.continuity.harnessRestartCounts[reason] ?? 0) + 1
    this.continuity.reuseCount = 0
    log.warn(`[AgentRuntime:${this.agentId}] Harness 重建(${reason})lease=${this.continuity.leaseId.slice(0, 8)}`)
    this.deps.onHarnessRestart?.({ agentId: this.agentId, channelId: this.channelId, harness: this.continuity.harness, reason, at })
  }

  /**
   * 服务重启恢复标记(§6.4):进程重启后必须新建 Harness —— 主动记一次 SERVER_RESTART,
   * 让前端与共享记忆如实反映"旧子进程已不可用",而不是假装仍在复用。
   */
  markServerRestart(): void {
    this.recordHarnessRestart('SERVER_RESTART')
    this.refreshStatus()
  }

  /** 本项目记录的非终态任务 id(§6.1 卸载闸门依据) */
  protected nonTerminalTaskIds(): string[] {
    try {
      return this.deps.taskEngine.list(this.channelId)
        .filter(t => t.assigneeId === this.agentId && !TERMINAL_TASK_STATES[t.state])
        .map(t => t.id)
    }
    catch {
      return []
    }
  }

  /** 本 agent 的任务队列视图(自己的任务管理系统:待执行 FIFO / 执行中 / 已完成) */
  getQueueView(): AgentTaskQueueView {
    return this.deps.taskEngine.queueViewOf(this.channelId, this.agentId)
  }

  /** 中止当前 run(任务取消/Agent 移除时);空闲时无操作。
   *  reason 会作为 AbortSignal.reason 传给 harness:调度器生命周期停机必须传
   *  'runtime stop',否则 omp 会把无因 abort 归一成 'external cancel' 并把在办根任务
   *  取消(配置重装/管理停机不应产生 cancel 决策)。 */
  abortCurrent(reason?: string): void {
    log.warn(`[AgentRuntime:${this.agentId}] abortCurrent 调用(state=${this.state}${reason ? `,reason=${reason}` : ''})`)
    const why = reason ? new Error(reason) : undefined
    this.abortController?.abort(why)
    // supervise 回合同样可打断(调度器 cancel 路径 → LLM 回合真中止)
    this.superviseController?.abort(why)
  }

  /**
   * 中断当前人类/同事回合（plan §7.1）：abort 当前回合但不停 runtime。
   * 与 abortCurrent 的区别：不会被当作运行时停机处理；settle 路径会保存部分输出并写 resume-of。
   * 返回 false = 当前无可中断回合（幂等）。
   */
  interruptCurrentTurn(reason = 'user interrupt'): boolean {
    if (!this.abortController || !this.currentTurnMessageId) return false
    this.turnInterruptReason = reason
    log.warn(`[AgentRuntime:${this.agentId}] 人工中断回合 message=${this.currentTurnMessageId.slice(0, 8)}`)
    this.abortController.abort(new Error(reason))
    return true
  }

  /** 当前回合观测（前端 Stop 按钮/幂等判定） */
  getCurrentTurn(): { messageId: string | null, taskId: string | null } {
    return { messageId: this.currentTurnMessageId, taskId: this.currentTaskId }
  }

  /** 仅中止仍在执行指定任务的当前 run;不影响其它任务或 supervise 回合 */
  abortTask(taskId: string, expected?: ExecutionFence): boolean {
    // A delayed terminal notification must not abort a retry of the same task.
    const matches = (active?: ExecutionFence) => !expected || (expected.generation != null
      && !!expected.leaseId && expected.generation === active?.generation && expected.leaseId === active.leaseId)
    const abortingRun = this.currentTaskId === taskId && matches(this.currentTaskFence)
    const abortingSupervision = this.supervisionAttempt.activeRootId === taskId
      && this.hasActiveSupervisionAttempt() && matches(this.supervisionFence)
    if (!abortingRun && !abortingSupervision) return false
    log.warn(`[AgentRuntime:${this.agentId}] abortTask 调用(task=${taskId},state=${this.state})`)
    if (abortingRun) this.abortController?.abort(new Error('task abort'))
    if (abortingSupervision) {
      this.supervisionAttempt = { ...this.supervisionAttempt, state: 'ABORT_REQUESTED' }
      this.superviseController?.abort()
      this.refreshStatus()
    }
    return true
  }

  emitExternal(event: AgentEvent, fromAgentId?: string): void {
    // 合成 source(monitor 依 metadata 归属 agent);平台侧产出与 harness 事件同流。
    // trustedSessionId 在会话 clone 装配时固定，保证流式/工具/中断事件可按平台会话隔离。
    const metadata: Record<string, unknown> = { 'x-aw-from-agent': fromAgentId ?? this.agentId }
    if (this.deps.trustedSessionId) metadata['x-aw-session-id'] = this.deps.trustedSessionId
    const source: A2AMessage = {
      messageId: randomUUID(),
      contextId: this.channelId,
      role: 'ROLE_AGENT',
      parts: [],
      metadata,
    }
    this.deps.bus.emit(event, source)
  }

  /**
   * 实时注入策略(信箱优先,与主动轮询完全兼容):
   *  - poll_messages 等待中:任何实时消息留在 pending —— 等待中的轮询经 Mailbox
   *    到信回调毫秒级取走(读即取=已读),零打断、不与轮询竞争唯一所有权
   *  - agent 间协作消息(from-agent):同样走信箱 —— turn 结束后消费循环按 peer
   *    回合处理(require_reply 触发语义/回执关联完整)。steer 注入 omp 会话会让
   *    其把排队消息后的工具调用标记 "Skipped due to queued user message",
   *    中断 poll_messages 长等待并污染执行流(实测故障源)
   *  - 仅人类紧急直发(immediate + from-label,无 from-agent)保留 steer 同轮注入:
   *    紧急人工打断是唯一值得中断会话的场景
   */
  injectSteer(message: A2AMessage): void {
    if (this.state !== 'busy' || !this.impl.steer) return
    // New deliveries must not be folded into a turn running on superseded config.
    if (this.deps.runtimeReloadRequested?.()) return
    // ① 轮询等待中:留 pending 给 poll_messages(毫秒级取走并标记已读)
    if (this.pollWaiters > 0) return
    // ② agent 间协作消息:信箱优先(turn 结束 peer 回合处理)
    const from = message.metadata?.['x-aw-from-agent']
    if (typeof from === 'string' && from.length > 0) return
    // ③ requireReply 不走 steer:同轮注入的回复文本归属当前回合,平台代投无法
    //    关联到本消息(in_reply_to 断链,回执丢失实测)。改走信箱 peer 回合 ——
    //    稍晚但归属正确、回执必有应答。
    if (message.metadata?.['x-aw-require-reply'] === 'true') return
    // Bind the acknowledgement to the turn that was active at injection time.
    const turnSignal = this.abortController?.signal ?? this.superviseController?.signal
    if (!turnSignal || turnSignal.aborted) return
    const turnLock = this.execLock
    // ④ 其余(人类紧急直发):原有 steer 注入路径
    const claimToken = this.deps.mailbox.claim(message.messageId)
    if (!claimToken) return
    const text = message.parts
      .map((p) => {
        if ('text' in p) return p.text
        if ('data' in p) return JSON.stringify(p.data)
        return ''
      })
      .join('\n')
    const fromId = (message.metadata?.['x-aw-from-agent'] as string | undefined) ?? 'system'
    const lines = [`[实时消息 from ${fromId}]: ${text}`]
    if (message.metadata?.['x-aw-require-reply'] === 'true') {
      lines.push(
        `[系统触发器] 本消息要求回复(reply_to=${message.messageId})。`,
        `请处理消息中的需求,随后用 send_message_to_agent 回复发送者 ${fromId}:`,
        `参数 message=执行结果+对方所需内容, in_reply_to=${message.messageId},`,
        `require_reply=仅当你还需要对方进一步响应时才设 true。`,
      )
    }
    let steering: Promise<'steer' | 'deferred'>
    try {
      steering = this.impl.steer(lines.join('\n'))
    }
    catch (err) {
      log.error(`[AgentRuntime:${this.agentId}] steer 失败(释放认领回 pending 待循环处理):`, err)
      this.releaseSteerClaim(message.messageId, claimToken)
      return
    }
    const settling = steering
      .then(async (mode) => {
        if (mode === 'steer' && !turnSignal.aborted && this.getState() !== 'stopped') {
          // 异步 steer 在途期间任务联动可能已进入 legacy recovery hold/FIFO 屏障:
          // 结算前必须按当前认领 token 复检持久行资格。消费被阻塞的行会静默吞掉
          // 恢复屏障应拥有的投递 —— 改为隔离成 dead(保留原始证据、不重放)。
          if (this.deps.mailbox.isClaimBlocked(message.messageId, claimToken)) {
            if (!this.deps.mailbox.deadLetterLegacyRecoveryClaim(message.messageId, claimToken)) {
              this.deps.mailbox.releaseClaim(message.messageId, claimToken)
            }
            return
          }
          // Only acknowledge injection while its original turn is still live.
          this.deps.mailbox.markConsumed(message.messageId, claimToken)
        }
        else if (turnSignal.aborted || this.getState() === 'stopped') {
          // Do not replay until the interrupted turn has actually left its lock.
          await turnLock
          // 被恢复 hold 阻塞的联动消息不得回 pending 等重放(hold 解除后会双投):
          // 同样隔离为恢复证据;未阻塞的行保持原有"不扣次数释放回 pending"语义。
          if (this.deps.mailbox.isClaimBlocked(message.messageId, claimToken)
            && this.deps.mailbox.deadLetterLegacyRecoveryClaim(message.messageId, claimToken)) {
            return
          }
          this.deps.mailbox.releaseClaim(message.messageId, claimToken)
        }
        else {
          // deferred:释放认领回 pending,poll_messages(250ms 兜底重查)或
          // 本回合结束后的消费循环(FIFO)接管,消息必达不丢失
          this.releaseSteerClaim(message.messageId, claimToken)
        }
      })
      .catch(async (err) => {
        log.error(`[AgentRuntime:${this.agentId}] steer 失败(释放认领回 pending 待循环处理):`, err)
        if (turnSignal.aborted || this.getState() === 'stopped') {
          await turnLock
          this.deps.mailbox.releaseClaim(message.messageId, claimToken)
        }
        else this.releaseSteerClaim(message.messageId, claimToken)
      })
    this.steerPromises.add(settling)
    void settling.then(
      () => { this.steerPromises.delete(settling) },
      (err) => {
        this.steerPromises.delete(settling)
        log.error(`[AgentRuntime:${this.agentId}] steer 消息收尾失败:`, err)
      },
    )
  }

  /** 释放 steer 认领:consuming → pending + 唤醒 dequeue 门闩与到信等待方 */
  protected releaseSteerClaim(messageId: string, claimToken: string): void {
    if (this.deps.mailbox.requeue(messageId, claimToken)) {
      this.deps.mailbox.wake()
    }
  }

  /** 收件任务仍受当前根任务和执行租约约束。发送人交付后，负责人仍可审查来信。 */
  protected teamPeerActive(message: A2AMessage): boolean {
    const meta = message.metadata
    const rootId = meta?.['x-aw-team-goal']
    const sessionId = this.deps.trustedSessionId
    if (typeof rootId !== 'string' || !sessionId || sessionId !== meta?.['x-aw-session-id']
      || message.role !== 'ROLE_AGENT' || message.contextId !== this.channelId || !message.taskId
      || meta['x-aw-target-agent'] !== this.agentId || meta['x-aw-team-archived']
      || this.deps.runtimeCanStartDelivery?.() === false) return false
    const root = this.deps.taskEngine.get(rootId)
    const task = rootId === message.taskId ? root : this.deps.taskEngine.get(message.taskId)
    const fence = fenceFromMetadata(meta)
    return !!root && !root.parentId && root.sessionId === sessionId && root.channelId === this.channelId
      && root.assignmentGeneration === meta['x-aw-team-generation'] && !root.pausedAt && !root.executionLeaseRevokedAt
      && (root.state === 'WORKING' || root.state === 'WAITING')
      && !!task && (task.id === rootId || task.parentId === rootId) && task.sessionId === sessionId
      && task.channelId === this.channelId && task.assigneeId === this.agentId && !task.supersededByTaskId
      && !task.pausedAt && !task.executionLeaseRevokedAt && (task.state === 'WORKING' || task.state === 'WAITING')
      && !!fence?.leaseId && task.executionLeaseAgentId === this.agentId
      && task.assignmentGeneration === fence.generation && task.executionLeaseId === fence.leaseId
  }

  /**
   * 长轮询未消费消息(poll_messages host 工具用):
   * 250ms 兜底重查 + Mailbox 到信回调即时唤醒——消息到达后毫秒级返回,
   * peek 只读。跨过最后一个 await 后，由工具同步调用快照的 claimForTurn 确认消费。
   * pollWaiters 计数暴露"轮询等待中"状态:injectSteer 据此把实时消息留在信箱
   * 由本方法取走(不打断会话、与主动轮询兼容)。
   */
  async waitPending(limit: number, waitMs: number, assertMember?: () => void): ReturnType<AgentWorkspace['waitMailbox']> {
    this.pollWaiters += 1
    try {
      const deadline = Date.now() + Math.max(0, waitMs)
      const currentSignal = () => this.abortController?.signal ?? this.superviseController?.signal
      const signal = currentSignal()
      const generation = this.turnGeneration
      // 监督回合可能在两次检查间开始又结束，此时前后都没有活动 signal。
      const supervisionId = this.supervisionAttempt.attemptId
      const activePoll = () => currentSignal() === signal && generation === this.turnGeneration
        && supervisionId === this.supervisionAttempt.attemptId
        && !signal?.aborted && this.getState() !== 'stopped' && !this.deps.runtimeReloadRequested?.()
      const seen = (signal && this.polledByTurn.get(signal)) ?? new Set<string>()
      if (signal) this.polledByTurn.set(signal, seen)
      const accepts = (message: A2AMessage) => {
        if (seen.has(message.messageId) || isHumanReplyRequest(message)) return false
        if (message.metadata?.['x-aw-team-goal']) {
          const active = this.abortController ? this.currentTaskFence : this.supervisionFence
          const taskId = this.abortController ? this.currentTaskId : this.supervisionAttempt.activeRootId
          const fence = fenceFromMetadata(message.metadata)
          return !!signal && message.taskId === taskId && !!fence?.leaseId
            && active?.leaseId === fence.leaseId && active.generation === fence.generation && this.teamPeerActive(message)
        }
        const kind = message.metadata?.['x-aw-task-kind']
        if (!kind) return true
        // 正式调度消息不归 poll 消费。仅本次委派的子任务交付能唤醒等待中的领队一次。
        if (!signal || kind !== 'child-completed' || !message.metadata?.['x-aw-child-task-id']) return false
        const taskId = this.abortController ? this.currentTaskId : this.supervisionAttempt.activeRootId
        const active = this.abortController ? this.currentTaskFence : this.supervisionFence
        const fence = fenceFromMetadata(message.metadata)
        return !!taskId && message.taskId === taskId && !!fence?.leaseId
          && active?.leaseId === fence.leaseId && active.generation === fence.generation
      }
      for (;;) {
        if (!activePoll()) return []
        const msgs = (await this.deps.mailbox.peek(limit, accepts)).filter(accepts)
        if (!activePoll()) return []
        if (msgs.length > 0) {
          // 直到工具收到快照后才同步复验并认领。期间可能取消、换回合或被 steer 抢先认领。
          const claimForTurn = () => {
            if (!activePoll()) return []
            assertMember?.()
            return msgs.filter((message) => {
              if (!accepts(message)) return false
              if (message.metadata?.['x-aw-task-kind'] === 'child-completed') {
                seen.add(message.messageId)
                return true
              }
              const token = this.deps.mailbox.claim(message.messageId)
              return !!token && this.deps.mailbox.markConsumed(message.messageId, token)
            })
          }
          return Object.defineProperty(msgs, 'claimForTurn', { value: claimForTurn })
        }
        if (Date.now() >= deadline) return []
        const { promise, resolve } = Promise.withResolvers<unknown>()
        const off = this.deps.mailbox.onArrival(() => resolve(undefined))
        const timer = setTimeout(() => resolve(undefined), Math.min(250, deadline - Date.now()))
        await promise
        clearTimeout(timer)
        off()
      }
    }
    finally {
      this.pollWaiters -= 1
    }
  }
}
