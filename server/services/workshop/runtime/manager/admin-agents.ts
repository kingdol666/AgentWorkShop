/**
 * ManagerAdminAgents —— Channel 实例管理、记忆与成员增改删
 * (拆分层,承 ManagerAdminChannel)
 */
import { ManagerAdminChannel } from './admin-channel'
import { basename } from 'node:path'
import type { AgentInfo } from '../../agents/agent-interface'
import type { WorkspaceTask } from '../../types/task'
import type { MaintenanceResult, MemorySnippet } from '../memory'
import type { AgentRow, ChannelAgentCreationSource, ChannelAgentRow, MemoryRow } from '../../db/database/rows'
import { AgentMemory, runMemoryMaintenance, segmentCJK, unsegmentCJK, vectorizeMemory } from '../memory'
import { AppError } from '../../../../utils/errors'
import { DEFAULT_HARNESS_ID } from '../../../../../shared/harness-defaults'
import { TEAM_AGENT_ID } from '../../db/memory.repo'
import { assertHarnessUsable } from '../../agents/harness-availability'
import { getToolApprovals } from '../../agents/tool-approvals'
import { HARNESS_REGISTRY, harnessToolSurface } from '../../agents/registry'
import { assertSpawnConfigAllowed, assertSpawnConfigPatchAllowed, type SpawnActor } from '../../agents/harness-spawn-policy'
import { applyProfileToConfig, profileSelectionChanged } from '../../agent-prefabs/profile'
import { validateMemberHarnessChange } from '../../sessions/member-harness'
import { instanceToAgentInfo, log } from './helpers'
import { createChannelSession, closeChannelSession, reconcileClosingSessions, activeSessionIdOfMember, activeSessionOfMember, frozenBindingMembers, isSessionCloneBaseMember, isUnclosedSessionClone, SESSION_MARKER } from '../../agents/session-clone'
import { createChannelSessionBindingSnapshot, resolveTrustedSessionBinding } from '../../agents/session-snapshot'
import { createChannelProductBindingRepo } from '../../db/channel-product-binding.repo'
import { getDcwProductRepo } from '../../dcw/dcw-product.repo'
import { getDcwRecipeRepo } from '../../dcw/dcw-recipe.repo'
import { executionModeOfChannel } from '../../agents/execution-mode'
import { createTaskInstanceChannel } from '../../agents/task-channel'
import type { TaskInstanceDeps, TaskInstancePrefabOptions } from '../../agents/task-channel'
import { getAgentNodeBindingRepo } from '../../agents/node-bindings.repo'
import { assertSessionPurgeable, cloneIdsOf, purgeArchivedSessionData, type SessionPurgeCounts } from '../../agents/session-purge'
import { createChannelSessionRepo, type ChannelSessionRow } from '../../db/channel-session.repo'
import { createSessionWorkProjectRepo } from '../../db/session-work-project.repo'
import { isDefaultSessionChannelWorkspace, provisionSessionWorkDirectory } from '../../sessions/work-directory'
import { isWorkProjectSession, requireAllowedStoredWorkProjectRoot, requireRegistrableWorkProjectRoot, workProjectSessionOwner } from '../../sessions/work-project-policy'
import { createSessionMemberRepo } from '../../db/session-member.repo'
import type { SessionCloneDeps } from '../../agents/session-clone'
import { parseJson } from '../../db/database'
import { createImprovementActionRepo } from '../../db/improvement-action.repo'
import { withTransaction } from '../../db/transaction'
import { workshopSettings } from '../../settings'
import { selectBroadcastTargets } from './broadcast-targets'
import { ensurePrefabBindingVersion } from '../../db/channel-agent.repo'
import { randomUUID } from 'node:crypto'
import { assertModelCatalogAllowed, createSessionRuntimeService, type SessionRuntimeView } from '../../sessions/runtime-service'
import { createSessionBindingService, type SessionBindingView } from '../../sessions/session-binding-service'
import { requireLineMode } from '../../permissions'
import type { ActingUser } from './types'
import type { AddSessionAgentInput, SessionWorkerSources } from '@/shared/session-worker'

export function assertPrefabBindingActiveAtWrite(db: Parameters<typeof withTransaction>[0], raw: string | undefined): void {
  if (!raw) return
  const parsed = parseJson<Record<string, unknown>>(raw, {})
  const prefabId = typeof parsed.prefabId === 'string' ? parsed.prefabId : ''
  if (!prefabId) return
  const row = db.prepare('SELECT archived_at AS archivedAt FROM agent_prefabs WHERE id = ?').get(prefabId) as { archivedAt: string | null } | undefined
  if (row?.archivedAt) throw new AppError(409, 'PREFAB_ARCHIVED', 'AgentPrefab 已归档，不能用于新的绑定')
}

type AddChannelAgentInput = Partial<ChannelAgentCreationSource> & {
  channelId: string
  agentId: string
  role: 'lead' | 'worker'
  /** 模板 config 覆盖项(浅合并;用于注入/覆盖 systemPromptPrefix 等场景配置) */
  configOverride?: Record<string, unknown>
  /** 操作发起方(AEP agent.member 的 by;缺省 'user') */
  by?: string
  reason?: string
  /** 操作者（spawn 授权；缺省按普通用户处理） */
  actor?: SpawnActor
  /** 模板/Channel 模板携带的 AgentPrefab 绑定 JSON（缺省无绑定） */
  prefabBindingJson?: string
}

export abstract class ManagerAdminAgents extends ManagerAdminChannel {
  /** 会话读权限（admin-agents 层自足：不依赖子类 ManagerSessionSharing） */
  protected requireSessionReadable(channelId: string, sessionId: string, actor: { id: string, role?: string }): ChannelSessionRow {
    const session = this.getChannelSession(sessionId)
    if (!session || session.channelId !== channelId) {
      throw new AppError(404, 'NOT_FOUND', `会话不存在或不属于当前 Channel: ${sessionId}`)
    }
    const channel = this.requireChannelRow(channelId)
    if (channel.lineId) requireLineMode({ id: actor.id, role: actor.role ?? 'user' }, channel.lineId, 'readonly')
    const isOwner = channel.ownerUserId === actor.id
    const isAdmin = actor.role === 'admin'
    const channelMember = this.channelMemberRepo.findOne(channelId, actor.id)
    if (!isOwner && !isAdmin && channelMember?.status !== 'active') {
      throw new AppError(403, 'NOT_CHANNEL_MEMBER', '不是当前 Channel 的 active 成员')
    }
    if (isWorkProjectSession(session)) {
      if (workProjectSessionOwner(this.deps.db, session) === actor.id) return session
      throw new AppError(403, 'SESSION_FORBIDDEN', 'This work project session is owner-private')
    }
    const member = createSessionMemberRepo(this.deps.db).find(sessionId, actor.id)
    if (isOwner || isAdmin || session.createdBy === actor.id || member?.status === 'active' || session.visibility === 'channel') return session
    throw new AppError(403, 'SESSION_FORBIDDEN', '无权读取该会话（未加入或未公开）')
  }

  /** 会话管理权（创建者 / 会话 owner / 频道 owner-admin） */
  protected requireSessionManageable(channelId: string, sessionId: string, actor: { id: string, role?: string }): ChannelSessionRow {
    const session = this.getChannelSession(sessionId)
    if (!session || session.channelId !== channelId) {
      throw new AppError(404, 'NOT_FOUND', `会话不存在或不属于当前 Channel: ${sessionId}`)
    }
    const channel = this.requireChannelRow(channelId)
    if (channel.lineId) requireLineMode({ id: actor.id, role: actor.role ?? 'user' }, channel.lineId, 'operate')
    const isOwner = channel.ownerUserId === actor.id
    const isAdmin = actor.role === 'admin'
    const channelMember = this.channelMemberRepo.findOne(channelId, actor.id)
    if (!isOwner && !isAdmin && channelMember?.status !== 'active') {
      throw new AppError(403, 'NOT_CHANNEL_MEMBER', '不是当前 Channel 的 active 成员')
    }
    if (isWorkProjectSession(session)) {
      if (workProjectSessionOwner(this.deps.db, session) === actor.id) return session
      throw new AppError(403, 'SESSION_FORBIDDEN', 'This work project session is owner-private')
    }
    const member = createSessionMemberRepo(this.deps.db).find(sessionId, actor.id)
    if (isAdmin || isOwner || session.createdBy === actor.id
      || (member?.role === 'owner' && member.status === 'active')) return session
    throw new AppError(403, 'SESSION_FORBIDDEN', '只有会话创建者或频道 owner 可以管理该会话')
  }

  /** 把 Agent 模板放入 channel → 克隆出独立身份 id 的新实例(复制 name/harness/config) */
  async addAgentToChannel(input: AddChannelAgentInput): Promise<AgentInfo> {
    const inst = this.insertChannelAgent(input)
    this.notifyChannelAgentAdded(inst, input)
    return instanceToAgentInfo(inst)
  }

  /** Synchronous DB-only path; callers owning a transaction notify only after commit. */
  protected insertChannelAgent(input: AddChannelAgentInput): ChannelAgentRow {
    const tpl = this.deps.repos.agents.findById(input.agentId)
    if (!tpl) throw new AppError(404, 'NOT_FOUND', `Agent 模板不存在: ${input.agentId}`)
    const instConfig = applyProfileToConfig(tpl.harness, { ...parseJson<Record<string, unknown>>(tpl.configJson, {}), ...input.configOverride })
    // 服务层收权：不能只在 REST 入口校验，lead/MCP/模板/调度路径也必须过同一门。
    assertSpawnConfigAllowed(tpl.harness, instConfig, input.actor ?? { role: 'user' })
    // 绑定即执行入口:引擎未安装的模板不许入 channel(deploy/加成员在此失败,不产生半成品实例)
    assertHarnessUsable(tpl.harness, instConfig)
    assertPrefabBindingActiveAtWrite(this.deps.db, input.prefabBindingJson)
    if (input.role === 'lead') {
      const channel = this.deps.repos.channels.findById(input.channelId)
      if (channel && channel.leadAgentId) {
        throw new AppError(409, 'LEAD_EXISTS', `channel ${input.channelId} 已存在 lead`)
      }
    }
    const inst = this.deps.repos.channelAgents.create({
      channelId: input.channelId,
      templateId: tpl.id,
      name: tpl.name,
      harness: tpl.harness,
      config: instConfig,
      prefabBindingJson: ensurePrefabBindingVersion(input.prefabBindingJson ?? ''),
      role: input.role,
      createdByKind: input.createdByKind,
      createdById: input.createdById,
      createdVia: input.createdVia,
      createdReason: input.createdReason,
    })
    if (input.role === 'lead') {
      this.deps.repos.channels.update(input.channelId, { leadAgentId: inst.id })
    }
    return inst
  }

  protected notifyChannelAgentAdded(inst: ChannelAgentRow, meta: { by?: string, reason?: string }): void {
    this.notifyMember(inst.channelId, {
      op: 'added',
      agentId: inst.id,
      name: inst.name,
      role: inst.role as 'lead' | 'worker',
      harness: inst.harness,
      enabled: inst.enabled,
      config: parseJson<Record<string, unknown>>(inst.configJson, {}),
      by: meta.by ?? 'user',
      reason: meta.reason,
    })
  }

  async listChannelAgents(channelId: string): Promise<AgentInfo[]> {
    return this.deps.repos.channelAgents.listByChannel(channelId).map(instanceToAgentInfo)
  }

  /**
   * 广播目标面(会话隔离):基础成员 + 发起者所属会话的 clone。
   * 发起者是基础成员(频道 lead)→ 频道级全量,保持既有语义;是会话 clone →
   * 按 session memberMap 收窄,不把会话内广播扇出到别的会话。
   */
  async listBroadcastTargets(channelId: string, senderAgentId: string): Promise<AgentInfo[]> {
    const agents = await this.listChannelAgents(channelId)
    const sessions = createChannelSessionRepo(this.deps.db).listByChannel(channelId)
    const sessionId = activeSessionIdOfMember(sessions, senderAgentId)
    const memberIds = sessionId
      ? new Set(Object.values(parseJson<Record<string, string>>(
          sessions.find(s => s.id === sessionId)?.memberMapJson ?? '{}',
          {},
        )))
      : null
    return selectBroadcastTargets(agents, senderAgentId, memberIds)
  }

  /** Agent 记忆列表(私有观察面;content 还原为未切分原文,客户端可读):实例须存在于本 channel */
  listMemories(channelId: string, agentId: string, limit = 50): MemoryRow[] {
    const m = this.deps.repos.channelAgents.findByChannelAgent(channelId, agentId)
    if (!m) throw new AppError(404, 'NOT_FOUND', `实例不存在: ${agentId}`)
    // 与 delete 路径同口径：按 channel 过滤（旧实现用 listByAgent，会跨 channel 返回该 agent 全部私有记忆）
    return this.deps.repos.memories.listByAgentChannel(channelId, agentId, limit)
      .map(r => ({ ...r, content: unsegmentCJK(r.content) }))
  }

