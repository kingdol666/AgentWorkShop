/**
 * OmpRpcAgentImplToolsSteer —— 工具桥、prompt 组合与 steer()(含其内部分节的 452 行方法体)
 * (拆分层,承 OmpRpcAgentImplLifecycle;方法体与原文件逐行一致)
 */
import { randomUUID } from 'node:crypto'
import { OmpRpcAgentImplLifecycle } from './lifecycle'
import type { AgentEvent, AgentRunContext, AgentRunRequest, SupervisionDecision, SupervisionSnapshot, SupervisionOptions } from '../agent-interface'
import type { HostToolCallRequest, OmpRpcClient } from '../adapters/omp-rpc-client'
import { extractJsonArray, parseSteerBanner, peerPrompt, supervisePrompt, systemManual, workerPrompt } from '../prompt-builder'
import { log } from './helpers'
import { abortToCancelDecision, normalizeSupervisionAbortReason } from './supervision-decision'
import { filterDecisionObjects } from '../supervision-guard'
import { recordSupervisionToolHistory } from './supervision-history'
import { ompAgentTeamAuditFailure, recordOmpAgentTeamToolEvent } from './agentteam-audit'
import { workshopSettings } from '../../settings'
import { TERMINAL_TASK_STATES } from '../../types/task'
import { getToolApprovals } from '../tool-approvals'
import type { ExecutionScope } from '../execution-scope'

export abstract class OmpRpcAgentImplToolsSteer extends OmpRpcAgentImplLifecycle {
  protected activeSupervisionToolLease: {
    client: OmpRpcClient
    rootId: string | null
    rootActive: boolean
    signal?: AbortSignal
    scope?: ExecutionScope
  } | null = null

  /** 当前挂起 supervise 的收口回调；根结束/租约失效时主动 settle，避免等 900s。 */
  private activeSupervisionFinish: (() => void) | null = null

  protected retireSupervisionClient(client: OmpRpcClient): void {
    if (this.client === client) this.client = null
    if (this.hostToolAliases?.client === client) this.hostToolAliases = null
    if (this.activeSupervisionToolLease?.client === client) this.activeSupervisionToolLease = null
    this.hostToolsRegistered = false
    client.kill()
  }

  /**
   * 由“根已结束/租约失效”触发的退役：retire 之后必须把挂起的 supervise promise 收口，
   * 否则只能等子进程 __process_exit__（可能错过，最长拖到 900s hard timeout，表现为
   * lead 长期 busy）。abortTurn 自行 finish，不得走这里以免丢失 cancel 决策。
   */
  private settleRetiredSupervision(client: OmpRpcClient): void {
    this.retireSupervisionClient(client)
    const finish = this.activeSupervisionFinish
    this.activeSupervisionFinish = null
    finish?.()
  }

  protected async retireEndedSupervisionClient(nextRootId?: string | null): Promise<void> {
    const lease = this.activeSupervisionToolLease
    if (!lease?.rootId || lease.client !== this.client) return
    if (lease.signal?.aborted) {
      this.settleRetiredSupervision(lease.client)
      return
    }
    if (nextRootId !== undefined && lease.rootId !== nextRootId) {
      this.settleRetiredSupervision(lease.client)
      return
    }
    const rootTask = await this.workspace?.getTask(lease.rootId).catch(() => null)
    if (!rootTask || TERMINAL_TASK_STATES[rootTask.state]) this.settleRetiredSupervision(lease.client)
  }

