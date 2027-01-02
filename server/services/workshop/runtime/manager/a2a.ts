/**
 * ManagerA2A —— Agent 间消息与跨 Channel 协作
 * (拆分层,承 ManagerSessionSharing：会话访问控制/共享 → 消息与协作)
 */
import { createHash } from 'node:crypto'
import { ManagerSessionSharing } from './session-sharing'
import type { A2ACollaboration } from './contracts'
import type { A2AMessage, Part } from '../../types/a2a'
import type { WorkspaceTask } from '../../types/task'
import type { ChannelRow } from '../../db/database'
import type { ChannelMode } from '../../db/database/rows'
import { parseJson } from '../../db/database'
import { formatBriefText, type SessionBrief, type SessionCatalogItem, type SessionHistoryItem } from '../../sessions/context'
import { AppError } from '../../../../utils/errors'
import { userRepository } from '../../../../repositories/user.repository'
import { WORKSHOP_PERMISSION_SCOPE_HEADER, intersectWorkshopPermissionScope, parseWorkshopPermissionScope } from '../../../../../shared/workshop-protocol'
import { buildMessage, resolveSessionClone, rowToTask } from './helpers'
import { buildMatchQuery, unsegmentCJK } from '../memory'
import { createChannelSessionRepo } from '../../db/channel-session.repo'
import { createAutomationSessionRepo } from '../../db/automation-session.repo'
import { createChannelProductBindingRepo } from '../../db/channel-product-binding.repo'
import { activeSessionOfBaseMember, activeSessionOfMember, isSessionCloneBaseMember, isUnclosedSessionClone, SESSION_MARKER } from '../../agents/session-clone'
import { mentionsSessionHuman, pickSessionMentionTarget, pickSessionMentionTargets, sessionMentionCandidates } from './session-target'
import type { ExecutionMode } from '../../agents/agent-interface'
import { extractTaskMode, type ModeConfig } from '../execution-mode'
import { currentExecutionScope } from '../../agents/execution-scope'
import { fenceToMetadata } from '../task-engine/lease'
import { isSessionSkillReference, parseSessionSkillCommand, SESSION_SKILL_METADATA, SESSION_SKILL_PATH_REQUEST_HASH } from '../../skills/invocation'
import { sessionSkillResolver } from './session-skills'
import { sessionAttachmentMetadata } from '../../sessions/chat-attachments'
import { workspaceContextMetadata, workspaceMentionsMetadata, workspaceMentionsPrompt } from '../../sessions/workspace-context'

/** 自动化入口复用的会话句柄（base→clone 成员映射 + 会话元数据）。 */
export interface AutomationSessionHandle {
  sessionId: string
  title: string
  channelMode: ChannelMode
  visibility: 'private' | 'channel'
  productId?: string
  lineId?: string
  members: Array<{ baseAgentId: string, cloneId: string, name: string, role: string }>
}

const INTERNAL_A2A_METADATA_KEYS = new Set([
  'x-aw-agent-token', 'x-aw-daq-token', 'x-aw-task-kind', 'x-aw-task-id', 'x-aw-child-task-id',
  'x-aw-assignment-generation', 'x-aw-execution-lease-id', 'x-aw-msg-priority', 'x-aw-msg-kind',
  'x-aw-from-agent', 'x-aw-target-agent', 'x-aw-session-id', 'x-aw-system', 'x-aw-require-reply',
  'x-aw-in-reply-to', 'x-aw-reply-to', 'x-aw-task-result', 'x-aw-task-artifacts', 'x-aw-interrupted',
  'x-aw-interrupt-reason', 'x-aw-hitl-answers', 'x-aw-human-resolution', 'x-aw-source-chat-message-id',
  'x-aw-from-user-id', 'x-aw-requester-user-id', 'x-aw-client-message-id', 'x-aw-delivery-id',
  'x-aw-related-task', 'x-aw-tool', 'x-aw-from-channel', 'x-aw-chat-attachments',
  'x-aw-workspace-context', 'x-aw-workspace-mentions', 'x-aw-session-skill',
  'x-aw-session-skill-path-request-hash', 'x-aw-assistant-final', 'x-aw-relayed',
  'x-aw-handoff', 'x-aw-handoff-lead', 'x-aw-pending-handoffs', 'x-aw-cross-channel', 'x-aw-thread-root', 'x-aw-from-label', 'x-aw-to-label',
  'x-aw-team-goal', 'x-aw-team-generation', 'x-aw-team-source', 'x-aw-team-archived',
  'x-aw-exec-mode', 'x-aw-mode-config', 'x-aw-resume-of', 'x-aw-job-id',
  'x-aw-error-code', 'x-aw-producing-agent', 'x-aw-mcp-server', WORKSHOP_PERMISSION_SCOPE_HEADER,
])

/** Caller-supplied metadata cannot forge task/lease/priority/framework control markers. */
function sanitizeCallerA2AMetadata(input: Record<string, unknown> | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(input ?? {})) {
    if (INTERNAL_A2A_METADATA_KEYS.has(key.toLowerCase()) || key === '__proto__') continue
    out[key] = value
  }
  return out
}

export abstract class ManagerA2A extends ManagerSessionSharing {
  async sendA2A(
    channelId: string,
    callerAgentId: string,
    input: { toAgentId: string, parts: Part[], metadata?: Record<string, unknown> },
    collaboration?: A2ACollaboration,
  ): Promise<A2AMessage> {
    const caller = this.requireMember(channelId, callerAgentId)
    // 容错寻址:id/模板 id/名字/唯一前缀;失败错误携带当前名册(LLM 自我纠正)
    let target = this.resolveMemberRef(channelId, input.toAgentId)
    const sessions = this.listChannelSessions(channelId)
    const senderSession = activeSessionOfMember(sessions, caller.id)
    if (senderSession) {
      const map = parseJson<Record<string, string>>(senderSession.memberMapJson, {})
      const cloneId = map[target.id]
      if (cloneId) target = this.resolveMemberRef(channelId, cloneId)
      // 基础成员在会话克隆之后才加入频道：sender 已有会话，但目标没有对应 clone。
      // 不得回落投递给基础实例（那会产生无 session 回合），按 fail-closed 拒绝。
      else if (!target.sessionId) {
        throw new AppError(409, 'SESSION_MEMBER_UNAVAILABLE', `目标成员 ${target.name} 不在当前会话，不能投递（请先加入会话或刷新）`)
      }
    }
    const targetSession = activeSessionOfMember(sessions, target.id)
    const senderSessionId = caller.sessionId ?? senderSession?.id
    const targetSessionId = target.sessionId ?? targetSession?.id
    const projectSession = this.isWorkProjectSessionId(senderSessionId) || this.isWorkProjectSessionId(targetSessionId)
    if (projectSession
      && (!senderSession || !targetSession || senderSession.id !== targetSession.id)) {
      throw new AppError(403, 'SESSION_MEMBER_SCOPE_MISMATCH', 'A work project agent can only message agents in its own session')
    }
    const requiresSession = (member: typeof caller) => member.name.includes(SESSION_MARKER) || isUnclosedSessionClone(sessions, member.id)
    if ((requiresSession(caller) && !senderSession) || (requiresSession(target) && !targetSession)
      || (senderSession && targetSession && senderSession.id !== targetSession.id)) {
      throw new AppError(403, 'SESSION_MEMBER_SCOPE_MISMATCH', '成员不在同一可用会话，不能投递该消息')
    }
    // 所有入口统一过滤控制字段。仅内部协作入口可要求回执，线程由真实来信派生。
    const metadata = sanitizeCallerA2AMetadata(input.metadata)
    if (targetSession) metadata['x-aw-session-id'] = targetSession.id
    if (collaboration?.priority === 'task' || collaboration?.priority === 'immediate') {
      metadata['x-aw-msg-priority'] = collaboration.priority
    }
    const scope = currentExecutionScope()
    let recipientTaskId: string | undefined
    // 团队任务中的协作消息不是新指派。发送时固定收件人原有租约，
    // 收件人已交付或没有唯一在办任务时仅留档，绝不借下一张任务单开工。
    if (scope?.taskId && scope.agentId === caller.id && scope.channelId === channelId && senderSession && !projectSession) {
      scope.assertActive()
      const source = this.deps.repos.tasks.findById(scope.taskId)
      const root = source?.parentId ? this.deps.repos.tasks.findById(source.parentId) : source
      const mode = root && extractTaskMode({ description: root.description ?? undefined })
      // 普通 submit_task 根没有 mode 前缀，已有正式子任务即属于团队执行。
      const children = root && !root.parentId && root.source !== 'project' && !root.projectId
        ? this.deps.repos.tasks.listChildrenMeta(channelId, root.id)
        : undefined
      if (source && root && children && (children.length || mode?.config.requiredWorkerIds?.length || mode?.config.stages?.length)) {
        if (root.sessionId !== senderSession.id || source.sessionId !== senderSession.id || root.channelId !== channelId
          || source.channelId !== channelId || source.assigneeId !== caller.id || source.assignmentGeneration !== scope.assignmentGeneration
          || !scope.executionLeaseId || source.executionLeaseId !== scope.executionLeaseId) {
          throw new AppError(409, 'STALE_TEAM_TURN', '团队协作消息与当前会话或任务租约不匹配')
        }
        metadata['x-aw-team-goal'] = root.id
        metadata['x-aw-team-generation'] = root.assignmentGeneration
        metadata['x-aw-team-source'] = source.id + '@' + source.assignmentGeneration
        const candidates = root.assigneeId === target.id ? [root] : children
        const tasks = candidates.filter(t => t.assigneeId === target.id && t.sessionId === senderSession.id
          && !t.supersededByTaskId && !t.pausedAt && !t.executionLeaseRevokedAt && t.executionLeaseId
          && t.executionLeaseAgentId === target.id && ['ASSIGNED', 'SUBMITTED', 'WORKING', 'WAITING'].includes(t.state))
        const task = tasks.length === 1 ? tasks[0] : undefined
        if (task && !root.pausedAt && !root.executionLeaseRevokedAt && ['WORKING', 'WAITING'].includes(root.state)) {
          recipientTaskId = task.id
          Object.assign(metadata, fenceToMetadata({ assignmentGeneration: task.assignmentGeneration, executionLeaseId: task.executionLeaseId! }))
        }
        else metadata['x-aw-team-archived'] = 'true'
      }
    }
    if (collaboration?.requireReply === true) {
      metadata['x-aw-require-reply'] = 'true'
      // 由宿主依据当前执行租约标记交接，消息正文或调用方自填的 metadata 不可冒充。
      if (scope?.taskId && scope.channelId === channelId && scope.agentId === caller.id && senderSession) {
        const child = this.deps.repos.tasks.findById(scope.taskId)
        const parent = child?.parentId && this.deps.repos.tasks.findById(child.parentId)
        if (child && parent && parent.assigneeId === target.id && child.assigneeId === caller.id
          && child.sessionId === senderSession.id && parent.sessionId === senderSession.id
          && child.assignmentGeneration === scope.assignmentGeneration && child.executionLeaseId === scope.executionLeaseId
          && input.parts.some(p => 'text' in p && p.text.trim())) {
          const config = extractTaskMode(rowToTask(parent))?.config
          if (config?.requireHandoffAck && config.requiredWorkerIds?.includes(caller.id)) {
            scope.assertActive()
            metadata['x-aw-handoff'] = child.id + '@' + child.assignmentGeneration
          }
        }
      }
    }
    if (collaboration?.inReplyTo) {
      const original = this.deps.db.prepare(`
        SELECT task_id AS taskId, metadata_json AS meta FROM messages WHERE id = ? AND channel_id = ? AND session_id IS ?
          AND from_agent_id = ? AND to_agent_id = ?
      `).get(collaboration.inReplyTo, channelId, senderSession?.id ?? null, target.id, caller.id) as { taskId: string | null, meta: string } | undefined
      if (!original) throw new AppError(400, 'BAD_REPLY_TARGET', '引用的消息不属于当前会话双方')
      // 双方均须仍处于原任务代次。旧桥接的交接只带有 x-aw-handoff。
      const previous = parseJson<Record<string, unknown>>(original.meta, {})
      const previousSource = previous?.['x-aw-team-source'] ?? previous?.['x-aw-handoff']
      if ((previousSource && (!recipientTaskId || previousSource !== recipientTaskId + '@' + metadata['x-aw-assignment-generation']))
        || (previous?.['x-aw-team-goal'] && (previous['x-aw-team-goal'] !== metadata['x-aw-team-goal']
          || previous['x-aw-team-generation'] !== metadata['x-aw-team-generation']
          || original.taskId !== scope?.taskId || previous['x-aw-assignment-generation'] !== scope?.assignmentGeneration))) {
        metadata['x-aw-team-archived'] = 'true'
        recipientTaskId = undefined
      }
      metadata['x-aw-in-reply-to'] = collaboration.inReplyTo
      metadata['x-aw-thread-root'] = collaboration.inReplyTo
      metadata['x-aw-msg-priority'] = 'immediate'
    }
    // ── 委派链传播(§13.3「子任务和 Agent 间委派必须传播 permissionScope」)─────────
    // 调用者若正在服务一次人类发起的调用,其委派必须继承**同一个**(并只收紧)作用域:
    // 否则普通成员 @Agent 后,该 Agent 再委派给兄弟 Agent,被委派者就变回"无人类上下文",
    // 等于用一次委派把成员权限洗成系统权限。
    const callerScope = this.activeScopeOf(callerAgentId)
    const inbound = parseWorkshopPermissionScope(input.metadata?.[WORKSHOP_PERMISSION_SCOPE_HEADER])
    const delegatedScope = callerScope
      ? intersectWorkshopPermissionScope(callerScope, inbound)
      : inbound
    const message = buildMessage(channelId, 'ROLE_AGENT', input.parts, {
      ...metadata,
      ...(delegatedScope
        ? { [WORKSHOP_PERMISSION_SCOPE_HEADER]: JSON.stringify(delegatedScope) }
        : {}),
      'x-aw-target-agent': target.id,
      'x-aw-from-agent': callerAgentId,
    })
    if (recipientTaskId) message.taskId = recipientTaskId
    if (delegatedScope && !metadata['x-aw-team-archived']) this.setInvocationScope(target.id, delegatedScope)
    // 真送达契约:route 回执必须包含目标(落库 enqueue 同步完成),否则向上抛错 ——
    // 消息绝不允许"报告已发送"却没进对方信箱
    const delivered = this.route(channelId, message)
    if (!delivered.includes(target.id)) {
      // C-P1-2:未送达 → 被委派者身上的作用域必须撤销(否则一次失败委派永久收紧其权限)
      this.clearInvocationScope(target.id, delegatedScope?.invocationId ?? null)
      throw new AppError(502, 'DELIVERY_FAILED', `消息未能投递到 ${target.name} 的信箱(成员装配失败),请重试或改投其他成员`)
    }
    return message
  }

