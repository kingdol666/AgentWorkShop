/**
 * Session Clone 编排器 —— Channel 多会话（plan 2026-11-06-channel-multi-session-runtime-plan.md S1）。
 *
 * 一个 session = 从频道基础成员克隆出的独立 agent 实例组：
 *   - 每 clone 一个独立 AgentRuntime（既有 agentIndex 按 agentId 键控自动成立）
 *   - 每 clone 独立 mailbox/execLock/omp 进程（会话内串行、会话间并行）
 *   - 记忆按 clone agentId 归属（session 域隔离）；team 域仍按频道共享
 * deps 注入式编排（可单测）；manager 包装提供真实依赖。
 */
import { createHash, randomUUID } from 'node:crypto'
import { parseJson } from '../db/database'
import { AppError } from '../../../utils/errors'
import type { ChannelSessionBindingSnapshot } from './session-snapshot'
import type { ChannelSessionRepo, ChannelSessionRow } from '../db/channel-session.repo'
import type { ChannelAgentCreateInput } from '../db/channel-agent.repo'
import type { ChannelAgentCreationSource, ChannelMode } from '../db/database/rows'

export interface SessionCloneMemberRow {
  id: string
  name: string
  harness: string
  role: string
  enabled?: number
  agentKind?: string | null
  configJson?: string
  prefabBindingJson?: string
}

export interface SessionCloneDeps {
  channelAgents: {
    listByChannel(channelId: string): SessionCloneMemberRow[]
    create(input: ChannelAgentCreateInput): { id: string, name: string, role: string }
    remove?(channelId: string, id: string): unknown
  }
  tasks: {
    list(channelId: string): Array<{ id: string, state: string, assigneeId: string | null }>
    cancelTree(taskId: string, by: string, reason: string): unknown[]
  }
  bindings: {
    byAgent(agentId: string): Array<{ nodeId: string, kind: string, mode?: string, tuning?: unknown }>
    bind(agentId: string, nodeId: string, kind: string, mode?: string, tuning?: unknown): unknown
    /** Remove all bindings for a newly-created clone during compensation. */
    removeAgent?(agentId: string): unknown
  }
  /** Validate immutable selectors while the clone/session transaction is open. */
  beforeCreate?: () => void
  /** Provision the managed directory before committing the session and its clones. */
  provisionWorkDirectory?: (channelId: string, sessionId: string) => void
  /** Captured product/line/binding snapshot used to construct this session. */
  bindingSnapshot?: ChannelSessionBindingSnapshot
  bindingsSnapshot?: Record<string, Array<{ nodeId: string, kind: string, mode?: string, tuning?: unknown }>>
  /** 停用 clone 实例（触发既有 runtime 卸载路径） */
  unloadAgent: (channelId: string, instanceId: string, reason: string) => Promise<void>
  /**
   * 强制摘除 clone 运行时（会话关闭专用）：绕过 unloadAgent 的 idle/pending 闸门，
   * 先摘索引再停机（stopAndDetach 语义）——防「忙 clone + 遗留 pending 消息」僵尸运行时。
   * 缺省时回退 unloadAgent（兼容测试替身）。
   */
  stopAgentRuntime?: (channelId: string, instanceId: string, reason: string) => Promise<void>
  /** 中止 clone 正在执行的指定任务（cancelTree 后立刻打断 LLM 回合，不等回合自然结束）。 */
  abortTask?: (channelId: string, instanceId: string, taskId: string) => void
  /** 停用 clone 成员行（enabled=0）：关闭的会话不得再被寻址/惰性重装配。 */
  disableAgent?: (channelId: string, instanceId: string) => void
  notify?: (channelId: string, payload: { op: 'added' | 'updated' | 'removed', agentId: string, name: string, role: 'lead' | 'worker', harness: string, sessionId?: string | null }) => void
  /**
   * 事务包装(clone 行 + session 行原子落库)。缺省直通 —— 测试替身/无 DB 场景保持可用。
   * 生产由 manager 注入 `withTransaction(this.deps.db, fn)`(可重入,嵌套走 SAVEPOINT)。
   */
  withTx?: <T>(fn: () => T) => T
  /** Compensate the committed session row if post-commit binding copy fails. */
  compensateSession?: (sessionId: string) => unknown
}