  /** 引擎无关工具面:REST/MCP 桥直调与 omp 内部 host_tool_call 共用同一实现 */
  protected async handleHostTool(req: HostToolCallRequest, sourceClient: OmpRpcClient): Promise<{ text: string, isError?: boolean }> {
    const scope = this.currentTurnScope
    if (!scope) return { text: 'Harness 回合已结束，拒绝迟到的工具调用。', isError: true }
    if (sourceClient !== this.client) {
      return { text: '监督回合已取消，拒绝过期 Harness 工具调用。', isError: true }
    }
    if (!this.turnActive) {
      return { text: 'Harness 回合已结束，拒绝迟到的工具调用。', isError: true }
    }
    const aliases = this.hostToolAliases
    const toolName = aliases?.client === sourceClient && aliases.scope === scope ? aliases.byAlias.get(req.toolName) : undefined
    if (!toolName) return { text: '过期或未知的 Harness 工具调用。', isError: true }
    const lease = this.activeSupervisionToolLease
    if (lease?.client === sourceClient && lease.rootId) {
      if ((lease.scope && lease.scope !== scope) || !lease.rootActive || lease.signal?.aborted) {
        this.settleRetiredSupervision(sourceClient)
        return { text: '监督根任务已取消或结束，拒绝后续工具调用。', isError: true }
      }
      const rootTask = await this.workspace?.getTask(lease.rootId).catch(() => null)
      if (!rootTask || TERMINAL_TASK_STATES[rootTask.state]
        || this.activeSupervisionToolLease !== lease
        || lease.signal?.aborted
        || sourceClient !== this.client) {
        if (!rootTask || TERMINAL_TASK_STATES[rootTask.state]) this.settleRetiredSupervision(sourceClient)
        return { text: '监督根任务已取消或结束，拒绝后续工具调用。', isError: true }
      }
    }
    const auditFailure = ompAgentTeamAuditFailure()
    if (auditFailure) {
      return { text: `AgentTeam 工具事件采集失败，已阻止后续工具分发: ${auditFailure}`, isError: true }
    }
    // 会话 Lead 代表（clone）同样可 dispatch：会话内身份优先于频道角色。
    // worker 仍拒绝；lead clone 的派发父任务取当前持有根任务（它没有监督 lease）。
    const leadTurn = this.identityRole() === 'lead'
    if (toolName === 'dispatch_task' && !leadTurn) {
      return { text: '拒绝:dispatch_task 仅对 lead 开放。', isError: true }
    }
    const activeRootTaskId = leadTurn
      ? (lease?.client === sourceClient
        && lease.rootActive
        && !lease.signal?.aborted
          ? lease.rootId ?? undefined
          : this.toolState.currentTaskId ?? undefined)
      : undefined
    if (leadTurn && toolName === 'dispatch_task' && !activeRootTaskId) {
      return { text: '拒绝:dispatch_task 需要已验证的活动根任务；请在监督回合内派发。', isError: true }
    }
    if (scope !== this.currentTurnScope || scope.signal.aborted || this.hostToolAliases !== aliases || aliases?.byAlias.get(req.toolName) !== toolName) {
      return { text: 'Harness 回合已结束，拒绝迟到的工具调用。', isError: true }
    }
    return this.dispatchTurnHostTool(toolName, req.arguments ?? {}, scope, activeRootTaskId)
  }

  protected canonicalToolEvent(event: import('../adapters/omp-rpc-client').AgentSessionEvent): import('../adapters/omp-rpc-client').AgentSessionEvent | null {
    if (!event.toolName) return event
    const canonical = this.hostToolAliases?.byAlias.get(event.toolName)
    if (canonical) return { ...event, toolName: canonical }
    // Stale host frames are rejected and must not enter a new turn's audit.
    // Accept both legacy (32+16 hex) and shortened (8+8 hex) alias shapes.
    if (/^aw_([0-9a-f]{32}_[0-9a-f]{16}|[0-9a-f]{8}_[0-9a-f]{8})_/.test(event.toolName)) return null
    return event
  }

  protected promptWithToolAliases(prompt: string, scope: ExecutionScope): string {
    const aliases = this.hostToolAliases
    if (!aliases || aliases.scope !== scope) throw new Error('OMP turn tool scope unavailable')
    const mapping = [...aliases.byName].map(([canonical, alias]) => `${canonical} -> ${alias}`).join('\n')
    return `${prompt}\n\n[Host tool names for this turn]\nUse the current registered name on the right when calling a tool; names on the left in the instructions are canonical names. Do not reuse tool names from earlier turns. If the tool list changes, use the currently available tool name whose description identifies its canonical name.\n${mapping}\n[/Host tool names]`
  }

  // ===== prompt 组合 =====

  /** 前置上下文(场景 × 身份 × 工业简报 × 名册;共享 prompt-builder) */
  protected systemManual(): string {
    return systemManual()
  }