  /** 外部 RPC 使用基础成员凭据时，为这次新对话创建两端的会话实例。 */
  async sendAgentConversationMessage(
    channelId: string,
    callerAgentId: string,
    input: Parameters<ManagerA2A['sendA2A']>[2] & { productId?: string },
  ): Promise<A2AMessage> {
    const caller = this.requireMember(channelId, callerAgentId)
    const target = this.resolveMemberRef(channelId, input.toAgentId)
    const sessions = this.listChannelSessions(channelId)
    // clone 调用者：沿用其会话；base 调用者（外部 A2A）复用自己作为 key 的 active 会话，
    // 但投递必须换成双方 clone —— 基础成员之间的普通消息仍保持频道级邮件语义。
    if (activeSessionOfMember(sessions, caller.id)) {
      return this.sendA2A(channelId, caller.id, input)
    }
    if (activeSessionOfMember(sessions, target.id)) {
      return this.sendA2A(channelId, caller.id, input)
    }
    const baseSession = activeSessionOfBaseMember(sessions.filter(session => session.workProjectId == null), caller.id)
    if (baseSession) {
      const map = parseJson<Record<string, string>>(baseSession.memberMapJson, {})
      const senderCloneId = map[caller.id]
      const targetCloneId = map[target.id]
      if (senderCloneId && targetCloneId) {
        return this.sendA2A(channelId, senderCloneId, { ...input, toAgentId: targetCloneId })
      }
      // 目标尚未加入该会话：不硬投基础实例，继续走 pair 级自动化会话锚。
    }
    if (caller.name.includes(SESSION_MARKER) || target.name.includes(SESSION_MARKER)) {
      throw new AppError(409, 'SESSION_CLOSED', 'Agent 所属会话已关闭')
    }
    const { ownerUserId } = this.requireChannelRow(channelId)
    if (!ownerUserId) throw new AppError(409, 'CHANNEL_OWNER_REQUIRED', '频道需要指定会话所有者')
    const actor = { id: ownerUserId, role: 'user' }
    // 每个 (caller,target) 对复用一个 active 会话：外部 A2A 不再每次调用新建会话。
    const scope = `a2a:${channelId}:${caller.id}:${target.id}`
    const anchored = this.automationSessionId(scope, channelId)
    if (anchored) {
      const anchoredSession = createChannelSessionRepo(this.deps.db).findById(anchored)
      const map = parseJson<Record<string, string>>(anchoredSession?.memberMapJson ?? '{}', {})
      const senderCloneId = map[caller.id]
      const targetCloneId = map[target.id]
      if (senderCloneId && targetCloneId) {
        return this.sendA2A(channelId, senderCloneId, { ...input, toAgentId: targetCloneId })
      }
    }
    return this.withAutomationConversation(scope, {
      channelId, actor, productId: input.productId, title: `${caller.name} → ${target.name}`,
    }, async (created) => {
      const sender = created.members.find(member => member.baseAgentId === caller.id)
      const recipient = created.members.find(member => member.baseAgentId === target.id)
      if (!sender || !recipient) throw new AppError(409, 'SESSION_MEMBER_UNAVAILABLE', '会话没有可用的发送或接收成员')
      return this.sendA2A(channelId, sender.cloneId, { ...input, toAgentId: recipient.cloneId })
    })
  }

  /**
   * 按主键查 Channel 成员实例(跨频道)。
   * 用途:校验「Agent ↔ 工业节点绑定」的主体 —— 运行时持绑定做鉴权的是**成员实例**,
   * 不是 Agent 模板;绑到模板 id 上会得到一条永远不生效的静默绑定(实测踩过)。
   */
  findChannelAgentById(channelAgentId: string): { id: string, channelId: string, templateId: string | null } | undefined {
    const row = this.deps.repos.channelAgents.findById(channelAgentId)
    return row ? { id: row.id, channelId: row.channelId, templateId: row.templateId } : undefined
  }

  /** 某 Agent 模板已部署到哪些频道(用于把"绑错主体"的报错变成可执行提示) */
  listChannelAgentInstances(templateId: string): Array<{ id: string, channelId: string, name: string }> {
    return this.deps.repos.channelAgents.listByTemplate(templateId).map(r => ({
      id: r.id,
      channelId: r.channelId,
      name: this.deps.repos.channels.findById(r.channelId)?.name ?? r.channelId,
    }))
  }

  /**
   * 实时消息(外部/系统注入):priority=immediate → busy 时 steer 注入运行中的 omp 会话。
   * 触发器 requireReply=true → 接收方须回执(执行结果+所需内容,in_reply_to 关联)。
   */
  async sendImmediateMessage(input: {
    channelId: string
    fromAgentId?: string
    toAgentId: string
    parts: Part[]
    requireReply?: boolean
    /** 人类发送者显示名(REST 注入时的时间线归属;进入 x-aw-from-label 元数据) */
    fromLabel?: string
    /** Session Context：消息归属会话 */
    sessionId?: string
    priority?: 'immediate' | 'task'
    /** 客户端幂等键(session endpoint;经 mailbox 持久化) */
    clientMessageId?: string
    /** durable user/actor identity for session idempotency isolation */
    actorUserId?: string
    /** 额外受控元数据（服务端调用方盖章；不来自 REST 入参） */
    metadata?: Record<string, unknown>
  }): Promise<A2AMessage> {
    // 无主消息拦截:发送方必须可追溯(agent 成员或人类显示名),否则拒绝发送
    const hasFromAgent = !!input.fromAgentId && this.deps.repos.channelAgents.findByChannelAgent(input.channelId, input.fromAgentId) != null
    if (!hasFromAgent && !input.fromLabel) {
      throw new AppError(400, 'NO_SENDER', '消息缺少可追溯发送人(fromAgentId 须为本 channel 成员,或提供 fromLabel 人类显示名)')
    }
    const metadata: Record<string, unknown> = {
      ...(input.metadata ?? {}),
      'x-aw-target-agent': input.toAgentId,
      'x-aw-msg-priority': input.priority ?? 'immediate',
    }
    if (input.sessionId) metadata['x-aw-session-id'] = input.sessionId
    if (input.clientMessageId) metadata['x-aw-client-message-id'] = input.clientMessageId
    if (input.actorUserId) metadata['x-aw-from-user-id'] = input.actorUserId
    if (hasFromAgent) metadata['x-aw-from-agent'] = input.fromAgentId
    if (input.fromLabel) metadata['x-aw-from-label'] = input.fromLabel
    if (input.requireReply) metadata['x-aw-require-reply'] = 'true'
    // 人类直发（actorUserId 盖章、无 agent 身份）= ROLE_USER：时间线"用户章"语义 +
    // 回合落定的 recordDialog 沉淀门（message.ts 只认 ROLE_USER）。此前会话人工消息
    // 也是 ROLE_AGENT，导致 W1c 的"人类↔Agent 对话沉淀"在会话路径从未触发
    // （群聊路径 chat.ts 一直是 ROLE_USER）。agent/内核消息保持 ROLE_AGENT 不变。
    const humanSender = !hasFromAgent && !!input.actorUserId
    const message = buildMessage(input.channelId, humanSender ? 'ROLE_USER' : 'ROLE_AGENT', input.parts, metadata)
    const delivered = this.route(input.channelId, message)
    if (!delivered.includes(input.toAgentId)) {
      throw new AppError(502, 'DELIVERY_FAILED', `消息未能投递到 ${input.toAgentId} 的信箱,请重试`)
    }
    return message
  }

