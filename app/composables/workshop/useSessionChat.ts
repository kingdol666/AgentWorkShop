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

function sortMessages(list: ChannelMessageDto[]): ChannelMessageDto[] {
  return [...list].sort((a, b) => {
    const byTime = String(a.createdAt).localeCompare(String(b.createdAt))
    return byTime !== 0 ? byTime : String(a.id).localeCompare(String(b.id))
  })
}

function mergeMessages(base: ChannelMessageDto[], extra: ChannelMessageDto[]): ChannelMessageDto[] {
  const byId = new Map<string, ChannelMessageDto>()
  for (const row of base) byId.set(row.id, row)
  for (const row of extra) {
    const existing = byId.get(row.id)
    byId.set(row.id, existing ? { ...row, ...existing } : row)
  }
  return sortMessages([...byId.values()])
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
    taskId: payload.taskId ?? (typeof meta['x-aw-task-id'] === 'string' ? meta['x-aw-task-id'] as string : null),
    sessionId: typeof meta['x-aw-session-id'] === 'string' ? meta['x-aw-session-id'] as string : null,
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

  let seenSeq = 0
  let liveEnvelopes: AepEnvelope[] = []
  /** 任务已终态但 harness 仍可能补发 status 帧的短静默窗（agentId → until ms）。 */
  const settledAgents = new Map<string, number>()
  const clusterer = new BlockClusterer()
  let pollTimer: ReturnType<typeof setInterval> | null = null
  let taskTimer: ReturnType<typeof setTimeout> | null = null
  let memberTimer: ReturnType<typeof setTimeout> | null = null
  let pendingSend: { text: string, clientMessageId: string } | null = null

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
    if (env.type === 'a2a.message') {
      const payload = env.payload as MessagePayload
      const meta = payload.metadata ?? {}
      if (meta['x-aw-session-id'] === sessionId) return true
      const ids = cloneIds.value
      return (typeof meta['x-aw-from-agent'] === 'string' && ids.has(meta['x-aw-from-agent']))
        || (typeof meta['x-aw-target-agent'] === 'string' && ids.has(meta['x-aw-target-agent']))
    }
    if (env.type.startsWith('agent.') || env.type === 'error') {
      return !!env.agentId && cloneIds.value.has(env.agentId)
    }
    if (env.type.startsWith('task.')) {
      const taskId = (env.payload as { taskId?: string })?.taskId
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
    }
    else {
      liveEnvelopes = []
      liveAgents.value = []
      settledAgents.clear()
    }
    clusterer.reset()
    if (liveEnvelopes.length) clusterer.sync(liveEnvelopes)
    flushLive()
  }

  function markSettled(agentId: string): void {
    settledAgents.set(agentId, Date.now() + 5_000)
  }

  function isSettled(agentId: string): boolean {
    const until = settledAgents.get(agentId)
    if (!until) return false
    if (until <= Date.now()) {
      settledAgents.delete(agentId)
      return false
    }
    return true
  }

  function pushLive(env: AepEnvelope): void {
    // 任务终态后引擎常补一条「隐式收口」status：不能在清空实时块后又把它加回来。
    if (env.agentId && isSettled(env.agentId)) return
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
    const res = await api.listChannelSessions(channelId)
    session.value = (res.data ?? []).find(item => item.id === sessionId) ?? null
  }

  async function loadMessages(): Promise<void> {
    const res = await api.listSessionMessages(channelId, sessionId, { limit: PAGE })
    const rows = res.data?.items ?? []
    hasMore.value = rows.length >= PAGE
    messages.value = mergeMessages(rows, messages.value)
  }

  async function loadOlder(): Promise<void> {
    const oldest = messages.value[0]
    if (!oldest || loadingOlder.value) return
    loadingOlder.value = true
    try {
      const res = await api.listSessionMessages(channelId, sessionId, { limit: PAGE, before: oldest.createdAt, beforeId: oldest.id })
      const rows = res.data?.items ?? []
      hasMore.value = rows.length >= PAGE
      messages.value = mergeMessages(messages.value, rows)
    }
    finally {
      loadingOlder.value = false
    }
  }

  async function loadTasks(): Promise<void> {
    const res = await api.listSessionTasks(channelId, sessionId)
    const rows = res.data ?? []
    const sig = (list: TaskDto[]): string => list.map(t => `${t.id}:${t.state}:${t.progress}:${t.parentId ?? ''}`).join('|')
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
    try {
      const [sess, mem, msgs, tks, br, blk] = await Promise.all([
        api.listChannelSessions(channelId),
        api.listSessionMembers(channelId, sessionId),
        api.listSessionMessages(channelId, sessionId, { limit: PAGE }),
        api.listSessionTasks(channelId, sessionId),
        api.getSessionBrief(channelId, sessionId).catch(() => ({ data: null })),
        api.getSessionBlock(channelId, sessionId).catch(() => ({ data: { block: null } })),
      ])
      session.value = (sess.data ?? []).find(item => item.id === sessionId) ?? null
      members.value = mem.data ?? null
      messages.value = msgs.data?.items ?? []
      hasMore.value = messages.value.length >= PAGE
      tasks.value = tks.data ?? []
      brief.value = br.data ?? null
      blockPreview.value = blk.data?.block ?? null
      if (!session.value) throw new Error('会话不可见或已被归档')
      await chat.loadMembers(channelId).catch(() => {})
      if (!hitl.snapshotLoaded) void hitl.loadSnapshot()
      seenSeq = events.lastSeq(channelId)
      startPoll()
    }
    catch (err) {
      error.value = err instanceof Error ? err.message : String(err)
    }
    finally {
      loading.value = false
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
    if (!ring) return
    if (ring.lastSeq < seenSeq) seenSeq = 0
    let hitlChanged = false
    for (const env of ring.items) {
      if ((env.seq ?? 0) <= seenSeq) continue
      if (!frameInSession(env)) continue
      if (env.type === 'a2a.message') {
        const payload = env.payload as MessagePayload
        const row = liveMessageRow(payload, env, channelId)
        if (row) {
          messages.value = mergeMessages(messages.value, [row])
          // 最终回复/任务结果到达：清掉该 agent 的实时过程，让位给落定消息
          if (row.fromAgentId) clearLive(row.fromAgentId)
          if (row.metadata?.['x-aw-system'] === 'session') scheduleMembersReload()
        }
      }
      else if (env.type === 'agent.delta' || env.type === 'agent.status.message' || env.type === 'agent.block' || env.type === 'agent.message' || env.type === 'error') {
        pushLive(env)
      }
      else if (env.type === 'task.status') {
        // 任务终态 = 该 assignee 的本回合结束：即使引擎没有补发最终 a2a.message
        // （codex 隐式收口即常见），也不能把「正在执行」的实时块永久留在时间线上。
        const payload = env.payload as { state?: string, assigneeId?: string }
        const terminal = payload.state === 'COMPLETED' || payload.state === 'FAILED' || payload.state === 'CANCELED' || payload.state === 'BLOCKED'
        const agentId = env.agentId ?? payload.assigneeId
        if (agentId && terminal) {
          clearLive(agentId)
          markSettled(agentId)
        }
        else if (agentId) {
          // 新任务已分配/开始 → 解除终态静默，允许实时块继续显示。
          settledAgents.delete(agentId)
        }
        scheduleTaskReload()
      }
      else if (env.type === 'task.progress') {
        scheduleTaskReload()
      }
      else if (env.type === 'hitl.request' || env.type === 'hitl.resolved') {
        hitlChanged = true
      }
    }
    seenSeq = Math.max(seenSeq, ring.lastSeq)
    if (hitlChanged && !hitl.snapshotLoaded) void hitl.loadSnapshot()
  }

  watch(() => events.lastSeq(channelId), () => ingest())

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

  async function sendMessage(text: string): Promise<{ human: boolean }> {
    const trimmed = text.trim()
    if (!trimmed || sending.value) return { human: false }
    sending.value = true
    try {
      if (!pendingSend || pendingSend.text !== trimmed) {
        pendingSend = { text: trimmed, clientMessageId: newClientId() }
      }
      const res = await api.sendSessionMessage(channelId, sessionId, {
        text: trimmed,
        clientMessageId: pendingSend.clientMessageId,
      })
      pendingSend = null
      clearLive()
      await Promise.all([loadMessages(), loadTasks()])
      return { human: !res.data?.toAgentId }
    }
    finally {
      sending.value = false
    }
  }

  async function sendTask(input: { title: string, description?: string, parts?: Array<{ text: string }> }): Promise<void> {
    if (taskSending.value) return
    taskSending.value = true
    try {
      await api.submitSessionTask(channelId, sessionId, {
        title: input.title,
        description: input.description,
        parts: input.parts,
        mode: 'goal',
      })
      clearLive()
      await Promise.all([loadMessages(), loadTasks()])
    }
    finally {
      taskSending.value = false
    }
  }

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
    join,
    leave,
    invite,
    setVisibility,
    clearLive,
  }
}
