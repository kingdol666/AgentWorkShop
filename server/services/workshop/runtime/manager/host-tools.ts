/**
 * ManagerHostTools —— 宿主工具调用入口与信箱面
 * (拆分层,承 ManagerA2A)
 */
import { ManagerA2A } from './a2a'
import type { A2AMessage, ChannelMail } from '../../types/a2a'
import type { AgentInfo } from '../../agents/agent-interface'
import { AppError } from '../../../../utils/errors'
import { checkToolAgainstScope } from '../permission-scope'
import { getChannelPluginsRepo } from '../../db/channel-plugins.repo'
import { HOST_TOOLS, createSessionState, dispatchHostTool, hostToolsForAgent } from '../../agents/host-tool-bridge'
import { instanceToAgentInfo, rowToChannelMail } from './helpers'
import { listPluginTools, pluginOfTool } from '../../agents/plugin-tools'
import { channelModeForAgent } from '../../channel-mode'
import { isProductionTool } from '../../agents/host-tool-bridge/catalog'
import { channelToolGate } from '../../tools/policy'
import { recordOps } from '../../ops/ops'
import { rowToMessage } from '../mailbox'
import { isRecoveryBlockedMessage } from '../../db/message.repo'
import { createChannelSessionRepo } from '../../db/channel-session.repo'
import { allowedWithoutTurnProvenance } from '../../agents/tool-classes'
import { resolveMcpDispatch } from '../../agents/mcp-dispatch-turn'
import type { DeviceAccessScope } from '../../../../mcp/ingress-auth'

/** WP4:token 路径需要留痕的协作面工具(可作数据二次外传的通道) */
const COLLAB_AUDIT_TOOLS = new Set([
  'dispatch_task',
  'send_cross_channel_message',
  'send_message_to_agent',
  'broadcast_message',
  'save_memory',
  'search_memory',
  'poll_messages',
  'read_channel_mail',
  'list_other_teams',
  'search_other_teams_memory',
])

export abstract class ManagerHostTools extends ManagerA2A {
  /**
   * 工具桥(协作工具族):按 agentId 定位 channel 并调用其 workspace 方法。
   * 与工业工具桥同一服务层,供 REST 直调(测试/运维/控制台)。
   */
  async invokeAgentWorkspaceTool(agentId: string, tool: string, args: Record<string, unknown> = {}): Promise<{ text: string, isError?: boolean }> {
    const row = this.deps.repos.channelAgents.findById(agentId)
    if (!row || row.enabled !== 1) throw new AppError(404, 'NOT_FOUND', `agent 不存在或已停用: ${agentId}`)
    const ws = this.ensureAgentRuntime(row.channelId, agentId)?.workspace
    if (!ws) throw new AppError(400, 'AGENT_NOT_READY', `agent 运行时未装配: ${agentId}`)
    switch (tool) {
      case 'list_other_teams': {
        const teams = ws.listOtherTeams()
        if (teams.length === 0) return { text: '当前没有其他团队(或均未启用)。' }
        const text = teams.map((t) => {
          const active = t.activeTasks.length > 0
            ? t.activeTasks.map(x => `「${x.title}」(${x.state})`).join('、')
            : '无进行中任务'
          const done = t.recentCompleted.length > 0
            ? t.recentCompleted.map(x => `「${x.title}」`).join('、')
            : '无'
          const mem = t.sharedMemories > 0 ? `共享记忆 ${t.sharedMemories} 条(可检索)` : '暂无共享记忆'
          return `- ${t.name}${t.description ? `(${t.description})` : ''} · lead=${t.leadName ?? '?'} · ${mem}\n  进行中: ${active}\n  近期完成: ${done}\n  channel_id: ${t.channelId}`
        }).join('\n')
        return { text: `其他团队概览:\n${text}\n(需要协作时用 send_cross_channel_message 向对应团队 Leader 发信;查具体知识用 search_other_teams_memory)` }
      }
      case 'search_other_teams_memory': {
        const query = String(args.query ?? '')
        if (!query) return { text: '缺少 query', isError: true }
        const rows = ws.searchOtherTeamsMemory({ query, limit: Number(args.limit ?? 5) })
        if (rows.length === 0) return { text: `其他团队的共享记忆中没有命中「${query}」的内容。` }
        const text = rows.map((r) => {
          const provenance = [
            `[${r.channelName}]`,
            r.createdAt.slice(0, 10),
            r.visibility ?? 'cross-channel',
            r.taskId ? `task=${r.taskId.slice(0, 8)}` : '',
            r.rootId ? `root=${r.rootId.slice(0, 8)}` : '',
          ].filter(Boolean).join(' · ')
          return `- ${provenance} 「${r.title}」: ${r.content}`
        }).join('\n')
        return { text: `其他团队共享记忆命中 ${rows.length} 条:\n${text}` }
      }
      case 'send_cross_channel_message': {
        if (!args.to_channel_id || !args.message) return { text: '缺少 to_channel_id 或 message', isError: true }
        const r = await ws.sendCrossChannelMessage({
          toChannelId: String(args.to_channel_id),
          parts: [{ text: String(args.message) }],
          requireReply: args.require_reply === true,
          inReplyTo: typeof args.in_reply_to === 'string' ? args.in_reply_to : undefined,
        })
        return { text: `跨 Channel 消息已送达「${r.toChannelName}」的 Leader(channel=${r.toChannelId}, lead=${r.toLeadAgentId.slice(0, 8)}),消息 id=${r.messageId.slice(0, 8)}。` }
      }
      default:
        throw new AppError(400, 'BAD_REQUEST', `工具桥不支持该协作工具: ${tool}`)
    }
  }