export const SESSION_MARKER = '·session·'
/** 进行中的会话关闭(in-process 去重):并发 close 只执行一次级联 */
const closingSessions = new Set<string>()
const TERMINAL_TASK_STATES = new Set(['COMPLETED', 'FAILED', 'CANCELED', 'SUPERSEDED'])

/** 频道基础成员 = 已启用的 lead/worker（排除项目办公室 leader 与既有 session clone）。 */
export function isSessionCloneBaseMember(member: SessionCloneMemberRow): boolean {
  return member.enabled === 1 && member.agentKind !== 'project_leader'
    && !member.name.includes(SESSION_MARKER) && (member.role === 'lead' || member.role === 'worker')
}

/** 创建会话：克隆全部基础成员（统一 worker 定位）+ 复制绑定面 + 注册会话。 */
export function createChannelSession(deps: SessionCloneDeps, input: Partial<ChannelAgentCreationSource> & {
  channelId: string
  actorId: string
  title?: string
  memoryPolicy?: 'session' | 'shared'
  /** 会话共享可见性（2026-12-02；缺省 private） */
  visibility?: 'private' | 'channel'
  channelMode?: ChannelMode
  /** manual|task|project|auto：auto = 自动化入口（schedule/跨频道/A2A）复用会话 */
  instanceKind?: 'manual' | 'task' | 'project' | 'auto'
  productId?: string
  lineId?: string
  /** 用户选择的工作目录（session_work_projects.id）；非空时不再派发受管目录 */
  workProjectId?: string | null
  /** R33 工作区绑定（调用方已完成服务端校验；auto/automation 会话不绑定） */
  workspaceId?: string | null
  bindingSnapshot?: ChannelSessionBindingSnapshot
  /** Captured binding rows; clone creation must not re-read mutable JSON after snapshot. */
  bindingsSnapshot?: Record<string, Array<{ nodeId: string, kind: string, mode?: string, tuning?: unknown }>>
  sessionRepo: Pick<ChannelSessionRepo, 'create'>
}): { sessionId: string, title: string, productId?: string, lineId?: string, bindingSnapshotHash?: string, bindingSnapshotRevision?: number, members: Array<{ baseAgentId: string, cloneId: string, name: string, role: string }> } {
  const bases = deps.channelAgents.listByChannel(input.channelId).filter(isSessionCloneBaseMember)
  if (bases.length === 0) {
    throw new AppError(400, 'NO_BASE_MEMBERS', '频道没有可克隆的基础成员（需要已启用的 lead/worker）')
  }
  const title = (input.title ?? '').trim() || `会话-${randomUUID().slice(0, 6)}`
  const memberMap: Record<string, string> = {}
  const members: Array<{ baseAgentId: string, cloneId: string, name: string, role: string }> = []
  // clone 名必须**跨会话唯一**:旧实现每个会话从 1 重计,并存会话里会同时存在
  // `Alice·session·1` × N;resolveMemberRef 按名字精确匹配取第一个(created_at ASC),
  // LLM 按名册寻址会恒投到最早那个会话的 clone。
  const existing = deps.channelAgents.listByChannel(input.channelId)
  const nextSeqOf = (baseName: string): number => {
    const prefix = `${baseName}${SESSION_MARKER}`
    let max = 0
    for (const m of existing) {
      const name = String(m.name ?? '')
      if (!name.startsWith(prefix)) continue
      const seq = Number(name.slice(prefix.length))
      if (Number.isInteger(seq) && seq > max) max = seq
    }
    return max + 1
  }
  const usedSeq = new Set<number>()
  // clone 行 + session 行必须**原子**落库:中途失败会留下无会话归属的孤儿 clone
  // (可被 resolveMemberRef 寻址,却不受会话守卫保护)。绑定面是 JSON 文件存储
  // (node-bindings.repo),不参与 sqlite 事务,放到事务提交后复制 —— 失败只留
  // 孤儿绑定(读侧按 agent 过滤,无害),不会产生孤儿 clone。
  const withTx = deps.withTx ?? (<T>(fn: () => T): T => fn())
  // Session 创建时固定每个基础成员的 prefab binding（克隆不追最新版）
  const prefabSnapshotJson = JSON.stringify(Object.fromEntries(bases.map(b => [b.id, b.prefabBindingJson ?? ''])))
  const prefabSnapshotHash = createHash('sha256').update(prefabSnapshotJson, 'utf8').digest('hex')
  // session 行 id 必须先于 clone 落库确定：clone 的 session_id 是后续事件/视图隔离的主键。
  // 绑定用户工作目录时不派发受管目录，沿用短 id；受管目录需要完整 UUID 作为目录名。
  const provisionWorkDirectory = input.workProjectId ? undefined : deps.provisionWorkDirectory
  const uuid = randomUUID()
  const sessionId = `cs-${provisionWorkDirectory ? uuid : uuid.slice(0, 8)}`
  const created = withTx(() => {
    deps.beforeCreate?.()
    const rows: Array<{ base: typeof bases[number], cloneId: string, name: string }> = []
    for (const base of bases) {
      let seq = nextSeqOf(base.name)
      while (usedSeq.has(seq)) seq += 1
      usedSeq.add(seq)
      const cloneName = `${base.name}${SESSION_MARKER}${seq}`
      const config = parseJson<Record<string, unknown>>(base.configJson ?? '{}', {})
      const row = deps.channelAgents.create({
        channelId: input.channelId,
        templateId: null,
        name: cloneName,
        harness: base.harness,
        config,
        prefabBindingJson: base.prefabBindingJson ?? '',
        createdByKind: input.createdByKind,
        createdById: input.createdById,
        createdVia: input.createdVia,
        createdReason: input.createdReason,
        // clone 统一 worker 定位：会话=执行单元；基础 lead 保持频道协调者身份不变
        role: 'worker',
        sessionId,
        cloneOfAgentId: base.id,
        sessionRole: base.role === 'lead' ? 'lead' : 'worker',
      })
      memberMap[base.id] = row.id
      members.push({ baseAgentId: base.id, cloneId: row.id, name: cloneName, role: 'worker' })
      rows.push({ base, cloneId: row.id, name: cloneName })
    }
    const session = input.sessionRepo.create({
      id: sessionId,
      channelId: input.channelId,
      title,
      memberMap,
      createdBy: input.actorId,
      memoryPolicy: input.memoryPolicy,
      visibility: input.visibility,
      channelMode: input.channelMode,
      instanceKind: input.instanceKind,
      workDirectoryMode: input.workProjectId ? 'legacy' : provisionWorkDirectory ? 'managed' : 'legacy',
      workProjectId: input.workProjectId ?? null,
      workspaceId: input.workspaceId ?? null,
      productId: input.bindingSnapshot?.productId ?? input.productId ?? null,
      lineId: input.bindingSnapshot?.lineId ?? input.lineId ?? null,
      bindingSnapshotJson: input.bindingSnapshot?.json ?? '',
      bindingSnapshotHash: input.bindingSnapshot?.hash ?? '',
      bindingSnapshotRevision: input.bindingSnapshot?.revision ?? 0,
      prefabSnapshotJson,
      prefabSnapshotHash,
    })
    provisionWorkDirectory?.(input.channelId, session.id)
    return { rows, sessionId: session.id }
  })
  // Bindings live in JSON storage rather than SQLite, so copy them only after the
  // clone/session transaction commits. Use the captured rows to avoid snapshot drift.
  try {
    for (const r of created.rows) {
      const bindings = input.channelMode === 'generic' ? [] : input.bindingsSnapshot?.[r.base.id] ?? deps.bindings.byAgent(r.base.id)
      for (const binding of bindings) {
        deps.bindings.bind(r.cloneId, binding.nodeId, binding.kind, binding.mode, binding.tuning)
      }
    }
  }
  catch (err) {
    // Compensate any partial JSON writes and committed SQLite rows when the
    // concrete repositories support those operations. Never leave an active
    // session whose industrial bindings were only partially captured.
    for (const r of created.rows) {
      deps.bindings.removeAgent?.(r.cloneId)
      deps.channelAgents.remove?.(input.channelId, r.cloneId)
    }
    // The session row is intentionally not exposed as a mutable dependency;
    // callers that need compensation must provide a close hook below.
    deps.compensateSession?.(created.sessionId)
    throw err
  }
  // 事务外:广播成员变更(notify 可能触发懒装配/落库,出事务更稳)。
  for (const r of created.rows) {
    deps.notify?.(input.channelId, { op: 'added', agentId: r.cloneId, name: r.name, role: 'worker', harness: r.base.harness, sessionId: created.sessionId })
  }

  return {
    sessionId: created.sessionId,
    title,
    ...(input.bindingSnapshot
      ? {
          productId: input.bindingSnapshot.productId,
          lineId: input.bindingSnapshot.lineId,
          bindingSnapshotHash: input.bindingSnapshot.hash,
          bindingSnapshotRevision: input.bindingSnapshot.revision,
        }
      : input.productId && input.lineId
        ? { productId: input.productId, lineId: input.lineId }
        : {}),
    members,
  }
}

