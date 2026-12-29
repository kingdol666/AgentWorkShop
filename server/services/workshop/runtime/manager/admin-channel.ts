/**
 * ManagerAdminChannel —— Channel / Agent 模板管理面
 * (拆分层,承 ManagerNotifications)
 */
import { ManagerNotifications } from './notifications'
import type { ActingUser, AgentTemplateDetail } from './types'
import type { AgentInfo } from '../../agents/agent-interface'
import { resolveTrustedSessionBinding } from '../../agents/session-snapshot'
import type { AgentRow, ChannelRow, WorkspaceRow } from '../../db/database'
import type { ChannelAgentCreationSource, ChannelMode } from '../../db/database/rows'
import { AppError, ErrorCodes } from '../../../../utils/errors'
import { log } from './helpers'
import { getDcwLineRepo } from '../../dcw/dcw-line.repo'
import { getDcwRecipeRepo } from '../../dcw/dcw-recipe.repo'
import { getChannelPluginsRepo } from '../../db/channel-plugins.repo'
import { getToolRegistryRepo } from '../../db/tool-registry.repo'
import { assertHarnessUsable } from '../../agents/harness-availability'
import { applyProfileToConfig, profileSelectionChanged } from '../../agent-prefabs/profile'
import { assertChannelWorkspaceAllowed, assertSpawnConfigAllowed, type SpawnActor } from '../../agents/harness-spawn-policy'
import { mkdirSync } from 'node:fs'
import { parseJson } from '../../db/database'
import { resolve } from 'node:path'
import { activeSessionOfMember, SESSION_MARKER } from '../../agents/session-clone'
import { createChannelSessionRepo } from '../../db/channel-session.repo'
import { DEFAULT_WORKSPACE_NAME, chooseWorkspaceForNewChannel } from './workspace-defaults'

export abstract class ManagerAdminChannel extends ManagerNotifications {
  listWorkspaces(userId: string): Array<WorkspaceRow & { channelIds: string[] }> {
    // 纯读:挂载引用的失效清理已下沉到 removeChannel 的级联
    // (unmountChannelEverywhere)。早先这里在 .filter() 回调里 DELETE 挂载行,
    // 使 GET /api/workshop/workspaces 与 GET /users/me 成为**有副作用的读** ——
    // 读路径必须可重放、可缓存、可并发,不写库。
    return this.deps.repos.users.listWorkspaces(userId).map(ws => ({
      ...ws,
      channelIds: this.deps.repos.users.listMountedChannels(ws.id),
    }))
  }

  createWorkspace(userId: string, name: string): WorkspaceRow & { channelIds: string[] } {
    const trimmed = name.trim()
    if (!trimmed) throw new AppError(400, 'BAD_REQUEST', 'Workspace 名称不能为空')
    const ws = this.deps.repos.users.createWorkspace(userId, trimmed)
    return { ...ws, channelIds: [] }
  }

  deleteWorkspace(userId: string, workspaceId: string): void {
    const ws = this.deps.repos.users.getWorkspace(workspaceId)
    if (!ws) throw new AppError(404, 'NOT_FOUND', `workspace 不存在: ${workspaceId}`)
    this.requireOwned(ws.ownerUserId, userId, 'workspace')
    this.deps.repos.users.deleteWorkspace(workspaceId)
  }

  /** 挂载 channel(须为本人的 channel;遗留公共不可挂载) */
  mountChannelToWorkspace(userId: string, workspaceId: string, channelId: string): void {
    const ws = this.deps.repos.users.getWorkspace(workspaceId)
    if (!ws) throw new AppError(404, 'NOT_FOUND', `workspace 不存在: ${workspaceId}`)
    this.requireOwned(ws.ownerUserId, userId, 'workspace')
    const channel = this.requireChannelRow(channelId)
    // 共享频道：active 成员可把频道挂到自己的 workspace（owner 仍天然允许）
    const isOwner = channel.ownerUserId === userId
    if (!isOwner && !this.channelMemberRepo.isActiveMember(channelId, userId)) {
      throw new AppError(403, 'SCOPE_VIOLATION', 'channel 不属于当前用户且不是其 active 成员')
    }
    this.deps.repos.users.mountChannel(workspaceId, channelId)
  }

