/**
 * 频道总线订阅绑定 / HITL 待办订阅
 * (由 server/api/workshop/ws.ts 按职责拆出;内容逐行原文搬运)
 */
import type { AgentChannelManager } from '../../../services/workshop/runtime/manager'
import type { ChannelStream } from './shared'
import { hitlAudience, adminUserIds } from './audience'
import { peerUsers, peerSessionScopes } from './shared'

import { lineOfHitlItem } from '../../../services/workshop/agents/hitl-decision/line-of'
import { lineMode } from '../../../services/workshop/permissions'
import { userRepository } from '../../../repositories/user.repository'
import { internalsOf } from './hub'
import { mapAgentEvent } from './event-mapping'
import { publish, rootQueueViewOf } from './publish'
import { publishToUser } from '../../../services/workshop/runtime/user-notification-hub'
import { subscribeHitlEvents } from '../../../services/workshop/agents/hitl-registry'
import { scheduleHitlPolicy, redactScheduleHitlPayload, type AepHitlItem } from '../../../../shared/workshop-protocol'
import { hitlSessionReadable } from '../../../services/workshop/agents/hitl-decision'

export function bindStreamSubscriptions(manager: AgentChannelManager, stream: ChannelStream): void {
  const channelId = stream.channelId
  const refreshPeerSessionScopes = (): void => {
    const ownerId = manager.deps.repos.channels.findById(channelId)?.ownerUserId
    for (const peer of stream.peers) {
      const user = peerUsers.get(peer)
      if (!user) continue
      const all = user.role === 'admin' || ownerId === user.id
      peerSessionScopes.set(peer, {
        channelId,
        all,
        allowProject: sessionId => manager.canReadWorkProjectSession(channelId, sessionId, user),
        sessions: all ? new Set() : manager.readableSessionIdsOf(channelId, user),
      })
    }
  }
  // 任务事件:状态迁移(assignee + 标题/父级/进度/交付数正文随事件直推——
  // 客户端事件即实体,免 REST 补全;协议字段见 shared/workshop-protocol)。
  // 任务全量视图由事件源头携带(TaskEngine → bus → 此处),仅旧事件缺 task 时回查兜底。
  stream.unsubs.push(manager.subscribeTaskEvents(channelId, (e) => {
    if (e.state !== undefined) {
      const task = e.task ?? internalsOf(manager).getTaskEngine().get(e.taskId)
      const assigneeId = task?.assigneeId
      const sessionId = task?.sessionId ?? manager.sessionIdOfAgent(channelId, assigneeId) ?? null
      publish(manager, stream, 'task.status', {
        taskId: e.taskId,
        state: e.state,
        assigneeId,
        agentId: e.agentId,
        title: task?.title,
        parentId: task?.parentId,
        rootQueueSeq: task?.rootQueueSeq,
        progress: task?.progress,
        routeReason: task?.routeReason,
        closeReason: task?.closeReason,
        deadlineAt: task?.deadlineAt,
        retryCount: task?.retryCount,
        createdAt: task?.createdAt,
        sessionId: sessionId ?? undefined,
        artifacts: task?.artifacts?.length,
      }, { taskId: e.taskId, agentId: e.agentId ?? assigneeId, sessionId })
    }
    if (e.reason === 'TASK_PAUSED' && e.task) {
      const pausedTask = e.task
      const pausedSessionId = pausedTask.sessionId ?? manager.sessionIdOfAgent(channelId, pausedTask.assigneeId) ?? null
      publish(manager, stream, 'task.paused', {
        taskId: e.taskId,
        pausedAt: pausedTask.pausedAt ?? new Date().toISOString(),
        reason: pausedTask.pauseReason,
        agentId: pausedTask.assigneeId,
        sessionId: pausedSessionId ?? undefined,
      }, { taskId: e.taskId, agentId: pausedTask.assigneeId, sessionId: pausedSessionId })
    }
    if (e.reason === 'TASK_RESUMED' && e.task) {
      const resumedTask = e.task
      const resumedSessionId = resumedTask.sessionId ?? manager.sessionIdOfAgent(channelId, resumedTask.assigneeId) ?? null
      publish(manager, stream, 'task.resumed', {
        taskId: e.taskId,
        resumeCount: resumedTask.resumeCount,
        agentId: resumedTask.assigneeId,
        sessionId: resumedSessionId ?? undefined,
      }, { taskId: e.taskId, agentId: resumedTask.assigneeId, sessionId: resumedSessionId })
    }
    if (e.progress !== undefined) {
      const progressTask = internalsOf(manager).getTaskEngine().get(e.taskId)
      const progressAgentId = progressTask?.assigneeId ?? e.agentId
      const progressSessionId = progressTask?.sessionId ?? manager.sessionIdOfAgent(channelId, progressAgentId) ?? null
      publish(manager, stream, 'task.progress', {
        taskId: e.taskId,
        progress: e.progress,
        agentId: e.agentId ?? progressAgentId,
        sessionId: progressSessionId ?? undefined,
      }, { taskId: e.taskId, agentId: progressAgentId, sessionId: progressSessionId })
    }
    // §3.4-3 广播 root queue 变化:root 进入/离开队列(含终态晋升下一 root)必须
    // 让前端拿到权威排队视图,而不是自己按数组顺序猜 active root。
    if (e.state !== undefined) {
      const engine = internalsOf(manager).getTaskEngine()
      const task = engine.get(e.taskId)
      const isRootEvent = task ? !task.parentId : false
      const terminal = e.state === 'COMPLETED' || e.state === 'FAILED' || e.state === 'CANCELED'
      if (isRootEvent || terminal) {
        publish(manager, stream, 'root.queue', rootQueueViewOf(engine.rootQueue(channelId),
          root => !manager.isWorkProjectSessionId(root.sessionId ?? manager.sessionIdOfAgent(channelId, root.assigneeId))))
      }
    }
  }))
  // 成员状态(idle/busy/stopped + 队列上下文):总线载荷为 queuedCount/completedCount,
  // 归一化为 AEP 协议字段 queued/completed(与 channel.snapshot agents 同构,客户端单键消费)
  stream.unsubs.push(manager.subscribeAgentStatus(channelId, (e) => {
    const sessionId = manager.sessionIdOfAgent(channelId, e.agentId) ?? null
    publish(manager, stream, 'agent.status', {
      agentId: e.agentId,
      state: e.state,
      currentTaskId: e.currentTaskId ?? null,
      currentTaskTitle: e.currentTaskTitle ?? null,
      currentTaskProgress: e.currentTaskProgress ?? null,
      queued: e.queuedCount ?? 0,
      completed: e.completedCount ?? 0,
      context: e.context ?? null,
      supervision: e.supervision ?? null,
      continuity: e.continuity ?? null,
      sessionId,
    }, { agentId: e.agentId, sessionId })
  }))
  // harness 事件流(message/artifact/status.message/error)
  stream.unsubs.push(manager.subscribeChannelEvents(channelId, (event, source) => mapAgentEvent(manager, stream, event, source)))
  // 消息投递(route 汇流点)。信封 agentId = 时间线归属 = 发送方(from-agent);
  // 人类消息(仅 x-aw-from-label)agentId 留空 —— 前端据 from-label 渲染"用户章",
  // 不再把人类消息错误归属到收件 Agent(收件方信息在 payload.metadata 的 target 字段)。
  stream.unsubs.push(manager.subscribeChannelMessages(channelId, (message) => {
    const agentId = (message.metadata?.['x-aw-from-agent'] as string | undefined) ?? undefined
    const sessionId = (message.metadata?.['x-aw-session-id'] as string | undefined) ?? null
    const senderSessionId = manager.sessionIdOfAgent(channelId, agentId)
    const targetSessionId = manager.sessionIdOfAgent(channelId, message.metadata?.['x-aw-target-agent'] as string | undefined)
    const projectSessionId = [senderSessionId, targetSessionId].find(id => manager.isWorkProjectSessionId(id))
    publish(manager, stream, 'a2a.message', message, { agentId, taskId: message.taskId ?? undefined, sessionId: projectSessionId ?? sessionId })
    // 加入/离开/公开/成员变更后，重算 peer 可读 session（新加入的会话立即可见）。
    if (message.metadata?.['x-aw-system'] === 'session') refreshPeerSessionScopes()
  }))
  // 记忆写入（shared/team 记忆为 Channel 级，不盖 clone 的会话）
  stream.unsubs.push(manager.subscribeMemoryEvents(channelId, (e) => {
    const sessionId = e.scope === 'shared' ? null : (e.sessionId ?? manager.sessionIdOfAgent(channelId, e.agentId))
    publish(manager, stream, 'memory.saved', e, { agentId: e.agentId, sessionId })
  }))
  // 团队成员增/改/删(lead 自主管理或用户 REST;agent.member)
  stream.unsubs.push(manager.subscribeMemberEvents(channelId, (e) => {
    const sessionId = e.sessionId ?? manager.sessionIdOfAgent(channelId, e.agentId)
    publish(manager, stream, 'agent.member', e, { agentId: e.agentId, sessionId })
    // 新会话 clone 加入/移除后，peer 的可读集合可能变化。
    refreshPeerSessionScopes()
  }))
  // v17 群聊事件(chat.message / chat.delivery.status / chat.member / chat.settings)。
  // 走 channel 流:publish 计入 seq/环形缓冲/落库 → channel 历史与 WS 重连复用既有机制。
  stream.unsubs.push(manager.subscribeChatEvents(channelId, (e) => {
    const agentId = (e.payload as { senderType?: string, senderId?: string } | null)?.senderType === 'agent'
      ? (e.payload as { senderId?: string }).senderId
      : undefined
    publish(manager, stream, e.type, e.payload, { agentId })
  }))
}