/**
 * 会话关闭级联:按 clone 取消在飞任务树 → 打断进行中的 LLM 回合 → 停用成员行 →
 * 摘除运行时。返回取消的任务数(取消的子任务可能指派给同频道其他 clone,按各自
 * assignee 的运行时中止)。
 */
async function cancelSessionClones(
  deps: SessionCloneDeps,
  input: { channelId: string, actorId: string },
  clones: string[],
  reason: string,
): Promise<number> {
  let canceledTasks = 0
  for (const cloneId of clones) {
    for (const t of deps.tasks.list(input.channelId)) {
      if (t.assigneeId !== cloneId || TERMINAL_TASK_STATES.has(t.state)) continue
      const canceled = deps.tasks.cancelTree(t.id, input.actorId, reason) as
        | Array<{ id?: string, assigneeId?: string | null }>
        | undefined
      canceledTasks += 1
      // 取消只改任务状态；正在跑的 LLM 回合必须显式打断，否则 clone 会继续烧预算到回合结束。
      // 子任务可能指派给同频道的其他 clone，按各自 assignee 的运行时中止。
      const abortIds = Array.isArray(canceled) && canceled.length > 0
        ? canceled.map(c => ({ taskId: String(c?.id ?? ''), agentId: String(c?.assigneeId ?? cloneId) }))
        : [{ taskId: t.id, agentId: cloneId }]
      for (const a of abortIds) {
        if (a.taskId) deps.abortTask?.(input.channelId, a.agentId, a.taskId)
      }
    }
    // 关闭的会话不得再被寻址：先停用成员行，再强制摘除运行时。
    // 会话关闭用「强制摘除」而非带闸门的 unloadAgent —— 取消在飞任务后忙 clone 会
    // 立刻卸载；遗留的 pending assign 消息不再把运行时钉住（会话已关闭，不应再消费）。
    deps.disableAgent?.(input.channelId, cloneId)
    if (deps.stopAgentRuntime) await deps.stopAgentRuntime(input.channelId, cloneId, reason)
    else await deps.unloadAgent(input.channelId, cloneId, reason)
  }
  return canceledTasks
}

