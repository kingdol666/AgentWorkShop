/**
 * BaseAgentImpl —— 全部 harness impl 的通用基类(可复用共性能力 + 接口设计)。
 *
 * 沉淀与具体引擎协议无关的平台语义,子类只实现「一次回合怎么跑」:
 *  - 身份与桥接上下文(selfAgentId/agentName/agentRole/channelId + toolState/bridgeCtx/roster)
 *  - 消息分流(run():assign → workerTurn / 人类·同事消息 → peerTurn;metadata['x-aw-task-kind'])
 *  - lead 调度回合(supervise():supervisePrompt 组装 → collectTurnEvents 收齐 → extractJsonArray)
 *  - host tools 直调面(dispatchHostTool → 共享 host-tool-bridge)
 *  - 上下文前缀(contextPrefix:场景 × 身份 × 工业简报 × 名册)
 *
 * 子类契约:
 *  - `harnessId`:日志/进程登记用的引擎标识
 *  - `configRecord()`:子类强类型配置的 Record 视图(基类只读公共键)
 *  - `workerTurn` / `peerTurn`:一次回合的事件流
 *  - `collectTurnEvents`:supervise 用的整回合收集(默认实现可选覆盖)
 *
 * 可选覆盖:dispose/steer/getContextStats/getProcessInfo/killProcess/reconcileProcess/
 * respondHitl/onTurnSettled —— 能力面如实声明(registry capabilities)。
 */
import { randomUUID } from 'node:crypto'
import type {
  AgentEvent,
  AgentInterface,
  AgentInfo,
  AgentRunContext,
  AgentRunRequest,
  SupervisionDecision,
  SupervisionOptions,
  SupervisionSnapshot,
} from './agent-interface'
import { createSessionState, dispatchHostTool, type HostToolBridgeContext, type HostToolSessionState } from './host-tool-bridge'
import { ExecutionTurnSettled, runWithExecutionScope, type ExecutionScope } from './execution-scope'
import { openMcpDispatchTurn } from './mcp-dispatch-turn'
import { channelOverlayText } from '../experience/overlay'
import { workshopSettings } from '../settings'
import {
  contextPrefix as buildContextPrefix,
  createRosterCache,
  extractJsonArray,
  supervisePrompt,
  systemManual,
} from './prompt-builder'

export interface BaseAgentIdentity {
  agentId?: string
  name?: string
  role?: 'lead' | 'worker'
  channelId?: string
  /** 会话内身份（session clone）：覆盖角色门/tool identity，不改频道运行时角色。 */
  sessionRole?: 'lead' | 'worker' | null
}

/**
 * configRecord() 的视图类型:基类真正读取的公共配置键。
 * 各 harness 的强类型配置(XxxAgentConfig)均以可选键声明这三项 → 子类直接 `return this.config` 即满足。
 * 刻意不用 Record<string, unknown> 当返回类型:那会逼迫子类配置类型打开 index signature,
 * 让子类内部配置键的拼写错误静默退化为 unknown(类型洞),而基类实际只用这三个键。
 */
export interface BaseAgentConfigView {
  superviseTimeoutMs?: number
  superviseWatchdogMs?: number
  superviseHardTimeoutMs?: number
  systemPromptPrefix?: string
  scenarioPrompt?: string
  /** AgentPrefab 低信任提示层（由 wireMember 解析注入；不覆盖系统/工业/Project 约束） */
  prefabPrompt?: string
  prefabBindingHash?: string
  /** 会话级 runtime 低信任附加段（owner/admin 可为单个 session runtime 自定义） */
  runtimePrompt?: string
  /** 工作区 / Agent 自定义指令（低信任附加段；由 wireMember 解析注入，不覆盖系统规则与授权边界） */
  workspaceInstructions?: string
  agentInstructions?: string
  /** 运行时可信会话工作目录（wireMember 注入；仅用于工作目录导出落点） */
  cwd?: string
}

export abstract class BaseAgentImpl implements AgentInterface {
  protected workspace: AgentRunContext['workspace'] | null = null
  protected readonly toolState: HostToolSessionState = createSessionState()
  protected readonly bridgeCtx: HostToolBridgeContext
  private turnScope: { scope: ExecutionScope, controller: AbortController } | undefined
  /** REST/MCP 直调时刷新会话范围(读取最新 session_binding_overrides),避免沿用装配期冻结快照。 */
  private channelSessionScopeResolver: (() => HostToolBridgeContext['channelSessionScope']) | undefined
  /** 名册缓存:仅由 refreshIdentity() 装配(构造函数必经路径),故用明确赋值断言 */
  protected roster!: ReturnType<typeof createRosterCache>