  /**
   * 实时消息注入(送达模式协议):
   *  - 回合 streaming 中 → 立即 steer,返回 'steer'(同轮可见,唯一可标记消费的路径)
   *  - 回合活跃但尚未 streaming(prompt 排队窗口,上限 20s)→ 等 streaming 开始后 steer
   *  - 回合被 host 工具阻塞(如 poll_messages 等待)/空闲/发送失败 → 返回 'deferred':
   *    消息保持 pending,poll_messages 的 Mailbox 到信回调即时取走(毫秒级),或本回合
   *    结束后由消费循环按 FIFO 起回合处理。
   */
  async steer(text: string): Promise<'steer' | 'deferred'> {
    // 从确定性触发横幅提取回执上下文(AgentRuntime.injectSteer 生成,格式固定):
    // "[实时消息 from <id>]: ..." + "[系统触发器] 本消息要求回复(reply_to=<messageId>)。"
    const banner = parseSteerBanner(text)
    if (banner) {
      this.toolState.replyContext = banner
    }
    const client = this.client
    if (!client) return 'deferred'
    try {
      if (this.streaming) {
        await client.send({ type: 'steer', message: text })
        return 'steer'
      }
      if (this.turnActive) {
        // prompt 排队窗口:等 streaming 开始(上限 20s);工具阻塞的回合等不到 → deferred
        const deadline = Date.now() + 20_000
        while (Date.now() < deadline && this.turnActive && !this.streaming) {
          const { promise, resolve } = Promise.withResolvers()
          setTimeout(resolve, 150)
          await promise
        }
        if (this.streaming && this.turnActive) {
          await client.send({ type: 'steer', message: text })
          return 'steer'
        }
        return 'deferred'
      }
      // 空闲/回合已结束:deferred(消息 pending,消费循环 dequeue 即起回合)
      return 'deferred'
    }
    catch (err) {
      log.error(`[OmpRpcAgent:${this.selfAgentId}] steer 注入失败(消息保持 pending):`, err instanceof Error ? err.message : err)
      return 'deferred'
    }
  }

  // ===== supervise() =====

  /**
   * supervise 单飞守卫:同一 client 不并发 LLM 回合(残留回合与下一 prompt 混流的根因)。
   * 守卫位由 BaseAgentImpl 的 protected supervising 承载 —— 本类原先的私有重复声明与基类构成
   * "两个私有声明"(TS2415),而 JS 只有一个实例字段,故删除后语义与运行时完全一致。
   */

  override async supervise(snapshot: SupervisionSnapshot, ctx: AgentRunContext, opts?: SupervisionOptions): Promise<SupervisionDecision[]> {
    if (this.supervising || ctx.signal.aborted || opts?.signal?.aborted) return []
    this.supervising = true
    let scope: ExecutionScope | undefined
    try {
      scope = this.beginTurnScope(ctx)
      return await this.superviseTurn(snapshot, ctx, scope, opts)
    }
    finally {
      if (scope) {
        this.clearTurnTools(scope)
        this.endTurnScope(scope)
      }
      this.supervising = false
    }
  }