  unmountChannelFromWorkspace(userId: string, workspaceId: string, channelId: string): void {
    const ws = this.deps.repos.users.getWorkspace(workspaceId)
    if (!ws) throw new AppError(404, ErrorCodes.NOT_FOUND, `workspace 不存在: ${workspaceId}`)
    this.requireOwned(ws.ownerUserId, userId, 'workspace')
    this.deps.repos.users.unmountChannel(workspaceId, channelId)
  }

  /**
   * 保证新建频道在 console 可见:console 页按 workspace 作用域读取频道
   * (`/workshop/w/:wsId`),因此 REST/脚本创建的频道必须挂到某个 workspace。
   *
   * 规则(幂等,mount 为 INSERT OR IGNORE):
   *  - 显式 workspaceId:校验归属后挂载;
   *  - 否则优先复用 owner 名为「默认工作区」的 workspace;
   *  - 没有再复用 owner 最早创建的 workspace(避免重复建默认区);
   *  - 都没有则创建默认 workspace 后挂载。
   * 项目/模板等内部路径由各自调用方显式挂载,不受本方法影响。
   */
  ensureChannelWorkspaceMount(userId: string, channelId: string, workspaceId?: string): WorkspaceRow {
    const channel = this.requireChannelRow(channelId)
    const isOwner = channel.ownerUserId === userId
    if (!isOwner && !this.channelMemberRepo.isActiveMember(channelId, userId)) {
      throw new AppError(403, 'SCOPE_VIOLATION', 'channel 不属于当前用户且不是其 active 成员')
    }
    let workspace: WorkspaceRow
    if (workspaceId) {
      const requested = this.deps.repos.users.getWorkspace(workspaceId)
      if (!requested) throw new AppError(404, ErrorCodes.NOT_FOUND, `workspace 不存在: ${workspaceId}`)
      this.requireOwned(requested.ownerUserId, userId, 'workspace')
      workspace = requested
    }
    else {
      workspace = chooseWorkspaceForNewChannel(this.deps.repos.users.listWorkspaces(userId))
        ?? this.deps.repos.users.createWorkspace(userId, DEFAULT_WORKSPACE_NAME)
    }
    this.deps.repos.users.mountChannel(workspace.id, channelId)
    return workspace
  }

  // ===== Channel 管理面 =====

  channelModeOf(channelId: string): ChannelMode {
    return this.deps.repos.channels.findById(channelId)?.channelMode === 'production_line_integrated' ? 'production_line_integrated' : 'generic'
  }