  /**
   * 记忆混合检索(REST/客户端观察面;与 agent 运行时 search_memory 工具同源算法):
   * 以 targetAgent 视角召回(私有域 + 本 channel 公共域),scope 过滤同 recallRows。
   * caller 须为本 channel 成员;返回结构化片段(综合分排序,content 未切分原文)。
   */
  async searchAgentMemories(
    channelId: string,
    callerAgentId: string,
    targetAgentId: string,
    input: { query: string, scope?: 'auto' | 'private' | 'shared' | 'session', limit?: number, sessionId?: string | null },
    opts: { byOwner?: boolean } = {},
  ): Promise<MemorySnippet[]> {
    // Agent caller may only inspect their own private/session domain; owner UI may choose a target.
    if (!opts.byOwner) {
      this.requireMember(channelId, callerAgentId)
      if (callerAgentId !== targetAgentId) throw new AppError(403, 'MEMORY_OWNER_REQUIRED', 'Agent 只能检索自己的私有记忆')
    }
    if (!this.deps.repos.channelAgents.findByChannelAgent(channelId, targetAgentId)) {
      throw new AppError(404, 'NOT_FOUND', `Agent 实例不存在: ${targetAgentId}`)
    }
    const mem = new AgentMemory(this.deps.repos.memories, { channelId, agentId: targetAgentId })
    return mem.recallRows(input.query, { scope: input.scope, limit: input.limit, sessionId: input.sessionId })
  }

  // ===== 团队共享记忆域(agent_id='__team__' 哨兵;lead 策展,channel 内全员 recall 可见)=====

  /** 团队共享记忆列表(channel 级;任意本 channel 成员可读;content 还原为未切分原文) */
  listTeamMemories(channelId: string, limit = 50): MemoryRow[] {
    this.requireChannelRow(channelId)
    return this.deps.repos.memories.listByAgentChannel(channelId, TEAM_AGENT_ID, limit)
      .map(r => ({ ...r, content: unsegmentCJK(r.content) }))
  }

  /** 写/更新团队记忆(仅 lead;稳定 dedupKey 幂等刷新;成功后 fire-and-forget 向量化) */
  addTeamMemory(channelId: string, callerAgentId: string, input: { title: string, content: string, importance?: number, dedupKey?: string }, opts: { byOwner?: boolean } = {}): MemoryRow[] {
    // byOwner:人类 owner 策展(与 lead 同权;curator 身份以 __team__ 哨兵入事件)
    if (!opts.byOwner) {
      const caller = this.deps.repos.channelAgents.findByChannelAgent(channelId, callerAgentId)
      if (!caller || caller.role !== 'lead') throw new AppError(403, 'SCOPE_VIOLATION', '仅 lead 可写团队记忆')
    }
    const dedupKey = input.dedupKey ?? `manual:${randomUUID()}`
    const write = this.deps.repos.memories.upsert({
      channelId,
      agentId: TEAM_AGENT_ID,
      kind: 'semantic',
      title: input.title,
      titleFts: segmentCJK(input.title),
      content: segmentCJK(input.content).slice(0, 800),
      importance: input.importance ?? 0.9,
      taskId: null,
      dedupKey,
    }, opts.byOwner ? { kind: 'human', id: callerAgentId } : { kind: 'agent', id: callerAgentId })
    // 受保护行(人工/已验证)不改写：跳过向量化与"已更新"事件，避免正文与向量不一致
    if (write.outcome !== 'protected') {
      void vectorizeMemory(this.deps.repos.memories, this.memoryEmbedder, channelId, TEAM_AGENT_ID, dedupKey, input.content).catch(() => {})
      this.buses.get(channelId)?.notifyMemory({ agentId: callerAgentId, scope: 'shared', title: input.title, dedupKey })
    }
    return this.listTeamMemories(channelId)
  }

  /** 删团队记忆(仅 lead;vec 行残留由维护任务统一清理) */
  deleteTeamMemory(channelId: string, callerAgentId: string, memoryId: string, opts: { byOwner?: boolean } = {}): void {
    if (!opts.byOwner) {
      const caller = this.deps.repos.channelAgents.findByChannelAgent(channelId, callerAgentId)
      if (!caller || caller.role !== 'lead') throw new AppError(403, 'SCOPE_VIOLATION', '仅 lead 可删团队记忆')
    }
    const row = this.deps.repos.memories.listByAgentChannel(channelId, TEAM_AGENT_ID, 1_000_000).find(r => r.id === memoryId)
    if (!row) throw new AppError(404, 'NOT_FOUND', `团队记忆不存在: ${memoryId}`)
    this.deps.repos.memories.delete(memoryId)
  }

  /** 手动触发记忆衰减清理(REST 透传;策略与定时器同一函数) */
  runMemoryMaintenanceNow(): MaintenanceResult & { retiredByExpiry: number } {
    const result = runMemoryMaintenance(this.deps.repos.memories)
    // RSI(WP-A5):同一次维护顺带执行经验过期退休(与定时器口径一致)
    const retiredByExpiry = this.deps.repos.memories.expireSweep()
    return { ...result, retiredByExpiry }
  }