  /**
   * harness 无关全量工具直调(agent token 鉴权;stdio MCP 桥回程的唯一入口)。
   * 插件工具最先(与 host-tool-bridge 同源过滤,不依赖引擎运行时 —— mock 等无引擎
   * 工具面的成员经 REST invoke 同样可用);其余 impl.dispatchHostTool 优先,未实现
   * 回退协作工具族。
   */
  async invokeHostTool(input: { agentId: string, token?: string, tool: string, args?: Record<string, unknown>, dispatchTurn?: string }): Promise<{ text: string, isError?: boolean }> {
    const row = this.deps.repos.channelAgents.findById(input.agentId)
    if (!row || row.enabled !== 1) throw new AppError(404, 'NOT_FOUND', `agent 不存在或已停用: ${input.agentId}`)
    // token 鉴权(MCP 桥路径必带;缺省视为服务端内部调用,走 REST 已有用户鉴权)
    // WP3:走 repo 单点校验(常量时间 + 轮换宽限窗),四路调用点同源
    if (input.token !== undefined && !this.deps.repos.channelAgents.isTokenValid(row, input.token)) {
      throw new AppError(401, 'UNAUTHORIZED', 'agent token 校验失败')
    }
    // An agent token identifies an agent, not the turn that authorized a call.
    const turn = input.token !== undefined && input.dispatchTurn !== undefined
      ? resolveMcpDispatch(input.dispatchTurn, row)
      : undefined
    if (input.dispatchTurn !== undefined && !turn) {
      return { text: 'MCP 执行回合已结束或身份不匹配 (turn provenance)。', isError: true }
    }
    if (turn && input.tool === 'submit_task') {
      return { text: '当前已有正式任务。分工请用 dispatch_task，交付请用 complete_task。', isError: true }
    }
    if (input.token !== undefined && !turn?.allows(input.tool)) {
      const isBuiltin = HOST_TOOLS.some(t => t.name === input.tool)
      if (!allowedWithoutTurnProvenance(input.tool, isBuiltin, isBuiltin ? undefined : listPluginTools().get(input.tool))) {
        return { text: `工具「${input.tool}」拒绝执行: agent token 缺少可信回合来源 (turn provenance),无法授权此操作。`, isError: true }
      }
    }
    // ── 人类权限作用域判定(§13.3)────────────────────────────────────────────
    // 该 Agent 若正在服务一次**群成员**发起的人类调用,则管理面/高危工具一律拒绝:
    // @Agent 不等于把 owner 权限委托给成员,发起者权限不得因 Agent 身份更高而放大。
    // 无作用域(系统/agent 自发调用)→ 放行,沿用既有授权(MCP token / REST 用户鉴权)。
    {
      const scope = this.activeScopeOf(input.agentId)
      const verdict = checkToolAgainstScope(scope, input.tool)
      if (!verdict.allowed) throw new AppError(403, verdict.reason, verdict.message)
    }
    // 工具执行错误(业务约束/目标不存在等)一律降级为 isError 文本——
    // 绝不让 AppError 以 unhandledRejection 逃逸拖垮 worker(stability-guard 会因此退出整进程)
    // WP4:所有返回路径统一过协作审计(插件/原生/dispatch/兜底)
    const finish = <T extends { text: string, isError?: boolean }>(inp: typeof input, r: T): T => {
      this.auditCollabInvocation(inp, r)
      return r
    }
    try {
      // 活性登记:调度器停滞看门狗以「最近工具调用」为健康信号(见 SchedulerLoopOptions.toolActivityOf)
      this.lastToolInvokeAt.set(input.agentId, Date.now())
      // Channel 逐工具选择:插件分支会提前 return,必须在此先复核(不能只靠 dispatch)。
      {
        const gate = channelToolGate(row.channelId, input.tool)
        if (gate.blocked) return finish(input, { text: gate.message ?? `工具 ${input.tool} 不可用`, isError: true })
      }
      // Plugin shortcuts still have visibility/role checks above, but execution
      // goes through the same dispatch gates as native harness calls.
      if (turn?.allows(input.tool)) return finish(input, await turn.invoke(input.tool, input.args ?? {}))
      const pluginTool = HOST_TOOLS.some(t => t.name === input.tool) ? undefined : listPluginTools().get(input.tool)
      if (pluginTool) {
        const channelOff = getChannelPluginsRepo().explicitFor(row.channelId)
        const owner = pluginOfTool(input.tool)
        if (channelOff && owner && channelOff.get(owner) === false) {
          return finish(input, { text: `该团队未启用插件「${owner}」,${input.tool} 不可用。`, isError: true })
        }
        const identity = {
          agentId: row.id,
          channelId: row.channelId,
          role: (row.role === 'lead' ? 'lead' : 'worker') as 'lead' | 'worker',
          name: row.name,
        }
        if (pluginTool.roles && !pluginTool.roles.includes(identity.role)) {
          return finish(input, { text: `工具 ${input.tool} 仅对 ${pluginTool.roles.join('/')} 角色开放(当前 ${identity.role})。`, isError: true })
        }
        const mode = channelModeForAgent(row.id)
        if (mode !== 'production_line_integrated' && isProductionTool(input.tool, owner)) {
          return finish(input, { text: '通用频道不开放产线工业工具。', isError: true })
        }
        const runtime = this.ensureAgentRuntime(row.channelId, row.id)
        if (!runtime?.workspace) return finish(input, { text: 'workspace 未就绪,插件工具拒绝执行。', isError: true })
        const channelSessionScope = this.channelSessionScopeOfAgent(row.channelId, row.id)
        const state = createSessionState()
        // generic 会话无工业快照 → scope 为 null,但记忆归属仍需可信 sessionId(见 sessionIdOfAgent)
        state.sessionId = channelSessionScope?.sessionId ?? this.sessionIdOfAgent(row.channelId, row.id)
        return finish(input, await dispatchHostTool({
          identity,
          state,
          channelSessionScope,
          trustedSessionId: state.sessionId,
          workspaceRoot: runtime.workspaceRoot,
          getWorkspace: () => runtime.workspace,
        }, { toolName: input.tool, arguments: input.args ?? {} }))
      }
      const runtime = this.ensureAgentRuntime(row.channelId, input.agentId)
      // Owner HTTP memory calls are not harness turns. Do not dispatch through
      // the impl's mutable turn state or infer session authority from a clone.
      const ownerMemoryCall = input.token === undefined && (input.tool === 'save_memory' || input.tool === 'search_memory')
      if (runtime && !ownerMemoryCall) {
        const viaImpl = await runtime.dispatchHostTool(input.tool, input.args ?? {})
        if (viaImpl) return finish(input, viaImpl)
      }
      // 回退:impl 未实现 dispatchHostTool(如 mock)→ 仍走**同一份** host-tool-bridge
      // 分发,而不是只支持 3 个协作工具的旧开关。否则同一工具在 omp 上可用、在
      // mock/无工具面引擎经 MCP 桥调用却报“不支持该协作工具”(2026-10-20 实测)。
      const workspace = runtime?.workspace
      if (workspace) {
        const channelSessionScope = ownerMemoryCall ? null : this.channelSessionScopeOfAgent(row.channelId, row.id)
        const state = createSessionState()
        if (!ownerMemoryCall) {
          state.sessionId = channelSessionScope?.sessionId ?? this.sessionIdOfAgent(row.channelId, row.id)
        }
        return finish(input, await dispatchHostTool({
          identity: {
            agentId: row.id,
            channelId: row.channelId,
            role: row.role === 'lead' ? 'lead' : 'worker',
            name: row.name,
          },
          state,
          channelSessionScope,
          trustedSessionId: state.sessionId,
          workspaceRoot: runtime?.workspaceRoot ?? null,
          getWorkspace: () => workspace,
        }, { toolName: input.tool, arguments: input.args ?? {} }))
      }
      // 最后兜底:仅剩不依赖 Agent 运行时的跨 Channel/团队只读面
      return finish(input, await this.invokeAgentWorkspaceTool(input.agentId, input.tool, input.args ?? {}))
    }
    catch (err) {
      const reason = err instanceof Error ? err.message : String(err)
      return finish(input, { text: `工具「${input.tool}」调用失败: ${reason}`, isError: true })
    }
  }