  protected selfAgentId = ''
  protected agentName = 'agent'
  protected agentRole: 'lead' | 'worker' = 'worker'
  /** 会话内身份（clone）：仅用于角色门/tool identity/prompt，不改 runtime.role。 */
  protected sessionRole: 'lead' | 'worker' | null = null
  protected channelId = ''

  protected constructor(identity: BaseAgentIdentity) {
    this.selfAgentId = identity.agentId ?? ''
    this.agentName = identity.name ?? 'agent'
    this.agentRole = identity.role ?? 'worker'
    this.sessionRole = identity.sessionRole ?? null
    this.channelId = identity.channelId ?? ''
    this.bridgeCtx = {
      identity: { agentId: this.selfAgentId, channelId: this.channelId, role: this.identityRole(), name: this.agentName },
      state: this.toolState,
      getWorkspace: () => this.workspace,
      channelSessionScope: null,
      trustedSessionId: null,
    }
    this.refreshIdentity()
  }

  /** 角色门/tool identity 使用的有效角色：会话内身份优先于频道角色。 */
  protected identityRole(): 'lead' | 'worker' {
    return this.sessionRole ?? this.agentRole
  }

  /** 引擎标识(日志/登记;如 'dsh'/'pi') */
  protected abstract get harnessId(): string

  /** 运行时可信会话工作目录(来自 wireMember 注入的 config.cwd;绝不取自模型/工具参数)。 */
  protected workspaceRootPath(): string | null {
    try {
      const cwd = (this.configRecord() as { cwd?: unknown }).cwd
      return typeof cwd === 'string' && cwd.trim() ? cwd.trim() : null
    }
    catch {
      return null
    }
  }

  /** 子类强类型配置的公共键视图(基类只读;子类 `return this.config` 即可) */
  protected abstract configRecord(): BaseAgentConfigView

  protected makeRoster(): ReturnType<typeof createRosterCache> {
    return createRosterCache({
      selfAgentId: this.selfAgentId,
      listAgents: async () => this.workspace?.listAgents() ?? [],
    })
  }

  protected refreshIdentity(): void {
    // harnessId 是**子类 getter**:基类构造期调用本方法时,子类字段(spec/config 等)尚未赋值
    // (JS 类语义:派生类字段初始化必须等 super() 返回)。直接读会 TypeError
    // —— 2026-11-08 生产审计 P0-1:one-shot 家族 6 引擎(gemini/copilot/cursor/crush/goose/pi)
    // 构造即崩,2026-10-31 回归引入。此处 fail-safe 读:构造期取不到就留空,
    // 子类在自身构造末尾(spec 就绪后)再调一次 refreshIdentity() 补齐。
    let harness: string
    try {
      harness = this.harnessId
    }
    catch {
      harness = ''
    }
    this.bridgeCtx.identity = { agentId: this.selfAgentId, channelId: this.channelId, role: this.identityRole(), name: this.agentName, harness }
    this.roster = this.makeRoster()
  }

  async init(input: { agent: AgentInfo, channelId: string }): Promise<void> {
    this.workspace = null
    this.channelId = input.channelId
    this.agentName = input.agent.name
    this.agentRole = input.agent.role
    this.sessionRole = input.agent.sessionRole ?? null
    this.selfAgentId = input.agent.id
    this.refreshIdentity()
  }

