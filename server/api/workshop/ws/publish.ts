/**
 * 事件发布(seq/环形缓冲/慢消费者断开)与快照构建
 * (由 server/api/workshop/ws.ts 按职责拆出;内容逐行原文搬运)
 */
import type { AepEnvelope, RootQueueView } from '../../../../shared/workshop-protocol'
import type { AgentChannelManager } from '../../../services/workshop/runtime/manager'
import type { WorkspaceTask } from '../../../services/workshop/types/task'
import type { ChannelStream } from './shared'
import { AEP_VERSION, DB_BUFFER_CAP, RING_BYTES_CAP, RING_CAP, peerCanReceiveSession } from './shared'
import { DB_FLUSH_MS, internalsOf, sendFrame } from './hub'
import { flushDbBuffer } from './db-buffer'
import { parseJson } from '../../../services/workshop/db/database'
import { rowToMessage } from '../../../services/workshop/runtime/mailbox'

export function publish(
  manager: AgentChannelManager,
  stream: ChannelStream,
  type: string,
  payload: unknown,
  ids: { agentId?: string, taskId?: string, sessionId?: string | null } = {},
  /**
   * persist=false:只进内存环/实时推送,不落库(高频过程快照的默认策略)。
   * 思考流用它把 400ms 全量快照留在内存,仅段尾 done 快照落库 —— 否则快照
   * 全量重复写入,库体积随思考时长呈 O(n²) 增长。
   */
  options: { persist?: boolean } = {},
): AepEnvelope {
  stream.seq += 1
  const sessionId = ids.sessionId ?? undefined
  const restIds = { ...(ids.agentId ? { agentId: ids.agentId } : {}), ...(ids.taskId ? { taskId: ids.taskId } : {}) }
  const e: AepEnvelope = {
    v: AEP_VERSION,
    type,
    seq: stream.seq,
    at: new Date().toISOString(),
    channelId: stream.channelId,
    ...restIds,
    ...(sessionId ? { sessionId, scope: 'session' as const } : { scope: 'channel' as const }),
    payload: payload as AepEnvelope['payload'],
  }
  // 环形缓冲:条数 + 字节双封顶(帧串行化一次,字节数直接可得)
  const frame = JSON.stringify(e)
  stream.ring.push({ e, bytes: frame.length })
  stream.ringBytes += frame.length
  while ((stream.ringBytes > RING_BYTES_CAP || stream.ring.length > RING_CAP) && stream.ring.length > 1) {
    const evicted = stream.ring.shift()!
    stream.ringBytes -= evicted.bytes
  }
  // 持久化(server 驱动):默认全部帧型进有序聚合缓冲,400ms 单事务批量刷盘。
  // 缓冲滞留超限即刷(库故障时防无限涨);失败仅记日志,不影响实时推送。
  if (options.persist !== false) stream.dbBuffer.push(e)
  if (stream.dbBuffer.length >= DB_BUFFER_CAP) {
    flushDbBuffer(manager, stream)
  }
  else if (!stream.dbFlushTimer) {
    stream.dbFlushTimer = setTimeout(() => {
      stream.dbFlushTimer = null
      // 必须用闭包内的 manager：hub.boundManager 只在首个 WS 连接(ensureHubBound)后才有值,
      // 无订阅者期间该门控会让事件无限期滞留 dbBuffer——"全时事件录制(与订阅者无关)"失效
      // (实测:无客户端时 seq 持续滞留,首个连接 attach 才一次性落库)。与 CAP 路径同口径。
      flushDbBuffer(manager, stream)
    }, DB_FLUSH_MS)
    stream.dbFlushTimer.unref?.()
  }
  for (const peer of stream.peers) {
    if (!peerCanReceiveSession(peer, stream.channelId, sessionId)) continue
    sendFrame(stream, peer, frame)
  }
  return e
}