  /**
   * RSI 经验看板(WP-A5;REST 只读):本 channel 经验条目的生命周期/作用域/极性分布 +
   * 最近条目摘要。数据面 = agent_memories.kind='experience'(WP-A1/A2 产出)。
   */
  experienceOverview(channelId: string): {
    lineId: string | null
    total: number
    byStatus: Record<string, number>
    byScope: Record<string, number>
    byOutcome: Record<string, number>
    recent: Array<{ id: string, title: string, outcome: string, status: string, scopeKind: string, scopeKey: string, taskId: string | null, createdAt: string }>
  } {
    const statuses = ['active', 'candidate', 'validated', 'contested', 'retired'] as const
    const scopeKinds = ['session', 'channel', 'line', 'product', 'global'] as const
    const rows = scopeKinds.flatMap(scopeKind => this.deps.repos.memories.listByScope({
      scopeKind,
      channelIds: [channelId],
      statuses: [...statuses],
      limit: 500,
    }))
    const count = (pick: (r: (typeof rows)[number]) => string): Record<string, number> => {
      const out: Record<string, number> = {}
      for (const r of rows) {
        const k = pick(r)
        out[k] = (out[k] ?? 0) + 1
      }
      return out
    }
    return {
      lineId: this.deps.repos.memories.channelScope(channelId).lineId,
      total: rows.length,
      byStatus: count(r => r.status ?? 'active'),
      byScope: count(r => r.scopeKind ?? 'session'),
      byOutcome: count(r => r.outcome ?? 'neutral'),
      recent: rows
        .slice()
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, 20)
        .map(r => ({
          id: r.id,
          title: r.title,
          outcome: r.outcome ?? 'neutral',
          status: r.status ?? 'active',
          scopeKind: r.scopeKind ?? 'session',
          scopeKey: r.scopeKey ?? '',
          taskId: r.taskId,
          createdAt: r.createdAt,
        })),
    }
  }

  /**
   * RSI 元层成效看板(WP-C3;REST 只读):按 action_kind 聚合成功率(事实计数)。
   * 口径:accepted+promoted 视为成功;无动作时返回空数组,不报错。
   */
  improvementOverview(channelId: string): {
    channelId: string
    stats: Array<{ actionKind: string, total: number, success: number, rate: number }>
  } {
    return { channelId, stats: createImprovementActionRepo(this.deps.db).stats(channelId) }
  }

  // ===== Agent 私有记忆策展(本人或 lead 写/删;kind='semantic' 人工策展)=====

  /** 写/更新 Agent 私有记忆(caller 须为本人或 lead;稳定 dedupKey 幂等刷新)。
   *  scope='shared'(caller 任意成员)→ 落 Channel 公共域(agent:<caller>:<key> 命名空间,全员可检索)。 */
  addAgentMemory(channelId: string, callerAgentId: string, targetAgentId: string, input: { title: string, content: string, importance?: number, dedupKey?: string, scope?: 'private' | 'shared' }, opts: { byOwner?: boolean } = {}): void {
    // byOwner:人类 owner 策展任意成员记忆(本人/lead 校验旁路;curator 以目标成员入事件)
    if (!opts.byOwner) {
      const caller = this.deps.repos.channelAgents.findByChannelAgent(channelId, callerAgentId)
      if (!caller) throw new AppError(403, 'SCOPE_VIOLATION', '调用方 Agent 不在本 channel')
      if (input.scope !== 'shared' && callerAgentId !== targetAgentId && caller.role !== 'lead') {
        throw new AppError(403, 'SCOPE_VIOLATION', '仅本人或 lead 可策展 Agent 记忆')
      }
    }
    if (input.scope === 'shared') {
      // 共享域:走 AgentMemory.save 同源路径(命名空间 dedup + 自动向量化)
      const mem = new AgentMemory(this.deps.repos.memories, { channelId, agentId: callerAgentId })
      void mem.save({
        title: input.title,
        content: input.content,
        importance: input.importance,
        scope: 'shared',
        dedupKey: input.dedupKey,
      }).then(saved => this.buses.get(channelId)?.notifyMemory({ agentId: callerAgentId, scope: 'shared', title: input.title, dedupKey: saved.dedupKey })).catch(() => {})
      return
    }
    if (!this.deps.repos.channelAgents.findByChannelAgent(channelId, targetAgentId)) {
      throw new AppError(404, 'NOT_FOUND', `Agent 实例不存在: ${targetAgentId}`)
    }
    const dedupKey = input.dedupKey ?? `manual:${randomUUID()}`
    const write = this.deps.repos.memories.upsert({
      channelId,
      agentId: targetAgentId,
      kind: 'semantic',
      title: input.title,
      titleFts: segmentCJK(input.title),
      content: segmentCJK(input.content).slice(0, 800),
      importance: input.importance ?? 0.9,
      taskId: null,
      dedupKey,
    }, opts.byOwner ? { kind: 'human', id: callerAgentId } : { kind: 'agent', id: callerAgentId })
    if (write.outcome === 'protected') return
    // 策展行同样入向量域(未切分原文;provider 未配置/失败 → 静默留 FTS)
    void vectorizeMemory(this.deps.repos.memories, this.memoryEmbedder, channelId, targetAgentId, dedupKey, input.content).catch(() => {})
    this.buses.get(channelId)?.notifyMemory({ agentId: targetAgentId, scope: 'private', title: input.title, dedupKey })
  }

  /** 删 Agent 私有记忆(caller 须为本人或 lead;行须属该 agent) */
  deleteAgentMemory(channelId: string, callerAgentId: string, targetAgentId: string, memoryId: string, opts: { byOwner?: boolean } = {}): void {
    if (!opts.byOwner) {
      const caller = this.deps.repos.channelAgents.findByChannelAgent(channelId, callerAgentId)
      if (!caller || (callerAgentId !== targetAgentId && caller.role !== 'lead')) {
        throw new AppError(403, 'SCOPE_VIOLATION', '仅本人或 lead 可删除 Agent 记忆')
      }
    }
    const row = this.deps.repos.memories.listByAgentChannel(channelId, targetAgentId, 10_000)
      .find(r => r.id === memoryId)
    if (!row) throw new AppError(404, 'NOT_FOUND', `记忆不存在: ${memoryId}`)
    this.deps.repos.memories.delete(memoryId)
  }

  /** 实例详情(含运行时装配状态) */
  getChannelAgent(instanceId: string): (AgentInfo & { wired: boolean, runtimeState: 'idle' | 'busy' | 'stopped' | null }) | undefined {
    const m = this.deps.repos.channelAgents.findById(instanceId)
    if (!m) return undefined
    const rt = this.runtimeOf(m.channelId, instanceId)
    return {
      ...instanceToAgentInfo(m),
      wired: rt !== undefined,
      runtimeState: rt ? rt.getState() : null,
    }
  }

  private assertPrefabBindingChangeSafeSync(member: ChannelAgentRow): void {
    const runtime = this.runtimeOf(member.channelId, member.id)
    if (runtime?.getState() === 'busy' || runtime?.hasActiveSupervisionAttempt?.()) {
      throw new AppError(409, 'PREFAB_BINDING_BUSY', '成员正在执行回合或监督任务，请等待空闲后再修改 AgentPrefab 绑定')
    }
    const tasks = this.getTaskEngine().list(member.channelId)
    if (tasks.some(task => task.assigneeId === member.id && !['COMPLETED', 'CANCELED', 'FAILED', 'SUPERSEDED'].includes(task.state))) {
      throw new AppError(409, 'PREFAB_BINDING_BUSY', '成员存在未完成任务，请等待任务收敛后再修改 AgentPrefab 绑定')
    }
    if (this.deps.repos.messages.hasUnconsumedByChannelAgent(member.channelId, member.id)) {
      throw new AppError(409, 'PREFAB_BINDING_BUSY', '成员存在待处理消息，请等待消息消费后再修改 AgentPrefab 绑定')
    }
    if (frozenBindingMembers(createChannelSessionRepo(this.deps.db).listByChannel(member.channelId)).has(member.id)) {
      throw new AppError(409, 'PREFAB_BINDING_FROZEN', '会话或项目任务实例成员的绑定快照已冻结，不能修改')
    }
  }

  private async assertPrefabBindingChangeSafe(member: ChannelAgentRow): Promise<void> {
    try {
      const { getToolApprovals } = await import('../../agents/tool-approvals')
      if (getToolApprovals().listPending(member.id).length > 0) {
        throw new AppError(409, 'PREFAB_BINDING_BUSY', '成员存在待处理审批，请等待审批收敛后再修改 AgentPrefab 绑定')
      }
    }
    catch (err) {
      if (err instanceof AppError) throw err
      // Approval service may be absent in a reduced test/runtime build.
    }
    // This must remain after the asynchronous approval lookup. Callers perform
    // the SQL mutation synchronously after this resolves, with no further await.
    this.assertPrefabBindingChangeSafeSync(member)
  }

  /** 更新实例(name/harness/config/enabled);变更后卸载已装配运行时以重载 */
  async updateChannelAgent(
    instanceId: string,
    patch: { name?: string, harness?: string, config?: Record<string, unknown>, enabled?: number, prefabBindingJson?: string, expectedBindingVersion?: string },
    meta?: { channelId?: string, by?: string, reason?: string, actor?: SpawnActor },
  ): Promise<AgentInfo> {
    const m = this.deps.repos.channelAgents.findById(instanceId)
    if (!m) throw new AppError(404, 'NOT_FOUND', `实例不存在: ${instanceId}`)
    if (meta?.channelId && meta.channelId !== m.channelId) throw new AppError(404, 'NOT_FOUND', `实例不存在: ${instanceId}`)
    if (m.createdVia === 'session-agent-create' || this.isRetiredSessionAgent(m)) {
      throw new AppError(409, 'SESSION_RUNTIME_API_REQUIRED', '该成员只能在所属会话中管理')
    }
    // 活动会话的成员(lead clone / 导入 clone)不能从频道接口改名或停用:
    // 名册与运行时归属都按会话面管理,否则绕过会话覆盖造成 wire 期状态漂移。
    if (m.sessionId && activeSessionOfMember(createChannelSessionRepo(this.deps.db).listByChannel(m.channelId), m.id)) {
      throw new AppError(409, 'SESSION_RUNTIME_API_REQUIRED',
        '该成员属于活动会话：请在会话详情中管理成员；频道级接口不能修改会话实例')
    }
    const bindingChange = patch.prefabBindingJson !== undefined
    if (patch.prefabBindingJson) {
      if ((m.prefabBindingJson ?? '') !== '') {
        throw new AppError(409, 'PREFAB_ALREADY_BOUND', '成员已绑定 AgentPrefab；不允许替换绑定')
      }
      assertPrefabBindingActiveAtWrite(this.deps.db, patch.prefabBindingJson)
    }
    if (bindingChange) await this.assertPrefabBindingChangeSafe(m)
    const targetHarness = patch.harness ?? m.harness
    const currentConfig = parseJson<Record<string, unknown>>(m.configJson, {})
    // harness/config 变更时把 provider/model/effort 归一成目标引擎真实读取的键
    // （omp thinkingLevel / opencode variant+限定 model / pi thinking）。
    const changedProfile = Boolean(patch.harness && patch.harness !== m.harness)
      || (patch.config ? profileSelectionChanged(currentConfig, patch.config) : false)
    if (changedProfile) {
      // 活动会话的 clone：runtime 元数据必须走会话级覆盖（CAS + dry-run + 下一回合热切换）。
      // 直接改 clone 行会绕开会话覆盖并造成 wire 期冲突。
      const activeSession = activeSessionOfMember(createChannelSessionRepo(this.deps.db).listByChannel(m.channelId), m.id)
      if (activeSession) {
        throw new AppError(409, 'SESSION_RUNTIME_API_REQUIRED',
          `该成员属于活动会话（${activeSession.id.slice(0, 8)}）：请在会话详情「运行实例」中修改 harness/模型；直接改成员行会与会话覆盖冲突`)
      }
    }
    const nextConfig = changedProfile
      ? applyProfileToConfig(targetHarness, patch.config ?? currentConfig)
      : (patch.config ?? currentConfig)
    const effectivePatch = changedProfile ? { ...patch, config: nextConfig } : patch
    // provider/model/effort 目录成员校验（与会话 runtime 覆盖路径同一闸门）：
    // 目录外选择在落库前 409，目录不可用 503；不造新错误码。
    if (changedProfile) {
      const selectorText = (v: unknown): string | undefined => (typeof v === 'string' && v) ? v : undefined
      await assertModelCatalogAllowed(this.deps.db, m, {
        harness: targetHarness,
        provider: selectorText(nextConfig.provider),
        model: selectorText(nextConfig.model),
        effort: selectorText(nextConfig.effort),
      }, { catalogOf: this.deps.catalogOf })
    }
    assertSpawnConfigPatchAllowed(targetHarness, currentConfig, nextConfig, meta?.actor ?? { role: 'user' })
    if (patch.harness) assertHarnessUsable(patch.harness, nextConfig)
    if (patch.harness && patch.harness !== m.harness) {
      // 预检必须在事务之前：否则 PATCH 成功、下一回合装配才 409（旧实现的实际缺陷）。
      validateMemberHarnessChange(this.deps.db, m, patch.harness, nextConfig)
    }
    if (bindingChange) {
      const current = this.deps.repos.channelAgents.findById(instanceId)
      if (current) this.assertPrefabBindingChangeSafeSync(current)
    }
    const updated = withTransaction(this.deps.db, () => {
      const current = this.deps.repos.channelAgents.findById(instanceId)
      if (!current) throw new AppError(404, 'NOT_FOUND', `实例不存在: ${instanceId}`)
      if (meta?.channelId && meta.channelId !== current.channelId) throw new AppError(404, 'NOT_FOUND', `实例不存在: ${instanceId}`)
      if (current.createdVia === 'session-agent-create' || this.isRetiredSessionAgent(current)) {
        throw new AppError(409, 'SESSION_RUNTIME_API_REQUIRED', '该成员只能在所属会话中管理')
      }
      if (bindingChange) this.assertPrefabBindingChangeSafeSync(current)
      // Binding mutations have their own SQLite CAS. Never route them through the
      // generic member UPDATE, which would permit replacing a pinned revision.
      if (effectivePatch.prefabBindingJson !== undefined) {
        if (effectivePatch.prefabBindingJson) assertPrefabBindingActiveAtWrite(this.deps.db, effectivePatch.prefabBindingJson)
        this.deps.repos.channelAgents.setPrefabBinding(
          current.channelId,
          instanceId,
          effectivePatch.prefabBindingJson,
          effectivePatch.expectedBindingVersion,
        )
      }
      const memberPatch = effectivePatch.prefabBindingJson === undefined
        ? effectivePatch
        : { ...effectivePatch, prefabBindingJson: undefined }
      this.deps.repos.channelAgents.update(instanceId, memberPatch)
      return this.deps.repos.channelAgents.findById(instanceId)!
    })
    // No await between commit and stopAndDetach: its synchronous tombstone
    // prevents callers from re-wiring the pre-change runtime while it stops.
    const bindingStop = bindingChange && this.runtimeOf(updated.channelId, instanceId)
      ? this.stopAndDetach(updated.channelId, instanceId)
      : undefined
    if (bindingStop) await bindingStop
    else if (!bindingChange) await this.unloadAgent(updated.channelId, instanceId)
    this.notifyMember(updated.channelId, {
      op: 'updated',
      agentId: instanceId,
      name: updated.name,
      role: updated.role as 'lead' | 'worker',
      harness: updated.harness,
      enabled: updated.enabled,
      config: parseJson<Record<string, unknown>>(updated.configJson, {}),
      by: meta?.by ?? 'user',
      reason: meta?.reason,
    })
    return instanceToAgentInfo(updated)
  }

  private isRetiredSessionAgent(member: ChannelAgentRow): boolean {
    if (member.enabled !== 0 || !member.sessionId) return false
    const session = this.getChannelSession(member.sessionId)
    return !!session && session.channelId === member.channelId && session.instanceKind === 'manual'
      && !Object.values(parseJson<Record<string, string>>(session.memberMapJson, {})).includes(member.id)
  }

  protected assertRemovableChannelAgent(member: ChannelAgentRow): void {
    if (member.createdVia === 'session-agent-create' || this.isRetiredSessionAgent(member)) {
      throw new AppError(409, 'CHANNEL_AGENT_PROTECTED', '不能从频道删除会话成员或其历史身份')
    }
    if (member.agentKind === 'project_leader' || member.role === 'lead'
      || this.deps.repos.channels.findById(member.channelId)?.leadAgentId === member.id) {
      throw new AppError(409, 'CHANNEL_AGENT_PROTECTED', '不能从频道直接删除 lead 或项目 leader')
    }
    const sessions = createChannelSessionRepo(this.deps.db).listByChannel(member.channelId)
    if (isUnclosedSessionClone(sessions, member.id)) {
      throw new AppError(409, 'CHANNEL_AGENT_PROTECTED', '不能删除未关闭会话中的成员实例，请先关闭会话')
    }
  }

  /** 从 channel 移除实例(仅删实例,不删模板) */
  async removeAgentFromChannel(channelId: string, instanceId: string, meta?: { by?: string, reason?: string }): Promise<void> {
    const m = this.deps.repos.channelAgents.findByChannelAgent(channelId, instanceId)
    if (!m) return
    this.assertRemovableChannelAgent(m)
    await this.stopAndDetach(channelId, instanceId)
    const removed = withTransaction(this.deps.db, () => {
      const current = this.deps.repos.channelAgents.findByChannelAgent(channelId, instanceId)
      if (!current) return false
      this.assertRemovableChannelAgent(current)
      // 等运行时收尾，再于同一事务取消未消费投递和删除成员，避免重试或取消状态被收尾覆盖。
      this.chatMessageRepo.cancelPendingDeliveriesForAgent(channelId, instanceId)
      this.deps.repos.subscriptions.removeByAgent(channelId, instanceId)
      this.deps.repos.channelAgents.remove(channelId, instanceId)
      return true
    })
    if (!removed) return
    // 节点绑定由 JSON 存储，不参与 SQLite 事务；只清理这个实例的绑定，不动模板/其他成员。
    try {
      getAgentNodeBindingRepo().removeAgent(instanceId)
    }
    catch (err) {
      log.warn(`[workshop] 清理已删除实例 ${instanceId} 的节点绑定失败:`, err)
    }
    this.notifyMember(channelId, {
      op: 'removed',
      agentId: instanceId,
      name: m.name,
      role: m.role as 'lead' | 'worker',
      harness: m.harness,
      enabled: m.enabled,
      by: meta?.by ?? 'user',
      reason: meta?.reason,
    })
  }

  // ===== Lead 自主团队管理面(执行中扩容/调参/裁撤;工具桥 + 调度决策共用) =====

  // ===== P2 多会话（plan 2026-11-06-channel-multi-session-runtime-plan.md S1）=====

  /**
   * 创建会话：从频道基础成员克隆独立 agent 实例组（每 clone 一个独立 runtime/
   * mailbox/omp 进程），注册 channel_sessions 行。同 member 的会话间并行、
   * 会话内串行（execLock 按 runtime 成立）。
   */
  async createChannelSession(input: Partial<ChannelAgentCreationSource> & {
    channelId: string
    actor: { id: string, role: string }
    title?: string
    productId?: string
    /** 会话记忆策略(缺省 session):shared 允许写 line/global 经验 */
    memoryPolicy?: 'session' | 'shared'
    /** 会话共享可见性（2026-12-02；缺省 private） */
    visibility?: 'private' | 'channel'
    /** 会话类型：auto = 自动化入口复用会话（schedule/跨频道/A2A） */
    instanceKind?: 'manual' | 'task' | 'project' | 'auto'
    /** 用户选择的工作目录；仅 ordinary 会话可绑定，创建后不可改 */
    workProjectId?: string | null
    /** R33 工作区绑定（可选；存在性/归属/挂载由服务端校验，绑定单向不可改） */
    workspaceId?: string | null
  }): Promise<{ sessionId: string, title: string, channelMode: import('../../db/database/rows').ChannelMode, visibility: 'private' | 'channel', productId?: string, lineId?: string, bindingSnapshotHash?: string, bindingSnapshotRevision?: number, workProjectId?: string | null, workspaceId?: string | null, members: Array<{ baseAgentId: string, cloneId: string, name: string, role: string }> }> {
    const channel = this.deps.repos.channels.findById(input.channelId)
    if (!channel) throw new AppError(404, 'NOT_FOUND', `Channel 不存在: ${input.channelId}`)
    // 会话创建是频道成员能力（不必是频道 owner）：多用户共享会话的前提。
    this.requireChannelMember(input.channelId, input.actor)
    // R33 工作区绑定(B2):自动化会话(instance_kind=auto)不绑定工作区(始终跟随频道策略);
    // 其余会话在创建前完成服务端校验(workspace 存在 + owner 匹配 + 频道已挂载)。
    const explicitWorkspaceId = input.workspaceId ?? null
    if (explicitWorkspaceId) {
      if (input.instanceKind === 'auto') {
        throw new AppError(400, 'WORKSPACE_BINDING_UNSUPPORTED', '自动化会话不绑定工作区(始终跟随频道策略)')
      }
      this.assertWorkspaceChannelBinding(explicitWorkspaceId, input.channelId, input.actor.id)
    }
    // R34-05:未显式传 workspaceId 时回退频道唯一挂载工作区;多挂载/无挂载 fail-closed 留 null。
    const resolvedWorkspaceId = explicitWorkspaceId
      ?? (input.instanceKind === 'auto' ? null : this.resolveInheritedWorkspaceId(input.channelId))
    const channelMode = this.channelModeOf(input.channelId)
    const channelAgents = this.deps.repos.channelAgents.listByChannel(input.channelId)
    const bases = channelAgents.filter(isSessionCloneBaseMember)
    const bindingRepo = createChannelProductBindingRepo(this.deps.db)
    let bindingRevision = 0
    let snapshot: ReturnType<typeof createChannelSessionBindingSnapshot> | undefined
    let baseBindings: Array<{ agentId: string, bindings: Array<{ nodeId: string, kind: string, mode: string, tuning: unknown }> }> = []
    if (channelMode === 'production_line_integrated') {
      if (!input.productId) throw new AppError(400, 'SESSION_PRODUCT_REQUIRED', '集成产线会话必须选择已绑定产品')
      const boundProductIds = bindingRepo.listByChannel(input.channelId).map(binding => binding.productId)
      if (!boundProductIds.includes(input.productId)) {
        throw new AppError(403, 'SESSION_PRODUCT_NOT_BOUND', `产品 ${input.productId} 未绑定到当前 Channel`)
      }
      const product = getDcwProductRepo().byId(input.productId)
      if (!product || !product.lineId) throw new AppError(404, 'SESSION_PRODUCT_NOT_FOUND', `产品不存在或未绑定产线: ${input.productId}`)
      if (channel.lineId && channel.lineId !== product.lineId) throw new AppError(409, 'SESSION_PRODUCT_LINE_MISMATCH', '产品所属产线与 Channel 当前产线不一致')
      const allAgentBindings = getAgentNodeBindingRepo()
      baseBindings = bases.map(agent => ({ agentId: agent.id, bindings: allAgentBindings.byAgent(agent.id).map(binding => ({ nodeId: binding.nodeId, kind: binding.kind, mode: binding.mode, tuning: binding.tuning })) }))
      bindingRevision = bindingRepo.getRevision(input.channelId)
      snapshot = createChannelSessionBindingSnapshot({
        channelId: input.channelId,
        selectedProductId: input.productId,
        lineId: product.lineId,
        bindingRevision,
        boundProductIds,
        recipes: getDcwRecipeRepo().list().filter(recipe => recipe.productId === input.productId).map(recipe => ({ id: recipe.id, productId: recipe.productId, lineId: recipe.lineId, version: recipe.version ?? 1, params: recipe.params, daqWindows: recipe.daqWindows ?? [] })),
        agentBindings: baseBindings,
        executionProfile: { mode: executionModeOfChannel(input.channelId) },
      })
    }
    // 并发上限:每个会话克隆全部基础成员(各起独立 runtime/进程),无上限是资源放大器
    const limit = workshopSettings().max_active_sessions_per_channel
    const sessionRepo = createChannelSessionRepo(this.deps.db)
    const active = sessionRepo.listActive(input.channelId).length
    if (limit > 0 && active >= limit) {
      throw new AppError(429, 'SESSION_LIMIT', `该频道活动会话已达上限(${active}/${limit});请先关闭不用的会话,或调高 workshop.max_active_sessions_per_channel`)
    }
    const bindingRowsByAgent = Object.fromEntries(baseBindings.map(entry => [entry.agentId, entry.bindings]))
    const dataDir = this.deps.dataDir
    const ordinarySession = !input.instanceKind || input.instanceKind === 'manual' || input.instanceKind === 'auto'
    const workProjectId = input.workProjectId ?? null
    const visibility = workProjectId === null ? (input.visibility ?? 'private') : 'private'
    if (workProjectId !== null) {
      if (!ordinarySession) throw new AppError(400, 'WORK_PROJECT_UNSUPPORTED', 'Only conversation sessions can bind a work directory')
      const workProjectRepo = createSessionWorkProjectRepo(this.deps.db)
      const workProject = workProjectRepo.findById(workProjectId)
      if (!workProject) throw new AppError(404, 'WORK_PROJECT_NOT_FOUND', 'The selected work directory no longer exists')
      if (workProject.ownerId !== input.actor.id) {
        throw new AppError(403, 'WORK_PROJECT_FORBIDDEN', 'You can only use your own work directories')
      }
      requireAllowedStoredWorkProjectRoot(workProject.rootPath, dataDir)
      workProjectRepo.touch(workProjectId)
    }
    const eligibleForManagedDirectory = !workProjectId && !!dataDir && ordinarySession
      && isDefaultSessionChannelWorkspace(channel.workspace, channel.id)
      && !channelAgents.some(agent => agent.agentKind === 'project_leader')
    const hasProjectWorkspace = eligibleForManagedDirectory
      && this.deps.db.prepare(`SELECT 1 FROM projects WHERE office_channel_id = ?
        UNION ALL SELECT 1 FROM channel_sessions WHERE channel_id = ? AND instance_kind IN ('project', 'task') LIMIT 1`)
        .get(input.channelId, input.channelId)
    // Explicitly provision only new conversation sessions in default channel workspaces.
    const provisionWorkDirectory = dataDir && eligibleForManagedDirectory && !hasProjectWorkspace
      ? (channelId: string, sessionId: string) => provisionSessionWorkDirectory(dataDir, channelId, sessionId)
      : undefined
    const result = createChannelSession(
      {
        channelAgents: this.deps.repos.channelAgents as unknown as SessionCloneDeps['channelAgents'],
        tasks: this.getTaskEngine(),
        bindings: getAgentNodeBindingRepo(),
        bindingsSnapshot: bindingRowsByAgent,
        bindingSnapshot: snapshot,
        beforeCreate: () => {
          if (snapshot && bindingRepo.getRevision(input.channelId) !== bindingRevision) {
            throw new AppError(409, 'CHANNEL_PRODUCT_BINDING_STALE', 'Channel 产品绑定已变化，请刷新后重新创建会话')
          }
        },
        withTx: fn => withTransaction(this.deps.db, fn),
        provisionWorkDirectory,
        compensateSession: (sessionId) => {
          createChannelSessionRepo(this.deps.db).close(sessionId)
        },
        unloadAgent: (cid, iid) => this.unloadAgent(cid, iid),
        notify: (cid, payload) => this.notifyMember(cid, { ...payload, enabled: 1, by: 'session', reason: 'session create' }),
      },
      {
        channelId: input.channelId,
        actorId: input.actor.id,
        createdByKind: input.createdByKind,
        createdById: input.createdById,
        createdVia: input.createdVia,
        createdReason: input.createdReason,
        title: input.title,
        channelMode,
        productId: snapshot?.productId,
        lineId: snapshot?.lineId,
        bindingSnapshot: snapshot,
        bindingsSnapshot: bindingRowsByAgent,
        memoryPolicy: input.memoryPolicy,
        visibility,
        instanceKind: input.instanceKind,
        workProjectId,
        workspaceId: resolvedWorkspaceId,
        sessionRepo,
      },
    )
    // 创建者 = 会话 owner/active 成员（共享/邀请的起点；system/leader 非真实用户不落成员行）
    const actorId = String(input.actor.id ?? '')
    if (actorId && !['system', 'project', 'leader'].includes(actorId)) {
      createSessionMemberRepo(this.deps.db).ensureOwner(result.sessionId, actorId)
    }
    this.getSessionContextService().refresh(result.sessionId)
    const { recordOps } = await import('../../ops/ops')
    recordOps({
      actor: input.actor.id,
      actorName: 'owner',
      actorKind: 'user',
      action: 'channel.session.create',
      kind: 'system',
      targetKind: 'channel',
      targetId: input.channelId,
      summary: `创建会话 ${result.sessionId.slice(0, 8)}（克隆 ${result.members.length} 个成员实例）`,
      detail: { sessionId: result.sessionId, members: result.members },
    })
    return {
      ...result,
      channelMode,
      visibility,
      ...(workProjectId ? { workProjectId } : {}),
      ...(resolvedWorkspaceId ? { workspaceId: resolvedWorkspaceId } : {}),
      ...(snapshot ? { productId: snapshot.productId, lineId: snapshot.lineId, bindingSnapshotHash: snapshot.hash, bindingSnapshotRevision: snapshot.revision } : {}),
    }
  }

  // ===== 用户可选工作目录（2026-12-11）=====

  /** 当前用户登记的工作目录（新会话选择器与项目分组共用）。 */
  listSessionWorkProjects(actor: { id: string }): Array<{ id: string, name: string, rootPath: string, updatedAt: string, lastUsedAt: string | null }> {
    return createSessionWorkProjectRepo(this.deps.db).listOwned(actor.id).map(({ id, name, rootPath, updatedAt, lastUsedAt }) => ({ id, name, rootPath, updatedAt, lastUsedAt }))
  }

  /** 登记本机工作目录；路径 canonicalize 后按 owner+root 唯一。 */
  createSessionWorkProject(actor: { id: string }, input: { name?: string, path: string }): { id: string, name: string, rootPath: string } {
    const rootPath = requireRegistrableWorkProjectRoot(input.path, this.deps.dataDir)
    const repo = createSessionWorkProjectRepo(this.deps.db)
    if (repo.findByOwnerPath(actor.id, rootPath)) {
      throw new AppError(409, 'WORK_PROJECT_EXISTS', 'This folder is already registered')
    }
    const name = (input.name ?? '').trim().slice(0, 60) || basename(rootPath) || rootPath
    if (Buffer.byteLength(name, 'utf8') > 180) throw new AppError(400, 'WORK_PROJECT_NAME_INVALID', 'Work directory name is too long')
    const row = repo.create({ ownerId: actor.id, name, rootPath })
    return { id: row.id, name: row.name, rootPath: row.rootPath }
  }

  renameSessionWorkProject(actor: { id: string }, id: string, name: string): { id: string, name: string } {
    const clean = name.trim().slice(0, 60)
    if (!clean) throw new AppError(400, 'WORK_PROJECT_NAME_INVALID', 'Work directory name is required')
    const repo = createSessionWorkProjectRepo(this.deps.db)
    if (!repo.rename(actor.id, id, clean)) throw new AppError(404, 'WORK_PROJECT_NOT_FOUND', 'Work directory not found')
    return { id, name: clean }
  }

  deleteSessionWorkProject(actor: { id: string }, id: string): { deleted: true } {
    const repo = createSessionWorkProjectRepo(this.deps.db)
    const row = repo.findById(id)
    if (!row || row.ownerId !== actor.id) throw new AppError(404, 'WORK_PROJECT_NOT_FOUND', 'Work directory not found')
    const references = repo.references(id)
    if (references > 0) {
      throw new AppError(409, 'WORK_PROJECT_IN_USE', `This work directory is used by ${references} session(s); archive or delete them first`)
    }
    repo.remove(actor.id, id)
    return { deleted: true }
  }

  /** 会话摘要展示用的项目名（不暴露绝对路径）。 */
  sessionWorkProjectNameOf(id: string | null | undefined): string | null {
    if (!id) return null
    return createSessionWorkProjectRepo(this.deps.db).findById(id)?.name ?? null
  }

  /** 关闭会话：在飞任务按树取消 + clone 实例停用（runtime 卸载）+ 会话 closed（终态）。 */
  async closeChannelSession(input: {
    channelId: string
    sessionId: string
    actor: { id: string, role: string }
    reason?: string
  }): Promise<{ canceledTasks: number, clones: string[] }> {
    const channel = this.deps.repos.channels.findById(input.channelId)
    if (!channel) throw new AppError(404, 'NOT_FOUND', `Channel 不存在: ${input.channelId}`)
    this.requireSessionManageable(input.channelId, input.sessionId, input.actor)
    this.sessionLoops.stop(input.channelId, input.sessionId)
    const result = await closeChannelSession(
      {
        channelAgents: this.deps.repos.channelAgents as unknown as SessionCloneDeps['channelAgents'],
        tasks: this.getTaskEngine(),
        bindings: getAgentNodeBindingRepo(),
        unloadAgent: (cid, iid) => this.unloadAgent(cid, iid),
        // WP2：会话关闭走强制摘除（先摘索引再停机），绕过 idle/pending 闸门防僵尸克隆。
        stopAgentRuntime: (cid, iid) => this.stopAndDetach(cid, iid),
        // 取消任务只改状态；正在跑的 LLM 回合要显式打断，否则 clone 会继续烧预算。
        abortTask: (cid, iid, tid) => {
          this.runtimeOf(cid, iid)?.abortTask?.(tid)
        },
        // 已关闭会话的 clone 行停用（ensureAgentRuntime 另有会话 active 守卫兜底）。
        disableAgent: (_cid, iid) => {
          this.deps.repos.channelAgents.update(iid, { enabled: 0 })
        },
        notify: (cid, payload) => this.notifyMember(cid, { ...payload, by: 'session' }),
      },
      {
        channelId: input.channelId,
        sessionId: input.sessionId,
        actorId: input.actor.id,
        reason: input.reason ?? 'owner closed session',
        sessionRepo: createChannelSessionRepo(this.deps.db),
      },
    )
    this.getSessionContextService().refresh(input.sessionId)
    const { recordOps } = await import('../../ops/ops')
    recordOps({
      actor: input.actor.id,
      actorName: 'owner',
      actorKind: 'user',
      action: 'channel.session.close',
      kind: 'system',
      targetKind: 'channel',
      targetId: input.channelId,
      summary: `关闭会话 ${input.sessionId.slice(0, 8)}（取消在飞任务 ${result.canceledTasks} 个）`,
      detail: { sessionId: input.sessionId, canceledTasks: result.canceledTasks },
    })
    return result
  }

  /** 会话行必须存在且属于该频道（跨频道 sid → 404，避免按 id 越权读删）。 */
  protected requireSessionOfChannel(channelId: string, sessionId: string): ChannelSessionRow {
    const session = createChannelSessionRepo(this.deps.db).findById(sessionId)
    if (!session || session.channelId !== channelId) {
      throw new AppError(404, 'NOT_FOUND', `会话不存在: ${sessionId}`)
    }
    return session
  }

  /** 会话改名：只改展示标题（owner/admin；不改会话状态与派发链路）。 */
  async renameChannelSession(input: {
    channelId: string
    sessionId: string
    actor: { id: string, role: string }
    title: string
  }): Promise<{ sessionId: string, title: string }> {
    const channel = this.deps.repos.channels.findById(input.channelId)
    if (!channel) throw new AppError(404, 'NOT_FOUND', `Channel 不存在: ${input.channelId}`)
    this.requireSessionManageable(input.channelId, input.sessionId, input.actor)
    const session = this.requireSessionOfChannel(input.channelId, input.sessionId)
    if (session.instanceKind !== 'manual') {
      throw new AppError(409, 'SESSION_MANAGED', '项目/任务会话由项目生命周期管理，不能改名')
    }
    const title = String(input.title ?? '').trim()
    if (!title) throw new AppError(400, 'SESSION_TITLE_REQUIRED', '会话名称不能为空')
    if (title.length > 120) throw new AppError(400, 'SESSION_TITLE_TOO_LONG', '会话名称不能超过 120 个字符')
    if (!createChannelSessionRepo(this.deps.db).rename(input.sessionId, title)) {
      throw new AppError(404, 'NOT_FOUND', `会话不存在: ${input.sessionId}`)
    }
    const { recordOps } = await import('../../ops/ops')
    recordOps({
      actor: input.actor.id,
      actorName: 'owner',
      actorKind: 'user',
      action: 'channel.session.rename',
      kind: 'system',
      targetKind: 'channel',
      targetId: input.channelId,
      summary: `会话改名 ${input.sessionId.slice(0, 8)} → ${title}`,
      detail: { sessionId: input.sessionId, title },
    })
    return { sessionId: input.sessionId, title }
  }

  /**
   * 归档会话：手工会话专属。active/closing 先走既有 close 级联（取消在飞任务 +
   * 停用全部 clone），再写 archived_at；重复归档幂等。
   */
  async archiveChannelSession(input: {
    channelId: string
    sessionId: string
    actor: { id: string, role: string }
  }): Promise<{ archived: true, archivedAt: string, canceledTasks: number, clones: string[] }> {
    const channel = this.deps.repos.channels.findById(input.channelId)
    if (!channel) throw new AppError(404, 'NOT_FOUND', `Channel 不存在: ${input.channelId}`)
    this.requireSessionManageable(input.channelId, input.sessionId, input.actor)
    const session = this.requireSessionOfChannel(input.channelId, input.sessionId)
    if (session.instanceKind !== 'manual') {
      throw new AppError(409, 'SESSION_MANAGED', '项目/任务会话由项目生命周期管理，不能归档')
    }
    if (session.archivedAt) {
      return { archived: true, archivedAt: session.archivedAt, canceledTasks: 0, clones: [] }
    }
    let canceledTasks = 0
    if (session.status !== 'closed') {
      const closed = await this.closeChannelSession({
        channelId: input.channelId,
        sessionId: input.sessionId,
        actor: input.actor,
        reason: 'owner archived session',
      })
      canceledTasks = closed.canceledTasks
    }
    // 并发 close 在飞时 closeChannelSession 会立即返回(不等待),不能据此写 archived_at：
    // 有界等待事务对账收敛到 closed；仍 closing 则拒绝归档，避免 archived+closing 半态。
    const sessionRepo = createChannelSessionRepo(this.deps.db)
    let latest = sessionRepo.findById(input.sessionId)
    for (let i = 0; latest && latest.status !== 'closed' && i < 100; i += 1) {
      await new Promise(resolve => setTimeout(resolve, 100))
      latest = sessionRepo.findById(input.sessionId)
    }
    if (!latest) throw new AppError(404, 'NOT_FOUND', `会话不存在: ${input.sessionId}`)
    if (latest.status !== 'closed') {
      throw new AppError(409, 'SESSION_CLOSING', '会话正在关闭，请稍后重试归档')
    }
    const clones = cloneIdsOf(latest.memberMapJson)
    const archivedAt = new Date().toISOString()
    if (!sessionRepo.setArchived(input.sessionId, archivedAt)) {
      throw new AppError(404, 'NOT_FOUND', `会话不存在: ${input.sessionId}`)
    }
    const { recordOps } = await import('../../ops/ops')
    recordOps({
      actor: input.actor.id,
      actorName: 'owner',
      actorKind: 'user',
      action: 'channel.session.archive',
      kind: 'system',
      targetKind: 'channel',
      targetId: input.channelId,
      summary: `归档会话 ${input.sessionId.slice(0, 8)}（取消在飞任务 ${canceledTasks} 个）`,
      detail: { sessionId: input.sessionId, canceledTasks },
    })
    return { archived: true, archivedAt, canceledTasks, clones }
  }

  /** 恢复已归档会话：回到普通清单（closed 状态保持，不自动重开运行时）。 */
  async restoreChannelSession(input: {
    channelId: string
    sessionId: string
    actor: { id: string, role: string }
  }): Promise<{ restored: true, already: boolean }> {
    const channel = this.deps.repos.channels.findById(input.channelId)
    if (!channel) throw new AppError(404, 'NOT_FOUND', `Channel 不存在: ${input.channelId}`)
    this.requireSessionManageable(input.channelId, input.sessionId, input.actor)
    const session = this.requireSessionOfChannel(input.channelId, input.sessionId)
    if (session.instanceKind !== 'manual') {
      throw new AppError(409, 'SESSION_MANAGED', '项目/任务会话由项目生命周期管理，不能恢复归档')
    }
    if (!session.archivedAt) return { restored: true, already: true }
    if (!createChannelSessionRepo(this.deps.db).setArchived(input.sessionId, null)) {
      throw new AppError(404, 'NOT_FOUND', `会话不存在: ${input.sessionId}`)
    }
    const { recordOps } = await import('../../ops/ops')
    recordOps({
      actor: input.actor.id,
      actorName: 'owner',
      actorKind: 'user',
      action: 'channel.session.restore',
      kind: 'system',
      targetKind: 'channel',
      targetId: input.channelId,
      summary: `恢复会话 ${input.sessionId.slice(0, 8)}`,
      detail: { sessionId: input.sessionId },
    })
    return { restored: true, already: false }
  }

  /**
   * 恢复归档会话并继续使用（2026-12-11）：清除归档 + closed → active，
   * 重新启用会话 clone。运行时在下一回合按需装配，不在这里提前拉起进程。
   */
  async reopenChannelSession(input: {
    channelId: string
    sessionId: string
    actor: { id: string, role: string }
  }): Promise<{ reopened: true, already: boolean }> {
    const channel = this.deps.repos.channels.findById(input.channelId)
    if (!channel) throw new AppError(404, 'NOT_FOUND', `Channel 不存在: ${input.channelId}`)
    this.requireSessionManageable(input.channelId, input.sessionId, input.actor)
    const session = this.requireSessionOfChannel(input.channelId, input.sessionId)
    if (session.instanceKind !== 'manual') {
      throw new AppError(409, 'SESSION_MANAGED', '项目/任务会话由项目生命周期管理，不能重新打开')
    }
    const repo = createChannelSessionRepo(this.deps.db)
    if (session.status === 'active') {
      if (session.archivedAt) repo.setArchived(input.sessionId, null)
      return { reopened: true, already: true }
    }
    if (session.status !== 'closed') throw new AppError(409, 'SESSION_NOT_REOPENABLE', '关闭中的会话不能重新打开')
    const clones = Object.values(parseJson<Record<string, string>>(session.memberMapJson, {}))
    for (const cloneId of clones) this.deps.repos.channelAgents.update(cloneId, { enabled: 1 })
    if (!repo.reopen(input.sessionId)) throw new AppError(409, 'SESSION_NOT_REOPENABLE', '会话状态已变化，请刷新后重试')
    if (session.archivedAt) repo.setArchived(input.sessionId, null)
    this.getSessionContextService().refresh(input.sessionId)
    const { recordOps } = await import('../../ops/ops')
    recordOps({
      actor: input.actor.id,
      actorName: 'owner',
      actorKind: 'user',
      action: 'channel.session.reopen',
      kind: 'system',
      targetKind: 'channel',
      targetId: input.channelId,
      summary: `重新打开会话 ${input.sessionId.slice(0, 8)}`,
      detail: { sessionId: input.sessionId, clones },
    })
    return { reopened: true, already: false }
  }

  /**
   * 永久删除已归档会话：停摘残留运行时 → 事务级联清理 DB（会话/克隆/消息/任务/记忆）
   * → 清理 agent-node-bindings.json 持久层。不可恢复，调用方必须已二次确认。
   */
  async purgeChannelSession(input: {
    channelId: string
    sessionId: string
    actor: { id: string, role: string }
  }): Promise<SessionPurgeCounts & { clones: number }> {
    const channel = this.deps.repos.channels.findById(input.channelId)
    if (!channel) throw new AppError(404, 'NOT_FOUND', `Channel 不存在: ${input.channelId}`)
    this.requireSessionManageable(input.channelId, input.sessionId, input.actor)
    const session = this.requireSessionOfChannel(input.channelId, input.sessionId)
    // 先验闸门再停摘：未归档/未关闭/项目会话的 409 必须是纯拒绝，不能顺手停掉在跑运行时。
    assertSessionPurgeable(session)
    const clones = cloneIdsOf(session.memberMapJson)

    // 防御性摘除：已关闭会话的运行时理论上已卸载，但绝不能让清理后的进程继续持有旧信箱。
    for (const cloneId of clones) {
      await this.stopAndDetach(input.channelId, cloneId)
    }
    const counts = purgeArchivedSessionData(this.deps.db, session)

    // JSON 持久层不参与 SQLite 事务：DB 已提交后再清理；失败只留孤儿绑定，不复活会话。
    try {
      const bindings = getAgentNodeBindingRepo()
      for (const cloneId of clones) bindings.removeAgent(cloneId)
    }
    catch (err) {
      log.warn(`[workshop] 清理已删除会话 ${input.sessionId.slice(0, 8)} 的节点绑定失败:`, err)
    }

    // 进程内内核的会话文件同样不参与 SQLite 事务：DB 提交后清理，失败只留孤儿目录。
    try {
      const { removeAwPiKernelSessions } = await import('../../agents/aw-pi-agent/kernel/session-store')
      removeAwPiKernelSessions(clones)
    }
    catch (err) {
      log.warn(`[workshop] 清理已删除会话 ${input.sessionId.slice(0, 8)} 的内核会话失败:`, err)
    }

    const { recordOps } = await import('../../ops/ops')
    recordOps({
      actor: input.actor.id,
      actorName: 'owner',
      actorKind: 'user',
      action: 'channel.session.purge',
      kind: 'system',
      targetKind: 'channel',
      targetId: input.channelId,
      summary: `永久删除归档会话 ${input.sessionId.slice(0, 8)}`,
      detail: { sessionId: input.sessionId, ...counts },
    })
    return { ...counts, clones: clones.length }
  }

  /** 当前用户可见（owner/admin）的已归档会话，按归档时间倒序。 */
  listArchivedSessions(actor: { id: string, role: string }): Array<ChannelSessionRow & { channelName: string }> {
    const sessions = createChannelSessionRepo(this.deps.db)
    const visible = this.listChannelsVisibleTo(actor)
    const archivedTime = (value: string | null): number => {
      const parsed = value ? Date.parse(value) : Number.NaN
      return Number.isFinite(parsed) ? parsed : 0
    }
    return visible
      .flatMap((channel) => {
        const canSeeManaged = actor.role === 'admin' || channel.ownerUserId === actor.id
        return sessions.listArchivedByChannel(channel.id)
          .filter(session => isWorkProjectSession(session)
            ? workProjectSessionOwner(this.deps.db, session) === actor.id
            : canSeeManaged)
          .map(session => ({ ...session, visibility: isWorkProjectSession(session) ? 'private' as const : session.visibility, channelName: channel.name }))
      })
      .sort((a, b) => archivedTime(b.archivedAt) - archivedTime(a.archivedAt))
  }

  /** 会话清单（含每会话成员映射）。 */
  listChannelSessions(channelId: string): ChannelSessionRow[] {
    return createChannelSessionRepo(this.deps.db).listByChannel(channelId)
  }

  /**
   * 启动对账:补齐上次进程在关闭级联中途退出留下的 closing 会话。
   * 由 workshop 插件在装配完成、开始服务请求前同步调用;幂等。
   * @returns 本次收敛为 closed 的会话数
   */
  reconcileInterruptedSessions(): number {
    const terminal = new Set(['COMPLETED', 'FAILED', 'CANCELED', 'SUPERSEDED'])
    const closed = reconcileClosingSessions(
      createChannelSessionRepo(this.deps.db),
      (_channelId, cloneId) => {
        this.deps.repos.channelAgents.update(cloneId, { enabled: 0 })
      },
      (channelId, cloneIds) => {
        // 级联中途退出时可能仍有任务挂在 clone 上;仅停用成员不会让这些任务收口。
        const set = new Set(cloneIds)
        const engine = this.getTaskEngine()
        for (const task of engine.list(channelId)) {
          if (!set.has(String(task.assigneeId ?? '')) || terminal.has(task.state)) continue
          engine.cancelTree(task.id, 'system', 'SESSION_CLOSE_RECOVERED')
        }
      },
    )
    if (closed > 0) console.log(`[workshop] 启动对账:补齐 ${closed} 个中断的会话关闭`)
    return closed
  }

  /** 会话详情（不存在 → undefined）。 */
  getChannelSession(sessionId: string): ChannelSessionRow | undefined {
    return createChannelSessionRepo(this.deps.db).findById(sessionId)
  }

  private canManageSessionRuntime(channelId: string, sessionId: string, user: ActingUser): boolean {
    try {
      this.requireSessionManageable(channelId, sessionId, user)
      return true
    }
    catch (err) {
      if (!(err instanceof AppError) || err.status !== 403) throw err
      return false
    }
  }

  /** 会话 runtime 对象列表；能否修改取决于实例归属，团队结构管理仍有独立限制。 */
  listSessionRuntime(channelId: string, sessionId: string, user: ActingUser): SessionRuntimeView[] {
    this.requireSessionReadable(channelId, sessionId, user)
    const views = createSessionRuntimeService(this.deps.db, { toolSurface: harnessToolSurface }).list(channelId, sessionId)
    if (this.canManageSessionRuntime(channelId, sessionId, user)) return views
    return views.map(runtime => ({ ...runtime, manageable: false, teamManageable: false, editableFields: [] }))
  }

  getSessionRuntime(channelId: string, sessionId: string, agentId: string, user: ActingUser): SessionRuntimeView {
    this.requireSessionReadable(channelId, sessionId, user)
    const runtime = createSessionRuntimeService(this.deps.db, { toolSurface: harnessToolSurface }).get(channelId, sessionId, agentId)
    return this.canManageSessionRuntime(channelId, sessionId, user)
      ? runtime
      : { ...runtime, manageable: false, teamManageable: false, editableFields: [] }
  }

  getSessionRuntimeContext(channelId: string, sessionId: string, agentId: string, user: ActingUser) {
    const { harness } = this.getSessionRuntime(channelId, sessionId, agentId, user)
    const snapshot = this.runtimeOf(channelId, agentId)?.getContextSnapshot(sessionId)
    return snapshot ?? {
      agentId,
      harness,
      capabilities: { contextStats: HARNESS_REGISTRY[harness]?.capabilities.contextStats ?? false, compact: false },
      context: null,
    }
  }

  async compactSessionRuntimeContext(channelId: string, sessionId: string, agentId: string, user: ActingUser) {
    const session = this.requireSessionReadable(channelId, sessionId, user)
    const member = createSessionMemberRepo(this.deps.db).find(sessionId, user.id)
    if (member?.status !== 'active' && user.role !== 'admin' && session.createdBy !== user.id
      && this.requireChannelRow(channelId).ownerUserId !== user.id) {
      if (session.visibility === 'channel' && session.status === 'active') {
        throw new AppError(409, 'SESSION_JOIN_REQUIRED', '请先加入会话再压缩上下文')
      }
      throw new AppError(403, 'SESSION_FORBIDDEN', '只有会话成员可以压缩上下文')
    }
    if (session.status !== 'active') {
      throw new AppError(409, 'SESSION_CLOSED', '会话已关闭，不能压缩上下文')
    }
    // Only the clone of this session may be compacted, never a primary or another session's agent.
    const view = createSessionRuntimeService(this.deps.db).get(channelId, sessionId, agentId)
    const runtime = this.runtimeOf(channelId, agentId)
    if (!view.enabled || !runtime) {
      throw new AppError(409, 'CONTEXT_UNAVAILABLE', '当前会话运行实例不可用')
    }
    return runtime.compactSessionContext(sessionId)
  }

  /**
   * 修改该会话独立 runtime 的元数据（harness/provider/model/effort/runtimePrompt/prefab）。
   * 持久化 revision CAS；下一次开始的执行使用新配置，已开始的回合不打断。
   */
  async updateSessionRuntime(
    channelId: string,
    sessionId: string,
    agentId: string,
    input: { expectedRevision: number, reset?: boolean, overrides?: unknown },
    user: ActingUser & { name?: string },
  ): Promise<SessionRuntimeView> {
    this.requireSessionManageable(channelId, sessionId, user)
    const runtimeService = createSessionRuntimeService(this.deps.db, { toolSurface: harnessToolSurface })
    const before = runtimeService.get(channelId, sessionId, agentId)
    const view = await runtimeService.update({
      channelId,
      sessionId,
      agentId,
      expectedRevision: input.expectedRevision,
      reset: input.reset,
      overrides: input.overrides,
      actor: { id: user.id, role: user.role },
    })
    const changedKeys = input.reset === true
      ? ['reset']
      : Object.keys((input.overrides ?? {}) as Record<string, unknown>)
    try {
      const { recordOps } = await import('../../ops/ops')
      recordOps({
        actor: user.id,
        actorName: user.name ?? '',
        actorKind: 'user',
        action: input.reset === true ? 'channel.session.runtime.reset' : 'channel.session.runtime.update',
        kind: 'manual',
        targetKind: 'session_runtime',
        targetId: view.runtimeObjectId,
        lineId: '',
        summary: `${input.reset === true ? '重置' : '修改'}会话 runtime「${view.name}」(${view.runtimeObjectId.slice(0, 8)}) revision ${view.revision}`,
        detail: {
          sessionId,
          agentId,
          revision: view.revision,
          changedKeys,
          before: {
            harness: before.harness,
            provider: before.effective.provider ?? null,
            model: before.effective.model ?? null,
            effort: before.effective.effort ?? null,
            runtimePromptLength: before.effective.runtimePrompt?.length ?? 0,
            prefabId: before.effective.prefab?.prefabId ?? null,
            prefabRevision: before.effective.prefab?.revision ?? null,
            revision: before.revision,
          },
          after: {
            harness: view.harness,
            provider: view.effective.provider ?? null,
            model: view.effective.model ?? null,
            effort: view.effective.effort ?? null,
            runtimePromptLength: view.effective.runtimePrompt?.length ?? 0,
            prefabId: view.effective.prefab?.prefabId ?? null,
            prefabRevision: view.effective.prefab?.revision ?? null,
            revision: view.revision,
          },
        },
      })
    }
    catch (err) {
      // 审计面失败不改变已提交的 runtime 覆盖；留错误日志供运维补记。
      log.error('[session-runtime] 审计写入失败:', err)
    }
    return view
  }

  private requireEditableSessionTeam(channelId: string, sessionId: string, user: ActingUser): ChannelSessionRow {
    const session = this.requireSessionManageable(channelId, sessionId, user)
    if (session.instanceKind !== 'manual') throw new AppError(409, 'SESSION_MANAGED', '仅手工会话可管理运行成员')
    if (session.status !== 'active' || session.archivedAt) {
      throw new AppError(409, 'SESSION_NOT_ACTIVE', '会话未处于活动状态，不能管理运行成员')
    }
    const { lineId } = this.requireChannelRow(channelId)
    if (lineId) requireLineMode({ id: user.id, role: user.role ?? 'user' }, lineId, 'readonly')
    return session
  }

  listSessionWorkerSources(channelId: string, sessionId: string, user: ActingUser): SessionWorkerSources {
    const session = this.requireEditableSessionTeam(channelId, sessionId, user)
    const memberMap = parseJson<Record<string, string>>(session.memberMapJson, {})
    const currentWorkers = this.deps.repos.channelAgents.listByChannel(channelId)
      .filter(worker => this.isWorkerTemplateSource(worker) && !Object.hasOwn(memberMap, worker.id))
      .map(({ id, name, harness }) => ({ id, name, harness }))
    const templates = (user.role === 'admin' ? this.deps.repos.agents.list() : this.deps.repos.agents.listVisible(user.id))
      .filter((template) => {
        if (template.enabled !== 1) return false
        try {
          this.validatedSessionWorkerTemplateConfig(template, user)
          return true
        }
        catch (err) {
          // Skip templates that creation would reject, without exposing the reason in discovery.
          if (err instanceof AppError) return false
          throw err
        }
      })
      .map(({ id, name, harness }) => ({ id, name, harness }))
    const byId = new Map(templates.map(template => [template.id, template]))
    const channels = this.listChannelsVisibleTo(user)
    const channelWorkers: SessionWorkerSources['channelWorkers'] = []
    for (const channel of channels) {
      if (channel.id === channelId || channel.ownerUserId === null || (user.role !== 'admin' && user.id !== channel.ownerUserId)) continue
      for (const worker of this.deps.repos.channelAgents.listByChannel(channel.id)) {
        const template = worker.templateId ? byId.get(worker.templateId) : undefined
        if (!template || !this.isWorkerTemplateSource(worker)) continue
        channelWorkers.push({ channelId: channel.id, channelName: channel.name, workerId: worker.id, workerName: worker.name, template })
      }
    }
    return { currentWorkers, templates, channelWorkers }
  }

  private isWorkerTemplateSource(worker: ChannelAgentRow): boolean {
    return worker.enabled === 1 && worker.role === 'worker' && !worker.sessionId && isSessionCloneBaseMember(worker)
  }

  private validatedSessionWorkerTemplateConfig(template: AgentRow, user: ActingUser): Record<string, unknown> {
    const { harness } = template
    const config = applyProfileToConfig(harness, parseJson<Record<string, unknown>>(template.configJson, {}))
    assertSpawnConfigAllowed(harness, config, user)
    assertHarnessUsable(harness, config)
    return config
  }

  /** Import a local base member or create an independent session worker. */
  async addSessionAgent(
    channelId: string,
    sessionId: string,
    input: AddSessionAgentInput,
    user: ActingUser & { name?: string },
  ): Promise<{ member: { baseAgentId: string | null, cloneId: string, name: string, role: 'worker' }, runtime: SessionRuntimeView }> {
    const session = this.requireEditableSessionTeam(channelId, sessionId, user)
    const map = parseJson<Record<string, string>>(session.memberMapJson, {})
    const members = this.deps.repos.channelAgents.listByChannel(channelId)
    let base: ChannelAgentRow | undefined
    let name: string
    let harness: string
    let config: Record<string, unknown>
    if ('templateId' in input) {
      const template = this.deps.repos.agents.findById(input.templateId)
      if (!template) throw new AppError(404, 'NOT_FOUND', 'Worker 模板不存在')
      this.requireTemplateReadable(template, user, 'Worker 模板')
      if (template.enabled !== 1) throw new AppError(409, 'AGENT_DISABLED', 'Worker 模板已停用')
      if (input.source) {
        const sourceChannel = this.requireChannelOwner(input.source.channelId, user)
        if (sourceChannel.lineId) requireLineMode({ id: user.id, role: user.role ?? 'user' }, sourceChannel.lineId, 'readonly')
        const worker = this.deps.repos.channelAgents.findByChannelAgent(sourceChannel.id, input.source.workerId)
        if (sourceChannel.id === channelId || !worker || !this.isWorkerTemplateSource(worker) || worker.templateId !== template.id) {
          throw new AppError(409, 'SESSION_WORKER_SOURCE_CHANGED', '来源 Worker 或其模板已变更，请刷新后重试')
        }
      }
      name = template.name
      harness = template.harness
      config = this.validatedSessionWorkerTemplateConfig(template, user)
    }
    else if ('baseAgentId' in input) {
      base = members.find(member => member.id === input.baseAgentId)
      if (!base) throw new AppError(404, 'NOT_FOUND', `基础成员不存在: ${input.baseAgentId}`)
      if (base.enabled !== 1) throw new AppError(409, 'AGENT_DISABLED', '基础成员已停用，不能追加到会话')
      if (base.sessionId || !isSessionCloneBaseMember(base)) {
        throw new AppError(409, 'SESSION_AGENT_INVALID', '只能追加频道基础 lead/worker，不能追加项目 leader 或既有 session clone')
      }
      if (Object.hasOwn(map, base.id)) {
        throw new AppError(409, 'SESSION_AGENT_EXISTS', `基础成员「${base.name}」已在当前会话中`)
      }
      name = base.name
      harness = base.harness
      config = parseJson<Record<string, unknown>>(base.configJson ?? '{}', {})
      assertPrefabBindingActiveAtWrite(this.deps.db, base.prefabBindingJson ?? '')
    }
    else {
      name = input.create.name.trim()
      if (!name || name.length > 100 || name.includes(SESSION_MARKER) || name.includes('\0') || /[\r\n]/u.test(name)) {
        throw new AppError(400, 'VALIDATION_ERROR', '会话成员名称不合法')
      }
      const cloneIds = new Set(Object.values(map))
      const roster = members.filter(member => cloneIds.has(member.id) && member.enabled === 1
        && (!member.sessionId || member.sessionId === sessionId))
      const leadId = this.requireChannelRow(channelId).leadAgentId
      const lead = roster.find(member => member.sessionRole === 'lead' || (leadId && map[leadId] === member.id))
      harness = input.create.harness ?? lead?.harness ?? roster[0]?.harness ?? DEFAULT_HARNESS_ID
      if (!Object.hasOwn(HARNESS_REGISTRY, harness)) {
        throw new AppError(400, 'UNKNOWN_HARNESS', '请选择可用的 harness')
      }
      // Inherit the harness selection, not another agent's launch config, prompts or bindings.
      config = {}
      assertHarnessUsable(harness, config)
    }
    const prefix = `${name}${SESSION_MARKER}`
    let seq = 1
    for (const member of members) {
      if (!member.name.startsWith(prefix)) continue
      const used = Number(member.name.slice(prefix.length))
      if (Number.isSafeInteger(used) && used >= seq) seq = used + 1
    }
    const sessionRepo = createChannelSessionRepo(this.deps.db)
    const clone = withTransaction(this.deps.db, () => {
      const row = this.deps.repos.channelAgents.create({
        channelId,
        // Session Workers route by instance ID. A template alias is reserved for channel deployments.
        templateId: null,
        name: `${prefix}${seq}`,
        harness,
        config,
        prefabBindingJson: base?.prefabBindingJson ?? '',
        role: 'worker',
        sessionId,
        cloneOfAgentId: base?.id ?? null,
        sessionRole: base?.role === 'lead' ? 'lead' : 'worker',
        createdByKind: 'user',
        createdById: user.id,
        createdVia: base ? 'session-agent-add' : 'session-agent-create',
        createdReason: `session ${sessionId}`,
      })
      // For a locally created worker there is no base; the clone's own ID is the map key.
      if (!sessionRepo.setMemberMap(sessionId, { ...map, [base?.id ?? row.id]: row.id })) {
        throw new AppError(404, 'NOT_FOUND', `会话不存在: ${sessionId}`)
      }
      return row
    })
    if (base && session.channelMode !== 'generic') {
      const bindingRepo = getAgentNodeBindingRepo()
      try {
        for (const binding of bindingRepo.byAgent(base.id)) bindingRepo.bind(clone.id, binding.nodeId, binding.kind, binding.mode, binding.tuning)
      }
      catch (err) {
        try {
          bindingRepo.removeAgent(clone.id)
        }
        catch { /* best-effort */ }
        withTransaction(this.deps.db, () => {
          sessionRepo.setMemberMap(sessionId, map)
          this.deps.repos.channelAgents.remove(channelId, clone.id)
        })
        throw err
      }
    }
    this.notifyMember(channelId, {
      op: 'added',
      agentId: clone.id,
      name: clone.name,
      role: 'worker',
      harness: clone.harness,
      enabled: 1,
      config,
      by: user.id,
      reason: `session ${sessionId} add worker`,
      sessionId,
    })
    const runtime = createSessionRuntimeService(this.deps.db, { toolSurface: harnessToolSurface })
      .get(channelId, sessionId, clone.id)
    return { member: { baseAgentId: base?.id ?? null, cloneId: clone.id, name: clone.name, role: 'worker' }, runtime }
  }

  /** 从活动手工会话移除一个 worker clone（lead 不可移除；有未终态任务时拒绝）。 */
  async removeSessionAgent(
    channelId: string,
    sessionId: string,
    cloneId: string,
    user: ActingUser,
  ): Promise<{ removed: boolean, cloneId: string }> {
    this.requireEditableSessionTeam(channelId, sessionId, user)
    const pendingApprovals = await this.hasPendingApprovals([cloneId])
    const session = this.requireEditableSessionTeam(channelId, sessionId, user)
    const map = parseJson<Record<string, string>>(session.memberMapJson, {})
    const keys = Object.keys(map).filter(key => map[key] === cloneId)
    const row = this.deps.repos.channelAgents.findByChannelAgent(channelId, cloneId)
    if (keys.length !== 1 || !row || (row.sessionId ? row.sessionId !== sessionId : !row.name.includes(SESSION_MARKER))) {
      throw new AppError(404, 'NOT_FOUND', 'clone 不属于该会话')
    }
    const sessions = createChannelSessionRepo(this.deps.db)
    if (isUnclosedSessionClone(sessions.listByChannel(channelId).filter(s => s.id !== sessionId), cloneId)) {
      throw new AppError(409, 'SESSION_AGENT_INVALID', 'clone 被多个会话引用')
    }
    const channel = this.requireChannelRow(channelId)
    if (row.role === 'lead' || row.sessionRole === 'lead' || (channel.leadAgentId && map[channel.leadAgentId] === cloneId)) {
      throw new AppError(409, 'SESSION_LEAD_UNDELETABLE', '会话 Lead 不可移除')
    }
    const terminal = new Set(['COMPLETED', 'FAILED', 'CANCELED', 'SUPERSEDED'])
    // Check current work and retire the membership without an await in between.
    withTransaction(this.deps.db, () => {
      if (pendingApprovals || this.runtimeOf(channelId, cloneId)?.hasActiveExecution() || this.hasPendingInbox(channelId, [cloneId])
        || this.chatMessageRepo.hasPendingDeliveryForAgent(channelId, cloneId)) {
        throw new AppError(409, 'SESSION_AGENT_BUSY', 'clone 正在运行或有待处理投递')
      }
      const openTask = this.getTaskEngine().list(channelId)
        .find(task => task.assigneeId === cloneId && !terminal.has(task.state))
      if (openTask) throw new AppError(409, 'SESSION_AGENT_BUSY', `clone 仍有未终态任务：${openTask.title}`)
      const next = Object.fromEntries(Object.entries(map).filter(([, id]) => id !== cloneId))
      // Legacy timeline reads infer scope from current membership. Stamp unstamped
      // history before unmapping; never change any already-scoped message or task.
      this.deps.db.prepare(`UPDATE messages SET session_id = ?
        WHERE channel_id = ? AND COALESCE(session_id, '') = '' AND (from_agent_id = ? OR to_agent_id = ?)`)
        .run(sessionId, channelId, cloneId, cloneId)
      this.deps.db.prepare(`UPDATE tasks SET session_id = ?
        WHERE channel_id = ? AND COALESCE(session_id, '') = '' AND assignee_id = ?`)
        .run(sessionId, channelId, cloneId)
      if (!sessions.setMemberMap(sessionId, next)) throw new AppError(404, 'NOT_FOUND', '会话不存在')
      if (!row.sessionId) {
        this.deps.repos.channelAgents.setSessionScope(channelId, [{ cloneId, baseAgentId: keys[0]!, role: 'worker' }], sessionId)
      }
      this.deps.repos.channelAgents.update(cloneId, { enabled: 0 })
    })
    const stopped = this.stopAndDetach(channelId, cloneId)
    this.notifyMember(channelId, {
      op: 'removed',
      agentId: cloneId,
      name: row.name,
      role: 'worker',
      harness: row.harness,
      enabled: 0,
      by: user.id,
      reason: `session ${sessionId} remove worker`,
      sessionId,
    })
    this.getSessionContextService().refresh(sessionId)
    await stopped
    return { removed: true, cloneId }
  }

  /**
   * 人类在会话内收口任务：
   * - complete：先取消未终态子树（人工完成语义），再直接 transition COMPLETED（绕过 agent 证据门）；
   * - terminate：取消整棵任务树（含 root），中断运行时并让 HITL 失效。
   * 权限走会话 manage（session owner/频道 owner/admin），不是频道 owner 独占。
   */
  async resolveSessionTask(
    channelId: string,
    sessionId: string,
    taskId: string,
    input: { action: 'complete' | 'terminate', note: string },
    user: ActingUser & { name?: string },
  ): Promise<WorkspaceTask> {
    this.requireSessionManageable(channelId, sessionId, user)
    // ManagerAdminAgents 在继承链上位于 ManagerTasks/SessionSharing 之上；运行时 this 具备这些方法，
    // 但 TypeScript 的单继承视角看不到派生层，显式窄化调用面。
    const ops = this as unknown as {
      cancelTaskTreeInternal: (taskId: string, by: string, reason: string) => WorkspaceTask[]
      appendSessionSystemMessage: (channelId: string, sessionId: string, text: string) => void
    }
    const engine = this.getTaskEngine()
    const task = engine.get(taskId)
    if (!task || task.channelId !== channelId) throw new AppError(404, 'NOT_FOUND', `任务不存在: ${taskId}`)
    const session = this.getChannelSession(sessionId)
    if (!session || session.channelId !== channelId) throw new AppError(404, 'NOT_FOUND', `会话不存在: ${sessionId}`)
    const cloneIds = new Set(Object.values(parseJson<Record<string, string>>(session.memberMapJson, {})))
    if (task.sessionId !== sessionId && !cloneIds.has(task.assigneeId)) {
      throw new AppError(404, 'NOT_FOUND', '任务不属于该会话')
    }
    const note = String(input.note ?? '').trim()
    if (!note) throw new AppError(400, 'BAD_REQUEST', '人工收口必须填写说明')
    if (task.state === 'COMPLETED' || task.state === 'CANCELED') {
      if (input.action === 'terminate' && task.state === 'CANCELED') return task
      if (input.action === 'terminate' && task.sessionId === sessionId && this.sessionLoops.stopTask(taskId)) {
        // 已完成的一轮保留原结果，只停止尚未派出的下一轮。
        ops.appendSessionSystemMessage(channelId, sessionId, `${this.displayNameOf(user.id)} 终止了任务「${task.title}」的后续循环：${note}`)
        return task
      }
      throw new AppError(409, 'TASK_TERMINAL', `任务已处于终态 ${task.state}`)
    }
    if (input.action === 'complete' && task.state === 'FAILED') {
      throw new AppError(409, 'TASK_TERMINAL', 'FAILED 任务只能重试或终止，不能标记完成')
    }

    const settle = (canceled: WorkspaceTask[], reason: string): void => {
      for (const item of canceled) {
        this.runtimeOf(channelId, item.assigneeId)?.abortTask(item.id)
        this.wakeAgent(channelId, item.assigneeId)
        try {
          getToolApprovals().cancelPendingForTask(item.id, reason, {
            agentId: item.assigneeId,
            ...(item.assignmentGeneration != null ? { assignmentGeneration: item.assignmentGeneration } : {}),
            ...(item.executionLeaseId ? { executionLeaseId: item.executionLeaseId } : {}),
          })
        }
        catch { /* 审批面未装配时保留任务收口语义 */ }
      }
    }

    if (input.action === 'terminate') {
      const canceled = ops.cancelTaskTreeInternal(taskId, user.id, 'HUMAN_TERMINATE')
      settle(canceled, '任务已被人工终止，审批失效，指令未执行')
      ops.appendSessionSystemMessage(channelId, sessionId, `${this.displayNameOf(user.id)} 终止了任务「${task.title}」：${note}`)
      this.getSessionContextService().refresh(sessionId)
      return engine.get(taskId) ?? task
    }

    // 先同步检查整个受影响子树，再停止循环和取消后代。审批通过至回读完成之间也不能人工完成。
    const children = new Map<string, WorkspaceTask[]>()
    for (const item of engine.list(channelId)) {
      if (!item.parentId) continue
      const siblings = children.get(item.parentId) ?? []
      siblings.push(item)
      children.set(item.parentId, siblings)
    }
    const active = (item: WorkspaceTask) => !['COMPLETED', 'FAILED', 'CANCELED'].includes(item.state)
    const childRoots = (children.get(taskId) ?? []).filter(active)
    const approvals = getToolApprovals()
    const affected = [task, ...childRoots]
    for (const item of affected) {
      if (active(item) && approvals.hasUnsettledDcwForTask(item)) {
        throw new AppError(409, 'DCW_RECEIPT_PENDING', '本任务或其子任务的数控审批或执行尚未结束，请等待最终回执后再完成任务。')
      }
      // 与 cancelTree 保持一致，到达已终态的中间节点仍需检查其后代。
      if (item.id !== taskId) affected.push(...(children.get(item.id) ?? []))
    }
    this.sessionLoops.stopTask(taskId)
    const canceled: WorkspaceTask[] = []
    for (const child of childRoots) {
      canceled.push(...engine.cancelTree(child.id, user.id, 'HUMAN_COMPLETE_CASCADE'))
    }
    settle(canceled, '父任务已被人工完成，子任务取消，审批失效')
    this.runtimeOf(channelId, task.assigneeId)?.abortTask(taskId)

    const artifacts = [
      ...(task.artifacts ?? []),
      {
        artifactId: randomUUID(),
        name: 'human-completion',
        description: note,
        parts: [{ text: note }],
        metadata: { by: user.id, at: new Date().toISOString(), action: 'HUMAN_COMPLETE' },
      },
    ]
    const history = [
      ...(task.history ?? []),
      {
        messageId: randomUUID(),
        contextId: channelId,
        role: 'ROLE_AGENT' as const,
        parts: [{ text: `[human] ${this.displayNameOf(user.id)} 标记完成：${note}` }],
        metadata: { 'x-aw-human-resolution': 'complete' },
      },
    ]
    this.deps.repos.tasks.update(taskId, {
      artifacts,
      history,
      closeReason: 'HUMAN_COMPLETE',
      progress: 100,
    })
    const completed = engine.transition(taskId, 'COMPLETED', user.id)
    settle([completed], '任务已被人工完成，审批失效')
    ops.appendSessionSystemMessage(channelId, sessionId, `${this.displayNameOf(user.id)} 标记任务「${task.title}」完成：${note}`)
    this.getSessionContextService().refresh(sessionId)
    return engine.get(taskId) ?? completed
  }

  /**
   * 人工中断当前回合（plan §7.1）：不停 runtime，保留部分输出。
   * 回合属于某个任务 → 同时转任务暂停（保留进度），防止 WORKING 任务悬空。
   */
  interruptSessionTurn(
    channelId: string,
    sessionId: string,
    input: { agentId?: string, reason?: string },
    user: ActingUser,
  ): { interrupted: boolean, agentId: string | null, messageId: string | null, taskId: string | null } {
    // 中断回合会暂停任务/打断运行时,属于管理动作而非只读浏览。
    const session = this.requireSessionManageable(channelId, sessionId, user)
    const clones = Object.values(parseJson<Record<string, string>>(session.memberMapJson, {}))
    const targets = input.agentId ? [input.agentId] : clones
    const reason = input.reason?.trim() || 'user interrupt'
    for (const agentId of targets) {
      const rt = this.runtimeOf(channelId, agentId) as unknown as {
        interruptCurrentTurn?: (reason?: string) => boolean
        getCurrentTurn?: () => { messageId: string | null, taskId: string | null }
      } | undefined
      if (!rt?.interruptCurrentTurn) continue
      const before = rt.getCurrentTurn?.() ?? { messageId: null, taskId: null }
      if (!rt.interruptCurrentTurn(reason)) continue
      if (before.taskId) {
        try {
          const paused = this.getTaskEngine().pauseTaskTree(before.taskId, user.id, 'USER_INTERRUPT')
          for (const item of paused) {
            this.runtimeOf(channelId, item.assigneeId)?.abortTask(item.id)
          }
        }
        catch { /* 任务恰好终态：保留中断语义 */ }
      }
      const ops = this as unknown as {
        appendSessionSystemMessage: (channelId: string, sessionId: string, text: string) => void
      }
      ops.appendSessionSystemMessage(channelId, sessionId, `${this.displayNameOf(user.id)} 中断了当前回合${before.taskId ? '（任务已暂停，可恢复）' : ''}`)
      return { interrupted: true, agentId, messageId: before.messageId, taskId: before.taskId }
    }
    return { interrupted: false, agentId: null, messageId: null, taskId: null }
  }

  /**
   * 人工暂停会话任务（可恢复叠加层）。
   * 检查管理权限 → 任务属于该会话 → 暂停子树（换 lease/作废 assign）
   * → abort 当前回合 → HITL 失效 → 系统消息。不改变 TaskState。
   */
  async pauseSessionTask(
    channelId: string,
    sessionId: string,
    taskId: string,
    input: { note?: string },
    user: ActingUser,
  ): Promise<WorkspaceTask> {
    this.requireSessionManageable(channelId, sessionId, user)
    const engine = this.getTaskEngine()
    const task = engine.get(taskId)
    if (!task || task.channelId !== channelId) throw new AppError(404, 'NOT_FOUND', `任务不存在: ${taskId}`)
    const session = this.getChannelSession(sessionId)
    if (!session || session.channelId !== channelId) throw new AppError(404, 'NOT_FOUND', `会话不存在: ${sessionId}`)
    const cloneIds = new Set(Object.values(parseJson<Record<string, string>>(session.memberMapJson, {})))
    if (task.sessionId !== sessionId && !cloneIds.has(task.assigneeId)) {
      throw new AppError(404, 'NOT_FOUND', '任务不属于该会话')
    }
    if (task.state === 'COMPLETED' || task.state === 'FAILED' || task.state === 'CANCELED') {
      throw new AppError(409, 'TASK_TERMINAL', `任务已处于终态 ${task.state}`)
    }
    if (task.pausedAt) return task
    const note = String(input.note ?? '').trim()
    const paused = engine.pauseTaskTree(taskId, user.id, note ? `USER_PAUSE:${note}` : 'USER_PAUSE')
    for (const item of paused) {
      this.runtimeOf(channelId, item.assigneeId)?.abortTask(item.id)
      this.wakeAgent(channelId, item.assigneeId)
      try {
        const { getToolApprovals } = await import('../../agents/tool-approvals')
        getToolApprovals().cancelPendingForTask(item.id, '任务已暂停，审批失效，指令未执行', {
          agentId: item.assigneeId,
          ...(item.assignmentGeneration != null ? { assignmentGeneration: item.assignmentGeneration } : {}),
          ...(item.executionLeaseId ? { executionLeaseId: item.executionLeaseId } : {}),
        })
      }
      catch { /* 审批面未装配时保留暂停语义 */ }
    }
    const ops = this as unknown as {
      appendSessionSystemMessage: (channelId: string, sessionId: string, text: string) => void
    }
    ops.appendSessionSystemMessage(channelId, sessionId, `${this.displayNameOf(user.id)} 暂停了任务「${task.title}」${note ? `：${note}` : ''}`)
    this.getSessionContextService().refresh(sessionId)
    return engine.get(taskId) ?? task
  }

  /**
   * 人工恢复已暂停任务：清除暂停 + 换新 lease + 重投 assign（带 resume brief）。
   * 超过恢复上限或硬上限已过时拒绝，只能完成/终止/新建。
   */
  async resumeSessionTask(
    channelId: string,
    sessionId: string,
    taskId: string,
    user: ActingUser,
  ): Promise<WorkspaceTask> {
    this.requireSessionManageable(channelId, sessionId, user)
    const engine = this.getTaskEngine()
    const task = engine.get(taskId)
    if (!task || task.channelId !== channelId) throw new AppError(404, 'NOT_FOUND', `任务不存在: ${taskId}`)
    const session = this.getChannelSession(sessionId)
    if (!session || session.channelId !== channelId) throw new AppError(404, 'NOT_FOUND', `会话不存在: ${sessionId}`)
    const cloneIds = new Set(Object.values(parseJson<Record<string, string>>(session.memberMapJson, {})))
    if (task.sessionId !== sessionId && !cloneIds.has(task.assigneeId)) {
      throw new AppError(404, 'NOT_FOUND', '任务不属于该会话')
    }
    const resumed = engine.resumeTask(taskId, user.id)
    for (const assigneeId of new Set([task.assigneeId, resumed.assigneeId])) this.wakeAgent(channelId, assigneeId)
    const ops = this as unknown as {
      appendSessionSystemMessage: (channelId: string, sessionId: string, text: string) => void
    }
    ops.appendSessionSystemMessage(channelId, sessionId, `${this.displayNameOf(user.id)} 恢复了任务「${task.title}」，已重新派发执行`)
    this.getSessionContextService().refresh(sessionId)
    return resumed
  }

  /**
   * 显式“重建运行实例”：只入队，真正的重建在下一回合消息入口执行（不打断当前回合）。
   * 未装配的 runtime 无需重建（下一条消息会按最新 DB 装配）。
   */
  requestSessionRuntimeRebuild(
    channelId: string,
    sessionId: string,
    agentId: string,
    user: ActingUser,
  ): { queued: boolean, effectiveAt: 'next_turn' } {
    this.requireSessionManageable(channelId, sessionId, user)
    const session = createChannelSessionRepo(this.deps.db).findById(sessionId)
    if (!session || session.channelId !== channelId) throw new AppError(404, 'NOT_FOUND', `会话不存在: ${sessionId}`)
    if (session.instanceKind !== 'manual') throw new AppError(409, 'SESSION_MANAGED', '仅手工会话可重建运行实例')
    if (session.status !== 'active') throw new AppError(409, 'SESSION_NOT_ACTIVE', '会话已关闭，不能重建运行实例')
    const map = parseJson<Record<string, string>>(session.memberMapJson, {})
    if (!Object.values(map).includes(agentId)) {
      throw new AppError(404, 'NOT_FOUND', `会话 runtime 不存在: ${agentId}`)
    }
    const member = this.deps.repos.channelAgents.findById(agentId)
    if (!member || member.role !== 'worker') {
      throw new AppError(409, 'RUNTIME_REBUILD_LEAD_UNSUPPORTED', 'lead 运行实例不支持手动重建（调度器持有其引用）；请等待自然重装配')
    }
    return { queued: this.requestRuntimeRebuild(channelId, agentId, 'manual'), effectiveAt: 'next_turn' }
  }

  /**
   * 会话绑定范围（product/line/recipes）：创建快照是基线，覆盖行让运行期可改。
   * 写入后在下一回合由 manager 的 scope fingerprint 检测并热切换。
   */
  getSessionBinding(channelId: string, sessionId: string, user: ActingUser): SessionBindingView {
    this.requireSessionReadable(channelId, sessionId, user)
    return createSessionBindingService(this.deps.db).get(channelId, sessionId)
  }

  async updateSessionBinding(
    channelId: string,
    sessionId: string,
    input: { expectedRevision: number, reset?: boolean, productId?: string, recipeIds?: string[] },
    user: ActingUser & { name?: string },
  ): Promise<SessionBindingView> {
    this.requireSessionManageable(channelId, sessionId, user)
    return createSessionBindingService(this.deps.db).update({
      channelId,
      sessionId,
      expectedRevision: input.expectedRevision,
      reset: input.reset,
      productId: input.productId,
      recipeIds: input.recipeIds,
      actor: { id: user.id, role: user.role, name: user.name },
    })
  }

  channelModeForAgent(agentId: string): import('../../db/database/rows').ChannelMode {
    try {
      const agent = this.deps.repos.channelAgents.findById(agentId)
      if (!agent) return 'generic'
      const sessions = createChannelSessionRepo(this.deps.db).listByChannel(agent.channelId)
      const matches = sessions.filter((session) => {
        // auto(自动化锚复用会话)与 manual/task 一样携带 trusted 绑定快照，工业档判定必须一致；
        // 漏掉会让同一 auto clone 出现「记忆层 generic、工具层 integrated」的能力分裂。
        if (session.status !== 'active' || (session.instanceKind !== 'manual' && session.instanceKind !== 'task' && session.instanceKind !== 'auto')) return false
        const memberMap = parseJson<Record<string, string>>(session.memberMapJson, {})
        return memberMap !== null && typeof memberMap === 'object' && !Array.isArray(memberMap) && Object.values(memberMap).includes(agentId)
      })
      if (matches.length > 1) return 'generic'
      if (matches.length === 1) {
        const session = matches[0]!
        if (session.channelMode !== 'production_line_integrated') return 'generic'
        const trusted = resolveTrustedSessionBinding(this.deps.db, session, { recipeLookup: id => getDcwRecipeRepo().byId(id) })
        if (trusted) return trusted.channelMode
        // Task instances inherit a production channel but have no product/recipe snapshot.
        // A bound line is a server-side production context, so line-level industrial tools
        // remain available; product/recipe tools still fail closed on their own bindings.
        const channel = this.deps.repos.channels.findById(session.channelId)
        return channel?.channelMode === 'production_line_integrated' && channel.lineId
          ? 'production_line_integrated'
          : 'generic'
      }
      if (agent.name.includes(SESSION_MARKER) || agent.name.includes('·任务·')) return 'generic'
      return this.channelModeOf(agent.channelId)
    }
    catch {
      return 'generic'
    }
  }

  /** Trusted active Session scope for an exact clone membership; ambiguous/legacy is denied. */
  channelSessionScopeOfAgent(channelId: string, agentId: string): import('../../agents/host-tool-bridge').ChannelSessionExecutionScope | null {
    const session = activeSessionOfMember(createChannelSessionRepo(this.deps.db).listByChannel(channelId), agentId)
    if (!session) return null
    const trusted = resolveTrustedSessionBinding(this.deps.db, session, { recipeLookup: id => getDcwRecipeRepo().byId(id) })
    if (trusted) {
      return {
        sessionId: trusted.sessionId,
        productId: trusted.productId,
        lineId: trusted.lineId,
        bindingSnapshotHash: trusted.bindingSnapshotHash,
        bindingSnapshotRevision: trusted.bindingSnapshotRevision,
        recipes: trusted.recipes,
      }
    }
    // A task instance has no product/recipe snapshot. If it runs in a production
    // Channel with a bound line, expose the trusted line scope so line-level tools
    // (line_start/line_status, dcw_control) work; product/recipe tools still fail
    // closed on their own empty bindings.
    if (session.instanceKind === 'task' && session.channelMode === 'production_line_integrated') {
      const channel = this.deps.repos.channels.findById(channelId)
      if (channel?.channelMode === 'production_line_integrated' && channel.lineId) {
        return {
          sessionId: session.id,
          productId: '',
          lineId: channel.lineId,
          bindingSnapshotHash: '',
          bindingSnapshotRevision: 0,
          recipes: [],
        }
      }
    }
    return null
  }

  /**
   * 会话身份(仅 id;不含工业授权):generic 会话无绑定快照、trustedSessionBindingIdentity
   * 返回 null,但记忆归属仍需要可信 sessionId。与 channelSessionScopeOfAgent 同源派生
   * (activeSessionOfMember 唯一命中才返回,歧义/legacy fail-closed),只暴露会话 id —— 不含
   * productId/lineId/recipes,不构成任何工业授权。
   */
  sessionIdOfAgent(channelId: string, agentId: string | null | undefined): string | null {
    if (!agentId) return null
    // 新列优先（创建 clone 时写入，覆盖 closed/closing 会话的事件归属）；
    // 旧库/旧 clone 回落到 activeSessionOfMember（排除 project 身份映射）。
    const direct = this.deps.repos.channelAgents.findByChannelAgent(channelId, agentId)?.sessionId ?? null
    if (direct) {
      const session = createChannelSessionRepo(this.deps.db).findById(direct)
      if (session && session.instanceKind !== 'project') return direct
    }
    return activeSessionOfMember(createChannelSessionRepo(this.deps.db).listByChannel(channelId), agentId)?.id ?? null
  }

  /**
   * 项目任务实例（plan 2026-11-07）：为工作项创建专属执行 Channel + 会话行。
   * 返回实例 Channel 与其 lead（root 任务 assignee）。幂等由调用方（项目派发）负责。
   */
  async createTaskInstance(input: Partial<ChannelAgentCreationSource> & TaskInstancePrefabOptions & {
    projectId: string
    workItemId: string
    templateChannelId: string
    title: string
    actor: { id: string, role: string }
  }): Promise<{
    sessionId: string
    channelId: string
    leadAgentId: string
    members: Array<{ templateAgentId: string, instanceId: string, name: string, role: string }>
    prefabSnapshotJson: string
    prefabSnapshotHash: string
  }> {
    const template = this.deps.repos.channels.findById(input.templateChannelId)
    if (!template) throw new AppError(404, 'NOT_FOUND', `模板 Channel 不存在: ${input.templateChannelId}`)
    this.requireWritable(template.ownerUserId, input.actor, 'channel')
    const result = await createTaskInstanceChannel(
      {
        channels: { findById: id => this.deps.repos.channels.findById(id) },
        channelAgents: this.deps.repos.channelAgents as unknown as TaskInstanceDeps['channelAgents'],
        sessions: createChannelSessionRepo(this.deps.db) as unknown as TaskInstanceDeps['sessions'],
        createChannel: ch => this.createChannel({
          ...ch,
          actor: { id: input.actor.id, role: input.actor.role },
        }),
        notify: (cid, payload) => this.notifyMember(cid, { ...payload, enabled: 1, by: 'project', reason: 'task instance' }),
      },
      {
        projectId: input.projectId,
        workItemId: input.workItemId,
        templateChannelId: input.templateChannelId,
        title: input.title,
        actorId: input.actor.id,
        prefabSnapshot: input.prefabSnapshot,
        pinPrefabSnapshot: input.pinPrefabSnapshot,
        createdByKind: input.createdByKind,
        createdById: input.createdById,
        createdVia: input.createdVia,
        createdReason: input.createdReason,
      },
    )
    const { recordOps } = await import('../../ops/ops')
    recordOps({
      actor: input.actor.id,
      actorName: 'owner',
      actorKind: 'user',
      action: 'project.task.instance.create',
      kind: 'system',
      targetKind: 'channel',
      targetId: result.channelId,
      summary: `任务实例 ${result.channelId.slice(0, 8)}（会话 ${result.sessionId.slice(0, 8)}，克隆 ${result.members.length} 个成员实例）`,
      detail: { projectId: input.projectId, workItemId: input.workItemId, sessionId: result.sessionId, members: result.members },
    })
    return result
  }
}