  async createChannel(input: {
    name: string
    channelMode?: ChannelMode
    description?: string
    scenarioPrompt?: string
    workspace?: string
    leadAgent?: Partial<ChannelAgentCreationSource> & { name: string, harness: string, config?: Record<string, unknown>, agentKind?: 'channel_agent' | 'project_leader', prefabBindingJson?: string }
    ownerUserId?: string | null
    /** 操作者（用于 spawn/workspace 授权；缺省按普通用户处理） */
    actor?: SpawnActor
    /**
     * REST/脚本入口:创建后把频道挂到 owner 的默认 workspace,让 console
     * (`/workshop/w/:wsId`) 能直接发现它。项目/模板路径不传,由各自显式挂载。
     */
    mountToDefaultWorkspace?: boolean
    /** 显式挂载目标(workspace 实体 id);仅与 mountToDefaultWorkspace 配合 */
    workspaceId?: string
  }): Promise<{ channelId: string, leadAgentId?: string, workspace: string, workspaceId?: string, workspaceName?: string }> {
    const actor = input.actor ?? { role: 'user' }
    if (input.workspace) assertChannelWorkspaceAllowed(input.workspace, actor)
    if (input.leadAgent) assertSpawnConfigAllowed(input.leadAgent.harness, input.leadAgent.config, actor)
    // 显式 workspace 在创建频道前校验,避免"频道已建但挂载失败"留下不可见孤儿。
    if (input.mountToDefaultWorkspace && input.workspaceId && input.ownerUserId) {
      const requested = this.deps.repos.users.getWorkspace(input.workspaceId)
      if (!requested) throw new AppError(404, ErrorCodes.NOT_FOUND, `workspace 不存在: ${input.workspaceId}`)
      this.requireOwned(requested.ownerUserId, input.ownerUserId, 'workspace')
    }
    const channel = this.deps.repos.channels.create({ name: input.name, description: input.description, scenarioPrompt: input.scenarioPrompt, channelMode: input.channelMode, ownerUserId: input.ownerUserId ?? null })
    // v17:owner 成员记录必须与 Channel 同时落库(不变量:有且只有一条 active owner)。
    // 迁移回填只覆盖**已存在**的 Channel;新建路径若不写,owner 会长期缺席名册 ——
    // 成员列表漏掉 owner、群成员数偏小,只能靠 requireChannelMember 的自愈副作用补,
    // 属于"读路径写库"的反模式(且未读群聊前一直不正确)。这里在创建点一次性收敛。
    if (channel.ownerUserId) {
      this.channelMemberRepo.ensureOwner(channel.id, channel.ownerUserId)
    }
    const workspace = input.workspace && input.workspace.length > 0
      ? input.workspace
      : resolve(process.cwd(), 'data', 'workspaces', channel.id)
    this.deps.repos.channels.update(channel.id, { workspace })
    this.ensureWorkspaceDir(workspace)

    let leadAgentId: string | undefined
    if (input.leadAgent) {
      // lead 内联模板归属 channel 属主(private;避免落成无主内置模板)
      const tpl = this.deps.repos.agents.create({
        name: input.leadAgent.name,
        harness: input.leadAgent.harness,
        config: input.leadAgent.config,
        ownerUserId: input.ownerUserId ?? null,
      })
      const inst = this.deps.repos.channelAgents.create({
        channelId: channel.id,
        templateId: tpl.id,
        name: tpl.name,
        harness: tpl.harness,
        config: parseJson<Record<string, unknown>>(tpl.configJson, {}),
        prefabBindingJson: input.leadAgent.prefabBindingJson ?? '',
        role: 'lead',
        agentKind: input.leadAgent.agentKind,
        createdByKind: input.leadAgent.createdByKind,
        createdById: input.leadAgent.createdById,
        createdVia: input.leadAgent.createdVia,
        createdReason: input.leadAgent.createdReason,
      })
      this.deps.repos.channels.update(channel.id, { leadAgentId: inst.id })
      leadAgentId = inst.id
      // 懒加载:仅持久化,不装配运行时;首次任务提交时 ensureChannelActive 触发装配
    }
    // 全时事件录制:频道创建即挂常驻录制流(插件注入 sink;MCP/Project/模板路径统一覆盖)。
    // 失败不阻断创建 —— 订阅入口的 ensureStream 仍会兜底补建。
    try {
      this.channelCreatedSink?.(channel.id)
    }
    catch (err) {
      log.warn('[workshop] 频道录制流初始化失败(不阻断创建):', err instanceof Error ? err.message : err)
    }
    const mountedWorkspace = input.mountToDefaultWorkspace && channel.ownerUserId
      ? this.ensureChannelWorkspaceMount(channel.ownerUserId, channel.id, input.workspaceId)
      : null
    return {
      channelId: channel.id,
      leadAgentId,
      workspace,
      ...(mountedWorkspace ? { workspaceId: mountedWorkspace.id, workspaceName: mountedWorkspace.name } : {}),
    }
  }

  async getChannel(channelId: string): Promise<ChannelRow & { agents: AgentInfo[] }> {
    const channel = this.requireChannelRow(channelId)
    const agents = await this.listChannelAgents(channelId)
    return { ...channel, agents }
  }