  private async superviseTurn(snapshot: SupervisionSnapshot, ctx: AgentRunContext, scope: ExecutionScope, opts?: SupervisionOptions): Promise<SupervisionDecision[]> {
    this.resetOmpToolEventDedupe()
    const turnSignal = opts?.signal ? AbortSignal.any([scope.signal, opts.signal]) : scope.signal
    if (turnSignal.aborted) return []
    await this.retireEndedSupervisionClient(snapshot.activeRootId ?? null)
    if (turnSignal.aborted) return []
    await this.ensureClient(ctx)
    if (turnSignal.aborted) return []
    if (!this.client) return []
    const client = this.client

    // 上下文门控(≥70% 先压缩再调度;回合间隙发起,失败放行)
    await this.contextGate('supervise')
    if (turnSignal.aborted) return []

    const prompt = supervisePrompt({
      snapshot,
      agentName: this.agentName,
      channelId: this.channelId,
      ctxPrefix: await this.contextPrefix(),
      manual: this.systemManual(),
      memory: ctx.memory,
    })
    if (turnSignal.aborted) return []
    await this.prepareTurnTools(client, scope)
    if (turnSignal.aborted) return []
    // watchdog 只做观察和同 session 提示；hard timeout 仅作为最终回合安全边界。
    const policy = this.getSupervisionPolicy()
    const hardTimeoutMs = policy.hardTimeoutMs

    return new Promise<SupervisionDecision[]>((resolve) => {
      let assistantText = ''
      let resolved = false
      const rootTask = snapshot.tasks.find(task => task.id === snapshot.activeRootId)
      const activeRootTask = snapshot.tasks.find(task =>
        task.id === snapshot.activeRootId
        && task.assigneeId === this.selfAgentId
        && ['SUBMITTED', 'ASSIGNED', 'WORKING', 'WAITING'].includes(task.state),
      )
      const rootId = snapshot.activeRootId ?? null
      this.activeSupervisionToolLease = {
        client,
        rootId,
        rootActive: Boolean(rootTask && !TERMINAL_TASK_STATES[rootTask.state]),
        signal: turnSignal,
        scope,
      }
      let taskHistoryWrites = Promise.resolve()

      const finish = (decisions: SupervisionDecision[]) => {
        if (resolved) return
        resolved = true
        this.turnActive = false
        this.streaming = false
        unsub()
        if (this.activeSupervisionToolLease?.client === client) this.activeSupervisionToolLease = null
        this.activeSupervisionFinish = null
        if (hardTimer) clearTimeout(hardTimer)
        signalUnsub?.()
        // 收口必须等历史写队列落盘，但 DB 忙/自定义 workspace 卡住时不得无限挂起：
        // 最多等 2s，超时后仍然 resolve（历史由队列继续尽力写）。
        const flushDeadline = new Promise<void>((r) => {
          const t = setTimeout(r, 2000)
          t.unref?.()
        })
        void Promise.race([taskHistoryWrites.catch(() => {}), flushDeadline]).then(() => resolve(decisions))
      }
      // 根结束/租约失效等外部退役路径通过该回调主动 settle（abortTurn 自己 finish）。
      this.activeSupervisionFinish = () => finish([])

      const abortTurn = (reason: string): void => {
        // 只有显式取消、Runtime stop 或 hard timeout 才 abort；watchdog 本身不 abort。
        log.warn(`[OmpRpcAgent:${this.selfAgentId}] supervise ${reason} → abort 当前调度回合`)
        void client.send({ type: 'abort' }).catch(() => {})
        // A late frame on an aborted stdio session cannot be attributed to a new turn.
        this.retireSupervisionClient(client)
        // P4(2026-11-03):回合被中止时不得让在办任务滞留 WORKING —— 空决策会让
        // 任务停在"租约已撤但状态未收口"(FL-7 实测:只能人工取消)。映射规则抽到
        // supervision-decision.ts(纯函数,单测覆盖):仅硬中止(external cancel /
        // hard timeout)且存在在办任务时产生 cancel 决策;其他原因仍返回空决策。
        const decision = abortToCancelDecision({ reason, activeTaskId: activeRootTask?.id })
        finish(decision ? [decision] : [])
      }

      const unsub = client.onEvent((rawEvent) => {
        // 回合已收口（正常 agent_end / hard timeout / 外部 abort）后，stdio 侧仍可能
        // 投递排队事件；此时再写任务历史会命中 assertActive → "agent turn is no longer
        // active" 并刷错误日志（2026-12-02 实测：hard timeout 后连续多条）。收口后一律忽略。
        if (resolved) return
        const event = this.canonicalToolEvent(rawEvent)
        if (!event) return
        if (this.isDuplicateOmpToolPhase(event)) return
        if (event.type === 'tool_execution_start' || event.type === 'tool_execution_end') {
          recordOmpAgentTeamToolEvent(event, {
            agentId: this.selfAgentId,
            role: this.identityRole(),
            channelId: this.channelId,
            taskId: rootTask && !TERMINAL_TASK_STATES[rootTask.state] ? rootTask.id : undefined,
          })
        }
        if (activeRootTask && (event.type === 'tool_execution_start' || event.type === 'tool_execution_end')) {
          // Lead supervision is not a workerTurn, so its host-tool events do not
          // pass through promptAndStream's task event mapper. Persist them on the
          // active root while it is open, preserving tool-call/result chronology.
          taskHistoryWrites = taskHistoryWrites.then(async () => {
            await recordSupervisionToolHistory(ctx.workspace, activeRootTask.id, event)
          }).catch((err) => {
            log.error(`[OmpRpcAgent:${this.selfAgentId}] supervise task-history write failed:`, err)
          })
        }
        if (event.type === 'message_update' && event.assistantMessageEvent?.type === 'text_delta') {
          this.streaming = true
          assistantText += event.assistantMessageEvent.delta ?? ''
        }
        if (event.type === 'agent_end' && event.isTerminal !== false) {
          // 尝试从文本解析 JSON 决策(备用:如果 agent 没用 host tools 而是输出 JSON)。
          // 只接受带 kind 的对象；[12,14] 之类的模型噪声不得进入调度器（R21 实测）。
          const parsed = extractJsonArray(assistantText)
          finish(parsed ? filterDecisionObjects<SupervisionDecision>(parsed) : [])
        }
        if (event.type === '__process_exit__' || event.type === '__error__') {
          finish([])
        }
      })

      const hardTimer: ReturnType<typeof setTimeout> | null = setTimeout(() => abortTurn(`hard timeout(${hardTimeoutMs}ms)`), hardTimeoutMs)

      // 外部取消(调度器 cancel 路径)传导:abort 当前 LLM 回合并立即收口
      let signalUnsub: (() => void) | undefined
      {
        if (turnSignal.aborted) {
          finish([])
          return
        }
        const onAbort = (): void => {
          // 区分外部取消与硬超时:supervise.ts 用 controller.abort(reason) 传因。
          // 硬超时不该被当成"外部取消"去合成 cancel 决策 —— 慢回合(大上下文/慢
          // provider)是常态,取消任务属越权收口(2026-11-10 P1)。
          const why = turnSignal.reason
          const reasonText = why instanceof Error ? why.message : String(why ?? '')
          // runtime stop 是生命周期停机,不得归一成 external cancel(否则取消在办任务)。
          abortTurn(normalizeSupervisionAbortReason(reasonText))
        }
        turnSignal.addEventListener('abort', onAbort, { once: true })
        signalUnsub = () => turnSignal.removeEventListener('abort', onAbort)
      }

      this.turnActive = true
      this.streaming = false
      client.send({ type: 'prompt', message: this.promptWithToolAliases(prompt, scope) }).catch(() => finish([]))
    })
  }