/** 关闭会话：在飞任务按树取消 + clone 实例停用（runtime 卸载）+ 会话 closed。 */
export async function closeChannelSession(deps: SessionCloneDeps, input: {
  channelId: string
  sessionId: string
  actorId: string
  reason?: string
  sessionRepo: {
    findById(id: string): { status: string, memberMapJson: string } | undefined
    /** 持久化关闭意图（active|closing → closing），级联前调用。 */
    beginClosing(id: string): boolean
    close(id: string): boolean
  }
}): Promise<{ canceledTasks: number, clones: string[] }> {
  const session = input.sessionRepo.findById(input.sessionId)
  if (!session) throw new AppError(404, 'NOT_FOUND', `会话不存在: ${input.sessionId}`)
  // 幂等语义：已关闭会话重复 close 不再重复取消（cancelTree 二次调用对已终态任务无害，
  // 但会让审计/返回值失真）。
  if (session.status === 'closed') return { canceledTasks: 0, clones: [] }
  const reason = input.reason?.trim() || 'SESSION_CLOSED'
  const memberMap = parseJson<Record<string, string>>(session.memberMapJson, {})
  const clones = Object.values(memberMap)
  // 并发去重:CAS 放在**级联之后**(LH-1 不变量:取消 → 强停 → 会话 closed,关闭是
  // 级联成功的结论而非前提),所以入口用 in-process 在飞集合挡重复级联 —— 旧实现
  // 两个并发 close 都能通过 status 检查,重复 cancelTree/abort(审计与返回值失真)。
  // 跨进程由末尾 close() 的条件 UPDATE 兜底(进程内单写者由 data.lock 保证)。
  if (closingSessions.has(input.sessionId)) return { canceledTasks: 0, clones: [] }
  closingSessions.add(input.sessionId)
  try {
    // 先落关闭意图再级联:级联中途进程退出时,会话保持 closing,重启对账会完成关闭;
    // 否则行仍是 active 但 clone 已部分停用 = "看起来能进、发消息没人处理"的半关闭态。
    if (!input.sessionRepo.beginClosing(input.sessionId)) return { canceledTasks: 0, clones: [] }
    const canceledTasks = await cancelSessionClones(deps, input, clones, reason)
    if (!input.sessionRepo.close(input.sessionId)) return { canceledTasks: 0, clones: [] }
    return { canceledTasks, clones }
  }
  finally {
    closingSessions.delete(input.sessionId)
  }
}

