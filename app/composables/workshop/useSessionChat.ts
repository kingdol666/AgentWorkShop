/**
 * useSessionChat —— 单个会话的数据面（2026-12-02 会话共享/会话页重构）。
 *
 * 关键分离：
 *  - 会话访问（canRead/canPost/canManage/canJoin）来自服务端会话清单/成员端点，前端不猜；
 *  - 时间线 = 持久化 mailbox 消息（REST 首屏 + 10s 对账）∪ WS a2a.message 增量；
 *  - 执行过程 = WS agent.delta/block/status（BlockClusterer 聚合，仅实时回合，落定后让位给最终消息）；
 *  - 任务线 = GET /sessions/:sid/tasks，WS task.* 防抖重拉；
 *  - HITL = 全局 hitl store，按本会话 clone 过滤。
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import type { AepEnvelope, AepHitlItem } from '#shared/workshop-protocol'
import { useWorkshopApi, type ChannelMessageDto, type ChannelSessionSummaryDto, type SessionBriefDto, type SessionMembersView, type TaskDto } from '@/app/composables/workshop/useWorkshopApi'
import { useEventsStore } from '@/app/stores/workshop/events'
import { useHitlStore } from '@/app/stores/workshop/hitl'
import { useChatStore } from '@/app/stores/workshop/chat'
import { useWsConnectionStore } from '@/app/stores/workshop/connection'
import { useUserStore } from '@/app/stores/workshop/user'
import { BlockClusterer, type EventBlock } from '@/app/composables/workshop/useEventBlocks'

export interface LiveAgentView {
  agentId: string
  name: string
}

const PAGE = 200

function newClientId(): string {
  const c = globalThis.crypto as Crypto | undefined
  if (c && typeof c.randomUUID === 'function') return c.randomUUID()
  return `sess-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

function messageTime(row: ChannelMessageDto): number {
  // SQLite timestamps without an explicit offset are UTC as well.
  const at = row.createdAt.replace(' ', 'T')
  const ms = Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(at) ? at : `${at}Z`)
  return Number.isNaN(ms) ? 0 : ms
}

function mergeMessages(earlier: ChannelMessageDto[], later: ChannelMessageDto[]): ChannelMessageDto[] {
  const laterIds = new Set(later.map(row => row.id))
  return [...earlier.filter(row => !laterIds.has(row.id)), ...later]
}

type MessagePayload = {
  messageId?: string
  contextId?: string
  taskId?: string
  role?: string
  parts?: Array<{ text?: string }>
  metadata?: Record<string, unknown>
  createdAt?: string
}

function liveMessageRow(payload: MessagePayload, env: AepEnvelope, channelId: string): ChannelMessageDto | null {
  if (!payload.messageId) return null
  const meta = payload.metadata ?? {}
  const fromAgentId = typeof meta['x-aw-from-agent'] === 'string' ? meta['x-aw-from-agent'] as string : null
  const toAgentId = typeof meta['x-aw-target-agent'] === 'string' ? meta['x-aw-target-agent'] as string : null
  return {
    id: payload.messageId,
    channelId: env.channelId ?? channelId,
    taskId: payload.taskId ?? env.taskId ?? (typeof meta['x-aw-task-id'] === 'string' ? meta['x-aw-task-id'] : null),
    sessionId: env.sessionId ?? (typeof meta['x-aw-session-id'] === 'string' ? meta['x-aw-session-id'] : null),
    fromAgentId,
    toAgentId,
    role: payload.role ?? (fromAgentId ? 'ROLE_AGENT' : 'ROLE_USER'),
    parts: Array.isArray(payload.parts) ? payload.parts : [],
    metadata: meta,
    state: (fromAgentId && (meta['x-aw-relayed'] === 'true' || meta['x-aw-task-result'] === 'true')) ? 'consumed' : 'pending',
    createdAt: payload.createdAt ?? env.at ?? new Date().toISOString(),
  }
}

export function useSessionChat(channelId: string, sessionId: string) {
  const api = useWorkshopApi()
  const events = useEventsStore()
  const hitl = useHitlStore()
  const chat = useChatStore()
  const userStore = useUserStore()
  const wsConn = useWsConnectionStore()

  const session = ref<ChannelSessionSummaryDto | null>(null)
  const members = ref<SessionMembersView | null>(null)
  const messages = ref<ChannelMessageDto[]>([])
  const tasks = ref<TaskDto[]>([])
  const brief = ref<SessionBriefDto | null>(null)
  const blockPreview = ref<string | null>(null)
  const loading = ref(true)
  const loadingOlder = ref(false)
  const hasMore = ref(false)
  const error = ref('')
  const sending = ref(false)
  const taskSending = ref(false)
  const joining = ref(false)
  const liveBlocks = ref<EventBlock[]>([])
  const liveAgents = ref<LiveAgentView[]>([])
  const liveVersion = ref(0)
  /** 被人工中断的回合（agentId → 部分输出消息 id），供「继续」按钮续跑 */
  const interruptedTurns = ref<Record<string, { messageId: string, resumeOf: string | null, partialText?: string }>>({})
  /** 正在执行的会话 clone（agent.status busy/idle；静默回合也要有停止入口） */
  const busyAgents = ref<Record<string, true>>({})
  const interrupting = ref(false)

  let seenSeq = events.lastSeq(channelId)
  let seenRing = events.rings[channelId]
  let restMessages: ChannelMessageDto[] = []
  const restMessageIds = new Set<string>()
  const wsMessages = new Map<string, ChannelMessageDto>()
  let oldestRestPage: Pick<ChannelMessageDto, 'createdAt' | 'id'> | null | undefined
  let recentRequest = 0
  let appliedRecentRequest = 0
  let liveEnvelopes: AepEnvelope[] = []
  const liveTurns = new Map<string, { taskId: string | null, replyTo?: string }>()
  const settledAgents = new Map<string, Map<string | null, { until: number, suppressUnscoped: boolean }>>()
  const clusterer = new BlockClusterer()
  let pollTimer: ReturnType<typeof setInterval> | null = null
  let taskTimer: ReturnType<typeof setTimeout> | null = null
  let memberTimer: ReturnType<typeof setTimeout> | null = null
  let pendingSend: { text: string, clientMessageId: string, resumeOf?: string } | null = null

  const cloneIds = computed(() => new Set(Object.values(session.value?.memberMap ?? {})))
  const canPost = computed(() => members.value?.canPost === true && session.value?.status === 'active')
  const canJoin = computed(() => members.value?.canJoin === true)
  const canManage = computed(() => members.value?.canManage === true)
  const visibility = computed(() => members.value?.visibility ?? session.value?.visibility ?? 'private')
  const rootTasks = computed(() => tasks.value.filter(task => !task.parentId))
  const sessionHitl = computed<AepHitlItem[]>(() => {
    const ids = cloneIds.value
    return hitl.items.filter(item => item.channelId === channelId && ids.has(item.agentId))
  })
  const live = computed(() => {
    const version = liveVersion.value
    return version >= 0 ? liveBlocks.value : []
  })

  function taskIds(): Set<string> {
    return new Set(tasks.value.map(task => task.id))
  }

  function frameInSession(env: AepEnvelope): boolean {
    if (env.sessionId) return env.sessionId === sessionId
    if (env.type === 'a2a.message') {
      const payload = env.payload as MessagePayload
      const meta = payload.metadata ?? {}
      if (typeof meta['x-aw-session-id'] === 'string') return meta['x-aw-session-id'] === sessionId
      const ids = cloneIds.value
      return (typeof meta['x-aw-from-agent'] === 'string' && ids.has(meta['x-aw-from-agent']))
        || (typeof meta['x-aw-target-agent'] === 'string' && ids.has(meta['x-aw-target-agent']))
    }
    if (env.type.startsWith('agent.') || env.type === 'error') {
      return !!env.agentId && cloneIds.value.has(env.agentId)
    }
    if (env.type.startsWith('task.')) {
      const payload = env.payload as { taskId?: string, sessionId?: string }
      if (payload?.sessionId) return payload.sessionId === sessionId
      const taskId = env.taskId ?? payload?.taskId
      return !!taskId && taskIds().has(taskId)
    }
    if (env.type === 'hitl.request' || env.type === 'hitl.resolved') {
      const payload = env.payload as { agentId?: string }
      return !!payload.agentId && cloneIds.value.has(payload.agentId)
    }
    return false
  }

  function flushLive(): void {
    liveBlocks.value = clusterer.blocks.slice()
    liveVersion.value += 1
  }

  function clearLive(agentId?: string): void {
    if (agentId) {
      liveEnvelopes = liveEnvelopes.filter(env => env.agentId !== agentId)
      liveAgents.value = liveAgents.value.filter(agent => agent.agentId !== agentId)
      liveTurns.delete(agentId)
    }
    else {
      liveEnvelopes = []
      liveAgents.value = []
      liveTurns.clear()
      settledAgents.clear()
    }
    clusterer.reset()
    if (liveEnvelopes.length) clusterer.sync(liveEnvelopes)
    flushLive()
  }

  function clearBusy(agentId: string): void {
    if (!busyAgents.value[agentId]) return
    const { [agentId]: _done, ...rest } = busyAgents.value
    busyAgents.value = rest
  }

  function finishTurn(agentId: string): void {
    clearLive(agentId)
    clearBusy(agentId)
  }

  function markSettled(agentId: string, taskId: string | null, suppressUnscoped: boolean): void {
    const settled = settledAgents.get(agentId) ?? new Map()
    const now = Date.now()
    for (const [id, frame] of settled) {
      if (frame.until <= now) settled.delete(id)
    }
    settled.set(taskId, { until: now + 5_000, suppressUnscoped })
    settledAgents.set(agentId, settled)
  }

  function allowUnscoped(agentId: string): void {
    for (const frame of settledAgents.get(agentId)?.values() ?? []) frame.suppressUnscoped = false
  }

  function isSettled(agentId: string, env: AepEnvelope): boolean {
    const settled = settledAgents.get(agentId)
    if (!settled) return false
    const now = Date.now()
    if (env.taskId) return (settled.get(env.taskId)?.until ?? 0) > now
    // Synthetic task summaries can arrive without a task id after the terminal frame.
    for (const [taskId, frame] of settled) {
      if (frame.until > now && frame.suppressUnscoped
        && (taskId === null || env.type === 'agent.status.message' || env.type === 'agent.block')) return true
    }
    return false
  }

  function settleTask(agentId: string, taskId: string): void {
    const turn = liveTurns.get(agentId)
    const matches = turn?.taskId === taskId
    if (matches) finishTurn(agentId)
    markSettled(agentId, taskId, matches || !turn)
  }

  function relayReplyTo(payload: MessagePayload): string | undefined {
    const meta = payload.metadata
    const replyTo = meta?.['x-aw-in-reply-to']
    if (meta?.['x-aw-relayed'] === 'true' && typeof replyTo === 'string') return replyTo
  }

  function pushLive(env: AepEnvelope): void {
    if (env.agentId) {
      const agentId = env.agentId
      if (isSettled(agentId, env)) return
      const turn = liveTurns.get(agentId)
      const taskId = env.taskId ?? (env.type === 'agent.delta' ? null : turn?.taskId ?? null)
      if (env.taskId || env.type === 'agent.delta') allowUnscoped(agentId)
      const replyTo = env.type === 'agent.message' ? relayReplyTo(env.payload as MessagePayload) : undefined
      if (!turn || turn.taskId !== taskId || replyTo) liveTurns.set(agentId, { taskId, replyTo })
    }
    liveEnvelopes.push(env)
    if (liveEnvelopes.length > 600) {
      liveEnvelopes = liveEnvelopes.slice(-400)
      clusterer.reset()
    }
    clusterer.sync(liveEnvelopes)
    flushLive()
    if (env.agentId && !liveAgents.value.some(agent => agent.agentId === env.agentId)) {
      const raw = chat.members[channelId]?.find(m => m.userId === env.agentId)?.displayName
        ?? members.value?.agents.find(a => a.agentId === env.agentId)?.name
        ?? env.agentId.slice(0, 8)
      // 实时执行头展示基础身份，不暴露内部会话克隆后缀
      liveAgents.value = [...liveAgents.value, { agentId: env.agentId, name: raw.replace(/·session·\d+$/, '') }]
    }
  }

  async function loadSessionSummary(): Promise<void> {
    // 单会话详情化：不再为拿一条选中会话拉整张频道清单。
    const res = await api.getChannelSession(channelId, sessionId)
    session.value = res.data ? (res.data as ChannelSessionSummaryDto) : null
  }

  function publishMessages(): void {
    // Stable sort keeps REST insertion order and WebSocket arrival order on timestamp ties.
    messages.value = [...restMessages, ...wsMessages.values()]
      .map(row => ({ row, time: messageTime(row) }))
      .sort((a, b) => a.time - b.time)
      .map(({ row }) => row)
  }

  function setOlderCursor(rows: ChannelMessageDto[]): void {
    const oldest = rows[0]
    oldestRestPage = oldest ? { createdAt: oldest.createdAt, id: oldest.id } : null
    hasMore.value = rows.length >= PAGE
  }

  function applyRestPage(rows: ChannelMessageDto[], prepend = false): void {
    restMessages = prepend ? mergeMessages(rows, restMessages) : mergeMessages(restMessages, rows)
    for (const row of rows) {
      restMessageIds.add(row.id)
      wsMessages.delete(row.id)
    }
    publishMessages()
  }

  function applyRecentMessages(rows: ChannelMessageDto[], request: number): void {
    // Seed pagination once; refreshes only reconcile the recent window.
    if (oldestRestPage === undefined) setOlderCursor(rows)
    if (request < appliedRecentRequest) {
      // An older request can still contain history outside the newer window.
      applyRestPage(rows, true)
      return
    }
    appliedRecentRequest = request
    applyRestPage(rows)
  }

  async function loadMessages(): Promise<void> {
    const request = ++recentRequest
    const res = await api.listSessionMessages(channelId, sessionId, { limit: PAGE })
    applyRecentMessages(res.data?.items ?? [], request)
  }

  async function loadOlder(): Promise<void> {
    const oldest = oldestRestPage
    if (!oldest || !hasMore.value || loadingOlder.value) return
    loadingOlder.value = true
    try {
      const res = await api.listSessionMessages(channelId, sessionId, { limit: PAGE, before: oldest.createdAt, beforeId: oldest.id })
      const rows = res.data?.items ?? []
      setOlderCursor(rows)
      applyRestPage(rows, true)
    }
    finally {
      loadingOlder.value = false
    }
  }

  async function loadTasks(): Promise<void> {
    const res = await api.listSessionTasks(channelId, sessionId)
    const rows = res.data ?? []
    // 签名必须包含暂停叠加层：只改 pausedAt/resumeCount（state 不变）也要触发重渲染，
    // 否则点暂停/继续后任务卡仍显示旧状态（实测 2026-12-03）。
    const sig = (list: TaskDto[]): string => list.map(t => `${t.id}:${t.state}:${t.progress}:${t.parentId ?? ''}:${t.pausedAt ?? ''}:${t.resumeCount ?? 0}`).join('|')
    if (sig(rows) !== sig(tasks.value)) tasks.value = rows
  }

  async function loadMembers(): Promise<void> {
    const res = await api.listSessionMembers(channelId, sessionId)
    members.value = res.data ?? null
    paintNames()
  }

  function paintNames(): void {
    // 人类消息署名优先 x-aw-from-label；agent 名来自 clone 名册
    // （渲染层按 metadata 取，不需要在这里改写消息）
  }

  async function loadAll(): Promise<void> {
    loading.value = true
    error.value = ''
    const request = ++recentRequest
    try {
      const [sess, mem, msgs, tks, br, blk] = await Promise.all([
        api.getChannelSession(channelId, sessionId),
        api.listSessionMembers(channelId, sessionId),
        api.listSessionMessages(channelId, sessionId, { limit: PAGE }),
        api.listSessionTasks(channelId, sessionId),
        api.getSessionBrief(channelId, sessionId).catch(() => ({ data: null })),
        api.getSessionBlock(channelId, sessionId).catch(() => ({ data: { block: null } })),
      ])
      session.value = sess.data ? (sess.data as ChannelSessionSummaryDto) : null
      members.value = mem.data ?? null
      applyRecentMessages(msgs.data?.items ?? [], request)
      tasks.value = tks.data ?? []
      brief.value = br.data ?? null
      blockPreview.value = blk.data?.block ?? null
      if (!session.value) throw new Error('会话不可见或已被归档')
      await chat.loadMembers(channelId).catch(() => {})
      if (!hitl.snapshotLoaded) void hitl.loadSnapshot()
      startPoll()
    }
    catch (err) {
      error.value = err instanceof Error ? err.message : String(err)
    }
    finally {
      loading.value = false
      ingest()
    }
  }

  function scheduleTaskReload(): void {
    if (taskTimer) return
    taskTimer = setTimeout(() => {
      taskTimer = null
      void loadTasks().catch(() => {})
    }, 250)
  }

  function scheduleMembersReload(): void {
    if (memberTimer) return
    memberTimer = setTimeout(() => {
      memberTimer = null
      void Promise.all([loadMembers(), loadSessionSummary()]).catch(() => {})
    }, 300)
  }

  function ingest(): void {
    const ring = events.rings[channelId]
    if (ring !== seenRing || (ring && ring.lastSeq < seenSeq)) {
      seenRing = ring
      seenSeq = 0
    }
    // Clone and task membership may be unknown until the session snapshot arrives.
    if (!ring || loading.value || !session.value) return
    let messagesChanged = false
    let hitlChanged = false
    for (const env of ring.items) {
      if ((env.seq ?? 0) <= seenSeq) continue
      if (!frameInSession(env)) continue
      if (env.type === 'a2a.message') {
        const payload = env.payload as MessagePayload
        const row = liveMessageRow(payload, env, channelId)
        if (row) {
          if (!wsMessages.has(row.id) && !restMessageIds.has(row.id)) {
            wsMessages.set(row.id, row)
            messagesChanged = true
          }
          const agentId = row.fromAgentId
          if (agentId && !row.toAgentId) {
            const replyTo = relayReplyTo(payload)
            if (row.metadata['x-aw-task-result'] === 'true' && row.taskId) settleTask(agentId, row.taskId)
            // The runtime emits a matching agent.message just before persisting the relay.
            else if (replyTo && liveTurns.get(agentId)?.replyTo === replyTo) finishTurn(agentId)
          }
          if (row.metadata['x-aw-system'] === 'session') scheduleMembersReload()
        }
      }
      else if (env.type === 'agent.status') {
        // busy/idle 必须进入本会话状态：静默回合（无 delta/工具帧）也要有「停止」入口。
        const { state } = env.payload as { state?: string }
        const agentId = env.agentId
        if (agentId && state === 'busy') {
          if (!busyAgents.value[agentId] || !liveTurns.has(agentId)) {
            // The status payload's currentTaskId can name a queued task.
            liveTurns.set(agentId, { taskId: env.taskId ?? null })
            allowUnscoped(agentId)
          }
          busyAgents.value = { ...busyAgents.value, [agentId]: true }
        }
        else if (agentId && state) {
          clearBusy(agentId)
        }
      }
      else if (env.type === 'agent.delta' || env.type === 'agent.status.message' || env.type === 'agent.block' || env.type === 'agent.message' || env.type === 'error') {
        pushLive(env)
      }
      else if (env.type === 'task.status') {
        const payload = env.payload as { state?: string, assigneeId?: string, taskId?: string }
        const terminal = payload.state === 'COMPLETED' || payload.state === 'FAILED' || payload.state === 'CANCELED' || payload.state === 'BLOCKED'
        const agentId = payload.assigneeId ?? env.agentId
        const taskId = env.taskId ?? payload.taskId
        if (agentId && taskId && terminal) settleTask(agentId, taskId)
        else if (agentId && taskId && (payload.state === 'WORKING' || payload.state === 'ASSIGNED')) {
          settledAgents.get(agentId)?.delete(taskId)
        }
        scheduleTaskReload()
      }
      else if (env.type === 'agent.interrupted') {
        const payload = env.payload as { agentId?: string, messageId?: string, partialText?: string, resumeOfMessageId?: string | null, taskId?: string | null }
        const agentId = payload.agentId ?? env.agentId
        if (agentId) {
          const taskId = env.taskId ?? payload.taskId ?? null
          const turn = liveTurns.get(agentId)
          if (!turn || turn.taskId === taskId) {
            finishTurn(agentId)
            markSettled(agentId, taskId, true)
          }
          interruptedTurns.value = {
            ...interruptedTurns.value,
            [agentId]: {
              messageId: payload.messageId ?? '',
              resumeOf: payload.resumeOfMessageId ?? null,
              partialText: payload.partialText,
            },
          }
        }
        // 部分输出已落库：重拉消息/任务（任务回合会转暂停）
        void loadMessages().catch(() => {})
        scheduleTaskReload()
      }
      else if (env.type === 'task.progress' || env.type === 'task.paused' || env.type === 'task.resumed') {
        if (env.type === 'task.resumed') {
          const payload = env.payload as { taskId?: string, agentId?: string }
          const agentId = env.agentId ?? payload.agentId
          if (agentId) settledAgents.get(agentId)?.delete(env.taskId ?? payload.taskId ?? null)
        }
        scheduleTaskReload()
      }
      else if (env.type === 'hitl.request' || env.type === 'hitl.resolved') {
        hitlChanged = true
      }
    }
    seenSeq = Math.max(seenSeq, ring.lastSeq)
    if (messagesChanged) publishMessages()
    if (hitlChanged && !hitl.snapshotLoaded) void hitl.loadSnapshot()
  }

  watch([() => events.rings[channelId], () => events.lastSeq(channelId)], ingest)

  function startPoll(): void {
    stopPoll()
    pollTimer = setInterval(() => {
      if (session.value?.status !== 'active') return
      void loadMessages().catch(() => {})
      void loadTasks().catch(() => {})
    }, 10_000)
  }

  function stopPoll(): void {
    if (pollTimer) {
      clearInterval(pollTimer)
      pollTimer = null
    }
  }

  async function sendMessage(text: string, toAgentId?: string, resumeOf?: string): Promise<{ human: boolean }> {
    const trimmed = text.trim()
    if (!trimmed || sending.value) return { human: false }
    sending.value = true
    try {
      if (!pendingSend || pendingSend.text !== trimmed || pendingSend.resumeOf !== resumeOf) {
        pendingSend = { text: trimmed, clientMessageId: newClientId(), resumeOf }
      }
      const res = await api.sendSessionMessage(channelId, sessionId, {
        text: trimmed,
        clientMessageId: pendingSend.clientMessageId,
        ...(toAgentId ? { toAgentId } : {}),
        ...(resumeOf ? { resumeOf } : {}),
      })
      pendingSend = null
      await Promise.all([loadMessages(), loadTasks()])
      return { human: !res.data?.toAgentId }
    }
    finally {
      sending.value = false
    }
  }

  async function sendTask(input: { title: string, description?: string, parts?: Array<{ text: string }>, assigneeId?: string }): Promise<void> {
    if (taskSending.value) return
    taskSending.value = true
    try {
      await api.submitSessionTask(channelId, sessionId, {
        title: input.title,
        description: input.description,
        parts: input.parts,
        mode: 'goal',
        ...(input.assigneeId ? { assigneeId: input.assigneeId } : {}),
      })
      await Promise.all([loadMessages(), loadTasks()])
    }
    finally {
      taskSending.value = false
    }
  }

  /** 人工中断当前回合（不停 runtime；部分输出保留；任务回合转暂停） */
  async function interruptTurn(agentId?: string): Promise<boolean> {
    if (interrupting.value) return false
    interrupting.value = true
    const turnsAtRequest = new Map(liveTurns)
    try {
      const res = await api.interruptSessionTurn(channelId, sessionId, agentId ? { agentId } : {})
      const ok = res.data?.interrupted === true
      if (ok) {
        ingest()
        const target = res.data?.agentId ?? agentId
        if (target) {
          if (liveTurns.get(target) === turnsAtRequest.get(target)) {
            finishTurn(target)
            markSettled(target, res.data?.taskId ?? null, true)
          }
          const messageId = res.data?.messageId ?? ''
          if (interruptedTurns.value[target]?.messageId !== messageId) {
            interruptedTurns.value = {
              ...interruptedTurns.value,
              [target]: { messageId, resumeOf: messageId || null },
            }
          }
        }
        await Promise.all([loadMessages().catch(() => {}), loadTasks().catch(() => {})])
      }
      return ok
    }
    finally {
      interrupting.value = false
    }
  }

  /** 从被中断处继续：向同一 clone 发带 resume-of 的消息 */
  async function resumeInterrupted(agentId?: string): Promise<boolean> {
    const entries = Object.entries(interruptedTurns.value)
    const picked = agentId
      ? ([agentId, interruptedTurns.value[agentId]] as const)
      : entries[entries.length - 1]
    if (!picked || !picked[1]) return false
    const [target, info] = picked
    await sendMessage('继续未完成的部分，从上次中断处接续，不要重复已完成的步骤。', target, info.resumeOf ?? undefined)
    const next = { ...interruptedTurns.value }
    const { [target]: _omit, ...rest } = next
    interruptedTurns.value = rest
    return true
  }

  /** 断线重连：REST 是事实源，按会话重新对齐消息/任务/成员/HITL；实时块清空避免半截流。 */
  async function resync(): Promise<void> {
    clearLive()
    await Promise.all([
      loadMessages().catch(() => {}),
      loadTasks().catch(() => {}),
      loadMembers().catch(() => {}),
      loadSessionSummary().catch(() => {}),
      hitl.loadSnapshot().catch(() => {}),
    ])
  }

  watch(() => wsConn.state, (state, prev) => {
    if (state === 'open' && prev !== 'open') void resync()
  })

  async function join(): Promise<void> {
    if (joining.value) return
    joining.value = true
    try {
      await api.joinChannelSession(channelId, sessionId)
      await Promise.all([loadMembers(), loadSessionSummary(), loadMessages()])
    }
    finally {
      joining.value = false
    }
  }

  async function leave(): Promise<void> {
    await api.leaveChannelSession(channelId, sessionId)
    await loadMembers()
  }

  async function invite(userIds: string[]): Promise<{ invited: string[], skipped: Array<{ userId: string, reason: string }> }> {
    const res = await api.inviteSessionMembers(channelId, sessionId, { userIds })
    await loadMembers()
    return res.data ?? { invited: [], skipped: [] }
  }

  async function setVisibility(next: 'private' | 'channel'): Promise<void> {
    await api.setChannelSessionVisibility(channelId, sessionId, { visibility: next })
    await Promise.all([loadMembers(), loadSessionSummary()])
  }

  function dispose(): void {
    stopPoll()
    if (taskTimer) clearTimeout(taskTimer)
    if (memberTimer) clearTimeout(memberTimer)
    taskTimer = null
    memberTimer = null
  }

  onBeforeUnmount(dispose)

  return {
    // state
    session,
    members,
    messages,
    tasks,
    rootTasks,
    brief,
    blockPreview,
    loading,
    loadingOlder,
    hasMore,
    error,
    sending,
    taskSending,
    joining,
    interrupting,
    interruptedTurns,
    busyAgents,
    live,
    liveAgents,
    sessionHitl,
    canPost,
    canJoin,
    canManage,
    visibility,
    cloneIds,
    currentUserId: computed(() => userStore.user?.id ?? ''),
    // actions
    loadAll,
    loadOlder,
    loadMessages,
    loadTasks,
    loadMembers,
    ingest,
    sendMessage,
    sendTask,
    interruptTurn,
    resumeInterrupted,
    join,
    leave,
    invite,
    setVisibility,
    clearLive,
  }
}