/** HITL 待办事件挂接(建流时一次;closeStream 回收;与总线 rebind 解耦,见 ChannelStream.hitlUnsub)。
 *
 *  v17 修正(P0 §13.2 —— 关闭审批旁路):
 *  原实现经 `broadcastPeerEvent` 把 hitl.request/hitl.resolved 无条件推给**全部**在线 peer
 *  (seq=0/channelId=''),配合前端"来者不拒"的 store,导致 A 的待办出现在 B 的徽标上 ——
 *  既是通知泄漏,也让无权用户看到审批详情。
 *
 *  现在双水路:
 *   ① 频道流 publish —— 订阅了该频道且通过成员鉴权的 peer 才收得到(seq/缓冲/落库/回放);
 *   ② 用户定向 hub —— 按当前频道审批策略选择受众,定时任务请求仅发给当前属主;
 *      落定事件仍按原受众投递,以清理先前显示的待办。
 *  **不再**调用 broadcastPeerEvent。 */
export function bindHitlSubscription(manager: AgentChannelManager, stream: ChannelStream): void {
  stream.hitlUnsub?.()
  // 权限模型 v3:条目产线锚点的受众过滤依赖(每次事件现算 admin 集,量级个位数)
  const adminIds = new Set(adminUserIds())
  const channel = manager.deps.repos.channels.findById(stream.channelId)
  stream.hitlUnsub = subscribeHitlEvents(stream.channelId, (e) => {
    // ① 频道流(seq/环形缓冲/落库/回放)—— 这是**审计与回放**轨迹,不是可操作通道。
    //    计划审批的完整定义只进入 owner-targeted delivery 与 owner REST；成员频道轨迹
    //    只保留可核对的元数据，避免 durable replay 泄漏可执行 detail/payload。
    //    审批动作本身另受两道闸门约束:REST pending 快照按可裁决性过滤、respond 走决策服务。
    //    平台 session 由 agent clone 行推导；payload.sessionId 仍是 harness 引擎会话，不能混用。
    const platformSessionId = manager.sessionIdOfAgent(stream.channelId, e.agentId) ?? null
    const payload = platformSessionId && e.payload && typeof e.payload === 'object'
      ? { ...(e.payload as unknown as Record<string, unknown>), platformSessionId }
      : e.payload
    const auditPayload = redactScheduleHitlPayload(e.payload.kind, payload)
    publish(manager, stream, e.type, auditPayload, { agentId: e.agentId, sessionId: platformSessionId })
    // ② 定向通知(用户级 hub):完整 payload 仅发送给已计算出的受众。
    //    owner_only 频道里普通成员不该收到"需要你处理"的定向提示。
    //    权限模型 v3:再按条目产线锚点过滤 —— 对该产线无 grant 的用户不推送
    //    (锚点从载荷推导,回退 channel.line_id;admin 恒收,锚点缺失不过滤)。
    const itemLine = lineOfHitlItem(e.payload, channel?.lineId)
    const requestPolicy = e.type === 'hitl.request' ? scheduleHitlPolicy(e.payload.kind, e.payload as AepHitlItem) : undefined
    for (const userId of hitlAudience(manager, stream.channelId, requestPolicy)) {
      if (itemLine && !adminIds.has(userId)) {
        const u = userRepository.findById(userId)
        if (!u || lineMode(u, itemLine) === 'none') continue
      }
      // session-scoped 待办:读不了该平台会话的用户连定向提示也不收(与 pending/决策同口径)
      if (platformSessionId && !hitlSessionReadable(stream.channelId, platformSessionId,
        { id: userId, role: userRepository.findById(userId)?.role ?? 'user' })) continue
      publishToUser(userId, e.type, payload, { eventId: `${e.type}:${(e.payload as { kind?: string, id?: string }).kind}:${(e.payload as { id?: string }).id}` })
    }
  })
}

/**
 * 某个 Channel 的 HITL **定向通知**受众集。
 *
 * 口径:
 *  - `owner_only` → owner + admin(普通成员**不**收到定向 HITL 提示);
 *  - `any_member` → owner ∪ active 成员 ∪ admin。
 * 读取**当前** Channel 策略;策略收紧后自动收窄(收紧即时生效)。
 *
 * 与 `manager.requireCanApprove` 的关系(不要误读为等价):本方法决定"谁收到提示",
 * 决策服务决定"谁能裁决"。单条历史请求的"创建时资格 ∩ 当前资格"由持久化策略快照判定,
 * 因此**收到提示不等于能裁决**(决策服务仍会 403);反之 admin 在本方法里恒可见,
 * 与其在决策服务里的全局裁决权一致。
 *
 * 注意:频道流(hitl.request 的 AEP 帧)对**所有**已鉴权订阅者可见 —— 那是审计/回放轨迹,
 * 可操作性由 REST pending 快照(按可裁决性过滤)与决策服务把关。详见 P0 审计报告 §3。
 */