  /** Channel 消息入口：显式选择会话时续聊，否则为这次投递新建会话。 */
  async sendChannelMessage(input: {
    channelId: string
    actor: { id: string, role: string }
    sessionId?: string
    productId?: string
    toAgentId?: string
    fromAgentId?: string
    fromLabel: string
    text: string
    priority: 'immediate' | 'task'
    requireReply?: boolean
  }): Promise<A2AMessage & { sessionId: string }> {
    const { channelId, actor, priority } = input
    const text = input.text.trim()
    if (!text) throw new AppError(400, 'BAD_REQUEST', '消息文本不能为空')
    const target = input.toAgentId ?? this.requireChannelRow(channelId).leadAgentId
    if (!target) throw new AppError(409, 'SESSION_LEAD_UNAVAILABLE', '频道没有可作为默认目标的 Leader')
    const deliver = async (sessionId: string) => {
      const { session } = this.requireSessionPost(channelId, sessionId, actor)
      const members = parseJson<Record<string, string>>(session.memberMapJson, {})
      const resolveClone = (ref: string) => {
        const member = this.resolveMemberRef(channelId, ref)
        const cloneId = resolveSessionClone(members, member.id)
        if (!cloneId || !this.deps.repos.channelAgents.findByChannelAgent(channelId, cloneId)?.enabled) {
          throw new AppError(409, 'SESSION_MEMBER_UNAVAILABLE', '目标或发送成员不属于该会话，或成员已停用')
        }
        return cloneId
      }
      const toAgentId = resolveClone(target)
      const fromAgentId = input.fromAgentId ? resolveClone(input.fromAgentId) : undefined
      const parts = [{ text }]
      const message = fromAgentId && priority === 'task'
        ? await this.sendA2A(channelId, fromAgentId, {
            toAgentId,
            parts,
          }, { priority, requireReply: input.requireReply })
        : await this.sendImmediateMessage({
            channelId, fromAgentId, toAgentId, parts, sessionId, priority,
            fromLabel: input.fromLabel, actorUserId: actor.id, requireReply: input.requireReply ?? !fromAgentId,
          })
      return { ...message, sessionId }
    }
    if (input.sessionId) return deliver(input.sessionId)
    return this.withNewConversation({ channelId, actor, productId: input.productId, title: text.split('\n')[0] },
      created => deliver(created.sessionId))
  }

  async sendChannelConversationChat(
    channelId: string,
    actor: { id: string, role: string },
    input: Parameters<ManagerA2A['sendChatMessage']>[2] & { sessionId?: string, productId?: string },
  ) {
    this.requireChannelChatEnabled(channelId, actor)
    if (!input.text.trim()) throw new AppError(400, 'BAD_REQUEST', '消息文本不能为空')
    const existing = input.clientMessageId ? this.chatMessageRepo.findByClientId(channelId, input.clientMessageId) : undefined
    if (existing) {
      return { ...this.replayChatMessage(existing), sessionId: this.chatSessionId(channelId, existing.id) }
    }
    const replySessionId = input.replyToId ? this.chatSessionId(channelId, input.replyToId) : undefined
    if (replySessionId && input.sessionId && replySessionId !== input.sessionId) {
      throw new AppError(400, 'BAD_REPLY_TARGET', '引用消息不属于指定会话')
    }
    const deliver = (sessionId: string) => {
      const { session } = this.requireSessionPost(channelId, sessionId, actor)
      if (session.visibility !== 'channel') throw new AppError(403, 'SESSION_FORBIDDEN', '群聊只能写入频道公开会话')
      const members = parseJson<Record<string, string>>(session.memberMapJson, {})
      const result = this.sendChatMessage(channelId, actor, input, { id: sessionId, members })
      return { ...result, sessionId: this.chatSessionId(channelId, result.message.id) }
    }
    const sessionId = input.sessionId ?? replySessionId
    if (sessionId) return deliver(sessionId)
    return this.withNewConversation({ channelId, actor, productId: input.productId, title: input.text.split('\n')[0], visibility: 'channel' },
      async (created) => {
        const result = deliver(created.sessionId)
        if (result.duplicates) await this.closeChannelSession({ channelId, actor, sessionId: created.sessionId })
        return result
      })
  }

  // ===== Session Context 只读面 + Channel session 执行入口 =====

  /** 单 session 的确定性 brief（缓存缺失时惰性构建）。 */
  getSessionBrief(sessionId: string): SessionBrief | null {
    return this.getSessionContextService().briefOf(sessionId)
  }

  /** 注入 prompt 前的最终装配文本（UI 预览/验收共用；full 档）。 */
  getSessionContextBlock(sessionId: string): string | null {
    const brief = this.getSessionContextService().briefOf(sessionId)
    if (!brief) return null
    return formatBriefText(brief, 'full')
  }

  /** Channel 会话目录（给 UI/lead；不返回其他 session 原文）。 */
  listSessionCatalog(channelId: string, limit = 20): SessionCatalogItem[] {
    this.requireChannelRow(channelId)
    return this.getSessionContextService().catalog(channelId, limit)
  }

  /** 有界 session history（messages + tasks）。默认人类时间线；内部 A2A 需显式开启。 */
  getSessionHistory(sessionId: string, limit = 80, opts: { includeInternal?: boolean } = {}): SessionHistoryItem[] {
    return this.getSessionContextService().history(sessionId, limit, opts)
  }

  /** Project 的 project/task session 目录。 */
  listProjectSessionCatalog(projectId: string, limit = 50): SessionCatalogItem[] {
    return this.getSessionContextService().projectCatalog(projectId, limit)
  }

  async listFirstMessageSkills(input: {
    channelId: string
    actor: { id: string, role: string }
    toAgentId?: string
  }) {
    const channel = this.requireChannelMember(input.channelId, input.actor, { repairOwner: false })
    const targetId = input.toAgentId ?? channel.leadAgentId
    const target = targetId && this.deps.repos.channelAgents.findByChannelAgent(channel.id, targetId)
    if (!target || !isSessionCloneBaseMember(target)) {
      throw input.toAgentId
        ? new AppError(409, 'SESSION_MEMBER_UNAVAILABLE', '目标成员不可用于新会话')
        : new AppError(409, 'SESSION_LEAD_UNAVAILABLE', '频道没有可用于新会话的 Leader')
    }
    // New clones copy the base prefab binding, not the base agent's stored session overrides.
    // The clone role is worker, including for the channel lead.
    return sessionSkillResolver(this.deps.db, { ...target, role: 'worker' }).list()
  }

  async listSessionSkills(input: {
    channelId: string
    sessionId: string
    actor: { id: string, role: string }
    toAgentId?: string
  }) {
    const access = this.requireSessionRead(input.channelId, input.sessionId, input.actor)
    if (!access.canPost) return []
    const channel = this.requireChannelRow(input.channelId)
    const memberMap = parseJson<Record<string, string>>(access.session.memberMapJson, {})
    const target = this.resolveSessionMessageTarget(channel, memberMap, input.toAgentId)
    return sessionSkillResolver(this.deps.db, target.id).list()
  }

  private resolveSessionMessageTarget(
    channel: ChannelRow,
    memberMap: Record<string, string>,
    explicit?: string,
    mentioned?: string,
  ) {
    let target = mentioned
    if (explicit) {
      const resolved = this.resolveMemberRef(channel.id, explicit).id
      target = resolveSessionClone(memberMap, resolved)
      if (!target) throw new AppError(409, 'SESSION_MEMBER_UNAVAILABLE', '目标成员不属于该会话的成员实例')
    }
    if (!target) {
      target = channel.leadAgentId ? memberMap[channel.leadAgentId] : undefined
      if (!target) throw new AppError(409, 'SESSION_LEAD_UNAVAILABLE', '会话没有可用的 Leader clone，无法路由默认消息')
    }
    const row = this.deps.repos.channelAgents.findByChannelAgent(channel.id, target)
    if (!row || row.enabled !== 1) throw new AppError(409, 'SESSION_MEMBER_UNAVAILABLE', '会话成员实例不存在或已停用')
    return row
  }

