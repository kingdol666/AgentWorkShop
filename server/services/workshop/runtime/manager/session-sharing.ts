/**
 * ManagerSessionSharing —— 会话共享：可见性、人工成员、邀请、加入/离开、访问控制。
 *
 * 职责边界（与运行时派发解耦）：
 *  - 本层只回答「谁可以读/写/管理这个会话」，以及维护 session_members 事实；
 *  - 真正的 Agent/clone 寻址与派发仍在 sendSessionMessage / submitSessionTask（ManagerA2A）；
 *  - 会话状态机仍归 ChannelSessionRepo；本层不碰 runtime 生命周期。
 *
 * 可见性：
 *  - private：创建者/active 成员/频道 owner/admin；
 *  - channel：额外允许频道成员读取并加入（加入后才可发言）。
 */
import { ManagerTasks } from './tasks'
import { randomBytes } from 'node:crypto'
import { lstatSync, mkdirSync, readdirSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { createChannelSessionRepo, type ChannelSessionRow } from '../../db/channel-session.repo'
import { createSessionMemberRepo, type SessionMemberRow } from '../../db/session-member.repo'
import { AppError } from '../../../../utils/errors'
import { buildMessage } from './helpers'
import { parseJson } from '../../db/database'
import { userRepository } from '../../../../repositories/user.repository'
import { lineMode } from '../../permissions'
import { normalizeWorkspaceContext, normalizeWorkspaceMentions, requireManagedSessionWorkDirectory, resolveLegacyChannelWorkspaceRoot, type RegisteredWorkspaceArtifact } from '../../sessions/work-directory'
import type { A2AArtifact } from '../../types/a2a'
import type { WorkspaceTask } from '../../types/task'
import { isWorkProjectSession, requireAllowedStoredWorkProjectRoot, requireBoundWorkProjectRoot, workProjectSessionOwner } from '../../sessions/work-project-policy'
import { createSessionWorkProjectRepo } from '../../db/session-work-project.repo'

export type SessionVisibility = 'private' | 'channel'
export type SessionActorRole = 'owner' | 'member' | 'admin' | 'public' | 'invited' | null

export interface SessionAccess {
  session: ChannelSessionRow
  isMember: boolean
  role: SessionActorRole
  canRead: boolean
  canPost: boolean
  canManage: boolean
  canJoin: boolean
  invited: boolean
  member: SessionMemberRow | undefined
}

export interface SessionSummaryView extends SessionAccess {
  ownerUserId: string | null
  ownerName: string
  humanMemberCount: number
  agentCount: number
  /** 接受邀请后自动挂载的 workspace（无挂载时缺省） */
  workspaceId?: string
}

const isRealUser = (id: string | null | undefined): id is string =>
  typeof id === 'string' && id.length === 36 && id.includes('-')

export abstract class ManagerSessionSharing extends ManagerTasks {
  protected sessionMemberRepo = () => createSessionMemberRepo(this.deps.db)
  protected sessionRepo = () => createChannelSessionRepo(this.deps.db)

  /** 单会话访问视图（纯读；不抛 403，供列表/详情复用） */
  sessionAccessOf(channelId: string, sessionId: string, actor: { id: string, role: string }, channelOptions?: { repairOwner?: boolean }): SessionAccess {
    const session = this.getChannelSession(sessionId)
    if (!session || session.channelId !== channelId) {
      throw new AppError(404, 'NOT_FOUND', `会话不存在或不属于当前 Channel: ${sessionId}`)
    }
    this.requireChannelMember(channelId, actor, channelOptions)
    const channel = this.requireChannelRow(channelId)
    const lineOperable = channel.lineId ? lineMode(actor, channel.lineId) === 'operate' : true
    const member = this.sessionMemberRepo().find(sessionId, actor.id)
    if (isWorkProjectSession(session)) {
      const owner = workProjectSessionOwner(this.deps.db, session) === actor.id
      return {
        session: { ...session, visibility: 'private' },
        isMember: owner,
        role: owner ? 'owner' : null,
        canRead: owner,
        canPost: owner && lineOperable && session.status === 'active' && !session.archivedAt,
        canManage: owner && lineOperable,
        canJoin: false,
        invited: false,
        member: owner ? member : undefined,
      }
    }
    const isSystemAdmin = actor.role === 'admin'
    const isChannelOwner = channel.ownerUserId === actor.id
    const isCreator = isRealUser(session.createdBy) && session.createdBy === actor.id
    const activeMember = member?.status === 'active'
    const isOwner = isChannelOwner || isCreator || member?.role === 'owner'
    const isMember = isSystemAdmin || isOwner || activeMember
    const visibility = session.visibility ?? 'private'
    const canRead = isMember || visibility === 'channel'
    const canManage = lineOperable && (isSystemAdmin || isOwner)
    const canJoin = lineOperable && !isMember && visibility === 'channel' && session.status === 'active'
    // 公开会话也要求先加入再发言（显式同意）；private 仅 active 成员；绑线频道还需 operate。
    const canPost = lineOperable && isMember && session.status === 'active'
    const role: SessionActorRole = isSystemAdmin
      ? 'admin'
      : isOwner
        ? 'owner'
        : activeMember
          ? 'member'
          : member?.status === 'invited'
            ? 'invited'
            : visibility === 'channel'
              ? 'public'
              : null
    return {
      session,
      isMember,
      role,
      canRead,
      canPost,
      canManage,
      canJoin,
      invited: member?.status === 'invited',
      member,
    }
  }

  requireSessionRead(channelId: string, sessionId: string, actor: { id: string, role: string }): SessionAccess {
    const access = this.sessionAccessOf(channelId, sessionId, actor)
    if (!access.canRead) throw new AppError(403, 'SESSION_FORBIDDEN', '无权读取该会话（未加入或未公开）')
    return access
  }

  requireSessionPost(channelId: string, sessionId: string, actor: { id: string, role: string }): SessionAccess {
    const access = this.sessionAccessOf(channelId, sessionId, actor)
    const projectBound = isWorkProjectSession(access.session)
    if (projectBound && !access.canRead) throw new AppError(403, 'SESSION_FORBIDDEN', 'This work project session is owner-private')
    if (access.session.status !== 'active') throw new AppError(409, 'SESSION_CLOSED', '会话已关闭，不能继续发送消息或下发任务')
    if (!access.canPost) {
      if (access.canJoin) throw new AppError(409, 'SESSION_JOIN_REQUIRED', '该会话公开但尚未加入，请先加入会话')
      throw new AppError(403, 'SESSION_FORBIDDEN', '无权向该会话发送消息（未加入或未公开）')
    }
    if (projectBound) requireBoundWorkProjectRoot(this.deps.db, access.session, this.deps.dataDir)
    // 首次发言的 admin/owner（无成员行）补一条 active 成员，保证名册与后续权限一致
    if (!access.member || access.member.status !== 'active') {
      this.sessionMemberRepo().upsertInvite(sessionId, actor.id, null)
      this.sessionMemberRepo().setStatus(sessionId, actor.id, 'active')
    }
    return this.sessionAccessOf(channelId, sessionId, actor)
  }

  requireSessionManage(channelId: string, sessionId: string, actor: { id: string, role: string }): SessionAccess {
    const access = this.sessionAccessOf(channelId, sessionId, actor)
    if (!access.canManage) throw new AppError(403, 'SESSION_FORBIDDEN', '只有会话创建者或频道 owner 可以管理该会话')
    return access
  }

  sessionWorkspaceAccess(channelId: string, sessionId: string, actor: { id: string, role: string }, write = false) {
    const { session, isMember, canManage } = this.sessionAccessOf(channelId, sessionId, actor, { repairOwner: false })
    if (!isMember || (write && !canManage)) {
      throw new AppError(403, 'SESSION_WORKSPACE_FORBIDDEN', 'You do not have permission to access session files')
    }
    const projectBound = isWorkProjectSession(session)
    const root = projectBound
      ? requireBoundWorkProjectRoot(this.deps.db, session, this.deps.dataDir)
      : session.workDirectoryMode === 'managed'
        ? requireManagedSessionWorkDirectory(this.deps.dataDir, session)
        : resolveLegacyChannelWorkspaceRoot(this.deps.dataDir, session.channelId, true)
    // legacy 频道共享根只做只读回显;写入仍走托管会话目录,不允许在共享根落新产物。
    if (write && !projectBound && session.workDirectoryMode !== 'managed') {
      throw new AppError(409, 'SESSION_WORKSPACE_NOT_MANAGED', 'This session uses a legacy channel workspace')
    }
    const canEdit = canManage && session.status === 'active' && !session.archivedAt && (projectBound || session.workDirectoryMode === 'managed')
    if (write && !canEdit) {
      throw new AppError(409, 'SESSION_WORKSPACE_READ_ONLY', 'Closed or archived session files are read-only')
    }
    return { root, canEdit }
  }

  /**
   * 会话任务已注册交付物清单(产物兜底回显)。
   * 只取工作区相对路径;绝对路径/越界段不展开;文件系统缺失时由列表层标 missing。
   */
  sessionWorkspaceRegisteredArtifacts(channelId: string, sessionId: string): RegisteredWorkspaceArtifact[] {
    const seen = new Map<string, RegisteredWorkspaceArtifact>()
    const tasks = this.deps.repos.tasks
    if (!tasks) return []
    for (const row of tasks.listByChannel(channelId)) {
      if (row.sessionId !== sessionId) continue
      const artifacts = parseJson<A2AArtifact[]>(row.artifactsJson, [])
      for (const artifact of artifacts) {
        for (const part of artifact.parts ?? []) {
          const filename = ('filename' in part ? part.filename : undefined) ?? artifact.name
          const metaPath = typeof part.metadata?.path === 'string' ? part.metadata.path : undefined
          const urlPath = 'url' in part ? part.url : undefined
          const rel = metaPath ?? (typeof urlPath === 'string' && !isAbsolute(urlPath) ? urlPath : filename)
          if (!rel || typeof rel !== 'string') continue
          if (rel.includes('..') || rel.includes('\\') || rel.startsWith('/')) continue
          const segments = rel.split('/').filter(Boolean)
          if (!segments.length || !segments.every(s => /^[^\\/:*?"<>|]+$/.test(s))) continue
          const path = segments.join('/')
          if (!seen.has(path)) seen.set(path, { path, name: filename ?? segments.at(-1)!, kind: 'file' })
        }
      }
    }
    return [...seen.values()]
  }

  validateSessionWorkspaceContext(channelId: string, sessionId: string, actor: { id: string, role: string }, input: unknown) {
    const { root } = this.sessionWorkspaceAccess(channelId, sessionId, actor)
    return normalizeWorkspaceContext(root, input)
  }

  validateSessionWorkspaceMentions(channelId: string, sessionId: string, actor: { id: string, role: string }, input: unknown) {
    const { root } = this.sessionWorkspaceAccess(channelId, sessionId, actor)
    return normalizeWorkspaceMentions(root, input)
  }

  /**
   * Owner-scoped file browser root for a registered project folder.
   * Independent from sessions: browsing a project never creates/runs a runtime.
   */
  workProjectWorkspaceAccess(actor: { id: string, role: string }, projectId: string) {
    const project = createSessionWorkProjectRepo(this.deps.db).findById(projectId)
    if (!project) throw new AppError(404, 'WORK_PROJECT_NOT_FOUND', 'The work directory does not exist')
    if (project.ownerId !== actor.id) throw new AppError(403, 'WORK_PROJECT_FORBIDDEN', 'You do not have access to this work directory')
    const root = requireAllowedStoredWorkProjectRoot(project.rootPath, this.deps.dataDir)
    return { root, canEdit: true, project: { id: project.id, name: project.name, rootPath: project.rootPath } }
  }

  /**
   * 一次性文件管理器打开凭据（2026-12-11）。
   * 渲染进程只拿不透明 token；桌面主进程读取后删除，只打开服务端已授权的根，
   * 不把绝对路径暴露给 Web 页面，也不接受渲染进程传入的任意路径。
   */
  issueWorkspaceRevealToken(channelId: string, sessionId: string, actor: { id: string, role: string }): { token: string } {
    const { root } = this.sessionWorkspaceAccess(channelId, sessionId, actor)
    const dataDir = this.deps.dataDir
    if (!dataDir) throw new AppError(503, 'SESSION_WORKSPACE_UNAVAILABLE', 'Managed session directory is unavailable')
    if (!/^[a-f0-9]{64}$/.test(process.env.AW_DESKTOP_INSTANCE ?? '')) {
      throw new AppError(403, 'SESSION_WORKSPACE_DESKTOP_ONLY', 'Opening a folder requires the desktop app')
    }
    const directory = join(realpathSync.native(dataDir), 'session-reveal')
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    if (realpathSync.native(directory) !== directory || !lstatSync(directory).isDirectory()) {
      throw new AppError(503, 'SESSION_WORKSPACE_UNAVAILABLE', 'Workspace reveal directory is unavailable')
    }
    const now = Date.now()
    let pending = 0
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isFile() || !/^[a-f0-9]{64}\.json$/.test(entry.name)) continue
      const file = join(directory, entry.name)
      const stats = lstatSync(file, { throwIfNoEntry: false })
      if (!stats?.isFile()) continue
      if (now - stats.mtimeMs >= 60_000) {
        try {
          unlinkSync(file)
        }
        catch { /* The desktop process may have consumed it concurrently. */ }
      }
      else pending++
    }
    if (pending >= 64) throw new AppError(429, 'SESSION_WORKSPACE_REVEAL_BUSY', 'Too many pending folder opens')
    const stats = lstatSync(root, { bigint: true })
    if (!stats.isDirectory()) throw new AppError(503, 'SESSION_WORKSPACE_UNAVAILABLE', 'Workspace directory is unavailable')
    const token = randomBytes(32).toString('hex')
    const payload = { path: root, expiresAt: now + 60_000, dev: String(stats.dev), ino: String(stats.ino) }
    writeFileSync(join(directory, `${token}.json`), JSON.stringify(payload), { mode: 0o600, flag: 'wx' })
    return { token }
  }

  /** 可见会话清单：可读 + 公开（未加入也可发现）。invited 由邀请收件箱单独处理。 */
  listVisibleChannelSessions(channelId: string, actor: { id: string, role: string }): SessionAccess[] {
    this.requireChannelMember(channelId, actor)
    return this.sessionRepo().listByChannel(channelId)
      .map(session => this.sessionAccessOf(channelId, session.id, actor))
      .filter(access => access.canRead)
  }

  /**
   * 该 peer 在频道内可读的 session 集合（WS 传输层按此过滤私有会话）。
   * 管理员也必须遵循工作项目所有权。
   */
  readableSessionIdsOf(channelId: string, actor: { id: string, role: string }): Set<string> {
    const sessions = this.sessionRepo().listByChannel(channelId)
    this.requireChannelMember(channelId, actor)
    const ids = new Set<string>()
    for (const session of sessions) {
      try {
        if (this.sessionAccessOf(channelId, session.id, actor).canRead) ids.add(session.id)
      }
      catch { /* 单条异常不影响其他会话的可读性判定 */ }
    }
    return ids
  }

  isWorkProjectSessionId(sessionId: string | null | undefined): boolean {
    const session = sessionId ? this.getChannelSession(sessionId) : undefined
    return !!session && isWorkProjectSession(session)
  }

  /** Channel-wide feeds retain managed-session semantics, with no project ACL bypass. */
  canReadWorkProjectSession(channelId: string, sessionId: string | null | undefined, actor: { id: string, role: string }): boolean {
    if (!sessionId) return true
    const session = this.getChannelSession(sessionId)
    if (!session || !isWorkProjectSession(session)) return true
    if (session.channelId !== channelId) return false
    try {
      return this.sessionAccessOf(channelId, sessionId, actor, { repairOwner: false }).canRead
    }
    catch {
      return false
    }
  }

  canReadWorkProjectAgent(channelId: string, agentId: string | null | undefined, actor: { id: string, role: string }): boolean {
    return this.canReadWorkProjectSession(channelId, this.sessionIdOfAgent(channelId, agentId), actor)
  }

  /** 用户已通过频道读取检查；任务未标注会话时，受派 Agent 仍可能来自私有项目。 */
  canReadWorkProjectTask(channelId: string, task: Pick<WorkspaceTask, 'sessionId' | 'assigneeId'>, actor: { id: string, role: string }): boolean {
    return this.canReadWorkProjectSession(channelId, task.sessionId, actor)
      && this.canReadWorkProjectAgent(channelId, task.assigneeId, actor)
  }

  /** 频道会话分页（访问谓词在 SQL 内完成；返回行 + 同口径计数）。 */
  listVisibleChannelSessionsPaged(
    channelId: string,
    actor: { id: string, role: string },
    opts: { limit: number, status?: 'active' | 'closed' | 'all', before?: { createdAt: string, id: string } | null } = { limit: 30 },
  ): { items: SessionAccess[], total: number, active: number, closed: number, hasMore: boolean } {
    this.requireChannelMember(channelId, actor)
    const channel = this.requireChannelRow(channelId)
    const seeAll = actor.role === 'admin' || channel.ownerUserId === actor.id
    const limit = Math.max(1, Math.min(100, opts.limit))
    const rows = this.sessionRepo().listVisiblePaged(channelId, {
      userId: actor.id,
      seeAll,
      limit: limit + 1,
      status: opts.status ?? 'all',
      before: opts.before ?? null,
    })
    const hasMore = rows.length > limit
    const page = hasMore ? rows.slice(0, limit) : rows
    const counts = this.sessionRepo().countVisible(channelId, { userId: actor.id, seeAll })
    return {
      items: page.map(row => this.sessionAccessOf(channelId, row.id, actor)),
      total: counts.total,
      active: counts.active,
      closed: counts.closed,
      hasMore,
    }
  }

  /** 频道行上的会话计数；不可见/非成员返回 null（前端不展示误导性 0）。 */
  channelSessionCounts(
    channelId: string,
    actor: { id: string, role: string },
  ): { total: number, active: number, closed: number } | null {
    try {
      this.requireChannelMember(channelId, actor)
      const channel = this.requireChannelRow(channelId)
      const seeAll = actor.role === 'admin' || channel.ownerUserId === actor.id
      return this.sessionRepo().countVisible(channelId, { userId: actor.id, seeAll })
    }
    catch {
      return null
    }
  }

  sessionSummaryOf(channelId: string, access: SessionAccess): SessionSummaryView {
    const session = access.session
    const humanMemberCount = isWorkProjectSession(session) ? (access.isMember ? 1 : 0) : this.sessionMemberRepo().countActive(session.id)
    const agentCount = Object.keys(parseJson<Record<string, string>>(session.memberMapJson, {})).length
    const ownerName = session.createdByKind === 'project'
      ? '项目任务'
      : session.createdBy === 'migration'
        ? '历史迁移'
        : isRealUser(session.createdBy)
          ? this.displayNameOf(session.createdBy)
          : '未知'
    return {
      ...access,
      ownerUserId: isRealUser(session.createdBy) ? session.createdBy : null,
      ownerName,
      humanMemberCount,
      agentCount,
    }
  }

  /**
   * 会话成员（人工 + clone）。人工含 invited/declined/left（UI 按 status 弱化）；
   * clone 从 member_map 映射到 channelAgents 静态面。
   */
  listSessionMembers(channelId: string, sessionId: string, actor: { id: string, role: string }): {
    access: ReturnType<ManagerSessionSharing['sessionAccessOf']>
    humans: Array<SessionMemberRow & { name: string }>
    agents: Array<{ agentId: string, name: string, role: string, sessionRole: string, enabled: number, state?: string }>
  } {
    const access = this.requireSessionRead(channelId, sessionId, actor)
    const humans = this.sessionMemberRepo().listBySession(sessionId)
      .filter(row => !isWorkProjectSession(access.session) || row.userId === actor.id)
      .map(row => ({ ...row, name: this.displayNameOf(row.userId) }))
    const cloneIds = Object.values(parseJson<Record<string, string>>(access.session.memberMapJson, {}))
    const agents = cloneIds
      .map(cloneId => this.deps.repos.channelAgents.findByChannelAgent(channelId, cloneId))
      .filter((row): row is NonNullable<typeof row> => !!row)
      .map(row => ({
        agentId: row.id,
        name: row.name,
        // channel 角色统一 worker（clone 定位为 peer）；会话内身份看 sessionRole。
        role: row.role,
        sessionRole: row.sessionRole ?? row.role,
        enabled: row.enabled,
      }))
    return { access, humans, agents }
  }

  /** 邀请频道成员加入会话（幂等；已 active 不降级） */
  inviteSessionMembers(input: {
    channelId: string
    sessionId: string
    actor: { id: string, role: string }
    userIds: string[]
  }): { invited: string[], skipped: Array<{ userId: string, reason: string }> } {
    const access = this.requireSessionManage(input.channelId, input.sessionId, input.actor)
    if (isWorkProjectSession(access.session)) throw new AppError(403, 'WORK_PROJECT_PRIVATE', 'Work project sessions cannot be shared')
    if (access.session.status !== 'active') throw new AppError(409, 'SESSION_CLOSED', '会话已关闭，不能再邀请成员')
    const channel = this.requireChannelRow(input.channelId)
    const invited: string[] = []
    const skipped: Array<{ userId: string, reason: string }> = []
    const seen = new Set<string>()
    for (const raw of input.userIds ?? []) {
      const userId = String(raw ?? '').trim()
      if (!userId || seen.has(userId)) continue
      seen.add(userId)
      if (userId === input.actor.id) {
        skipped.push({ userId, reason: '不能邀请自己' })
        continue
      }
      const membership = this.channelMemberRepo.findOne(input.channelId, userId)
      const isChannelOwner = channel.ownerUserId === userId
      if (!isChannelOwner && membership?.status !== 'active') {
        // 外部受邀者：先校验资格，但**不在邀请阶段写任何授权行**（成员/挂载都在接受时落库）。
        // public+chat 频道接受时按 joinPolicy 自助加入；private 频道要求发起人是 owner/admin，
        // 这条已校验的邀请行就是受邀者接受时的入频凭证。
        const invitee = userRepository.findById(userId)
        if (!invitee || (invitee as { status?: string }).status === 'disabled') {
          skipped.push({ userId, reason: '用户不存在或已停用' })
          continue
        }
        if (channel.lineId && lineMode(invitee, channel.lineId) === 'none') {
          skipped.push({ userId, reason: '没有该产线的访问授权' })
          continue
        }
        if (!(channel.visibility === 'public' && channel.chatEnabled === 1)
          && input.actor.role !== 'admin' && channel.ownerUserId !== input.actor.id) {
          skipped.push({ userId, reason: '私有频道需要频道 owner 邀请' })
          continue
        }
      }
      const existing = this.sessionMemberRepo().find(input.sessionId, userId)
      if (existing?.status === 'active') {
        skipped.push({ userId, reason: '已在会话中' })
        continue
      }
      this.sessionMemberRepo().upsertInvite(input.sessionId, userId, input.actor.id)
      this.notifyUser({
        recipientUserId: userId,
        channelId: input.channelId,
        type: 'member',
        eventId: `session_invite:${input.sessionId}:${userId}`,
        title: `邀请你加入会话「${access.session.title || access.session.id.slice(0, 8)}」`,
        body: `${this.displayNameOf(input.actor.id)} 邀请你加入会话，接受后即可查看并参与。`,
        payload: {
          kind: 'session_invite',
          sessionId: input.sessionId,
          channelId: input.channelId,
          sessionTitle: access.session.title,
          invitedBy: input.actor.id,
          invitedByName: this.displayNameOf(input.actor.id),
        },
      })
      invited.push(userId)
    }
    this.getSessionContextService().refresh(input.sessionId)
    return { invited, skipped }
  }

  /** 接受邀请（幂等：已 active 直接返回；外部受邀者按频道策略自动加入/挂载） */
  acceptSessionInvite(sessionId: string, actor: { id: string, role: string }): SessionSummaryView {
    const session = this.getChannelSession(sessionId)
    if (!session) throw new AppError(404, 'NOT_FOUND', `会话不存在: ${sessionId}`)
    if (isWorkProjectSession(session)) throw new AppError(404, 'INVITE_NOT_FOUND', '没有待接受的会话邀请')
    if (session.status !== 'active' || session.archivedAt) {
      throw new AppError(409, 'SESSION_CLOSED', '会话已关闭或已归档，不能接受邀请')
    }
    const channel = this.requireChannelRow(session.channelId)
    let workspaceId: string | undefined
    const membership = this.channelMemberRepo.findOne(session.channelId, actor.id)
    const isChannelOwner = channel.ownerUserId === actor.id
    const member = this.sessionMemberRepo().find(sessionId, actor.id)
    if (!isChannelOwner && membership?.status !== 'active') {
      if (actor.role === 'admin') {
        this.channelMemberRepo.upsert({ channelId: session.channelId, userId: actor.id, role: 'member', status: 'active' })
      }
      else if (channel.visibility === 'public' && channel.chatEnabled === 1) {
        const joined = this.joinChannel(session.channelId, { id: actor.id, role: 'user' })
        if (joined.status === 'pending') {
          throw new AppError(409, 'CHANNEL_JOIN_PENDING', '频道加入申请待 owner 批准，批准后再接受会话邀请')
        }
      }
      else if (member?.status === 'invited') {
        // 私有频道的会话邀请 = 受邀者本人同意后的入频凭证。邀请发起人已过会话管理校验,
        // 这里再按产线授权 fail-closed 复核(邀请到接受之间 grant 可能被撤销)。
        const invitee = userRepository.findById(actor.id)
        if (!invitee || (channel.lineId && lineMode(invitee, channel.lineId) === 'none')) {
          throw new AppError(403, 'LINE_FORBIDDEN', '没有该产线的访问授权，无法接受会话邀请')
        }
        this.channelMemberRepo.upsert({ channelId: session.channelId, userId: actor.id, role: 'member', status: 'active' })
      }
      else {
        throw new AppError(403, 'CHANNEL_PRIVATE', '该频道未公开，无法自行接受邀请；请联系频道 owner')
      }
      workspaceId = this.ensureChannelWorkspaceMount(actor.id, session.channelId).id
    }
    else if (isChannelOwner) {
      workspaceId = this.ensureChannelWorkspaceMount(actor.id, session.channelId).id
    }
    this.requireChannelMember(session.channelId, actor)
    if (!member || (member.status !== 'invited' && member.status !== 'active')) {
      throw new AppError(404, 'INVITE_NOT_FOUND', '没有待接受的会话邀请')
    }
    if (member.status === 'invited') {
      this.sessionMemberRepo().setStatus(sessionId, actor.id, 'active')
      this.appendSessionSystemMessage(session.channelId, sessionId, `${this.displayNameOf(actor.id)} 加入了会话`)
      this.getSessionContextService().refresh(sessionId)
    }
    return {
      ...this.sessionSummaryOf(session.channelId, this.sessionAccessOf(session.channelId, sessionId, actor)),
      ...(workspaceId ? { workspaceId } : {}),
    }
  }

  declineSessionInvite(sessionId: string, actor: { id: string, role: string }): { declined: boolean } {
    const session = this.getChannelSession(sessionId)
    if (!session) throw new AppError(404, 'NOT_FOUND', `会话不存在: ${sessionId}`)
    if (isWorkProjectSession(session)) return { declined: false }
    // 只校验“本人确有邀请行”，不要求已是频道成员：外部受邀者必须能拒绝。
    const member = this.sessionMemberRepo().find(sessionId, actor.id)
    if (!member || member.status !== 'invited') return { declined: false }
    this.sessionMemberRepo().setStatus(sessionId, actor.id, 'declined')
    return { declined: true }
  }

  /** 公开会话主动加入（幂等） */
  joinPublicSession(channelId: string, sessionId: string, actor: { id: string, role: string }): SessionSummaryView {
    const access = this.sessionAccessOf(channelId, sessionId, actor)
    if (access.session.status !== 'active') throw new AppError(409, 'SESSION_CLOSED', '会话已关闭')
    if (!access.isMember) {
      if (access.session.visibility !== 'channel') throw new AppError(403, 'SESSION_PRIVATE', '私有会话不能自行加入，请让创建者邀请你')
      this.sessionMemberRepo().upsertInvite(sessionId, actor.id, null)
      this.sessionMemberRepo().setStatus(sessionId, actor.id, 'active')
      this.appendSessionSystemMessage(channelId, sessionId, `${this.displayNameOf(actor.id)} 加入了会话`)
      this.getSessionContextService().refresh(sessionId)
    }
    return this.sessionSummaryOf(channelId, this.sessionAccessOf(channelId, sessionId, actor))
  }

  /** 成员主动离开（创建者/owner 不能离开，需关闭会话） */
  leaveSession(channelId: string, sessionId: string, actor: { id: string, role: string }): { left: boolean } {
    const access = this.sessionAccessOf(channelId, sessionId, actor)
    if (!access.member || access.member.status !== 'active') return { left: false }
    if (access.role === 'owner' || access.session.createdBy === actor.id) {
      throw new AppError(409, 'SESSION_OWNER_CANNOT_LEAVE', '会话创建者不能退出，请关闭会话或把成员移出')
    }
    this.sessionMemberRepo().setStatus(sessionId, actor.id, 'left')
    this.appendSessionSystemMessage(channelId, sessionId, `${this.displayNameOf(actor.id)} 离开了会话`)
    this.getSessionContextService().refresh(sessionId)
    return { left: true }
  }

  /** 公开/私有切换（创建者或频道 owner/admin） */
  setSessionVisibility(channelId: string, sessionId: string, actor: { id: string, role: string }, visibility: SessionVisibility): SessionSummaryView {
    const access = this.requireSessionManage(channelId, sessionId, actor)
    if (isWorkProjectSession(access.session) && visibility !== 'private') {
      throw new AppError(403, 'WORK_PROJECT_PRIVATE', 'Work project sessions cannot be shared')
    }
    if (this.sessionRepo().setVisibility(sessionId, visibility)) {
      this.appendSessionSystemMessage(channelId, sessionId, visibility === 'channel' ? '会话已公开给频道成员' : '会话已设为私有')
    }
    return this.sessionSummaryOf(channelId, this.sessionAccessOf(channelId, sessionId, actor))
  }

  /** 我的待接受邀请（跨频道；UI 邀请收件箱/通知兜底） */
  listSessionInvites(userId: string): Array<{ sessionId: string, channelId: string, channelName: string, sessionTitle: string, visibility: SessionVisibility, invitedBy: string | null, invitedByName: string, createdAt: string }> {
    return this.sessionMemberRepo().listInvitedForUser(userId).filter((row) => {
      const session = this.getChannelSession(row.sessionId)
      return session && !isWorkProjectSession(session)
    }).map(row => ({
      ...row,
      visibility: row.visibility === 'channel' ? 'channel' : 'private',
      invitedByName: row.invitedBy ? this.displayNameOf(row.invitedBy) : '系统',
    }))
  }

  /** 会话系统行：加入/离开/公开等事件落时间线（state=consumed，不触发回合） */
  protected appendSessionSystemMessage(channelId: string, sessionId: string, text: string): void {
    const message = buildMessage(channelId, 'ROLE_AGENT', [{ text }], {
      'x-aw-session-id': sessionId,
      'x-aw-system': 'session',
      'x-aw-from-label': '系统',
    })
    this.deps.repos.messages.create({
      id: message.messageId,
      channelId,
      taskId: null,
      sessionId,
      actorUserId: null,
      clientMessageId: null,
      fromAgentId: null,
      toAgentId: null,
      role: 'ROLE_AGENT',
      parts: message.parts,
      metadata: message.metadata,
      state: 'consumed',
    })
    this.ensureChannelBus(channelId).notifyMessage(message)
    this.sessionRepo().touch(sessionId)
  }
}