  /**
   * WP4:token 来源的协作面调用留痕(不改变可达性 —— 桥主循环依赖 poll_messages)。
   * 目的:token 泄露时可经跨频道消息/记忆二次外传,审计面必须能回溯「谁在何时调了什么」。
   */
  private auditCollabInvocation(input: { agentId: string, token?: string, tool: string }, result: { text?: string, isError?: boolean }): void {
    if (input.token === undefined) return
    if (process.env.AW_COLLAB_AUDIT === '0') return
    if (!COLLAB_AUDIT_TOOLS.has(input.tool)) return
    try {
      recordOps({
        actor: input.agentId,
        actorName: input.agentId,
        actorKind: 'agent',
        action: 'tool.call.collaboration',
        kind: 'system',
        level: result.isError ? 'warn' : 'info',
        targetKind: 'tool',
        targetId: input.tool,
        summary: `Agent token 路径调用协作面工具:${input.tool}(${result.isError ? '失败' : '成功'})`,
        detail: { tool: input.tool, isError: Boolean(result.isError), text: String(result.text ?? '').slice(0, 300) },
      })
    }
    catch { /* 审计失败不阻断工具结果 */ }
  }

  /** 按 token 解析 agent(桥侧只需 token 的自证路径;未命中返回 null) */
  resolveAgentByToken(token: string): { agentId: string, channelId: string } | null {
    if (!token) return null
    const row = this.deps.repos.channelAgents.findByToken(token)
    if (!row || row.enabled !== 1) return null
    return { agentId: row.id, channelId: row.channelId }
  }