  async updateChannel(channelId: string, patch: { name?: string, channelMode?: ChannelMode, description?: string, scenarioPrompt?: string, workspace?: string, enabled?: number, llm?: { provider?: string, model?: string, effort?: string } | null, chatEnabled?: number }, actor: SpawnActor = { role: 'user' }): Promise<ChannelRow> {
    const channel = this.requireChannelRow(channelId)
    const workspaceChanged = patch.workspace !== undefined && patch.workspace !== channel.workspace
    if (workspaceChanged) {
      assertChannelWorkspaceAllowed(patch.workspace!, actor, channelId)
      this.ensureWorkspaceDir(patch.workspace!)
    }
    const disabling = patch.enabled === 0 && channel.enabled !== 0
    const modeChanged = patch.channelMode !== undefined && patch.channelMode !== channel.channelMode
    // 场景 prompt / channel 默认 LLM 变更 → 成员运行时需按新配置重装(进度任务不打断;
    // 排队消息在成员重新装配后继续消费)。先落库,重装时读到的一定是新配置。
    const scenarioChanged = patch.scenarioPrompt !== undefined && patch.scenarioPrompt !== channel.scenarioPrompt
    const prevLlm = channel.llmJson
    const nextLlm = patch.llm !== undefined ? JSON.stringify(patch.llm) : undefined
    const llmChanged = nextLlm !== undefined && nextLlm !== prevLlm
    const updated = this.deps.repos.channels.update(channelId, patch)!
    if (disabling || modeChanged || workspaceChanged) this.sessionLoops.stop(channelId)
    if (disabling) {
      // 停用是管理动作:立即收敛(即使有在途回合);消息保留在信箱,重新启用后可继续。
      await this.unloadChannelAgents(channelId)
      return updated
    }
    if (modeChanged) {
      // 执行模式是授权边界:必须立即生效,不能等空闲后沿用旧模式的运行时。
      const unloaded = await this.unloadChannelAgents(channelId)
      if (unloaded && updated.leadAgentId) this.ensureChannelActive(channelId)
      return updated
    }
    if (workspaceChanged || scenarioChanged || llmChanged) {
      // 配置类变更:忙/有待消费时延迟到空闲,避免拆掉在途回合或让消息滞留看门狗。
      await this.recycleChannelAgents(channelId, [
        workspaceChanged ? 'workspace' : '',
        scenarioChanged ? 'scenario' : '',
        llmChanged ? 'llm' : '',
      ].filter(Boolean).join('+'))
    }
    return updated
  }

  /** AML 解耦:读 Channel 的用户场景提示(prompt-composer 组装输入) */
  channelScenarioPrompt(channelId: string): string {
    return this.deps.repos.channels.findById(channelId)?.scenarioPrompt ?? ''
  }

  /** v18:绑定/解绑产线(lineId 空 = 解绑)。绑定变更回收成员运行时,下次装配注入产线简报。 */
  async bindChannelLine(channelId: string, lineId: string | null): Promise<ChannelRow> {
    const channel = this.requireChannelRow(channelId)
    const next = String(lineId ?? '').trim()
    if (next && next !== channel.lineId) {
      // 产线存在性校验:避免绑到已删除/拼错的线 id(工具面按线过滤,悬空绑定毫无价值)
      const line = getDcwLineRepo().byId(next)
      if (!line) throw new AppError(404, ErrorCodes.NOT_FOUND, `产线不存在: ${next}`)
    }
    if (next === channel.lineId) return channel
    const updated = this.deps.repos.channels.setLine(channelId, next)!
    // 产线变更后，在任何异步清理前撤销旧授权下等待重放的任务。
    this.sessionLoops.stop(channelId)
    // 换线即失效:旧产线的启停审批单按拒绝收敛,避免批准后仍按旧线语义执行
    if (channel.lineId) {
      try {
        const { getToolApprovals } = await import('../../agents/tool-approvals')
        const approvals = getToolApprovals()
        for (const agent of this.deps.repos.channelAgents.listByChannel(channelId)) {
          approvals.cancelPendingFor(agent.id, `line-start:${channel.lineId}`)
          approvals.cancelPendingFor(agent.id, `line-stop:${channel.lineId}`)
        }
      }
      catch { /* 审批服务未接线时不影响换线 */ }
    }
    // 绑线一致性(与 bindings/index.post.ts 的创建期约束同源):频道绑定到新线后,
    // 成员留在其他产线的节点/配方绑定会让「频道 = 单产线工作区」失效,且工具仍可跨线读写。
    // 换线时清理并取消其挂起审批;解绑产线(next='')不清理(纯协作频道可保留显式绑定)。
    if (next) {
      try {
        const { getAgentNodeBindingRepo } = await import('../../agents/node-bindings.repo')
        const { getDcwController } = await import('../../dcw/dcw-controller')
        const { getDaqNodeRepo } = await import('../../daq/daq-node.repo')
        const { getToolApprovals } = await import('../../agents/tool-approvals')
        const { recordOps } = await import('../../ops/ops')
        const repo = getAgentNodeBindingRepo()
        const approvals = getToolApprovals()
        let cleared = 0
        for (const agent of this.deps.repos.channelAgents.listByChannel(channelId)) {
          for (const binding of repo.byAgent(agent.id)) {
            const boundLine = binding.kind === 'recipe'
              ? (getDcwController().listRecipes().find(r => r.id === binding.nodeId)?.lineId ?? '')
              : binding.kind === 'dcw'
                ? (getDcwController().byId(binding.nodeId)?.lineId ?? '')
                : (getDaqNodeRepo().byId(binding.nodeId)?.lineId ?? '')
            if (!boundLine || boundLine === next) continue
            if (repo.unbind(binding.id)) {
              approvals.cancelPendingForBinding(agent.id, binding)
              cleared++
            }
          }
        }
        if (cleared > 0) {
          recordOps({
            actor: 'system', actorName: 'system', actorKind: 'system',
            action: 'channel.line.rebind', kind: 'line', targetKind: 'channel', targetId: channelId,
            lineId: next,
            summary: `频道换线「${channel.lineId || '(无)'}」→「${next}」:清理 ${cleared} 条跨线绑定并取消其挂起审批`,
            detail: { fromLine: channel.lineId || '', toLine: next, cleared },
          })
        }
      }
      catch { /* 清理失败不阻断换线;工具层仍按绑定面+grant 复核(不放大权限) */ }
    }
    // 与场景 prompt 变更同链路:回收成员运行时,下次装配注入新的产线简报。
    // 绑线是授权/数据面边界,必须立即生效(即使有在途回合也不沿用旧线运行时)。
    const unloaded = await this.unloadChannelAgents(channelId)
    if (unloaded && updated.leadAgentId) this.ensureChannelActive(channelId)
    return updated
  }