/**
 * 启动对账:完成上次进程中断的会话关闭。
 *
 * closeChannelSession 已把关闭意图持久化为 closing,但对账必须补完 clone 停用与
 * 终态收敛 —— 否则会话永远停在 closing(不可寻址也无法再次正常关闭)。幂等:
 * 重复执行对已关闭会话无副作用;任何单 clone 停用失败都不阻断其余会话收敛。
 */
export function reconcileClosingSessions(
  sessionRepo: {
    listByStatus(status: 'closing'): Array<{ id: string, channelId: string, memberMapJson: string, instanceKind?: string }>
    close(id: string): boolean
  },
  disableAgent: (channelId: string, agentId: string) => void,
  cancelTasks?: (channelId: string, cloneIds: readonly string[]) => void,
): number {
  let closed = 0
  for (const session of sessionRepo.listByStatus('closing')) {
    // 项目办公室会话由项目生命周期对账负责:此处停用会把 project lead 一并关掉。
    if (session.instanceKind === 'project') continue
    const clones = Object.values(parseJson<Record<string, string>>(session.memberMapJson, {}))
    // 先取消 clone 名下未终态任务(进程在级联中途退出时任务仍可能挂在已停用成员上)
    if (cancelTasks) {
      try {
        cancelTasks(session.channelId, clones)
      }
      catch { /* 单会话任务取消失败不阻断其余会话收敛 */ }
    }
    for (const cloneId of clones) {
      try {
        disableAgent(session.channelId, cloneId)
      }
      catch { /* 成员行可能已删除:继续收敛会话状态 */ }
    }
    if (sessionRepo.close(session.id)) closed += 1
  }
  return closed
}