  // ===== 内部:worker 执行 =====

  protected async* workerTurn(request: AgentRunRequest, ctx: AgentRunContext): AsyncGenerator<AgentEvent, void, unknown> {
    const taskId = request.taskId
      ?? (request.message.metadata?.['x-aw-task-id'] as string | undefined)
    if (!taskId) return

    try {
      await this.ensureClient(ctx)
    }
    catch (err) {
      yield {
        kind: 'error',
        error: {
          code: 'OMP_SPAWN_FAILED',
          message: `omp 子进程启动失败: ${err instanceof Error ? err.message : String(err)}`,
        },
      }
      return
    }

    if (!this.client) {
      yield { kind: 'error', error: { code: 'OMP_NOT_READY', message: 'omp 客户端未就绪' } }
      return
    }

    // 构建 prompt
    const taskText = request.message.parts.map((p) => {
      if ('text' in p) return p.text
      if ('data' in p) return JSON.stringify(p.data)
      if ('url' in p) return p.url
      if ('raw' in p) return p.raw
      return ''
    }).join('\n')
    const prompt = workerPrompt({
      role: this.identityRole(),
      agentName: this.agentName,
      channelId: this.channelId,
      taskId,
      taskText,
      memory: request.memory,
      ctxPrefix: await this.contextPrefix(),
      manual: this.systemManual(),
    })

    // 只在已就绪的任务回合持有根 ID，防止启动失败或提前中止后把派发范围带入下一封信。
    this.toolState.currentTaskId = taskId
    try {
      yield* this.promptAndStream(prompt, taskId, ctx.signal)
    }
    finally {
      this.toolState.currentTaskId = null
    }
  }