  /**
   * MCP HTTP ingress 的严格主体解析：成员与 Channel 都必须 enabled。
   * 与 resolveAgentByToken 的区别：返回完整 AgentInfo，供 route 绑定/复核会话主体；
   * 停用成员或停用 Channel 后，旧 token 立即失效。
   */
  findActiveAgentByToken(token: string): AgentInfo | undefined {
    if (!token) return undefined
    const row = this.deps.repos.channelAgents.findByToken(token)
    if (!row || row.enabled !== 1) return undefined
    const channel = this.deps.repos.channels.findById(row.channelId)
    if (!channel || channel.enabled === 0) return undefined
    return instanceToAgentInfo(row)
  }

  /**
   * 数字孪生设备可见范围：全局设备（workspaceId=''）+ 挂载本成员 Channel 的工作区
   * + boundAgentId=本成员的设备。工作区从 Channel.ownerUserId 的 workspace 挂载解析；
   * 无归属/仓储异常时只保留全局与直接绑定，不扩大范围。
   */
  deviceAccessScopeOf(agentId: string): DeviceAccessScope | null {
    const row = this.deps.repos.channelAgents.findById(agentId)
    if (!row) return null
    const workspaceIds: string[] = []
    const channel = this.deps.repos.channels.findById(row.channelId)
    if (channel?.ownerUserId) {
      try {
        for (const ws of this.deps.repos.users.listWorkspaces(channel.ownerUserId)) {
          const mounted = this.deps.repos.users.listMountedChannels(ws.id)
          if (mounted.includes(row.channelId)) workspaceIds.push(ws.id)
        }
      }
      catch { /* 工作区仓储不可用：按空工作区范围降级，不阻断工具 */ }
    }
    return { agentId, channelId: row.channelId, workspaceIds }
  }