/** 采集 channel 快照(agents 含队列上下文;queue 总览) */
export function buildSnapshot(manager: AgentChannelManager, channelId: string, actor?: { id: string, role: string }): Record<string, unknown> | null {
  const internal = internalsOf(manager)
  const channel = internal.deps.repos.channels.findById(channelId)
  if (!channel) return null
  const memberRows = internal.deps.repos.channelAgents.listByChannel(channelId)
  const agents = memberRows.map((m) => {
    const rt = internal.agentIndex.get(`${channelId}\u0000${m.id}`)
    const view = rt ? rt.getQueueView() : internal.getTaskEngine().queueViewOf(channelId, m.id)
    return {
      agentId: m.id,
      name: m.name,
      role: m.role,
      harness: m.harness,
      enabled: m.enabled,
      config: parseJson<Record<string, unknown>>(m.configJson, {}),
      state: rt ? rt.getState() : 'idle',
      currentTaskId: view.current?.id ?? null,
      currentTaskTitle: view.current?.title ?? null,
      currentTaskProgress: view.current?.progress != null ? view.current.progress : null,
      queued: view.queued.length,
      completed: view.completed.length,
      supervision: rt?.getSupervisionStatus?.(),
      continuity: rt?.getContinuity?.(),
      sessionId: m.sessionId ?? manager.sessionIdOfAgent(channelId, m.id),
    }
  })
  const tasks = internal.getTaskEngine().list(channelId)
    .filter(task => !actor || manager.canReadWorkProjectAgent(channelId, task.assigneeId, actor))
  const rootQueue = rootQueueViewOf(internal.getTaskEngine().rootQueue(channelId),
    task => !manager.isWorkProjectSessionId(task.sessionId ?? manager.sessionIdOfAgent(channelId, task.assigneeId)))
  const recentMessages = internal.deps.repos.messages.listRecentByChannel(channelId, 50)
    .filter(row => !actor || (manager.canReadWorkProjectSession(channelId, row.sessionId, actor)
      && manager.canReadWorkProjectAgent(channelId, row.fromAgentId, actor)
      && manager.canReadWorkProjectAgent(channelId, row.toAgentId, actor)))
    .map(rowToMessage)
  // queue 总览 = agents 的队列上下文规范化(与 queueOverview 同口径,免异步)
  const queue = agents.map(a => ({
    agentId: a.agentId,
    name: a.name,
    role: a.role,
    state: a.state,
    currentTaskId: a.currentTaskId ?? null,
    currentTaskTitle: a.currentTaskTitle ?? null,
    currentTaskProgress: a.currentTaskProgress ?? null,
    queuedCount: a.queued ?? 0,
    completedCount: a.completed ?? 0,
    sessionId: a.sessionId ?? null,
  }))
  return { channelId, channel, agents, tasks, rootQueue, queue, messages: recentMessages }
}

/**
 * 根任务队列 → 只读 AEP 投影(§2.2/§3.4)。
 * 排队位次由后端派生(position 从 2 起):前端不再自行推导 active root,
 * 避免前后端对「谁在跑」给出相反结论。
 */
export function rootQueueViewOf(queue: { activeRoot: WorkspaceTask | null, queuedRoots: WorkspaceTask[], completedRoots: WorkspaceTask[] }, visible: (task: WorkspaceTask) => boolean = () => true): RootQueueView {
  const activeRoot = queue.activeRoot && visible(queue.activeRoot) ? queue.activeRoot : null
  const queuedRoots = queue.queuedRoots.filter(visible)
  return {
    activeRootId: activeRoot?.id ?? null,
    queuedRoots: queuedRoots.map((t, i) => ({
      taskId: t.id,
      title: t.title,
      position: i + 2,
      state: t.state,
      createdAt: t.createdAt,
    })),
    completedRoots: queue.completedRoots.filter(visible).length,
    activeRootCount: activeRoot ? 1 : 0,
    queuedRootCount: queuedRoots.length,
  }
}

/** AgentEvent 五变体 → AEP 事件 */