/**
 * 反向解析成员当前所属的 active 会话（memberMap 的 value 命中成员实例 id）。
 *
 * 用于运行时写入面补 session 戳（如 omp 压缩摘要）。project 会话是
 * 「办公室 lead → 自身」的恒等映射（projects/service.ts 创建），不属于可复用
 * 会话维度，排除以免把项目办公室的摘要误盖成会话戳；manual/task 会话的
 * memberMap 值都是真实克隆实例 id，按实例反查即可。
 */
function memberMapContains(memberMapJson: string, memberId: string): boolean {
  const map = parseJson<unknown>(memberMapJson, null)
  return !!map && typeof map === 'object' && !Array.isArray(map)
    && Object.values(map as Record<string, unknown>).some(value => value === memberId)
}

/** 删除守卫：任一未关闭会话引用即受保护，重复映射也不能降格为普通成员。 */
export function isUnclosedSessionClone(sessions: ChannelSessionRow[], memberId: string): boolean {
  return sessions.some(session => (session.status === 'active' || session.status === 'closing')
    && session.instanceKind !== 'project' && memberMapContains(session.memberMapJson, memberId))
}

/**
 * 绑定冻结面：任一未关闭会话（含项目任务实例）成员映射命中的实例，其 Prefab 绑定
 * 在实例创建时固定。写入守卫与成员列表读面共用这一条规则，避免界面可选项与守卫漂移。
 */
export function frozenBindingMembers(sessions: Array<{ status: string, memberMapJson: string }>): Set<string> {
  const frozen = new Set<string>()
  for (const session of sessions) {
    if (session.status !== 'active' && session.status !== 'closing') continue
    const map = parseJson<unknown>(session.memberMapJson, null)
    if (!map || typeof map !== 'object' || Array.isArray(map)) continue
    for (const value of Object.values(map as Record<string, unknown>)) {
      if (typeof value === 'string') frozen.add(value)
    }
  }
  return frozen
}

/** base 命中会话成员映射的 keys（仅自动化 A2A 复用用；clone 关系仍只认 values）。 */
function memberMapHasBase(memberMapJson: string, baseMemberId: string): boolean {
  const map = parseJson<unknown>(memberMapJson, null)
  if (!map || typeof map !== 'object' || Array.isArray(map)) return false
  return Object.keys(map as Record<string, unknown>).includes(baseMemberId)
}

export function activeSessionOfMember(
  sessions: ChannelSessionRow[],
  memberId: string,
): ChannelSessionRow | null {
  const matches = sessions.filter((session) => {
    if (session.status !== 'active' || session.instanceKind === 'project') return false
    return memberMapContains(session.memberMapJson, memberId)
  })
  return matches.length === 1 ? matches[0]! : null
}

/**
 * 基础成员当前所在的 active 会话（memberMap 的 key 命中）。
 *
 * 只供外部 A2A 复用会话：base 成员本身仍走频道级邮件（不盖 session 戳），
 * 因此不能改动 activeSessionOfMember 的 clone-only 语义（session-a2a-scope 契约）。
 */
export function activeSessionOfBaseMember(
  sessions: ChannelSessionRow[],
  baseMemberId: string,
): ChannelSessionRow | null {
  const matches = sessions.filter((session) => {
    if (session.status !== 'active' || session.instanceKind === 'project') return false
    return memberMapHasBase(session.memberMapJson, baseMemberId)
  })
  return matches.length === 1 ? matches[0]! : null
}

export function activeSessionIdOfMember(
  sessions: Array<{ id: string, status: string, instanceKind: string, memberMapJson: string }>,
  memberId: string,
): string | null {
  const matches = sessions.filter((session) => {
    if (session.status !== 'active' || session.instanceKind === 'project') return false
    return memberMapContains(session.memberMapJson, memberId)
  })
  return matches.length === 1 ? matches[0]!.id : null
}