  /**
   * §13.3:当前人类发起者作用域(只读)。
   * 供进程内工具分发层复核 —— omp 的 host_tool_call 不走 invokeHostTool,
   * 此前只有 REST/MCP 路径生效,群成员 @Agent 时的高危工具限制被绕过。
   */
  invocationScopeOf(agentId: string) {
    return this.activeScopeOf(agentId)
  }

  /** Agent line authority follows its immutable active session snapshot when present. */
  channelLineBindingOf(agentId: string): string | null {
    try {
      const member = this.deps.repos.channelAgents.findById(agentId)
      if (!member) return null
      const sessions = createChannelSessionRepo(this.deps.db).listByChannel(member.channelId)
      const session = activeSessionOfMember(sessions, agentId)
      if (session) {
        return resolveTrustedSessionBinding(this.deps.db, session, { recipeLookup: id => getDcwRecipeRepo().byId(id) })?.lineId ?? null
      }
      // Stale or ambiguous clones must never inherit the mutable channel binding.
      if (String(member.name ?? '').includes(SESSION_MARKER)
        || sessions.some(s => s.status === 'active' && s.instanceKind !== 'project' && Object.values(parseJson<Record<string, string>>(s.memberMapJson, {})).includes(agentId))) return null
      if (this.channelModeOf(member.channelId) !== 'production_line_integrated') return null
      return this.deps.repos.channels.findById(member.channelId)?.lineId || null
    }
    catch { return null }
  }

  /** v33 三模式:Agent 实例 → 所属频道 id(执行模式钳位依据;未绑/找不到 = null) */
  channelIdOfAgent(agentId: string): string | null {
    return this.deps.repos.channelAgents.findById(agentId)?.channelId ?? null
  }

  /**
   * AEP 派生块归因:Agent 实例 id → harness id(未知/未绑 = null)。
   * 消费方:ws event-mapping 把 🔧 文本归一为 agent.block 时透传写块(harness 字段),
   * 逐 harness 渲染/统计不再靠信封 agentId 反查。30s 微缓存:派生路径低频,但同一实例
   * 连续事件不必重复打库。
   */
  private harnessOfAgentCache = new Map<string, { harness: string | null, at: number }>()

  harnessOfAgent(agentId: string): string | null {
    const hit = this.harnessOfAgentCache.get(agentId)
    const now = Date.now()
    if (hit && now - hit.at < 30_000) return hit.harness
    const harness = this.deps.repos.channelAgents.findById(agentId)?.harness ?? null
    this.harnessOfAgentCache.set(agentId, { harness, at: now })
    return harness
  }