  /**
   * 点对点消息处理(实时通信驱动;lead 与 worker 通用)。
   * 触发器语义:metadata['x-aw-require-reply']='true' → 必须经 send_message_to_agent
   * 回给发送者:执行结果 + 对方所需内容,in_reply_to 关联原消息,并声明是否需再响应。
   */
  protected async* peerTurn(request: AgentRunRequest, ctx: AgentRunContext): AsyncGenerator<AgentEvent, void, unknown> {
    await this.retireEndedSupervisionClient()
    if (!this.supervising) this.activeSupervisionToolLease = null
    try {
      await this.ensureClient(ctx)
    }
    catch (err) {
      // spawn 失败必须显式报错:静默 return 会让 sawRunError=false → 消息被
      // 直接 markConsumed,实时消息一次性丢失且无任何重试;产出 error 事件
      // 走消息 requeue(≤2 次),与 workerRun 同口径
      yield {
        kind: 'error',
        error: {
          code: 'OMP_SPAWN_FAILED',
          message: `omp 子进程启动失败(peer 消息未消费,将重试): ${err instanceof Error ? err.message : String(err)}`,
        },
      }
      return
    }
    if (!this.client) {
      yield { kind: 'error', error: { code: 'OMP_NOT_READY', message: 'omp 客户端未就绪(peer 消息未消费,将重试)' } }
      return
    }

    const msg = request.message
    // 显示名:agent 同事用 id(名册可解析);人类发送者用 fromLabel;兜底 unknown
    const fromId = request.fromAgentId
      ?? (typeof msg.metadata?.['x-aw-from-label'] === 'string' ? msg.metadata['x-aw-from-label'] : undefined)
      ?? 'unknown'
    const msgText = msg.parts.map((p) => {
      if ('text' in p) return p.text
      if ('data' in p) return JSON.stringify(p.data)
      if ('url' in p) return p.url
      if ('raw' in p) return p.raw
      return ''
    }).join('\n')
    const requireReply = msg.metadata?.['x-aw-require-reply'] === 'true'
    const isReply = typeof msg.metadata?.['x-aw-in-reply-to'] === 'string'
    // 跨 Channel 来信:发送方是其他 channel 的 lead,回执必须走 send_cross_channel_message
    const crossChannel = msg.metadata?.['x-aw-cross-channel'] === 'true'
    const fromChannel = typeof msg.metadata?.['x-aw-from-channel'] === 'string'
      ? String(msg.metadata['x-aw-from-channel'])
      : ''
    // 回执自动关联仅对真实 agent 发送者生效(人类无 agentId 可回投;
    // 对人类的回复经事件流/时间线可见)
    this.toolState.replyContext = requireReply && request.fromAgentId && !crossChannel
      ? { fromId: request.fromAgentId, messageId: msg.messageId }
      : null

    const prompt = peerPrompt({
      agentName: this.agentName,
      role: this.identityRole(),
      channelId: this.channelId,
      ctxPrefix: await this.contextPrefix(),
      manual: this.systemManual(),
      memory: request.memory,
      fromId,
      messageId: msg.messageId,
      requireReply,
      isReply,
      crossChannel,
      fromChannel,
      msgText,
    })

    yield* this.promptAndStream(prompt, undefined, ctx.signal)
  }

  // ===== 内部:prompt 发送 + 事件流桥接 =====