  /**
   * Channel 手工会话的人类消息入口：投给该 session 的 clone 成员。
   *
   * 目标选择（确定性）：
   *  1. 正文 @ 了某个会话成员（clone 名或基础成员名）→ 投给该成员的 clone：
   *     人类直呼 worker 时它就是本轮回答者，回执经 requireReply 平台代投落回时间线；
   *  2. 否则投给基础 lead 的 clone（会话的缺省应答者）。
   *
   * 旧实现无条件投 lead，导致「@worker 的提问被 lead 转派成任务、worker 完成后
   * 时间线没有面向人类的回复」（2026-11-29 实测）。clone 统一 worker 定位，
   * 因此两条路径都是 peer 回合（不是任务派发）。
   */
  async sendSessionMessage(input: {
    channelId: string
    sessionId: string
    actor: { id: string, role: string }
    text: string
    attachmentIds?: string[]
    /** 客户端幂等键(同 channel/session/actor 内 durable;缺省保持一次性消息语义) */
    clientMessageId?: string
    /**
     * 显式目标（可选）：基础成员 / 会话 clone 的 id、名字或唯一前缀。
     * 缺省按正文 @ 解析；**没有任何 Agent 目标时是人类闲聊**（落会话、不触发回合）。
     * 会话驱动改造后，群聊 @Agent / 消息模式首条也走这里，需显式携带目标。
     */
    toAgentId?: string
    /** 人类发送者显示名（时间线署名；缺省回落到用户展示名） */
    fromLabel?: string
    /** 续跑：被中断回合的部分输出消息 id（plan §7.1 resume-of） */
    resumeOf?: string
    /** R33 工作区绑定（可选）：仍处于未绑定状态的会话在首条消息时绑定；校验由服务端完成 */
    workspaceId?: string | null
    /** IDE 当前打开文件（工作区相对路径 + 可选行号），服务端校验后注入提示词与消息元数据 */
    workspaceContext?: { path: string, lineStart?: number, lineEnd?: number }
    /** Composer @ 选择的工作区文件/文件夹（相对路径），服务端校验后注入提示词与消息元数据 */
    workspaceMentions?: Array<{ path: string, kind: 'file' | 'directory' }>
  }): Promise<{ messageId: string, toAgentId?: string, toAgentName?: string }> {
    const channel = this.deps.repos.channels.findById(input.channelId)
    if (!channel) throw new AppError(404, 'NOT_FOUND', `Channel 不存在: ${input.channelId}`)
    // 会话成员才能发言；公开会话需先加入（requireSessionPost 给出 SESSION_JOIN_REQUIRED）
    const access = this.requireSessionPost(input.channelId, input.sessionId, input.actor)
    const workspaceContext = input.workspaceContext
      ? this.validateSessionWorkspaceContext(input.channelId, input.sessionId, input.actor, input.workspaceContext)
      : undefined
    const workspaceMentions = input.workspaceMentions !== undefined
      ? this.validateSessionWorkspaceMentions(input.channelId, input.sessionId, input.actor, input.workspaceMentions)
      : undefined
    // R33 工作区绑定(B2):单向、服务端校验(workspace 存在 + owner 匹配 + 频道已挂载);
    // 自动化会话(auto)永不绑定;已绑定会话重复携带同一 workspace 幂等,改绑一律拒绝。
    if (input.workspaceId) {
      if (access.session.instanceKind === 'auto') {
        throw new AppError(400, 'WORKSPACE_BINDING_UNSUPPORTED', '自动化会话不绑定工作区(始终跟随频道策略)')
      }
      const boundId = access.session.workspaceId ?? null
      if (boundId && boundId !== input.workspaceId) {
        throw new AppError(409, 'WORKSPACE_SESSION_ALREADY_BOUND', '会话已绑定其他工作区,绑定不可更改')
      }
      if (!boundId) {
        this.assertWorkspaceChannelBinding(input.workspaceId, input.channelId, input.actor.id)
        if (!createChannelSessionRepo(this.deps.db).bindWorkspaceOnce(input.sessionId, input.workspaceId)) {
          // 并发绑定竞态:回读裁决(另一方绑定到别的 workspace → 拒绝;同值 → 视为幂等成功)
          const winner = createChannelSessionRepo(this.deps.db).findById(input.sessionId)?.workspaceId ?? null
          if (winner !== input.workspaceId) {
            throw new AppError(409, 'WORKSPACE_SESSION_ALREADY_BOUND', '会话已绑定其他工作区,绑定不可更改')
          }
        }
      }
    }
    const skillCommand = parseSessionSkillCommand(input.text)
    const attachmentMetadata = sessionAttachmentMetadata({
      channelId: input.channelId,
      sessionId: input.sessionId,
      userId: input.actor.id,
    }, input.attachmentIds ?? [])
    if (!input.text.trim() && !input.attachmentIds?.length && !workspaceMentions?.length) {
      throw new AppError(400, 'BAD_REQUEST', 'Message text, attachments, or workspace references are required')
    }
    const memberMap = parseJson<Record<string, string>>(access.session.memberMapJson, {})
    // Skill arguments are literal. Only ordinary messages use body mentions for routing.
    const mentioned = skillCommand || input.toAgentId
      ? undefined
      : pickSessionMentionTarget(input.text, sessionMentionCandidates(this.deps.repos.channelAgents.listByChannel(input.channelId), memberMap))
    const fromLabel = input.fromLabel ?? this.displayNameOf(input.actor.id)
    // /task 是任务语法：消息 API fail-closed，避免把任务当聊天发出去。
    if (/^\/task(?:\s|$)/i.test(input.text.trim())) {
      throw new AppError(400, 'TASK_ENDPOINT_REQUIRED', '/task 请走会话任务接口（任务模式或任务 API），不能作为普通消息发送')
    }
    // 无 Agent 目标：
    //  - 仅 @人类 → 人类群聊（保留多人会话闲聊）；
    //  - 其余（无 @ / 未知 @）→ 默认发给该会话的 Leader clone，而不是静默落成人类消息。
    if (!skillCommand && !input.toAgentId && !mentioned) {
      const humanNames = this.sessionMemberRepo().listBySession(input.sessionId)
        .filter(member => member.status === 'active')
        .map(member => this.displayNameOf(member.userId))
        .filter(Boolean)
      const humanChat = mentionsSessionHuman(input.text, humanNames)
      if (humanChat) {
        const human = this.appendSessionHumanMessage({
          channelId: input.channelId,
          sessionId: input.sessionId,
          actor: input.actor,
          text: input.text,
          clientMessageId: input.clientMessageId,
          fromLabel,
          metadata: { ...attachmentMetadata, ...workspaceContextMetadata(workspaceContext), ...workspaceMentionsMetadata(workspaceMentions) },
        })
        return { messageId: human.messageId }
      }
    }
    const targetRow = this.resolveSessionMessageTarget(channel, memberMap, input.toAgentId, mentioned?.agentId)
    const target = targetRow.id
    let skillRef: unknown
    let skillRequestHash: string | undefined
    let messageText = input.text.trim()
    if (skillCommand) {
      // Keep retries tied to the originally enqueued revision even when files later change.
      const previous = input.clientMessageId && this.deps.repos.messages.findByClientMessageId(
        input.channelId, input.sessionId, input.actor.id, input.clientMessageId,
      )
      const previousMetadata = previous ? parseJson<Record<string, unknown>>(previous.metadataJson, {}) : undefined
      if (!('name' in skillCommand)) {
        // Exact IDs and paths are canonicalized for display. Keep the original payload
        // fingerprint so a retry cannot silently switch to another source with the same name.
        skillRequestHash = createHash('sha256').update(messageText).digest('hex')
      }
      if (previousMetadata && previousMetadata[SESSION_SKILL_PATH_REQUEST_HASH] !== skillRequestHash) {
        throw new AppError(409, 'SESSION_MESSAGE_IDEMPOTENCY_CONFLICT', 'clientMessageId 已被同一 actor 用于不同 payload')
      }
      skillRef = previousMetadata
        ? previousMetadata[SESSION_SKILL_METADATA]
        : await sessionSkillResolver(this.deps.db, target).resolve(skillCommand)
      if (!('name' in skillCommand)) {
        if (!isSessionSkillReference(skillRef)) throw new AppError(404, 'SKILL_NOT_AVAILABLE', 'Skill is unavailable in this session')
        messageText = `/skill ${skillRef.name}${skillCommand.args ? `\n${skillCommand.args}` : ''}`
      }
    }
    const resumeOf = input.resumeOf?.trim() || undefined
    const parts: Part[] = []
    if (resumeOf) {
      parts.push({
        text: `【继续未完成的回合】你上一次回合被中断（resume_of=${resumeOf}）。请先核对已有部分输出，从中断处继续，不要重复已完成的步骤。`,
      })
    }
    parts.push({ text: messageText })
    const message = await this.sendImmediateMessage({
      channelId: input.channelId,
      toAgentId: target,
      fromLabel,
      requireReply: true,
      sessionId: input.sessionId,
      clientMessageId: input.clientMessageId,
      actorUserId: input.actor.id,
      metadata: {
        ...attachmentMetadata,
        ...workspaceContextMetadata(workspaceContext),
        ...workspaceMentionsMetadata(workspaceMentions),
        ...(resumeOf ? { 'x-aw-resume-of': resumeOf } : {}),
        ...(skillRef ? { [SESSION_SKILL_METADATA]: skillRef } : {}),
        ...(skillRequestHash ? { [SESSION_SKILL_PATH_REQUEST_HASH]: skillRequestHash } : {}),
      },
      parts,
    })
    this.getSessionContextService().refresh(input.sessionId)
    return { messageId: message.messageId, toAgentId: target, toAgentName: targetRow.name }
  }

  /**
   * 人类闲聊消息：写一条 session 归属的 mailbox 行（无投递、不触发回合），
   * 再经频道总线实时推给所有订阅者（断线后由会话消息 REST 补齐）。
   */
  protected appendSessionHumanMessage(input: {
    channelId: string
    sessionId: string
    actor: { id: string, role: string }
    text: string
    clientMessageId?: string
    fromLabel: string
    metadata?: Record<string, unknown>
  }): { messageId: string } {
    const text = input.text.trim()
    if (!text) throw new AppError(400, 'BAD_REQUEST', '消息文本不能为空')
    const message = buildMessage(input.channelId, 'ROLE_USER', [{ text }], {
      ...input.metadata,
      'x-aw-session-id': input.sessionId,
      'x-aw-from-user-id': input.actor.id,
      'x-aw-from-label': input.fromLabel,
    })
    const row = {
      id: message.messageId,
      channelId: input.channelId,
      taskId: null,
      sessionId: input.sessionId,
      actorUserId: input.actor.id,
      clientMessageId: input.clientMessageId ?? null,
      fromAgentId: null,
      toAgentId: null,
      role: 'ROLE_USER' as const,
      parts: message.parts,
      metadata: message.metadata,
      state: 'consumed' as const,
    }
    if (input.clientMessageId) {
      const result = this.deps.repos.messages.createSessionIdempotent(row)
      if (!result.inserted) {
        if (!this.deps.repos.messages.sameSessionPayload(result.row, row)) {
          throw new AppError(409, 'SESSION_MESSAGE_IDEMPOTENCY_CONFLICT', 'clientMessageId 已被同一 actor 用于不同 payload')
        }
        message.messageId = result.row.id
        return { messageId: message.messageId }
      }
    }
    else {
      this.deps.repos.messages.create(row)
    }
    this.ensureChannelBus(input.channelId).notifyMessage(message)
    this.getSessionContextService().refresh(input.sessionId)
    return { messageId: message.messageId }
  }

  /**
   * 会话时间线（持久化历史，正序）。归属口径与 message.repo.listBySession 一致：
   * session_id 列 + 本会话 clone 成员的 from/to 兜底。
   */
  listSessionMessages(
    channelId: string,
    sessionId: string,
    opts: { limit: number, before?: { createdAt: string, id: string } },
  ): Array<{
    id: string
    channelId: string
    taskId: string | null
    sessionId: string | null
    actorUserId: string | null
    clientMessageId: string | null
    fromAgentId: string | null
    toAgentId: string | null
    role: string
    parts: Part[]
    metadata: Record<string, unknown>
    state: string
    createdAt: string
    consumedAt: string | null
  }> {
    const row = this.deps.db.prepare('SELECT member_map_json AS memberMapJson FROM channel_sessions WHERE id = ?').get(sessionId) as { memberMapJson: string } | undefined
    const memberMap = parseJson<Record<string, string>>(row?.memberMapJson ?? '{}', {})
    const rows = this.deps.repos.messages.listBySession(
      channelId,
      sessionId,
      Object.values(memberMap),
      Math.max(1, Math.min(500, opts.limit)),
      opts.before,
    )
    return rows.reverse().map(item => ({
      id: item.id,
      channelId: item.channelId,
      taskId: item.taskId,
      sessionId: item.sessionId,
      actorUserId: item.actorUserId,
      clientMessageId: item.clientMessageId,
      fromAgentId: item.fromAgentId,
      toAgentId: item.toAgentId,
      role: item.role,
      parts: parseJson<Part[]>(item.partsJson, []),
      metadata: parseJson<Record<string, unknown>>(item.metadataJson, {}),
      state: item.state,
      createdAt: item.createdAt,
      consumedAt: item.consumedAt,
    }))
  }