  dispatchHostTool(toolName: string, args: Record<string, unknown>, activeRootTaskId?: string): Promise<{ text: string, isError?: boolean }> {
    // REST / MCP / one-shot 直调不在回合 bridgeCtx 内;每次按最新会话覆盖刷新范围,
    // 使同回合 recipe_update 持久化后的覆盖版本能被后续 recipe_apply/recipe_trial 看到。
    let channelScope = this.bridgeCtx.channelSessionScope
    if (this.channelSessionScopeResolver) {
      try {
        channelScope = this.channelSessionScopeResolver()
      }
      catch {
        channelScope = null
      }
    }
    const state = createSessionState()
    // 会话身份优先取工业快照;通用频道(无快照)回落 wireMember 注入的可信会话 id。
    // 两者都缺 → null(记忆按频道级落库,不虚构会话归属)。
    state.sessionId = channelScope?.sessionId ?? this.bridgeCtx.trustedSessionId ?? null
    const bridge: HostToolBridgeContext = {
      identity: { ...this.bridgeCtx.identity },
      state,
      channelSessionScope: channelScope ? { ...channelScope, recipes: channelScope.recipes.map(recipe => ({ ...recipe })) } : null,
      trustedSessionId: this.bridgeCtx.trustedSessionId,
      workspaceRoot: this.workspaceRootPath(),
      getWorkspace: this.bridgeCtx.getWorkspace,
    }
    return runWithExecutionScope(undefined, () =>
      dispatchHostTool(bridge, { toolName, arguments: args }, activeRootTaskId))
  }

  /**
   * wireMember 注入通用会话的可信会话 id(工业快照缺失时的记忆归属锚点)。
   * 仅影响记忆戳/会话检索;工业授权仍完全由 channelSessionScope 的快照哈希决定。
   */
  setTrustedSessionId(id: string | null): void {
    this.bridgeCtx.trustedSessionId = id
  }

  protected get currentTurnScope(): ExecutionScope | undefined {
    return this.turnScope?.scope
  }

  protected beginTurnScope(ctx: AgentRunContext, sourceMessageId?: string): ExecutionScope {
    if (this.turnScope) throw new Error('agent turn already active')
    const trusted = ctx.executionScope
    if (trusted && (trusted.agentId !== ctx.agentId || trusted.channelId !== ctx.channelId || trusted.signal !== ctx.signal)) {
      throw new Error('invalid execution scope identity or signal')
    }
    const taskId = trusted?.taskId
    const generation = trusted?.assignmentGeneration
    const leaseId = trusted?.executionLeaseId
    const hasLease = taskId !== undefined || generation !== undefined || leaseId !== undefined
    if (hasLease && (!taskId || !Number.isSafeInteger(generation) || generation! < 0 || !leaseId)) {
      throw new Error('incomplete task execution lease')
    }
    const validate = trusted?.assertActive
    const controller = new AbortController()
    const signal = AbortSignal.any([ctx.signal, controller.signal])
    const scope: ExecutionScope = Object.freeze({
      agentId: ctx.agentId,
      channelId: ctx.channelId,
      sessionId: this.bridgeCtx.channelSessionScope?.sessionId,
      sourceMessageId,
      ...(hasLease ? { taskId, assignmentGeneration: generation, executionLeaseId: leaseId } : {}),
      signal,
      runtimeSignal: ctx.signal,
      assertActive: (opts?: { allowBudgetExhausted?: boolean }) => {
        if (signal.aborted || this.turnScope?.scope !== scope) throw new Error('agent turn is no longer active')
        validate?.(opts)
      },
    })
    this.turnScope = { scope, controller }
    return scope
  }

  protected markTurnFailed(error: unknown): void {
    this.turnScope?.controller.abort(error instanceof Error ? error : new Error(String(error)))
  }

  protected endTurnScope(scope: ExecutionScope): void {
    if (this.turnScope?.scope !== scope) return
    const { controller } = this.turnScope
    this.turnScope = undefined
    // 自动回执票据只属于本回合，不能把下个任务发给同一人的新消息挂到旧线程。
    this.toolState.replyContext = null
    controller.abort(new ExecutionTurnSettled('agent turn ended'))
  }

  protected dispatchTurnHostTool(toolName: string, args: Record<string, unknown>, scope: ExecutionScope, activeRootTaskId?: string): Promise<{ text: string, isError?: boolean }> {
    try {
      scope.assertActive({ allowBudgetExhausted: toolName === 'complete_task' })
      if (this.currentTurnScope !== scope) throw new Error('stale agent turn')
    }
    catch (error) {
      return Promise.resolve({ text: error instanceof Error ? error.message : String(error), isError: true })
    }
    return runWithExecutionScope(scope, () => {
      this.bridgeCtx.workspaceRoot = this.workspaceRootPath()
      return dispatchHostTool(this.bridgeCtx, { toolName, arguments: args }, activeRootTaskId)
    })
  }

  setChannelSessionScope(scope: HostToolBridgeContext['channelSessionScope']): void {
    this.bridgeCtx.channelSessionScope = scope ?? null
  }