  /**
   * WP3:轮换 Agent 实例 token(旧 token 进入宽限窗,桥进程自动重连过渡)。
   * 返回 { token, prevTokenUntil, channelId, agentId };实例不属于该 channel → 404。
   * 审计由调用方(API 路由)写 agent.token.rotate。
   */
  rotateChannelAgentToken(channelId: string, agentId: string): { agentId: string, channelId: string, token: string, prevTokenUntil: string } {
    const row = this.deps.repos.channelAgents.findByChannelAgent(channelId, agentId)
    if (!row) throw new AppError(404, 'NOT_FOUND', `Agent 实例不存在于本 channel: ${agentId}`)
    const rotated = this.deps.repos.channelAgents.rotateToken(agentId)
    if (!rotated) throw new AppError(404, 'NOT_FOUND', `Agent 实例不存在: ${agentId}`)
    return { agentId: row.id, channelId: row.channelId, token: rotated.token, prevTokenUntil: rotated.prevTokenUntil }
  }

  /** AML 解耦:twin-profile 变更(模式/绑定模型)后回收成员,重新装配注入新工况提示词 */
  async recycleChannelForTwinProfile(channelId: string): Promise<void> {
    const channel = this.deps.repos.channels.findById(channelId)
    if (!channel) return
    // 工况提示词属于配置面:忙/有排队消息时延迟到空闲,避免打断在途回合。
    await this.recycleChannelAgents(channelId, 'twin-profile')
  }

  async updateChannelWorkspace(channelId: string, workspace: string): Promise<ChannelRow> {
    return this.updateChannel(channelId, { workspace })
  }

  protected ensureWorkspaceDir(workspace: string): void {
    mkdirSync(workspace, { recursive: true })
  }

  protected channelWorkspace(channelId: string): string {
    return this.deps.repos.channels.findById(channelId)?.workspace ?? ''
  }

  async listChannels(): Promise<ChannelRow[]> {
    return this.deps.repos.channels.list()
  }

  removeChannel(channelId: string): Promise<void> {
    this.sessionLoops.stop(channelId)
    const pending = this.channelRemovals.get(channelId)
    if (pending) return pending

    // Hold a separate deletion fence across a shared unload and the synchronous cascades.
    const stops = [...(this.channelAgentStops.get(channelId) ?? [])]
    let unloading: Promise<boolean>
    const removal = Promise.resolve().then(async () => {
      const results = await Promise.allSettled([unloading, ...stops])
      const failed = results.find(result => result.status === 'rejected')
      if (failed?.status === 'rejected') throw failed.reason
      // 记忆级联清理:成员私有行 + team 公共行(防残留行污染他 channel 的 FTS/team 检索域)
      this.deps.repos.memories.deleteByChannel(channelId)
      // 工具治理级联:插件开关 + Channel 工具策略/选择行(无外键,必须显式删除)
      try {
        getChannelPluginsRepo().removeForChannel(channelId)
        getToolRegistryRepo().removeForChannel(channelId)
      }
      catch { /* 工具治理表不可用不阻断删除(悬挂行读取时忽略) */ }
      // 定时任务级联清理(FK CASCADE 兜底;显式删除保证旧库无 FK 时也收敛)
      this.deps.repos.schedules?.removeByChannel(channelId)
      // workspace 挂载级联,兼容未注入用户仓储的旧脚手架。
      this.deps.repos.users?.unmountChannelEverywhere(channelId)
      this.deps.repos.channels.remove(channelId)
      // A late subscriber can create an empty runtime while the unload is settling.
      this.channels.delete(channelId)
      this.buses.delete(channelId)
      this.deferredChannelRecycles.delete(channelId)
    }).finally(() => {
      this.channelRemovals.delete(channelId)
    })
    this.channelRemovals.set(channelId, removal)
    try {
      unloading = this.unloadChannelAgents(channelId)
    }
    catch (error) {
      unloading = Promise.reject(error)
    }
    return removal
  }

  // ===== Agent 模板管理面(全局,可复用;v10 可见性隔离) =====