  /** 工具面 schema(MCP 桥 tools/list):按 agent 角色装配,与 omp 注入面同源 */
  hostToolDefsFor(agentId: string): Array<{ name: string, label?: string, description: string, parameters: Record<string, unknown> }> {
    const row = this.deps.repos.channelAgents.findById(agentId)
    if (!row) throw new AppError(404, 'NOT_FOUND', `agent 不存在: ${agentId}`)
    // 会话内身份优先：lead clone 在会话内需要 lead 工具面（dispatch/reassign）。
    const role = (row.sessionRole ?? row.role) === 'lead' ? 'lead' : 'worker'
    return hostToolsForAgent(agentId, role, row.channelId)
  }

  /**
   * HITL 应答传导(codex/opencode/dsh 审批;omp-dialog 走 terminal 通道不经此)。
   * 找不到运行时或 impl 未实现 → 409(条目不可应答)。
   *
   * ⚠️ **internal-only**:本方法**不做**审批策略校验,也**不做**原子抢占 ——
   * 它只是"把已裁决的 outcome 传导给适配器"。所有对外入口(hitl/respond、
   * agent-tools/approvals/decide)必须经 `hitl-decision.decideHitlRequest()`,
   * 由它完成 requireCanApprove + claimPending(并发只有一个成功、其余 409)后再调本方法。
   * 内部/脚本直呼会绕过抢占闸门,仅限测试脚手架使用。
   */
  async respondHarnessHitl(agentId: string, kind: string, id: string, outcome: {
    confirmed?: boolean
    cancelled?: boolean
    value?: string
    response?: string
    comment?: string
  }): Promise<void> {
    const row = this.deps.repos.channelAgents.findById(agentId)
    if (!row) throw new AppError(404, 'NOT_FOUND', `agent 不存在: ${agentId}`)
    const runtime = this.ensureAgentRuntime(row.channelId, agentId)
    if (!runtime) throw new AppError(409, 'NOT_RESPONDABLE', 'agent 运行时未装配,无法应答')
    const ok = await runtime.respondHitl(kind, id, outcome)
    if (!ok) throw new AppError(409, 'NOT_RESPONDABLE', '该 harness 不支持程序化应答')
  }

  /** 阻塞长轮询(poll_messages):到信即时唤醒,250ms 兜底重查 */
  async waitMailbox(channelId: string, callerAgentId: string, limit: number, waitMs: number): Promise<A2AMessage[]> {
    this.requireMember(channelId, callerAgentId)
    const runtime = this.ensureAgentRuntime(channelId, callerAgentId)
    // 停机/重载期间没有可复验的回合，保留所有来信给后续调度。
    if (!runtime) return []
    return runtime.waitPending(limit, waitMs, () => this.requireMember(channelId, callerAgentId))
  }

  async pollMailbox(channelId: string, callerAgentId: string, limit = 100): Promise<A2AMessage[]> {
    this.requireMember(channelId, callerAgentId)
    const isBlocked = (row: import('../../db/database').MessageRow) =>
      isRecoveryBlockedMessage(row, id => this.getTaskEngine().isLegacyRecoveryBlocked(id))
    return this.deps.repos.messages
      .listPendingByChannelAgent(channelId, callerAgentId, limit, isBlocked)
      .map(rowToMessage)
  }