  setChannelSessionScopeResolver(resolver: (() => HostToolBridgeContext['channelSessionScope']) | null): void {
    this.channelSessionScopeResolver = resolver ?? undefined
  }

  /** HITL:默认无程序化审批面(有审批能力的引擎覆盖;能力面如实声明) */
  async respondHitl(kind: string, _id: string, _outcome: {
    confirmed?: boolean
    cancelled?: boolean
    value?: string
    response?: string
    comment?: string
  }): Promise<void> {
    throw new Error(`${this.harnessId} 无 HITL 应答面(${kind})`)
  }

  // ===== run:消息分流(平台语义,全引擎一致) =====

  /**
   * 装配期注入工作区(AgentRuntime 构造时调用):使 host 工具在首个 run() 之前
   * 即可直调 —— 否则 REST agent-tools/invoke 在实例未处理过任何消息时会得到
   * 「workspace 未就绪」(实测生产闭环 Stage D 的 kb_store 偶发因此失败)。
   */
  attachWorkspace(ws: AgentRunContext['workspace']): void {
    if (ws && !this.workspace) this.workspace = ws
  }

  async* run(request: AgentRunRequest, ctx: AgentRunContext): AsyncIterable<AgentEvent> {
    if (!this.workspace) this.workspace = ctx.workspace
    const kind = request.message.metadata?.['x-aw-task-kind']
    const taskId = request.taskId ?? request.message.metadata?.['x-aw-task-id']
    const execute = kind === 'assign' || (kind === 'child-completed' && !!ctx.session && !!ctx.executionScope)
    const teamPeer = !kind && !!request.message.metadata?.['x-aw-team-goal']
    if ((teamPeer || (execute && ctx.role === 'worker'))
      && (!ctx.executionScope || !taskId || ctx.executionScope.taskId !== taskId)) {
      throw new Error('assigned task requires a matching execution lease')
    }
    const scope = this.beginTurnScope(ctx, request.message.messageId)
    this.currentSessionBlock = request.session?.block ?? null
    const sourceChatMessageId = typeof request.message.metadata?.['x-aw-source-chat-message-id'] === 'string'
      ? String(request.message.metadata['x-aw-source-chat-message-id'])
      : null
    const sourceChatDeliveryId = typeof request.message.metadata?.['x-aw-delivery-id'] === 'string'
      ? String(request.message.metadata['x-aw-delivery-id'])
      : null
    this.toolState.sourceChatMessageId = sourceChatMessageId
    this.toolState.sourceChatDeliveryId = sourceChatDeliveryId
    // session 作用域贯通:memory 工具(save/search)在回合内使用当前 session id
    this.toolState.sessionId = request.session?.id ?? null
    const externalAssignment = (execute || teamPeer) && ctx.role === 'worker' && this.harnessId !== 'aw-pi' && this.harnessId !== 'omp'
    const retire = externalAssignment && ['claude', 'opencode', 'codex', 'dsh', 'hermes', 'qwen'].includes(this.harnessId)
      ? (this as AgentInterface).dispose?.bind(this)
      : undefined
    try {
      scope.assertActive()
      if (externalAssignment) {
        // A task-bound review gets its own MCP grant, never a previous turn's authority.
        await retire?.()
        openMcpDispatchTurn(scope, ctx.session?.id ?? null, this.identityRole(), (tool, args) =>
          this.dispatchTurnHostTool(tool, args, scope, scope.taskId))
      }
      if (execute && ctx.role === 'worker') {
        yield* this.scopedTurn(this.workerTurn(request, ctx), scope)
        return
      }
      if (!kind && (request.fromAgentId || request.message.metadata?.['x-aw-from-label'])) {
        if (teamPeer) this.toolState.currentTaskId = scope.taskId!
        yield* this.scopedTurn(this.peerTurn(request, ctx), scope)
        return
      }
    }
    finally {
      if (teamPeer) this.toolState.currentTaskId = null
      this.toolState.sourceChatMessageId = null
      this.toolState.sourceChatDeliveryId = null
      this.toolState.sessionId = null
      this.endTurnScope(scope)
      this.currentSessionBlock = null
      await retire?.()
    }
  }

  private async* scopedTurn(turn: AsyncGenerator<AgentEvent, void, unknown>, scope: ExecutionScope): AsyncGenerator<AgentEvent, void, unknown> {
    try {
      for (;;) {
        const next = await runWithExecutionScope(scope, () => turn.next())
        if (next.done) break
        yield next.value
      }
    }
    finally {
      await runWithExecutionScope(scope, () => turn.return())
    }
  }