  /**
   * 会话任务：把任务发进指定会话（clone 成员）。
   *
   * 与信道级 submitChannelTask 的差别只在归属校验：任务行、assign 消息、后续子任务
   * 都必须继承 session_id，时间线/任务线才能按会话稳定回放（2026-12-02 会话驱动）。
   */
  async submitSessionTask(input: {
    channelId: string
    sessionId: string
    actor: { id: string, role: string }
    title: string
    description?: string
    parts?: Part[]
    mode?: ExecutionMode
    modeConfig?: ModeConfig
    /** 基础成员或本会话 clone；缺省 = 会话 lead clone */
    assigneeId?: string
    fromLabel?: string
    budgetMinutes?: number
    creatorAgentId?: string
    /** Composer @ 选择的工作区文件/文件夹（相对路径） */
    workspaceMentions?: Array<{ path: string, kind: 'file' | 'directory' }>
    /** R34-09 客户端幂等键 */
    clientTaskId?: string
  }, replay = false): Promise<WorkspaceTask> {
    const channel = this.deps.repos.channels.findById(input.channelId)
    if (!channel) throw new AppError(404, 'NOT_FOUND', `Channel 不存在: ${input.channelId}`)
    // 会话成员才能下发任务；公开会话需先加入（SESSION_JOIN_REQUIRED）
    this.requireSessionPost(input.channelId, input.sessionId, input.actor)
    const session = this.getChannelSession(input.sessionId)
    if (!session || session.channelId !== input.channelId) {
      throw new AppError(404, 'NOT_FOUND', `会话不存在或不属于当前 Channel: ${input.sessionId}`)
    }
    if (session.status !== 'active') throw new AppError(409, 'SESSION_CLOSED', '会话已关闭，不能继续下发任务')
    const workspaceMentions = input.workspaceMentions !== undefined
      ? this.validateSessionWorkspaceMentions(input.channelId, input.sessionId, input.actor, input.workspaceMentions)
      : undefined
    const stripTask = (value: string | undefined): string => String(value ?? '').replace(/^\/task(?:\s+|$)/i, '').trim()
    const title = stripTask(input.title)
    if (!title) throw new AppError(400, 'BAD_REQUEST', '任务标题不能为空（/task 后需要标题）')
    const description = stripTask(input.description)
    const memberMap = parseJson<Record<string, string>>(session.memberMapJson, {})
    const candidates = sessionMentionCandidates(this.deps.repos.channelAgents.listByChannel(input.channelId), memberMap)
    const mentionText = [
      title,
      description,
      ...(input.parts ?? []).map(part => String((part as { text?: string }).text ?? '')),
    ].join('\n')
    const mentions = pickSessionMentionTargets(mentionText, candidates)
    if (mentions.length > 1) {
      throw new AppError(400, 'TASK_ASSIGNEE_AMBIGUOUS', `任务只能指定一个 Agent，当前命中 ${mentions.length} 个：${mentions.map(m => m.name).join('、')}`)
    }
    const assigneeId = input.assigneeId ?? mentions[0]?.agentId
    const parts = [...(input.parts ?? [])]
    if (workspaceMentions?.length) parts.push({ text: workspaceMentionsPrompt(workspaceMentions) })
    return this.submitChannelTask({
      channelId: input.channelId,
      title,
      description: description || undefined,
      parts: parts.length ? parts : input.parts,
      mode: input.mode,
      modeConfig: input.modeConfig,
      assigneeId,
      fromLabel: input.fromLabel,
      budgetMinutes: input.budgetMinutes,
      creatorAgentId: input.creatorAgentId,
      sessionId: input.sessionId,
      clientTaskId: input.clientTaskId,
      messageMetadata: workspaceMentionsMetadata(workspaceMentions),
    }, {
      replay,
      submitNext: (assigneeId, clientTaskId) => {
        // 不能沿用上轮的 admin 身份，也不能把原频道属主的写权限降格为普通会话权限继续执行。
        const actor = userRepository.findById(input.actor.id)
        if (!actor || actor.status !== 'active' || actor.role !== input.actor.role) {
          throw new AppError(403, 'SESSION_FORBIDDEN', '循环提交者已停用或角色发生变化')
        }
        if (channel.ownerUserId === actor.id) this.requireChannelWritableForUser(channel.id, actor.id)
        if (this.deps.repos.channelAgents.findByChannelAgent(channel.id, assigneeId)?.enabled !== 1) {
          throw new AppError(409, 'SESSION_MEMBER_UNAVAILABLE', '循环任务目标已停用')
        }
        return this.submitSessionTask({ ...input, actor, assigneeId, clientTaskId }, true)
      },
    })
  }

  async submitAgentConversationTask(input: {
    channelId: string
    callerAgentId: string
    assigneeId?: string
    title: string
    description?: string
    parts?: Part[]
    productId?: string
  }): Promise<WorkspaceTask> {
    this.requireMember(input.channelId, input.callerAgentId)
    const channel = this.requireChannelRow(input.channelId)
    const session = activeSessionOfMember(this.listChannelSessions(channel.id), input.callerAgentId)
    const task = { ...input, creatorAgentId: input.callerAgentId }
    if (session) return this.submitChannelTask({ ...task, assigneeId: input.assigneeId ?? input.callerAgentId, sessionId: session.id })
    if (!channel.ownerUserId) throw new AppError(409, 'CHANNEL_OWNER_REQUIRED', '频道需要指定会话所有者')
    return this.submitChannelConversationTask({ ...task, actor: { id: channel.ownerUserId, role: 'user' } })
  }

  canReadAgentConversationTask(channelId: string, callerAgentId: string, task: WorkspaceTask): boolean {
    if (task.channelId !== channelId) return false
    if (!task.sessionId || task.creatorId === callerAgentId) return true
    const session = this.getChannelSession(task.sessionId)
    return !!session && session.channelId === channelId && !!activeSessionOfMember([session], callerAgentId)
  }

  // 首次派发创建会话时会让出事件循环，此时任务表中还没有可供幂等查询的行。
  private readonly pendingConversationTasks = new Map<string, Promise<WorkspaceTask>>()

  async submitChannelConversationTask(input: Omit<Parameters<ManagerA2A['submitSessionTask']>[0], 'sessionId'> & {
    sessionId?: string
    productId?: string
  }): Promise<WorkspaceTask> {
    if (input.sessionId) return this.submitSessionTask({ ...input, sessionId: input.sessionId })
    const create = () => this.withNewConversation(input, created => this.submitSessionTask({ ...input, sessionId: created.sessionId }))
    if (!input.clientTaskId) return create()
    const key = JSON.stringify([input.channelId, input.clientTaskId, input.actor.id])
    const pending = this.pendingConversationTasks.get(key)
    if (pending) await pending
    const existing = this.deps.repos.tasks.findRootByClientTaskId(input.channelId, input.clientTaskId)
    if (existing) {
      const session = existing.sessionId && this.getChannelSession(existing.sessionId)
      if (!session || session.channelId !== input.channelId || session.createdBy !== input.actor.id
        || (input.productId && input.productId !== session.productId)) {
        throw new AppError(409, 'PROJECT_SOURCE_CONFLICT', 'clientTaskId 已绑定其他会话,拒绝复用')
      }
      this.requireSessionPost(input.channelId, session.id, input.actor)
      return rowToTask(existing)
    }
    const task = create()
    this.pendingConversationTasks.set(key, task)
    try {
      return await task
    }
    finally {
      this.pendingConversationTasks.delete(key)
    }
  }

  /**
   * 会话任务线（服务端按会话归属过滤）。
   *
   * 归属口径：任务行 session_id 命中，或 assignee 属于本会话 clone 集合（旧任务兜底）。
   * 返回整棵树（root + 子任务），由前端按 parentId 组树/只展示 root。
   */
  listSessionTasks(channelId: string, sessionId: string): WorkspaceTask[] {
    const session = this.getChannelSession(sessionId)
    if (!session || session.channelId !== channelId) {
      throw new AppError(404, 'NOT_FOUND', `会话不存在或不属于当前 Channel: ${sessionId}`)
    }
    const clones = new Set(Object.values(parseJson<Record<string, string>>(session.memberMapJson, {})))
    return this.deps.repos.tasks.listByChannel(channelId)
      .filter(row => row.sessionId ? row.sessionId === sessionId : !!row.assigneeId && clones.has(row.assigneeId))
      .map(rowToTask)
      .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
  }

  /**
   * 会话 root 队列权威投影（plan §7.3 / API 契约）：
   * Channel root queue 是 Channel 级事实；session 视图必须由后端派生，避免前端把
   * 别的会话的 active root 误当作本会话的排队原因。
   *
   * - roots = 本会话 root 任务（sessionId 或 assignee 属于会话 clone），按 rootQueueSeq/创建时间排序；
   * - paused root 仍占位（plan：暂停不自动推进队列）；
   * - blockedByRootId = Channel active root 且不属于本会话时给出阻塞来源；
   * - queuePosition 从 2 起（与 Channel rootQueue 同口径）。
   */
  sessionRootQueue(channelId: string, sessionId: string, user: { id: string, role: string }): {
    sessionId: string
    activeRootId: string | null
    activeRoot: WorkspaceTask | null
    queuedRoots: Array<{ task: WorkspaceTask, position: number }>
    completedRoots: number
    channelActiveRootId: string | null
    blockedByRootId: string | null
  } {
    this.requireSessionReadable(channelId, sessionId, user)
    const tasks = this.listSessionTasks(channelId, sessionId)
    const roots = tasks
      .filter(t => !t.parentId)
      .sort((a, b) => (a.rootQueueSeq ?? Number.MAX_SAFE_INTEGER) - (b.rootQueueSeq ?? Number.MAX_SAFE_INTEGER)
        || String(a.createdAt).localeCompare(String(b.createdAt)))
    const terminal = (t: WorkspaceTask): boolean => t.state === 'COMPLETED' || t.state === 'FAILED' || t.state === 'CANCELED'
    const open = roots.filter(t => !terminal(t))
    const completed = roots.filter(terminal).length
    const channelActiveRootId = this.getTaskEngine().activeRootOf(channelId)?.id ?? null
    const sessionRootIds = new Set(roots.map(t => t.id))
    return {
      sessionId,
      activeRootId: open[0]?.id ?? null,
      activeRoot: open[0] ?? null,
      queuedRoots: open.slice(1).map((task, i) => ({ task, position: i + 2 })),
      completedRoots: completed,
      channelActiveRootId,
      blockedByRootId: channelActiveRootId && !sessionRootIds.has(channelActiveRootId) ? channelActiveRootId : null,
    }
  }