  /** 确认消费自己 mailbox 的协作消息(读即取;id 须属于 caller 的 pending 集) */
  ackMailbox(channelId: string, callerAgentId: string, messageIds: string[]): void {
    this.requireMember(channelId, callerAgentId)
    const isBlocked = (row: import('../../db/database').MessageRow) =>
      isRecoveryBlockedMessage(row, id => this.getTaskEngine().isLegacyRecoveryBlocked(id))
    const pending = new Set(
      this.deps.repos.messages
        .listPendingByChannelAgent(channelId, callerAgentId, undefined, isBlocked)
        .map(r => r.id),
    )
    for (const id of messageIds) {
      // claim 守卫:与 steer 注入原子竞争(peek 与 ack 之间消息可能被认领),
      // 认领成功才标记消费——失败说明 steer 已注入运行中会话,不再重复投递
      if (pending.has(id)) {
        const token = this.deps.repos.messages.claim(id, isBlocked)
        if (token) this.deps.repos.messages.markConsumed(id, token)
      }
    }
  }

  /**
   * (仅 lead)Channel 邮件全览:全部 agent 间消息(含已消费/任务投递),按时间倒序。
   * lead 调度观察面——worker 间的点对点通信(含结果回执)对 lead 可见,
   * 供派发前判断"该结果是否已由某 worker 经 mail 产出",避免重复派发浪费资源。
   * 可选 agentId 过滤参与方(from 或 to)。
   */
  async listChannelMail(
    channelId: string,
    callerAgentId: string,
    opts: { limit?: number, agentId?: string } = {},
  ): Promise<ChannelMail[]> {
    const caller = this.requireMember(channelId, callerAgentId)
    if (caller.role !== 'lead') {
      throw new AppError(403, 'SCOPE_VIOLATION', '仅 lead 可查看 Channel 全部邮件')
    }
    const limit = Math.max(1, Math.min(500, opts.limit ?? 200))
    let rows
    if (caller.sessionId) {
      // 会话 lead clone 只能看本会话消息；基础频道 lead 仍可查看全频道协作面。
      const session = createChannelSessionRepo(this.deps.db).findById(caller.sessionId)
      if (!session || session.channelId !== channelId) {
        throw new AppError(403, 'SCOPE_VIOLATION', '会话作用域无效或不属于本频道')
      }
      let cloneIds: string[]
      try {
        const map = JSON.parse(session.memberMapJson || '{}') as Record<string, string>
        cloneIds = Object.values(map).filter(id => typeof id === 'string' && id.length > 0)
      }
      catch { cloneIds = [] }
      rows = this.deps.repos.messages.listBySession(channelId, caller.sessionId, cloneIds, limit)
    }
    else {
      rows = this.deps.repos.messages.listRecentByChannel(channelId, limit)
    }
    const mails = rows.map(rowToChannelMail)
    if (opts.agentId) {
      return mails.filter(m => m.fromAgentId === opts.agentId || m.toAgentId === opts.agentId)
    }
    return mails
  }

  async subscribe(channelId: string, callerAgentId: string, input: { agentIds?: string[] }): Promise<void> {
    this.requireMember(channelId, callerAgentId)
    for (const targetId of input.agentIds ?? []) {
      const target = this.deps.repos.channelAgents.findByChannelAgent(channelId, targetId)
      if (!target) {
        throw new AppError(403, 'SCOPE_VIOLATION', `目标 Agent ${targetId} 不在本 channel`)
      }
      this.deps.repos.subscriptions.add(channelId, callerAgentId, targetId)
    }
  }

  /** 实例级 token → 实例视图(AgentInfo) */
  findByToken(token: string): AgentInfo | undefined {
    const m = this.deps.repos.channelAgents.findByToken(token)
    return m && (!m.sessionId || m.enabled === 1) ? instanceToAgentInfo(m) : undefined
  }
}
