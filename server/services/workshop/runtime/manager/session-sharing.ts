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
import { createChannelSessionRepo, type ChannelSessionRow } from '../../db/channel-session.repo'
import { createSessionMemberRepo, type SessionMemberRow } from '../../db/session-member.repo'
import { AppError } from '../../../../utils/errors'
import { buildMessage } from './helpers'
import { parseJson } from '../../db/database'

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
}

const isRealUser = (id: string | null | undefined): id is string =>
  typeof id === 'string' && id.length === 36 && id.includes('-')

export abstract class ManagerSessionSharing extends ManagerTasks {
  protected sessionMemberRepo = () => createSessionMemberRepo(this.deps.db)
  protected sessionRepo = () => createChannelSessionRepo(this.deps.db)

  /** 单会话访问视图（纯读；不抛 403，供列表/详情复用） */
  sessionAccessOf(channelId: string, sessionId: string, actor: { id: string, role: string }): SessionAccess {
    const session = this.getChannelSession(sessionId)
    if (!session || session.channelId !== channelId) {
      throw new AppError(404, 'NOT_FOUND', `会话不存在或不属于当前 Channel: ${sessionId}`)
    }
    this.requireChannelMember(channelId, actor)
    const channel = this.requireChannelRow(channelId)
    const member = this.sessionMemberRepo().find(sessionId, actor.id)
    const isSystemAdmin = actor.role === 'admin'
    const isChannelOwner = channel.ownerUserId === actor.id
    const isCreator = isRealUser(session.createdBy) && session.createdBy === actor.id
    const activeMember = member?.status === 'active'
    const isOwner = isChannelOwner || isCreator || member?.role === 'owner'
    const isMember = isSystemAdmin || isOwner || activeMember
    const visibility = session.visibility ?? 'private'
    const canRead = isMember || visibility === 'channel'
    const canManage = isSystemAdmin || isOwner
    const canJoin = !isMember && visibility === 'channel' && session.status === 'active'
    // 公开会话也要求先加入再发言（显式同意）；private 仅 active 成员。
    const canPost = isMember && session.status === 'active'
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
    if (access.session.status !== 'active') throw new AppError(409, 'SESSION_CLOSED', '会话已关闭，不能继续发送消息或下发任务')
    if (!access.canPost) {
      if (access.canJoin) throw new AppError(409, 'SESSION_JOIN_REQUIRED', '该会话公开但尚未加入，请先加入会话')
      throw new AppError(403, 'SESSION_FORBIDDEN', '无权向该会话发送消息（未加入或未公开）')
    }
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

  /** 可见会话清单：可读 + 公开（未加入也可发现）。invited 由邀请收件箱单独处理。 */
  listVisibleChannelSessions(channelId: string, actor: { id: string, role: string }): SessionAccess[] {
    this.requireChannelMember(channelId, actor)
    return this.sessionRepo().listByChannel(channelId)
      .map(session => this.sessionAccessOf(channelId, session.id, actor))
      .filter(access => access.canRead)
  }

  sessionSummaryOf(channelId: string, access: SessionAccess): SessionSummaryView {
    const session = access.session
    const humanMemberCount = this.sessionMemberRepo().countActive(session.id)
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
    agents: Array<{ agentId: string, name: string, role: string, enabled: number, state?: string }>
  } {
    const access = this.requireSessionRead(channelId, sessionId, actor)
    const humans = this.sessionMemberRepo().listBySession(sessionId)
      .map(row => ({ ...row, name: this.displayNameOf(row.userId) }))
    const cloneIds = Object.values(parseJson<Record<string, string>>(access.session.memberMapJson, {}))
    const agents = cloneIds
      .map(cloneId => this.deps.repos.channelAgents.findByChannelAgent(channelId, cloneId))
      .filter((row): row is NonNullable<typeof row> => !!row)
      .map(row => ({ agentId: row.id, name: row.name, role: row.role, enabled: row.enabled }))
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
        skipped.push({ userId, reason: '不是当前 Channel 的 active 成员' })
        continue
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

  /** 接受邀请（幂等：已 active 直接返回） */
  acceptSessionInvite(sessionId: string, actor: { id: string, role: string }): SessionSummaryView {
    const session = this.getChannelSession(sessionId)
    if (!session) throw new AppError(404, 'NOT_FOUND', `会话不存在: ${sessionId}`)
    this.requireChannelMember(session.channelId, actor)
    const member = this.sessionMemberRepo().find(sessionId, actor.id)
    if (!member || (member.status !== 'invited' && member.status !== 'active')) {
      throw new AppError(404, 'INVITE_NOT_FOUND', '没有待接受的会话邀请')
    }
    if (member.status === 'invited') {
      this.sessionMemberRepo().setStatus(sessionId, actor.id, 'active')
      this.appendSessionSystemMessage(session.channelId, sessionId, `${this.displayNameOf(actor.id)} 加入了会话`)
      this.getSessionContextService().refresh(sessionId)
    }
    return this.sessionSummaryOf(session.channelId, this.sessionAccessOf(session.channelId, sessionId, actor))
  }

  declineSessionInvite(sessionId: string, actor: { id: string, role: string }): { declined: boolean } {
    const session = this.getChannelSession(sessionId)
    if (!session) throw new AppError(404, 'NOT_FOUND', `会话不存在: ${sessionId}`)
    this.requireChannelMember(session.channelId, actor)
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
    this.requireSessionManage(channelId, sessionId, actor)
    if (this.sessionRepo().setVisibility(sessionId, visibility)) {
      this.appendSessionSystemMessage(channelId, sessionId, visibility === 'channel' ? '会话已公开给频道成员' : '会话已设为私有')
    }
    return this.sessionSummaryOf(channelId, this.sessionAccessOf(channelId, sessionId, actor))
  }

  /** 我的待接受邀请（跨频道；UI 邀请收件箱/通知兜底） */
  listSessionInvites(userId: string): Array<{ sessionId: string, channelId: string, channelName: string, sessionTitle: string, visibility: SessionVisibility, invitedBy: string | null, invitedByName: string, createdAt: string }> {
    return this.sessionMemberRepo().listInvitedForUser(userId).map(row => ({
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