  protected async* promptAndStream(
    prompt: string,
    taskId: string | undefined,
    signal: AbortSignal,
  ): AsyncGenerator<AgentEvent, void, unknown> {
    const client = this.client
    if (!client) {
      throw new Error('omp 客户端未就绪')
    }
    this.resetOmpToolEventDedupe()
    // 上下文门控(≥70% 时在回合间隙先压缩再发 prompt;等待有界,失败放行)
    await this.contextGate('pre-prompt')
    const scope = this.currentTurnScope
    if (!scope) throw new Error('OMP turn scope unavailable')
    if (signal.aborted) return
    await this.prepareTurnTools(client, scope)
    if (signal.aborted || scope.signal.aborted) {
      this.clearTurnTools(scope)
      return
    }
    const runId = randomUUID()
    let messageId: string | undefined
    let nextChunkIndex = 0
    const resetMessage = (): void => {
      messageId = undefined
      nextChunkIndex = 0
    }
    const queue: AgentEvent[] = []
    let resolveWait: (() => void) | null = null
    let isDone = false
    // 回合生命周期:prompt 已发出 → turnActive;首条 message_update → streaming;message_end/turn_end → 结束
    this.turnActive = true
    this.streaming = false
    this.turnText = ''
    // 正文流式差额账本:contentIndex → 已流出长度。部分 provider(reasoning 模型/
    // openai-completions)的 text 块不走 text_delta(只有换行),全文在 text_end.content
    // 落定 —— 差额兜底把未流出部分补发为 delta,保证前端流式不缺正文。
    const textSent = new Map<number, number>()
    const unsubState = client.onEvent((event) => {
      if (event.type === 'message_start' && event.message?.role === 'assistant') {
        flushDelta()
        resetMessage()
        textSent.clear()
      }
      if (event.type === 'message_update' && (!event.message || event.message.role === 'assistant')) {
        const ev = event.assistantMessageEvent as
          | { type?: string, delta?: string, content?: string, contentIndex?: number }
          | undefined
        if (ev?.type === 'text_delta') {
          this.streaming = true
          const text = ev.delta ?? ''
          const ci = typeof ev.contentIndex === 'number' ? ev.contentIndex : 0
          textSent.set(ci, (textSent.get(ci) ?? 0) + text.length)
          this.turnText += text
          // LLM 流式增量透出(AEP agent.delta 事件源):仅 worker/peer 转本走生成器
          if (text) enqueueDelta(text)
        }
        else if (ev?.type === 'text_end' && typeof ev.content === 'string') {
          const ci = typeof ev.contentIndex === 'number' ? ev.contentIndex : 0
          const sent = textSent.get(ci) ?? 0
          if (ev.content.length > sent) {
            const chunk = ev.content.slice(sent)
            textSent.set(ci, ev.content.length)
            this.streaming = true
            this.turnText += chunk
            enqueueDelta(chunk)
          }
        }
      }
      if (event.type === 'message_end' || event.type === 'turn_end') {
        this.streaming = false
        flushDelta()
        if (event.type === 'message_end' && event.message?.role === 'assistant') textSent.clear()
      }
      if (event.type === 'agent_end' && event.isTerminal !== false) {
        this.turnActive = false
        this.streaming = false
        flushDelta()
      }
      if (event.type === '__process_exit__' || event.type === '__error__') {
        this.turnActive = false
        this.streaming = false
      }
    })

    const enqueue = (event: AgentEvent): void => {
      queue.push(event)
      if (event.kind === 'done' || event.kind === 'error') isDone = true
      lastActivity = Date.now()
      resolveWait?.()
      resolveWait = null
    }

    // 停滞看门狗:整轮无任何 omp 事件(挂死的 LLM 调用/子进程僵死)时中止回合,
    // 否则消息永久卡 consuming、队友消息无限堆积。host 工具内阻塞
    // (poll_messages 最长 180s)与慢 provider(实测单步可 >5min)都有
    // tool/状态事件刷新计时;默认 600s 覆盖慢回合,只拦真僵死。
    // WP8：停滞看门狗阈值入运行语义设置（缺省 600s；per-agent promptTimeoutMs 仍可覆盖）
    const idleTimeoutMs = this.config.promptTimeoutMs ?? (Number(workshopSettings().harness_stall_timeout_ms) || 600_000)
    let lastActivity = Date.now()
    const approvals = getToolApprovals()
    const approvalPending = (): boolean => approvals.listPending(this.selfAgentId).length > 0
    let stallTimer: ReturnType<typeof setTimeout> | null = null
    const unsubApprovals = approvals.subscribeApprovalChanges(this.selfAgentId, () => {
      lastActivity = Date.now()
      resolveWait?.()
      resolveWait = null
    })

    // LLM 流式增量缓冲:50ms 批量合并为一帧 delta(防高频 text_delta 洪泛 WS)
    let deltaBatch: { text: string, messageId: string } | null = null
    let deltaTimer: ReturnType<typeof setTimeout> | null = null
    const flushDelta = (): void => {
      if (deltaTimer) {
        clearTimeout(deltaTimer)
        deltaTimer = null
      }
      if (!deltaBatch) return
      enqueue({ kind: 'delta', delta: { runId, ...deltaBatch, chunkIndex: nextChunkIndex++ } })
      deltaBatch = null
    }
    const enqueueDelta = (text: string): void => {
      const id = messageId ??= randomUUID()
      if (deltaBatch && deltaBatch.messageId !== id) flushDelta()
      if (deltaBatch) deltaBatch.text += text
      else deltaBatch = { text, messageId: id }
      deltaTimer ??= setTimeout(() => {
        deltaTimer = null
        flushDelta()
      }, 50)
    }

    // 订阅 omp 事件流
    const unsub = client.onEvent((event) => {
      if (event.type === 'message_end' && event.message?.role === 'user'
        && JSON.stringify(event.message.content).includes('[Host tool names for this turn]')) return
      const canonical = this.canonicalToolEvent(event)
      if (!canonical) return
      if (this.isDuplicateOmpToolPhase(canonical)) return
      for (const mapped of this.mapOmpEvent(canonical, taskId, { runId, messageId })) {
        flushDelta()
        enqueue(mapped)
      }
      if (event.type === 'message_end' && event.message?.role === 'assistant') resetMessage()
    })

    // abort 传导
    const onAbort = (): void => {
      log.warn(`[OmpRpcAgent:${this.selfAgentId}] run 被 abort(signal)→ 中止 omp 回合,taskId=${taskId ?? '-'}`)
      client.send({ type: 'abort' }).catch(() => {})
      this.retireSupervisionClient(client)
      if (!isDone) {
        enqueue({ kind: 'done', final: taskId ? { taskId } : undefined })
      }
    }
    if (signal.aborted) {
      onAbort()
    }
    else {
      signal.addEventListener('abort', onAbort, { once: true })
    }

    // 发送 prompt
    try {
      if (!signal.aborted) await client.send({ type: 'prompt', message: this.promptWithToolAliases(prompt, scope) })
    }
    catch (err) {
      this.clearTurnTools(scope)
      unsubState()
      unsub()
      unsubApprovals()
      if (deltaTimer) clearTimeout(deltaTimer)
      signal.removeEventListener('abort', onAbort)
      this.turnActive = false
      this.streaming = false
      this.toolState.currentTaskId = null
      // 僵死进程回收:prompt send 失败 = stdio 断裂或 60s 命令确认超时 —— 进程
      // "活着但不干活"(alive-but-wedged)。若仅报错不清理,消息重试(≤2 次)会
      // 复用同一僵死 stdio 每次空转 60s;必须杀掉并置空,下回合 ensureClient
      // 全新重生(host tools/模型/终端 tap 随重建)。
      log.warn(`[OmpRpcAgent:${this.selfAgentId}] prompt 失败 → 回收可疑僵死进程 pid=${client.pid}`)
      this.harnessRestartReason = 'PROMPT_FAIL'
      this.retireSupervisionClient(client)
      this.hostToolsRegistered = false
      yield {
        kind: 'error',
        error: {
          code: 'PROMPT_FAILED',
          message: `omp prompt 失败: ${err instanceof Error ? err.message : String(err)}`,
        },
      }
      return
    }

    // 产出事件直到 done/error
    try {
      while (!isDone || queue.length > 0) {
        if (queue.length === 0 && !isDone) {
          const pendingApproval = approvalPending()
          const remaining = idleTimeoutMs - (Date.now() - lastActivity)
          if (remaining <= 0 && !pendingApproval) {
            client.send({ type: 'abort' }).catch(() => {})
            // 子进程大概率已僵死:击杀并清引用,下回合 ensureClient 全新重生
            this.harnessRestartReason = 'TURN_STALLED'
            this.killProcess()
            this.client = null
            this.hostToolsRegistered = false
            enqueue({
              kind: 'error',
              error: {
                code: 'TURN_STALLED',
                message: `回合停滞 ${Math.round(idleTimeoutMs / 1000)}s 无 omp 事件,已中止重置(消息按已处理落账,后续消息继续)`,
              },
            })
            continue
          }
          await new Promise<void>((r) => {
            resolveWait = r
            if (!pendingApproval) {
              stallTimer = setTimeout(() => {
                resolveWait = null
                r()
              }, remaining + 100)
            }
          })
          if (stallTimer) {
            clearTimeout(stallTimer)
            stallTimer = null
          }
        }
        while (queue.length > 0) {
          yield queue.shift()!
        }
      }
    }
    finally {
      if (stallTimer) clearTimeout(stallTimer)
      if (deltaTimer) clearTimeout(deltaTimer)
      unsubApprovals()
      this.clearTurnTools(scope)
      // 事件监听必须全部解除:本 client 跨回合长期复用,残留的 mapOmpEvent
      // 闭包会在后续每一帧继续执行并把事件 push 进孤儿队列(内存/CPU 随
      // 回合数线性劣化,直接违背进程常驻的稳定性目标)
      unsubState()
      unsub()
      signal.removeEventListener('abort', onAbort)
      this.turnActive = false
      this.streaming = false
      this.toolState.currentTaskId = null
    }
  }

  // ===== 内部:omp 事件 → AgentEvent 映射 =====
}