  /** 任务指派回合(assign) */
  protected abstract workerTurn(request: AgentRunRequest, ctx: AgentRunContext): AsyncGenerator<AgentEvent, void, unknown>

  /** 同事/人类消息回合(peer;含 x-aw-require-reply 回执上下文) */
  protected abstract peerTurn(request: AgentRunRequest, ctx: AgentRunContext): AsyncGenerator<AgentEvent, void, unknown>

  // ===== lead 调度回合(模板方法) =====

  /** supervise 互斥位(子类 supervise 实现与本字段共享同一实例字段,故为 protected;纯可见性修饰,无运行时差异) */
  protected supervising = false
  /** Session Context：当前回合的会话上下文块（contextPrefix 统一注入；回合结束清空） */
  protected currentSessionBlock: string | null = null

  async supervise(snapshot: SupervisionSnapshot, ctx: AgentRunContext, opts?: SupervisionOptions): Promise<SupervisionDecision[]> {
    if (this.supervising) return []
    const scope = this.beginTurnScope(ctx)
    try {
      return await runWithExecutionScope(scope, () => this.superviseInScope(snapshot, ctx, opts))
    }
    finally {
      this.endTurnScope(scope)
    }
  }

  private async superviseInScope(snapshot: SupervisionSnapshot, ctx: AgentRunContext, opts?: SupervisionOptions): Promise<SupervisionDecision[]> {
    if (!this.workspace) this.workspace = ctx.workspace
    // 懒加载型 harness(如 codex)必须先确保会话进程存在:worker/peer 回合各自 ensure,
    // supervise 是唯一不经 run() 的回合入口 —— 缺这一步,全新 lead 的每轮监督都会在
    // streamTurn 处以"会话未就绪"瞬间失败,而异常被下方 catch 吞掉 → 根任务永远
    // SUBMITTED 直到超时(实测 codex lead 复现)。能力探测:无 ensureClient 的实现跳过。
    // P1(2026-11-10):ensureClient 的 await 此前**不在任何超时保护内**——引擎侧
    // 挂死(spawn 卡住/握手无响应)会让监督回合永久持有 execLock,饿死整个
    // 消费循环(实测:空闲 lead 群聊消息 consuming 永滞)。加 120s 上限,失败按
    // 决策失败走既有 catch(可见、本轮空决策,锁正常释放)。
    {
      const ensure = (this as { ensureClient?: (c: AgentRunContext) => Promise<void> }).ensureClient?.(ctx)
      if (ensure) {
        await Promise.race([
          ensure,
          new Promise<never>((_, reject) => {
            const t = setTimeout(() => reject(new Error('ensureClient 超时(120s):harness 会话建立挂死')), 120_000)
            t.unref?.()
          }),
        ])
      }
    }
    this.currentSessionBlock = ctx.session?.block ?? null
    this.toolState.sessionId = ctx.session?.id ?? null
    const prompt = supervisePrompt({
      snapshot,
      agentName: this.agentName,
      channelId: this.channelId,
      ctxPrefix: await this.contextPrefix(),
      manual: systemManual(),
      memory: ctx.memory,
    })
    this.supervising = true
    try {
      const events = await this.collectTurnEvents(prompt, this.getSupervisionPolicy().hardTimeoutMs, opts?.signal)
      let text = ''
      for (const e of events) {
        if (e.kind === 'artifact') {
          text += e.artifact.parts.map(p => 'text' in p ? p.text : '').join('')
        }
      }
      const parsed = extractJsonArray(text)
      return parsed && parsed.length > 0 ? parsed as SupervisionDecision[] : []
    }
    catch (err) {
      // 决策失败必须可见(此前静默返回 [],lead 永久失声而无任何痕迹);空决策语义不变
      this.markTurnFailed(err)
      console.error(`[${this.agentName}/supervise] 决策回合失败(本轮按空决策处理):`, err instanceof Error ? err.message : err)
      return []
    }
    finally {
      this.supervising = false
      this.currentSessionBlock = null
      this.toolState.sessionId = null
    }
  }