  /** 创建 Agent 模板(可复用数据结构;visibility 缺省 private) */
  async createAgent(input: {
    name: string
    harness: string
    config?: Record<string, unknown>
    visibility?: string
    ownerUserId?: string | null
  }): Promise<AgentTemplateDetail> {
    // 执行前强校验:引擎未安装的模板不允许落库(前端下拉已禁用未安装项,此处兜底)
    assertHarnessUsable(input.harness, input.config)
    // 结构校验 + 原生别名归一（provider/model/effort → 该引擎真实读取的键）。
    const config = input.config ? applyProfileToConfig(input.harness, input.config) : undefined
    const row = this.deps.repos.agents.create({ name: input.name, harness: input.harness, config, visibility: input.visibility, ownerUserId: input.ownerUserId ?? null })
    return this.templateDetailOf(row)
  }

  /** 列出全部 Agent 模板(全局) */
  async listAgents(): Promise<AgentTemplateDetail[]> {
    return this.deps.repos.agents.list().map(row => this.templateDetailOf(row))
  }

  /** 用户视角模板列表(本人 + 遗留公共) */
  async listAgentsForUser(userId: string): Promise<AgentTemplateDetail[]> {
    return this.deps.repos.agents.listForOwner(userId).map(row => this.templateDetailOf(row))
  }

  /** 可见性感知列表:普通用户 = 本人(任意可见性)+ 全部 public(含内置);admin = 全量 */
  async listAgentsVisibleTo(user: ActingUser): Promise<AgentTemplateDetail[]> {
    const rows = user.role === 'admin'
      ? this.deps.repos.agents.list()
      : this.deps.repos.agents.listVisible(user.id)
    return rows.map(row => this.templateDetailOf(row))
  }

  /** Agent 模板详情(含其克隆出的全部实例) */
  getAgent(agentId: string): AgentTemplateDetail | undefined {
    const row = this.deps.repos.agents.findById(agentId)
    if (!row) return undefined
    return this.templateDetailOf(row)
  }

  /** 更新 Agent 模板(name/harness/config/enabled/visibility);不影响已克隆实例(复制语义) */
  async updateAgent(agentId: string, patch: { name?: string, harness?: string, config?: Record<string, unknown>, enabled?: number, visibility?: string }): Promise<AgentTemplateDetail> {
    const row = this.deps.repos.agents.findById(agentId)
    if (!row) throw new AppError(404, 'NOT_FOUND', `Agent 模板不存在: ${agentId}`)
    let nextPatch = patch
    const currentConfig = parseJson<Record<string, unknown>>(row.configJson, {})
    const profileTouched = Boolean(patch.harness) || (patch.config ? profileSelectionChanged(currentConfig, patch.config) : false)
    if (profileTouched) {
      const targetHarness = patch.harness ?? row.harness
      const nextConfig = applyProfileToConfig(targetHarness, patch.config ?? currentConfig)
      if (patch.harness) assertHarnessUsable(patch.harness, nextConfig)
      nextPatch = { ...patch, config: nextConfig }
    }
    const updated = this.deps.repos.agents.update(agentId, nextPatch)
    if (!updated) throw new AppError(404, 'NOT_FOUND', `Agent 模板不存在: ${agentId}`)
    return this.templateDetailOf(updated)
  }

  /** 删除 Agent 模板(实例保留,template_id 置空) */
  async removeAgent(agentId: string): Promise<void> {
    if (!this.deps.repos.agents.findById(agentId)) return
    this.deps.repos.agents.remove(agentId)
  }

  protected templateDetailOf(row: AgentRow): AgentTemplateDetail {
    const instances = this.deps.repos.channelAgents.listByTemplate(row.id)
    return {
      id: row.id,
      name: row.name,
      harness: row.harness,
      config: parseJson<Record<string, unknown>>(row.configJson, {}),
      enabled: row.enabled,
      visibility: row.ownerUserId === null ? 'public' : row.visibility,
      isBuiltin: row.ownerUserId === null,
      ownerUserId: row.ownerUserId ?? null,
      instances: instances.map(i => ({ id: i.id, channelId: i.channelId, role: i.role as 'lead' | 'worker', tokenTail: i.token.slice(-4) })),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    }
  }

  // ===== Channel 实例管理面 =====
}