  /**
   * 开启对话（ChatGPT 式「首条消息即建会话」）：
   *  1. 创建会话（克隆基础成员 + 复制绑定面）；
   *  2. 首条消息/任务投进该会话（任务行/消息均带 session_id）；
   *  3. 首条失败则尽力回收会话，避免留下空 active 会话。
   *
   * 客户端因此只需一次请求即可完成「建会话 + 选中 + 首条落库」，
   * 不会出现「会话建了但消息没发出去」的半成品状态。
   */
  async startSessionConversation(input: {
    channelId: string
    actor: { id: string, role: string }
    kind: 'chat' | 'message' | 'task'
    /** chat/message 的正文 */
    text?: string
    /** 会话标题；缺省取首行/任务标题 */
    title?: string
    productId?: string
    memoryPolicy?: 'session' | 'shared'
    /** 会话可见性（缺省 private；channel=频道公开） */
    visibility?: 'private' | 'channel'
    /** 用户选择的工作目录（仅普通会话可绑定） */
    workProjectId?: string | null
    /** R33 工作区绑定（可选；存在性/归属/挂载由服务端校验，绑定单向不可改） */
    workspaceId?: string | null
    /** 新会话的显式目标（当前频道的基础成员 ID） */
    toAgentId?: string
    clientMessageId?: string
    /** IDE 当前打开文件上下文（工作区相对路径 + 可选行号） */
    workspaceContext?: { path: string, lineStart?: number, lineEnd?: number }
    /** Composer @ 选择的工作区文件/文件夹（相对路径） */
    workspaceMentions?: Array<{ path: string, kind: 'file' | 'directory' }>
    /** 人类发送者显示名（任务 assign 行署名） */
    fromLabel?: string
    task?: {
      title: string
      description?: string
      parts?: Part[]
      mode?: ExecutionMode
      modeConfig?: ModeConfig
      assigneeId?: string
      budgetMinutes?: number
      workspaceMentions?: Array<{ path: string, kind: 'file' | 'directory' }>
    }
  }): Promise<{
    sessionId: string
    title: string
    members: Array<{ baseAgentId: string, cloneId: string, name: string, role: string }>
    messageId?: string
    toAgentId?: string
    toAgentName?: string
    task?: WorkspaceTask
  }> {
    const text = input.text?.trim() ?? ''
    if (input.kind === 'task') {
      if (!input.task?.title?.trim()) throw new AppError(400, 'BAD_REQUEST', '任务缺少标题')
    }
    else if (!text) {
      throw new AppError(400, 'BAD_REQUEST', '消息文本不能为空')
    }
    const draftTarget = input.kind === 'task' ? input.task?.assigneeId : input.toAgentId
    if (draftTarget) {
      this.requireChannelMember(input.channelId, input.actor, { repairOwner: false })
      const member = this.deps.repos.channelAgents.findByChannelAgent(input.channelId, draftTarget)
      if (!member || member.sessionId || !isSessionCloneBaseMember(member)) {
        throw new AppError(409, 'SESSION_MEMBER_UNAVAILABLE', '目标成员不可用于新会话')
      }
    }
    const firstLine = text.split('\n')[0] ?? ''
    const explicitTitle = input.title?.trim()
    // Clients can also send a title derived from the first line. Keep raw selectors out of titles.
    const exactSelector = /^\/skill\s+(?:"|id:)/i
    const title = input.kind === 'task'
      ? explicitTitle || input.task?.title
      : exactSelector.test(text) && (!explicitTitle || firstLine.startsWith(explicitTitle) || exactSelector.test(explicitTitle))
        ? '/skill'
        : explicitTitle || firstLine
    return this.withNewConversation({ ...input, title }, async (created) => {
      if (input.kind === 'task' && input.task) {
        const task = await this.submitSessionTask({
          channelId: input.channelId,
          sessionId: created.sessionId,
          actor: input.actor,
          title: input.task.title,
          description: input.task.description,
          parts: input.task.parts,
          mode: input.task.mode,
          modeConfig: input.task.modeConfig,
          assigneeId: input.task.assigneeId,
          fromLabel: input.fromLabel,
          budgetMinutes: input.task.budgetMinutes,
          workspaceMentions: input.task.workspaceMentions ?? input.workspaceMentions,
        })
        return { sessionId: created.sessionId, title: created.title, members: created.members, task }
      }
      const sent = await this.sendSessionMessage({
        channelId: input.channelId,
        sessionId: created.sessionId,
        actor: input.actor,
        text,
        clientMessageId: input.clientMessageId,
        toAgentId: input.toAgentId,
        fromLabel: input.fromLabel,
        workspaceContext: input.workspaceContext,
        workspaceMentions: input.workspaceMentions,
      })
      return { sessionId: created.sessionId, title: created.title, members: created.members, ...sent }
    })
  }

  protected async withNewConversation<T>(input: {
    channelId: string
    actor: { id: string, role: string }
    title?: string
    productId?: string
    memoryPolicy?: 'session' | 'shared'
    visibility?: 'private' | 'channel'
    /** auto = 自动化入口（schedule/跨频道/A2A）；不传 = manual */
    instanceKind?: 'manual' | 'task' | 'project' | 'auto'
    /** 用户选择的工作目录（首条消息建会话时透传） */
    workProjectId?: string | null
    /** R33 工作区绑定（可选；校验与单向绑定在 createChannelSession 服务端完成） */
    workspaceId?: string | null
  }, start: (session: Awaited<ReturnType<ManagerA2A['createChannelSession']>>) => Promise<T>): Promise<T> {
    // 未显式选择产品时仅沿用唯一绑定，由会话创建校验其他情况。
    let productId = input.productId
    if (this.channelModeOf(input.channelId) === 'production_line_integrated' && !productId) {
      const bound = createChannelProductBindingRepo(this.deps.db).listByChannel(input.channelId)
      if (bound.length === 1) productId = bound[0]?.productId
    }
    const created = await this.createChannelSession({
      ...input,
      title: (input.title?.trim() || '新会话').slice(0, 60),
      productId,
    })
    try {
      return await start(created)
    }
    catch (err) {
      // 首条失败：回收空会话（尽力而为；回收失败不掩盖原始错误）
      try {
        await this.closeChannelSession({
          channelId: input.channelId,
          sessionId: created.sessionId,
          actor: input.actor,
          reason: '首条消息发送失败，自动回收空会话',
        })
      }
      catch {
        // 保留原始错误
      }
      throw err
    }
  }

  /**
   * 自动化入口会话复用（2026-12-10 R21 修复）。
   *
   * schedule / 跨频道等没有人类 session 的入口按 scope 复用同一个 active 会话：
   * 首次创建并落锚（instance_kind=auto），后续直接复用；会话被关闭/失效时惰性重建。
   * 这样自动流量不再每次新建永不关闭的会话，也就不会把频道打满上限。
   */
  protected async withAutomationConversation<T>(
    scopeKey: string,
    input: {
      channelId: string
      actor: { id: string, role: string }
      title?: string
      productId?: string
      memoryPolicy?: 'session' | 'shared'
      visibility?: 'private' | 'channel'
      instanceKind?: 'manual' | 'task' | 'project' | 'auto'
    },
    start: (session: AutomationSessionHandle) => Promise<T>,
  ): Promise<T> {
    const repo = createAutomationSessionRepo(this.deps.db)
    const anchored = repo.get(scopeKey)
    if (anchored && anchored.channelId === input.channelId) {
      const existing = this.sessionHandleOf(input.channelId, anchored.sessionId)
      if (existing) return start(existing)
    }
    return this.withNewConversation({ ...input, instanceKind: 'auto' }, async (created) => {
      repo.set(scopeKey, input.channelId, created.sessionId)
      return start(created)
    })
  }

  /** 已存在 active 会话 → 自动化入口可复用的会话句柄（成员映射还原为 base→clone）。 */
  protected sessionHandleOf(channelId: string, sessionId: string): AutomationSessionHandle | null {
    const session = createChannelSessionRepo(this.deps.db).findById(sessionId)
    if (!session || session.channelId !== channelId || session.status !== 'active') return null
    const memberMap = parseJson<Record<string, string>>(session.memberMapJson, {})
    const agents = this.deps.repos.channelAgents.listByChannel(channelId)
    const members: AutomationSessionHandle['members'] = []
    for (const [baseAgentId, cloneId] of Object.entries(memberMap)) {
      const base = agents.find(agent => agent.id === baseAgentId)
      const clone = agents.find(agent => agent.id === cloneId)
      if (!base || !clone || clone.cloneOfAgentId !== baseAgentId) continue
      members.push({ baseAgentId, cloneId, name: clone.name, role: 'worker' })
    }
    if (members.length === 0) return null
    return {
      sessionId: session.id,
      title: session.title,
      channelMode: session.channelMode,
      visibility: session.visibility,
      productId: session.productId ?? undefined,
      lineId: session.lineId ?? undefined,
      members,
    }
  }

  /** 自动化入口已锚定的 active 会话 id（不存在/已关闭 → null）。 */
  protected automationSessionId(scopeKey: string, channelId: string): string | null {
    const anchored = createAutomationSessionRepo(this.deps.db).get(scopeKey)
    if (!anchored || anchored.channelId !== channelId) return null
    const session = createChannelSessionRepo(this.deps.db).findById(anchored.sessionId)
    return session && session.channelId === channelId && session.status === 'active' ? session.id : null
  }

  /**
   * 会话内 root 任务完成 → 落一条「任务结果」时间线行（worker/lead → 人类）。
   *
   * 动机：人类在群聊/会话里 @worker 下发任务时，worker 的成果只存在于任务 artifact，
   * 时间线上什么都看不到（"worker 完成了但没回复人类"，2026-11-29 实测）。
   * 该行是**事件型**（state=consumed，不经信箱、不触发任何回合），
   * 每个 root 任务幂等一行；子任务不落行（由父任务结果代表）。
   *
   * 返回 null = 不属于会话 / 未完成 / 已有结果行。
   */
  publishSessionTaskResult(channelId: string, taskId: string): { messageId: string } | null {
    const task = this.getTaskEngine().get(taskId)
    if (!task || task.channelId !== channelId || task.state !== 'COMPLETED' || task.parentId) return null
    if (!task.assigneeId) return null
    // 会话归属：任务行自己的 session_id 优先；老任务（REST 直派未落列）按成员关系派生。
    const sessions = createChannelSessionRepo(this.deps.db).listByChannel(channelId)
    const sessionId = task.sessionId ?? activeSessionOfMember(sessions, task.assigneeId)?.id
    if (!sessionId) return null
    const assignee = this.deps.repos.channelAgents.findByChannelAgent(channelId, task.assigneeId)
    if (!assignee) return null
    if (this.deps.repos.messages.findTaskResultMessage(channelId, taskId)) return null
    const deliverable = [...(task.artifacts ?? [])].reverse().find(artifact =>
      artifact.name !== 'input' && artifact.parts.some(part => ('text' in part ? part.text.trim().length > 0 : false)),
    )
    const body = deliverable
      ? deliverable.parts.map(part => ('text' in part ? part.text : '')).join('').trim().slice(0, 2000)
      : ''
    const text = `【任务结果】${task.title}（COMPLETED）\n${body || '已完成，无交付物文本；详见任务详情。'}`
    const message = buildMessage(channelId, 'ROLE_AGENT', [{ text }], {
      'x-aw-from-agent': task.assigneeId,
      'x-aw-task-id': taskId,
      'x-aw-task-result': 'true',
      'x-aw-session-id': sessionId,
      'x-aw-system': 'task-result',
      ...(task.artifacts?.length ? { 'x-aw-task-artifacts': String(task.artifacts.length) } : {}),
    })
    this.deps.repos.messages.create({
      id: message.messageId,
      channelId,
      taskId,
      sessionId,
      fromAgentId: task.assigneeId,
      toAgentId: null,
      role: message.role,
      parts: message.parts,
      metadata: message.metadata,
      state: 'consumed',
    })
    this.buses.get(channelId)?.notifyMessage(message)
    return { messageId: message.messageId }
  }

  /**
   * 跨 Channel 点对点通信(仅 lead):把消息直投目标 channel 的 lead mailbox。
   * 沿用既有 mailbox/route 机制(投递/唤醒/消费/回执全复用),仅新增跨 channel 路由:
   *  - 权限:发送方必须是本 channel 启用成员中的 lead(worker/系统拒绝);
   *  - 同主约束:两个 channel 必须属于同一 owner(用户级隔离不破);
   *  - 守卫通行:x-aw-cross-channel 标记由服务端在发送时盖章(REST/工具入参不可伪造),
   *    目标 channel 信箱守卫据此放行非成员发送方的跨 channel 消息;
   *  - 回执:目标 lead 经 send_cross_channel_message 回信，in_reply_to 校验双方及来源会话。
   */
  async sendCrossChannelMessage(
    fromChannelId: string,
    fromAgentId: string,
    input: { toChannelId: string, parts: Part[], requireReply?: boolean, inReplyTo?: string, targetSessionId?: string, productId?: string },
  ): Promise<{ messageId: string, toChannelId: string, toChannelName: string, toLeadAgentId: string, sessionId: string }> {
    // 权限闸:发送方 = 本 channel 启用成员中的 lead
    const sender = this.deps.repos.channelAgents.findByChannelAgent(fromChannelId, fromAgentId)
    if (!sender || sender.enabled !== 1) {
      throw new AppError(403, 'SCOPE_VIOLATION', '跨 Channel 通信的发送方必须是本 channel 的启用成员')
    }
    const senderSession = activeSessionOfMember(this.listChannelSessions(fromChannelId), fromAgentId)
    if (this.isWorkProjectSessionId(sender.sessionId ?? senderSession?.id)) {
      throw new AppError(403, 'WORK_PROJECT_PRIVATE', 'Work project agents cannot send cross-channel messages')
    }
    const sourceChannel = this.requireChannelRow(fromChannelId)
    const sourceMembers = parseJson<Record<string, string>>(senderSession?.memberMapJson ?? '{}', {})
    const sessionLead = !!sourceChannel.leadAgentId && sourceMembers[sourceChannel.leadAgentId] === sender.id
    if (sender.role !== 'lead' && !sessionLead) {
      throw new AppError(403, 'ROLE_FORBIDDEN', `跨 Channel 通信仅限 Leader 发起(${sender.name} 是 ${sender.role})`)
    }

    // 目标 channel 解析(id 精确 > 名字精确 > 名字唯一包含);禁自指/禁停用/须有 lead
    const needle = input.toChannelId.trim().toLowerCase()
    const rows = this.deps.repos.channels.list()
    const target = rows.find(c => c.id === input.toChannelId)
      ?? rows.find(c => c.name.toLowerCase() === needle)
      ?? (() => {
        const partial = rows.filter(c => c.name.toLowerCase().includes(needle))
        return partial.length === 1 ? partial[0] : undefined
      })()
    if (!target || target.id === fromChannelId) {
      throw new AppError(404, 'CHANNEL_NOT_FOUND', `目标 channel 未命中(且不可为本 channel): ${input.toChannelId}`)
    }
    if (target.enabled !== 1) throw new AppError(400, 'CHANNEL_DISABLED', `目标 channel 已停用: ${target.name}`)
    if (!target.leadAgentId) throw new AppError(400, 'NO_LEAD', `目标 channel 没有 lead,无法接收跨 Channel 消息: ${target.name}`)

    // 同主约束:跨团队协作不越用户边界
    if (!target.ownerUserId || target.ownerUserId !== sourceChannel.ownerUserId) {
      throw new AppError(403, 'SCOPE_VIOLATION', '跨 Channel 通信仅限同一用户的 channel 之间')
    }

    if (!senderSession && !input.inReplyTo) {
      const actor = { id: target.ownerUserId, role: 'user' }
      return this.withAutomationConversation(`xchannel-src:${fromChannelId}:${fromAgentId}:${target.id}`, {
        channelId: fromChannelId, actor, title: `发给 ${target.name} 的消息`,
      }, async (created) => {
        const clone = created.members.find(member => member.baseAgentId === fromAgentId)
        if (!clone) throw new AppError(409, 'SESSION_LEAD_UNAVAILABLE', '发起会话没有可用的 Leader 实例')
        return this.sendCrossChannelMessage(fromChannelId, clone.cloneId, input)
      })
    }

    // 目标 lead 必须是目标 channel 的启用成员(防悬空 leadAgentId)
    const targetLead = this.deps.repos.channelAgents.findByChannelAgent(target.id, target.leadAgentId)
    if (!targetLead || targetLead.enabled !== 1) {
      throw new AppError(400, 'NO_LEAD', `目标 channel 的 lead 成员缺失或已停用: ${target.name}`)
    }

    const actor = { id: target.ownerUserId, role: 'user' }
    let targetSessionId = input.targetSessionId
    let replyAgentId: string | undefined
    if (input.inReplyTo) {
      const original = this.deps.db.prepare(`
        SELECT session_id AS sessionId, from_agent_id AS fromAgentId, to_agent_id AS toAgentId, metadata_json AS metadataJson
        FROM messages WHERE id = ? AND channel_id = ?
      `).get(input.inReplyTo, fromChannelId) as { sessionId: string | null, fromAgentId: string | null, toAgentId: string | null, metadataJson: string } | undefined
      const metadata = parseJson<Record<string, unknown>>(original?.metadataJson ?? '{}', {})
      if (!original || original.toAgentId !== fromAgentId || original.sessionId !== senderSession?.id
        || metadata['x-aw-cross-channel'] !== 'true' || metadata['x-aw-from-channel'] !== target.id) {
        throw new AppError(400, 'BAD_REPLY_TARGET', '引用的跨频道消息不属于当前会话成员')
      }
      const origin = original.fromAgentId ? activeSessionOfMember(this.listChannelSessions(target.id), original.fromAgentId) : undefined
      if (!origin || (targetSessionId && targetSessionId !== origin.id)) {
        throw new AppError(409, 'SESSION_CLOSED', '跨频道消息的发起会话已关闭或不可用')
      }
      targetSessionId = origin.id
      replyAgentId = original.fromAgentId ?? undefined
    }
    const deliver = async (sessionId: string) => {
      if (this.isWorkProjectSessionId(sessionId)) {
        throw new AppError(403, 'WORK_PROJECT_PRIVATE', 'Work project agents cannot receive cross-channel messages')
      }
      const { session } = this.requireSessionPost(target.id, sessionId, actor)
      const members = parseJson<Record<string, string>>(session.memberMapJson, {})
      const leadId = replyAgentId ?? members[targetLead.id]
      if (!leadId || !Object.values(members).includes(leadId) || this.deps.repos.channelAgents.findByChannelAgent(target.id, leadId)?.enabled !== 1) {
        throw new AppError(409, 'SESSION_LEAD_UNAVAILABLE', '目标会话没有可用的 Leader 实例')
      }
      const message = buildMessage(target.id, 'ROLE_AGENT', input.parts, {
        'x-aw-target-agent': leadId,
        'x-aw-session-id': sessionId,
        'x-aw-from-agent': fromAgentId,
        'x-aw-from-channel': fromChannelId,
        'x-aw-cross-channel': 'true',
        'x-aw-from-label': `跨Channel:${sourceChannel.name} / ${sender.name}`,
        ...(input.requireReply ? { 'x-aw-require-reply': 'true' } : {}),
        ...(input.inReplyTo
          ? { 'x-aw-in-reply-to': input.inReplyTo, 'x-aw-thread-root': input.inReplyTo, 'x-aw-msg-priority': 'immediate' }
          : {}),
      })
      if (!this.route(target.id, message).includes(leadId)) {
        throw new AppError(502, 'DELIVERY_FAILED', `跨 Channel 消息未能投递到「${target.name}」的会话信箱,请重试`)
      }
      return { messageId: message.messageId, toChannelId: target.id, toChannelName: target.name, toLeadAgentId: leadId, sessionId }
    }
    if (targetSessionId) return deliver(targetSessionId)
    // 每对 source→target 复用一个目标会话：跨频道消息不再每次新建会话。
    return this.withAutomationConversation(`xchannel-dst:${target.id}:${fromChannelId}:${fromAgentId}`, {
      channelId: target.id, actor, title: `来自 ${sourceChannel.name} 的消息`, productId: input.productId,
    }, created => deliver(created.sessionId))
  }

  /**
   * 跨团队可见性(仅 lead):其他 channel 的场景任务概览(同主、启用)。
   * 协同工作流的第一步——先看别的团队在做什么/做过什么,再决定是否发信请求协作。
   */
  listOtherTeamsOverview(channelId: string, agentId: string): Array<{
    channelId: string
    name: string
    description: string
    leadName: string | null
    /** 团队共享域知识量(实现体第 2661 行已产出;原声明漏写 → 与 AgentWorkspace.listOtherTeams 漂移) */
    sharedMemories: number
    activeTasks: Array<{ id: string, title: string, state: string }>
    recentCompleted: Array<{ title: string }>
  }> {
    const sender = this.requireMember(channelId, agentId)
    if (sender.role !== 'lead' || sender.enabled !== 1) {
      throw new AppError(403, 'ROLE_FORBIDDEN', `团队任务概览仅限 Leader(${sender.name} 是 ${sender.role})`)
    }
    if (this.isWorkProjectSessionId(sender.sessionId)) return []
    const terminal = new Set(['COMPLETED', 'FAILED', 'CANCELED'])
    const memoryGate = this.crossChannelMemoryGate(channelId, agentId)
    return this.otherSameOwnerChannels(channelId).map((c) => {
      const tasks = this.deps.repos.tasks.listByChannel(c.id)
      const leadRow = c.leadAgentId ? this.deps.repos.channelAgents.findById(c.leadAgentId) : undefined
      return {
        channelId: c.id,
        name: c.name,
        description: c.description ?? '',
        leadName: leadRow?.name ?? null,
        /** 团队共享域知识量:>0 说明该队有可检索的作业结论(search_other_teams_memory) */
        sharedMemories: memoryGate && (!memoryGate.wsMountedIds || memoryGate.wsMountedIds.has(c.id))
          ? this.deps.repos.memories.countTeamShared(c.id)
          : 0,
        activeTasks: tasks
          .filter(t => !terminal.has(t.state))
          .map(t => ({ id: t.id, title: t.title, state: t.state })),
        recentCompleted: tasks
          .filter(t => t.state === 'COMPLETED')
          .slice(0, 3)
          .map(t => ({ title: t.title })),
      }
    })
  }

  /**
   * 跨 Channel 共享记忆检索(**仅 Leader**,只读):其他 channel 的 __team__ 公共域。
   * §7.4 访问策略:其他 Channel 只允许 Leader 查询,且**仍受同一 owner/组织范围限制**。
   */
  recallOtherTeamsMemory(channelId: string, agentId: string, input: { query: string, limit?: number }): Array<{
    channelId: string
    channelName: string
    title: string
    content: string
    importance: number
    createdAt: string
    /** §7.4 DTO 必带来源定位:root/task/可见性 */
    taskId: string | null
    rootId: string | null
    visibility: MemoryVisibility
  }> {
    const sender = this.requireMember(channelId, agentId)
    if (sender.role !== 'lead' || sender.enabled !== 1) {
      throw new AppError(403, 'ROLE_FORBIDDEN', '跨 Channel 共享记忆仅限 Leader 查询')
    }
    if (this.isWorkProjectSessionId(sender.sessionId)) return []
    const q = input.query.trim()
    if (!q) return []
    // 显式跨频道检索同样过访问模式闸 + 工作区记忆作用域(与 searchSharedExperience 同一个前置闸)
    const gate = this.crossChannelMemoryGate(channelId, agentId)
    if (!gate) return []
    const others = this.otherSameOwnerChannels(channelId).filter(c => !gate.wsMountedIds || gate.wsMountedIds.has(c.id))
    if (others.length === 0) return []
    // FTS 词项必须走统一的净化构造器（2026-11-28 实机抓到）：手写 `split(' OR ')` 会把
    // `BETA-222` 里的 `-` 交给 FTS5 当 NOT 运算符，直接抛 `no such column: 222`，
    // 让「跨频道团队检索」在带连字符/标点/冒号的普通查询上整条报错。buildMatchQuery
    // 会剥掉 FTS 元字符、过滤停用词并把每项加引号。
    const matchQuery = buildMatchQuery(q)
    if (!matchQuery) return []
    const rows = this.deps.repos.memories.searchTeamSharedAcross(
      matchQuery,
      others.map(c => c.id),
      Math.min(Math.max(input.limit ?? 5, 1), 20),
      // 行级 owner 严格匹配（与 searchExperienceAcross 同口径）：频道所有权转移后老行不外泄
      this.deps.repos.channels.findById(channelId)?.ownerUserId ?? undefined,
    )
    // 触摸命中行(access_count/last_accessed_at):与 recallRows 同信号,强化后续召回排序
    for (const r of rows) this.deps.repos.memories.touch(r.id)
    return rows.map(r => ({
      channelId: r.channelId,
      channelName: others.find(c => c.id === r.channelId)?.name ?? r.channelId,
      title: r.title,
      content: unsegmentCJK(r.content).slice(0, 400),
      importance: r.importance,
      createdAt: r.createdAt,
      taskId: r.taskId ?? null,
      rootId: r.taskId ? (this.deps.repos.tasks.findById(r.taskId)?.parentId ?? r.taskId) : null,
      visibility: 'cross-channel' as MemoryVisibility,
    }))
  }

  /**
   * 跨 Channel 共享检索(WP-A4;成员可调,只读)。
   *   两路来源合并、按 bm25 统一排序后再截断（2026-11-28）：
   *   1) 共享区(owner 级 `scope_kind='global'`)：人工发布 + 已部署经验 + active/validated 行。
   *      **不要求工业模式**（owner 级租户共享区，不是产线概念）；停用频道的行排除。
   *   2) 跨频道经验(仅工业模式)：按 scope_kind + scope_key 锚定产线/产品，
   *      只返回 status ∈ {active, validated} 的行(candidate 未经验证不外泄)。
   * 授权口径：仅**同 owner 且启用**的其他 channel(无主 channel 不参与)；owner 按行严格匹配。
   * 访问模式闸：disabled 一律不读；isolated 不读共享区/跨频道经验；readonly/inherit 可读。
   */
  searchSharedExperience(channelId: string, agentId: string, input: {
    query: string
    scope: 'line' | 'product' | 'global'
    scopeKey?: string
    limit?: number
  }): Array<{
    channelId: string
    channelName: string
    title: string
    content: string
    outcome: string
    status: string
    scopeKind: string
    scopeKey: string
    importance: number
    createdAt: string
    taskId: string | null
    visibility: MemoryVisibility
  }> {
    this.requireMember(channelId, agentId)
    const q = input.query.trim()
    const matchQuery = q ? buildMatchQuery(q) : null
    if (!matchQuery) return []
    const limit = Math.min(Math.max(input.limit ?? 5, 1), 20)
    const selfChannel = this.deps.repos.channels.findById(channelId)
    const ownerUserId = selfChannel?.ownerUserId ?? undefined
    // 访问模式闸 + 工作区记忆作用域:两类显式跨频道读取共用同一个前置闸(见 crossChannelMemoryGate)
    const gate = this.crossChannelMemoryGate(channelId, agentId)
    if (!gate) return []
    const wsMountedIds = gate.wsMountedIds
    const out: Array<{
      id: string
      channelId: string
      channelName: string
      title: string
      content: string
      outcome: string
      status: string
      scopeKind: string
      scopeKey: string
      importance: number
      createdAt: string
      taskId: string | null
      visibility: MemoryVisibility
    }> = []
    const seen = new Set<string>()
    const channelNameOf = (id: string): string => this.deps.repos.channels.findById(id)?.name ?? id
    /** 合并排序键：两路查询都带 FTS bm25（越小越相关）；无 bm25 的行排后 */
    const bm25Of = new Map<string, number>()
    const rankOf = (id: string): number => bm25Of.get(id) ?? Number.MAX_SAFE_INTEGER

    // ── 1) 共享区(owner 级 global)：与 L2 同口径，过闸后可读 ──
    // R33:workspace 模式下挂载集合过滤(空集合 → 空结果,不 owner-wide)。
    if (input.scope === 'global' && ownerUserId) {
      const wsRows = this.deps.repos.memories.searchWorkspaceShared(matchQuery, ownerUserId, limit, null, wsMountedIds ? [...wsMountedIds] : undefined)
      for (const r of wsRows) {
        if (seen.has(r.id)) continue
        // 停用频道的行不得再浮出（owner 归属不变，但频道已下线）
        if (this.deps.repos.channels.findById(r.channelId)?.enabled === 0) continue
        seen.add(r.id)
        bm25Of.set(r.id, Number(r.bm25 ?? Number.MAX_SAFE_INTEGER))
        out.push({
          id: r.id,
          channelId: r.channelId,
          channelName: channelNameOf(r.channelId),
          title: r.title,
          content: unsegmentCJK(r.content).slice(0, 400),
          outcome: (r.kind === 'experience' ? (r.outcome ?? 'neutral') : 'neutral'),
          status: r.status ?? 'active',
          scopeKind: r.scopeKind ?? 'global',
          scopeKey: r.scopeKey ?? '',
          importance: r.importance,
          createdAt: r.createdAt,
          taskId: r.taskId ?? null,
          visibility: 'cross-channel' as MemoryVisibility,
        })
      }
    }

    // ── 2) 跨频道经验(需工业模式 + 可信产线/产品锚点 + 可读访问模式) ──
    let others: ChannelRow[]
    let ownScope: ReturnType<typeof this.channelSessionScopeOfAgent>
    try {
      if (this.channelModeForAgent(agentId) !== 'production_line_integrated') return out
      ownScope = this.channelSessionScopeOfAgent(channelId, agentId)
      // line 档允许无会话：频道自身的 lineId 就是可信锚点（base lead/worker 也要能查本线经验）。
      // product 档仍必须来自服务端可信会话快照（产品选择绝不是调用方可控授权）。
      const channelLineId = this.deps.repos.channels.findById(channelId)?.lineId ?? ''
      const selfLineId = ownScope?.lineId || channelLineId
      if (input.scope === 'product' && !ownScope) return out
      if (input.scope === 'line' && !selfLineId) return out
      others = this.otherSameOwnerChannels(channelId).filter((c) => {
        // R33:workspace 模式下跨频道经验只看挂载频道集合(本频道自身由绑定保证在集合内)。
        if (wsMountedIds && !wsMountedIds.has(c.id)) return false
        if (this.channelModeOf(c.id) !== 'production_line_integrated') return false
        if (input.scope !== 'line') return true
        const bindings = this.deps.repos.memories.channelScope(c.id)
        return bindings.lineId === selfLineId
      })
    }
    catch { return out }
    // line/product/global 是「知识池」语义，不是「只看别人」：当前频道自身的
    // validated/active 经验也属于该池。此前只查 otherSameOwnerChannels，单频道
    // 产线（如 BOPET 唯一频道）会整档零命中，与 auto/channel 结果矛盾（2026-12-05 实机）。
    // 仅当本频道自身也是工业模式时才纳入（generic 请求方不得借 self 绕过模式闸）。
    const includeSelf = this.channelModeOf(channelId) === 'production_line_integrated'
    const searchChannelIds = [...(includeSelf ? [channelId] : []), ...others.map(c => c.id)]
    if (searchChannelIds.length === 0) return out
    // line 档:未显式给 key 时用本 channel 的产线绑定;product 必须显式给 key;global 不需要 key
    let scopeKey = input.scopeKey?.trim() ?? ''
    if (input.scope === 'line') {
      const lineAnchor = ownScope?.lineId || (this.deps.repos.channels.findById(channelId)?.lineId ?? '')
      if (!lineAnchor || (scopeKey && scopeKey !== lineAnchor)) return out
      scopeKey = lineAnchor
    }
    // A product selector is never authority: an integrated session can search
    // only the product frozen in its server-verified binding snapshot.
    else if (input.scope === 'product') {
      if (!ownScope?.productId || (scopeKey && scopeKey !== ownScope.productId)) return out
      scopeKey = ownScope.productId
    }
    const rows = this.deps.repos.memories.searchExperienceAcross(
      matchQuery,
      searchChannelIds,
      {
        scopeKinds: [input.scope],
        scopeKey: scopeKey || undefined,
        limit,
        // 行级 owner 必须与本次检索的频道 owner 一致（频道所有权转移后仍按行归属判定）
        ownerUserId,
      },
    )
    for (const r of rows) {
      if (seen.has(r.id)) continue
      seen.add(r.id)
      bm25Of.set(r.id, Number(r.bm25 ?? Number.MAX_SAFE_INTEGER))
      out.push({
        id: r.id,
        channelId: r.channelId,
        channelName: others.find(c => c.id === r.channelId)?.name ?? channelNameOf(r.channelId),
        title: r.title,
        content: unsegmentCJK(r.content).slice(0, 400),
        outcome: r.outcome ?? 'neutral',
        status: r.status ?? 'active',
        scopeKind: r.scopeKind ?? input.scope,
        scopeKey: r.scopeKey ?? '',
        importance: r.importance,
        createdAt: r.createdAt,
        taskId: r.taskId ?? null,
        visibility: 'cross-channel' as MemoryVisibility,
      })
    }
    // 两路合并按 bm25 排序后再截断（评审 P2：此前是"先到的源占满 limit，后到的全被 slice 丢掉"）；
    // touch 只对最终入选行计数，避免给被丢弃的行刷 access_count。
    out.sort((a, b) => rankOf(a.id) - rankOf(b.id))
    const picked = out.slice(0, limit)
    for (const r of picked) this.deps.repos.memories.touch(r.id)
    return picked.map(({ id: _id, ...dto }) => dto)
  }

  /**
   * 显式跨频道记忆读取的前置闸(searchSharedExperience / recallOtherTeamsMemory 共用)。
   *
   * 访问模式(评审 P1,2026-11-28):显式跨频道检索也必须遵守 memory_access_mode ——
   * disabled(脱敏/停用)连读都不许,isolated(隔离)不许读其他频道;readonly 只禁写。
   * 会话身份由服务端解析（包括无工业快照的 generic 会话），不接受调用方传 sessionId。
   * 未绑定仍用原口径；能识别的查找异常不放行。工业经验的产线/产品授权另行校验。
   * workspace 模式下，跨频道读取仅限工作区挂载的频道。
   *
   * 返回 null = 本次不得读取其他频道。
   */
  protected crossChannelMemoryGate(channelId: string, agentId: string): { wsMountedIds: Set<string> | null } | null {
    try {
      const sessionId = this.sessionIdOfAgent(channelId, agentId)
      const { accessMode, workspaceScope } = this.deps.repos.memories.resolveMemoryPolicy(channelId, sessionId)
      if (accessMode !== 'inherit' && accessMode !== 'readonly') return null
      return { wsMountedIds: workspaceScope?.mode === 'workspace' ? new Set(workspaceScope.channelIds) : null }
    }
    catch {
      return null
    }
  }

  /**
   * 同主且启用的其他 channel 列表(跨团队可见性的作用域)。
   *
   * §7.4 修复:旧判据 `self.owner == null || c.owner == null || c.owner === self.owner`
   * 中**任一 NULL owner 即放行** —— 遗留无主 channel(owner NULL)因此能被任意
   * channel 的 Lead 读到,越出「同一 owner/组织」范围。现在收紧为:
   * 双方 owner 都必须非空且相等;无主(遗留/公共)channel 不参与跨团队检索。
   */
  protected otherSameOwnerChannels(channelId: string): ChannelRow[] {
    const self = this.deps.repos.channels.findById(channelId)
    const owner = self?.ownerUserId ?? null
    if (!owner) return []
    return this.deps.repos.channels.list().filter(c =>
      c.id !== channelId
      && c.enabled === 1
      && c.ownerUserId != null
      && c.ownerUserId === owner)
  }
}

/** 记忆可见性标注(§7.4;DTO 必须自描述来源域) */
export type MemoryVisibility = 'channel-shared' | 'private' | 'cross-channel'