  /**
   * 监督回合的看门狗/硬超时策略。
   *
   * 优先级:实例 config(per-agent 覆盖) > 运行期设置(supervise_watchdog_ms /
   * supervise_hard_timeout_ms,默认 90s/900s) > 兜底。
   *
   * 旧实现第三级是 `Math.max(300_000, watchdogMs*4)` —— 硬编码 360s,把配置项
   * `workshop.supervise_hard_timeout_ms`(默认 900s)整个架空。真实 supervise 超过
   * 6 分钟(大上下文/慢 provider 很常见)必被硬中止,omp 再把原因记成
   * "external cancel" → 合成 cancel 决策 → 项目 root 被拦截 → 每 6 分钟循环一次、
   * 40 分钟不推进(2026-11-10 现场:P1)。
   */
  getSupervisionPolicy(): { watchdogMs: number, hardTimeoutMs: number } {
    const configured = Number(this.configRecord().superviseTimeoutMs)
    const watchdog = Number(this.configRecord().superviseWatchdogMs)
    const settings = workshopSettings()
    const watchdogMs = Number.isFinite(watchdog) && watchdog > 0
      ? watchdog
      : (Number.isFinite(configured) && configured > 0 ? configured : settings.supervise_watchdog_ms)
    const hard = Number(this.configRecord().superviseHardTimeoutMs)
    const hardTimeoutMs = Number.isFinite(hard) && hard > 0
      ? hard
      : Math.max(settings.supervise_hard_timeout_ms, watchdogMs + 1_000)
    return { watchdogMs, hardTimeoutMs }
  }

  protected superviseTimeoutMs(): number {
    const v = Number(this.configRecord().superviseTimeoutMs)
    return Number.isFinite(v) && v > 0 ? v : 150_000
  }

  /** supervise 用:收齐整个回合的事件(回合实现方提供) */
  protected abstract collectTurnEvents(prompt: string, timeoutMs: number, signal?: AbortSignal): Promise<AgentEvent[]>

  // ===== prompt 组装(共享) =====

  protected async contextPrefix(): Promise<string> {
    const cfg = this.configRecord()
    const base = buildContextPrefix({
      scenarioPrompt: typeof cfg.scenarioPrompt === 'string' ? cfg.scenarioPrompt : undefined,
      systemPromptPrefix: typeof cfg.systemPromptPrefix === 'string' ? cfg.systemPromptPrefix : undefined,
      agentId: this.selfAgentId,
      roster: await this.roster.roster(),
    })
    return [
      // 会话 Lead 代表：clone 的频道角色统一 worker，但会话内必须按 lead 编排。
      // 不注入这条时 clone 会以 worker 自居并等待"外部 lead 授权"（R21 实测空转）。
      this.sessionRole === 'lead'
        ? '你是本会话的 Lead 代表（sessionRole=lead）：根任务由你持有；可直接 dispatch_task 给本会话的 worker clone、reassign/cancel，并对根任务收口。不要等待频道基础 Lead 的授权。'
        : '',
      base,
      typeof cfg.prefabPrompt === 'string' ? cfg.prefabPrompt : '',
      typeof cfg.runtimePrompt === 'string' ? cfg.runtimePrompt : '',
      // 个性化层（工作区 / Agent 自定义指令）：低信任用户偏好，不覆盖系统规则与授权边界。
      typeof cfg.workspaceInstructions === 'string' ? cfg.workspaceInstructions : '',
      typeof cfg.agentInstructions === 'string' ? cfg.agentInstructions : '',
      this.currentSessionBlock,
      // WP-B1:频道 Harness overlay（仅 active profile；无 profile → ''，prompt 与现状逐字节一致）
      channelOverlayText(this.channelId, this.selfAgentId),
    ].filter(part => !!part).join('\n\n')
  }

  /** 消息/任务 parts 拼文本(worker/peer 共用) */
  protected partsText(message: AgentRunRequest['message']): string {
    return message.parts.map((p) => {
      if ('text' in p) return p.text
      if ('data' in p) return JSON.stringify(p.data)
      if ('url' in p) return p.url
      if ('raw' in p) return p.raw
      return ''
    }).join('\n')
  }

  /** 状态事件快捷构造(🔧 行等) */
  protected statusEvent(text: string): AgentEvent {
    return {
      kind: 'status',
      status: {
        state: 'WORKING',
        message: { messageId: randomUUID(), contextId: this.channelId, role: 'ROLE_AGENT', parts: [{ text }] },
        timestamp: new Date().toISOString(),
      },
    }
  }
}
