/**
 * useSessionChat —— 单个会话的数据面（2026-12-02 会话共享/会话页重构）。
 *
 * 关键分离：
 *  - 会话访问（canRead/canPost/canManage/canJoin）来自服务端会话清单/成员端点，前端不猜；
 *  - 时间线 = 持久化 mailbox 消息 ∪ 按 AEP seq 合并的会话活动（REST 首屏 + WS + 10s 对账）；
 *  - 执行草稿 = WS 助手文本（BlockClusterer 聚合，落定后让位给 mailbox 消息）；
 *  - 任务线 = GET /sessions/:sid/tasks，WS task.* 防抖重拉；
 *  - HITL = 全局 hitl store，按本会话 clone 过滤。
 */
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import type { AepEnvelope, AepHitlItem } from '#shared/workshop-protocol'
import { useWorkshopApi, type ChannelMessageDto, type ChannelSessionSummaryDto, type SessionBriefDto, type SessionMembersView, type TaskDto } from '@/app/composables/workshop/useWorkshopApi'
import { sessionLoopDefaults, type SessionTaskMode } from '@/app/composables/workshop/useSessionComposerTools'
import { useEventsStore } from '@/app/stores/workshop/events'
import { useHitlStore } from '@/app/stores/workshop/hitl'
import { useChatStore } from '@/app/stores/workshop/chat'
import { useWsConnectionStore } from '@/app/stores/workshop/connection'
import { useUserStore } from '@/app/stores/workshop/user'
import { BlockClusterer, blockHasVisibleContent, buildStreamText, isNoiseText, type EventBlock } from '@/app/composables/workshop/useEventBlocks'
import { apiErrorMessage } from '@/app/utils/api-error'
import { httpStatusOf } from '@/app/utils/backend-connectivity'
import { isAssistantFinal, normText, statusPhaseOf, streamScope, textOf, timestampMs } from '@/app/composables/workshop/event-blocks/text-utils'
import { isAgentToolBlock } from '#shared/agent-blocks'
import type { IdeWorkspaceContext } from '@/app/composables/workshop/ide-types'
import type { WorkspaceMentionRef } from '@/app/composables/workshop/workspace-mentions'

export interface SessionActivityEntry {
  id: string
  at: string
  seq: number
  block: EventBlock
}

export interface LiveAgentView {
  agentId: string
  name: string
  startSeq: number
}

export function splitLiveAgentActivity(entries: SessionActivityEntry[], agents: LiveAgentView[]) {
  const groups = new Map(agents.map(agent => [agent.agentId, { agent, entries: [] as SessionActivityEntry[] }]))
  const history: SessionActivityEntry[] = []
  for (const entry of entries) {
    const group = entry.block.agentId ? groups.get(entry.block.agentId) : undefined
    if (group && entry.seq >= group.agent.startSeq && ['thinking', 'tool', 'status', 'stream'].includes(entry.block.kind)) {
      group.entries.push(entry)
    }
    else history.push(entry)
  }
  return { history, live: [...groups.values()] }
}

/** Only the live block renderer reads individual deltas. Keep the sorted history stable across draft updates. */
export function useThreadActivity(source: { activity: SessionActivityEntry[], live: EventBlock[], liveAgents: LiveAgentView[] }) {
  const persisted = computed(() => source.activity.filter(entry => blockHasVisibleContent(entry.block)))
  const recovered = computed(() => new Set(persisted.value.filter(entry => entry.block.kind === 'stream').map(entry => entry.seq)))
  const groups = computed(() => {
    const drafts = source.live
      .filter(block => !recovered.value.size || !block.events.some(event => recovered.value.has(event.seq)))
      .map(block => ({ id: block.id, at: block.firstAt, seq: block.events[0]!.seq, block }))
    return splitLiveAgentActivity([...persisted.value, ...drafts], source.liveAgents)
  })
  const history = computed<SessionActivityEntry[]>((previous) => {
    const next = groups.value.history
    return previous?.length === next.length && next.every((entry, i) => previous[i] === entry) ? previous : next
  })
  const live = computed(() => groups.value.live.map(group => ({
    agent: group.agent, entries: group.entries.sort((a, b) => a.seq - b.seq),
  })))
  return { history, live }
}

const PAGE = 200
// This bounds the UI indicator, not the runtime or its Stop action.
const LIVE_AGENT_IDLE_MS = 90_000
// V1 replies lack a final marker and may only share scope, text and a nearby timestamp.
const LEGACY_REPLY_WINDOW_MS = 5_000

function newClientId(): string {
  const c = globalThis.crypto as Crypto | undefined
  if (c && typeof c.randomUUID === 'function') return c.randomUUID()
  return `sess-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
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

function replyKey(agentId: string, taskId: string | null, text: string): string {
  return JSON.stringify([agentId, taskId, normText(text)])
}

function mailboxText(row: ChannelMessageDto): string {
  return Array.isArray(row.parts) ? row.parts.map(part => part?.text ?? '').join(' ') : ''
}

function relayReplyTo(payload: Pick<MessagePayload, 'metadata'>): string | undefined {
  const meta = payload.metadata
  const replyTo = meta?.['x-aw-in-reply-to']
  if (meta?.['x-aw-relayed'] === 'true' && typeof replyTo === 'string') return replyTo
}

function createActivityProjection(frames: AepEnvelope[], messages: ChannelMessageDto[], draftStatusSeqs: ReadonlySet<number>, savedRelays: ReadonlySet<number>) {
  const clusterer = new BlockClusterer()
  const routedIds = new Set<string>()
  const replyTimes = new Map<string, number[]>()
  const replyIds = new Set<string>()
  const mailboxIds = new Set(messages.map(row => row.id))
  let cursor = 0
  function indexReply(row: ChannelMessageDto): void {
    if (!row.fromAgentId || row.toAgentId || row.metadata['x-aw-system']) return
    const replyTo = row.metadata['x-aw-in-reply-to']
    if (typeof replyTo === 'string') replyIds.add(JSON.stringify([row.fromAgentId, replyTo]))
    const key = replyKey(row.fromAgentId, row.taskId, mailboxText(row))
    const times = replyTimes.get(key) ?? []
    times.push(timestampMs(row.createdAt))
    replyTimes.set(key, times)
  }
  for (const row of messages) indexReply(row)
  for (const frame of frames) {
    if (frame.type !== 'a2a.message') continue
    const row = liveMessageRow(frame.payload as MessagePayload, frame, frame.channelId!)
    if (!row) continue
    routedIds.add(row.id)
    indexReply(row)
  }
  const mailboxBoundaries = messages.filter(row => !routedIds.has(row.id)).map(row => timestampMs(row.createdAt))
  let boundaryIndex = 0
  let lastTime = 0

  return (events: AepEnvelope[]): SessionActivityEntry[] => {
    for (; cursor < events.length; cursor++) {
      const frame = events[cursor]!
      append(frame)
    }
    return clusterer.blocks
      .filter(block => block.kind !== 'life' && block.events[0]?.type !== 'agent.interrupted')
      .map(block => ({ id: block.id, at: block.firstAt, seq: block.events[0]!.seq, block }))
  }

  function append(frame: AepEnvelope): void {
    const time = timestampMs(frame.at)
    while (boundaryIndex < mailboxBoundaries.length && mailboxBoundaries[boundaryIndex]! <= time) {
      if (mailboxBoundaries[boundaryIndex]! > lastTime) clusterer.breakGroup()
      boundaryIndex += 1
    }
    lastTime = Math.max(lastTime, time)
    if (frame.type === 'agent.status' || frame.type === 'agent.interrupted') {
      clusterer.push(frame)
      clusterer.breakGroup()
      return
    }
    if (frame.type === 'agent.delta' || isAssistantFinal(frame) || frame.type === 'agent.message' || frame.type === 'a2a.message') {
      clusterer.endThinking(streamScope(frame))
    }
    if (frame.type === 'agent.message') {
      const payload = frame.payload as MessagePayload
      const replyTo = relayReplyTo(payload)
      const key = JSON.stringify([frame.agentId, replyTo])
      const id = payload.messageId ?? ''
      if (replyTo && frame.agentId && savedRelays.has(frame.seq) && !replyIds.has(key)
        && !routedIds.has(id) && !mailboxIds.has(id)) {
        clusterer.push(frame)
        replyIds.add(key)
      }
      clusterer.breakGroup()
      return
    }
    if (frame.type === 'agent.delta' || frame.type === 'a2a.message' || isAssistantFinal(frame) || draftStatusSeqs.has(frame.seq)) {
      clusterer.breakGroup()
      return
    }
    if (frame.type === 'agent.status.message' && !statusPhaseOf(frame)) {
      const text = (frame.payload as { text?: string }).text
      if (typeof text !== 'string' || !text.trim() || text.trim() === '🔧') return
      // Legacy producers used ordinary status envelopes for the assistant's final answer.
      const replies = frame.agentId && !text.startsWith('🔧') ? replyTimes.get(replyKey(frame.agentId, frame.taskId ?? null, text)) : undefined
      if (replies?.some(at => Math.abs(at - time) <= LEGACY_REPLY_WINDOW_MS)) {
        clusterer.breakGroup()
        return
      }
    }
    else if (frame.type === 'agent.block') {
      const block = (frame.payload as { block?: unknown }).block
      if (!isAgentToolBlock(block) || !block.tool.trim()) return
    }
    else if (frame.type === 'task.status') {
      const state = (frame.payload as { state?: string }).state
      if (typeof state !== 'string' || !state.trim() || !frame.taskId) return
    }
    else if (frame.type === 'task.progress') {
      if (!frame.taskId || !Number.isFinite((frame.payload as { progress?: number }).progress)) return
    }
    else if (frame.type === 'task.paused' || frame.type === 'task.resumed') {
      if (!frame.taskId) return
    }
    else if (frame.type === 'a2a.artifact') {
      const artifact = (frame.payload as { artifact?: unknown }).artifact
      if (!artifact || typeof artifact !== 'object') return
    }
    else if (frame.type === 'error') {
      const { code, message } = frame.payload as { code?: string, message?: string }
      if (!code && !message) return
    }
    clusterer.push(frame)
  }
}

const ACTIVITY_EVENTS = new Set([
  'agent.status.message', 'agent.block', 'agent.thinking', 'a2a.artifact', 'error', 'task.status', 'task.progress', 'task.paused', 'task.resumed',
  // These delimit activity groups without producing an activity row.
  'a2a.message', 'agent.message', 'agent.status', 'agent.interrupted',
])

export function useSessionChat(channelId: string, sessionId: string) {
  const api = useWorkshopApi()
  const events = useEventsStore()
  const hitl = useHitlStore()
  const chat = useChatStore()
  const userStore = useUserStore()
  const wsConn = useWsConnectionStore()
  const route = useRoute()

  const session = ref<ChannelSessionSummaryDto | null>(null)
  const members = ref<SessionMembersView | null>(null)
  const messages = ref<ChannelMessageDto[]>([])
  const tasks = ref<TaskDto[]>([])
  const brief = ref<SessionBriefDto | null>(null)
  const blockPreview = ref<string | null>(null)
  const loading = ref(true)
  const loadingOlder = ref(false)
  const hasMoreMessages = ref(false)
  const hasMoreActivity = ref(false)
  const hasMore = computed(() => hasMoreMessages.value || hasMoreActivity.value)
  const error = ref('')
  const lastSync = ref(0)
  const syncState = computed(() => wsConn.sessionSync?.channelId === channelId && wsConn.sessionSync.sessionId === sessionId
    ? wsConn.sessionSync.status
    : 'ready')
  let syncRequest = 0
  const sending = ref(false)
  const taskSending = ref(false)
  const joining = ref(false)
  const liveBlocks = ref<EventBlock[]>([])
  const liveAgents = ref<LiveAgentView[]>([])
  /** 被人工中断的回合（agentId → 部分输出消息 id），供「继续」按钮续跑 */
  const interruptedTurns = ref<Record<string, { messageId: string, resumeOf: string | null, partialText?: string }>>({})
  /** 正在执行的会话 clone（agent.status busy/idle；静默回合也要有停止入口） */
  const busyAgents = ref<Record<string, true>>({})
  const interrupting = ref(false)

  let seenRing = events.rings[channelId]
  let seenSeq = seenRing?.snapshotSeq ?? 0
  let mountedAtSeq = events.lastSeq(channelId)
  let restMessages: ChannelMessageDto[] = []
  const restMessageIds = new Set<string>()
  const wsMessages = new Map<string, ChannelMessageDto>()
  let oldestRestPage: Pick<ChannelMessageDto, 'createdAt' | 'id'> | null | undefined
  const activityBySeq = new Map<number, AepEnvelope>()
  const pendingThinking = new Set<string>()
  const savedRelays = new Set<number>()
  const activityChange = ref(0)
  const routeChange = ref(0)
  let orderedActivity: AepEnvelope[] = []
  let activityOrderDirty = false
  let projectionVersion = 0
  let previousProjection: {
    version: number
    messages: ChannelMessageDto[]
    drafts: ReadonlySet<number>
    append: ReturnType<typeof createActivityProjection>
  } | undefined
  let oldestActivitySeq: number | undefined
  let newestHistorySeq: number | undefined
  let activityRequest: Promise<void> | undefined
  let activityEpoch = 0
  let disposed = false
  let recentRequest = 0
  let appliedRecentRequest = 0
  const liveTurns = new Map<string, { taskId: string | null, replyTo?: string, replyMessageId?: string, ended?: boolean }>()
  const settledAgents = new Map<string, Map<string | null, { until: number, suppressUnscoped: boolean }>>()
  const liveAgentTimers = new Map<string, ReturnType<typeof setTimeout>>()
  const clusterer = new BlockClusterer()
  let pollTimer: ReturnType<typeof setInterval> | null = null
  let taskTimer: ReturnType<typeof setTimeout> | null = null
  let memberTimer: ReturnType<typeof setTimeout> | null = null
  let pendingSend: { fingerprint: string, clientMessageId: string } | null = null

  const cloneIds = computed(() => new Set(Object.values(session.value?.memberMap ?? {})))
  const legacyCloneIds = computed(() => new Set(Object.entries(session.value?.memberMap ?? {})
    .filter(([baseId, cloneId]) => baseId !== cloneId).map(([, cloneId]) => cloneId)))
  const knownTaskIds = computed(() => new Set(tasks.value.map(task => task.id)))
  function activityFrames(): AepEnvelope[] {
    if (activityOrderDirty) {
      orderedActivity = [...activityBySeq.values()].sort((a, b) => a.seq - b.seq)
      activityOrderDirty = false
    }
    return orderedActivity
  }
  const draftStatusSeqs = shallowRef<ReadonlySet<number>>(new Set())
  const activity = computed<SessionActivityEntry[]>((previous) => {
    void activityChange.value
    const frames = activityFrames()
    const rows = messages.value
    const drafts = draftStatusSeqs.value
    if (!previousProjection || previousProjection.version !== projectionVersion
      || previousProjection.messages !== rows || previousProjection.drafts !== drafts) {
      previousProjection = { version: projectionVersion, messages: rows, drafts, append: createActivityProjection(frames, rows, drafts, savedRelays) }
    }
    const next = previousProjection.append(frames)
    if (!previous?.length) return next
    const byId = new Map(previous.map(entry => [entry.id, entry]))
    const reconciled = next.map((entry) => {
      const prior = byId.get(entry.id)
      const frames = entry.block.events
      if (prior?.block.settled !== entry.block.settled || prior.block.events.length !== frames.length) return entry
      return frames.every((frame, i) => frame === prior.block.events[i]) ? prior : entry
    })
    return previous.length === reconciled.length && reconciled.every((entry, i) => entry === previous[i]) ? previous : reconciled
  })
  const messageEventTimes = computed<ReadonlyMap<string, { at: string, seq: number }>>(() => {
    const times = new Map<string, { at: string, seq: number }>()
    void routeChange.value
    for (const frame of activityFrames()) {
      if (frame.type !== 'a2a.message') continue
      const id = (frame.payload as MessagePayload).messageId
      if (id && !times.has(id)) times.set(id, { at: frame.at, seq: frame.seq })
    }
    return times
  })
  const canPost = computed(() => members.value?.canPost === true && session.value?.status === 'active')
  const canJoin = computed(() => members.value?.canJoin === true)
  const canManage = computed(() => members.value?.canManage === true)
  const visibility = computed(() => members.value?.visibility ?? session.value?.visibility ?? 'private')
  const rootTasks = computed(() => tasks.value.filter(task => !task.parentId))
  const sessionHitl = computed<AepHitlItem[]>(() => {
    const ids = cloneIds.value
    return hitl.items.filter(item => item.channelId === channelId && ids.has(item.agentId)
      && (!item.platformSessionId || item.platformSessionId === sessionId))
  })

  function scopedFrame(env: AepEnvelope): AepEnvelope | undefined {
    if (env.channelId && env.channelId !== channelId) return
    if (!env.payload || typeof env.payload !== 'object') return
    const payload = env.payload as MessagePayload & { sessionId?: string, agentId?: string, assigneeId?: string }
    const meta = payload.metadata
    const metaSession = meta?.['x-aw-session-id']
    const explicitSession = env.sessionId ?? payload.sessionId ?? (typeof metaSession === 'string' ? metaSession : undefined)
    const source = meta?.['x-aw-producing-agent'] ?? meta?.['x-aw-from-agent']
    const agentId = env.agentId ?? payload.agentId ?? (typeof source === 'string' ? source : undefined)
    const taskId = env.taskId ?? payload.taskId
    if (explicitSession) {
      if (explicitSession !== sessionId) return
    }
    else {
      // Project sessions can map a channel-wide agent to itself. Its identity alone cannot scope v1 frames.
      const agentInSession = (id: unknown) => typeof id === 'string' && legacyCloneIds.value.has(id)
      if (!(taskId && knownTaskIds.value.has(taskId)) && !agentInSession(agentId)
        && !agentInSession(payload.assigneeId) && !agentInSession(meta?.['x-aw-target-agent'])) return
    }
    return { ...env, sessionId, agentId, taskId }
  }

  function rememberActivity(frame: AepEnvelope, persisted = false): void {
    // A gap-buffered chunk does not end reasoning until the renderer can show it.
    if (frame.type === 'agent.delta') {
      if (!pendingThinking.has(streamScope(frame))
        || !liveBlocks.value.some(block => block.events.some(event => event.seq === frame.seq))) return
    }
    else if (!ACTIVITY_EVENTS.has(frame.type)) return
    if (persisted && frame.type === 'agent.message' && relayReplyTo(frame.payload as MessagePayload) && !savedRelays.has(frame.seq)) {
      savedRelays.add(frame.seq)
      projectionVersion += 1
      activityChange.value += 1
    }
    if (activityBySeq.has(frame.seq)) return
    if (frame.type === 'agent.thinking') {
      if ((frame.payload as { done?: boolean }).done) pendingThinking.delete(streamScope(frame))
      else pendingThinking.add(streamScope(frame))
    }
    // Transient status text and discarded tool markers cannot finish reasoning.
    else if (pendingThinking.size && (frame.type === 'agent.delta' || frame.type === 'agent.message'
      || frame.type === 'a2a.message' || frame.type === 'agent.interrupted' || frame.type === 'error')) {
      pendingThinking.delete(streamScope(frame))
    }
    activityBySeq.set(frame.seq, frame)
    if (frame.seq > (orderedActivity.at(-1)?.seq ?? 0)) orderedActivity.push(frame)
    else {
      activityOrderDirty = true
      projectionVersion += 1
    }
    // A routed message can provide a more precise boundary for an existing mailbox row.
    if (frame.type === 'a2a.message') {
      routeChange.value += 1
      projectionVersion += 1
    }
    activityChange.value += 1
  }

  function mergeActivity(frames: Iterable<AepEnvelope>): void {
    for (const frame of frames) {
      const scoped = scopedFrame(frame)
      if (scoped) rememberActivity(scoped, true)
    }
  }

  function flushLive(delta = false): void {
    const visible = new Set(liveBlocks.value)
    const next = clusterer.blocks.filter(block => block.kind === 'stream' && !block.coveredBy
      && ((delta && visible.has(block)) || !isNoiseText(buildStreamText(block))))
    const changed = liveBlocks.value.length !== next.length || next.some((block, index) => block !== liveBlocks.value[index])
    if (changed) liveBlocks.value = next
    if (delta && !changed) return
    const seqs = next.flatMap(block => block.events.filter(e => e.type === 'agent.status.message').map(e => e.seq))
    const previous = draftStatusSeqs.value
    if (previous.size !== seqs.length || seqs.some(seq => !previous.has(seq))) draftStatusSeqs.value = new Set(seqs)
  }

  function hideLiveAgent(agentId: string): void {
    clearTimeout(liveAgentTimers.get(agentId))
    liveAgentTimers.delete(agentId)
    liveAgents.value = liveAgents.value.filter(agent => agent.agentId !== agentId)
  }

  function showLiveAgent(agentId: string, seq: number): void {
    if (!liveAgents.value.some(agent => agent.agentId === agentId)) {
      const raw = chat.members[channelId]?.find(m => m.userId === agentId)?.displayName
        ?? members.value?.agents.find(a => a.agentId === agentId)?.name
        ?? agentId.slice(0, 8)
      liveAgents.value = [...liveAgents.value, { agentId, name: raw.replace(/·session·\d+$/, ''), startSeq: seq }]
    }
    clearTimeout(liveAgentTimers.get(agentId))
    liveAgentTimers.set(agentId, setTimeout(() => hideLiveAgent(agentId), LIVE_AGENT_IDLE_MS))
  }

  function clearLive(agentId?: string): void {
    if (agentId) {
      clusterer.removeAgent(agentId)
      hideLiveAgent(agentId)
      liveTurns.delete(agentId)
    }
    else {
      clusterer.reset()
      for (const timer of liveAgentTimers.values()) clearTimeout(timer)
      liveAgentTimers.clear()
      liveAgents.value = []
      liveTurns.clear()
      settledAgents.clear()
    }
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
    clusterer.removeAgent(agentId, taskId)
    if (matches) liveTurns.delete(agentId)
    const stillStreaming = clusterer.blocks.some(block => block.agentId === agentId && block.kind === 'stream' && !block.settled)
    if ((!turn || matches) && !stillStreaming) {
      clearBusy(agentId)
      hideLiveAgent(agentId)
    }
    flushLive()
    markSettled(agentId, taskId, matches || !turn)
  }

  function pushLive(env: AepEnvelope): void {
    if (env.agentId) {
      const agentId = env.agentId
      if (isSettled(agentId, env)) return
      const turn = liveTurns.get(agentId)
      const taskId = env.taskId ?? (env.type === 'agent.delta' ? null : turn?.taskId ?? null)
      if (env.taskId || env.type === 'agent.delta') allowUnscoped(agentId)
      const message = env.type === 'agent.message' ? env.payload as MessagePayload : undefined
      const current = turn?.taskId === taskId ? turn : { taskId }
      if (current !== turn) liveTurns.set(agentId, current)
      if (message) {
        current.replyTo = relayReplyTo(message) ?? current.replyTo
        current.replyMessageId = message.messageId ?? current.replyMessageId
      }
    }
    appendLive(env)
    if (env.agentId && !liveTurns.get(env.agentId)?.ended) showLiveAgent(env.agentId, env.seq)
  }

  function appendLive(env: AepEnvelope): void {
    const frame = env.sessionId ? env : { ...env, sessionId }
    clusterer.push(frame)
    flushLive(frame.type === 'agent.delta')
    // Retain just the first visible delta as a boundary for a missing thinking.done.
    if (frame.type === 'agent.delta' && pendingThinking.size) rememberActivity(frame)
  }

  async function loadSessionSummary(): Promise<void> {
    // 单会话详情化：不再为拿一条选中会话拉整张频道清单。
    const res = await api.getChannelSession(channelId, sessionId)
    session.value = res.data ? (res.data as ChannelSessionSummaryDto) : null
  }

  function publishMessages(): void {
    // Stable sort keeps REST insertion order and WebSocket arrival order on timestamp ties.
    messages.value = [...restMessages, ...wsMessages.values()]
      .map(row => ({ row, time: timestampMs(row.createdAt) }))
      .sort((a, b) => a.time - b.time)
      .map(({ row }) => row)
  }

  function setOlderCursor(rows: ChannelMessageDto[]): void {
    const oldest = rows[0]
    oldestRestPage = oldest ? { createdAt: oldest.createdAt, id: oldest.id } : null
    hasMoreMessages.value = rows.length >= PAGE
  }

  function settleFromMessage(row: ChannelMessageDto, matchText = true): void {
    const agentId = row.fromAgentId
    if (!agentId || row.toAgentId || row.metadata['x-aw-system']) return
    if (row.metadata['x-aw-task-result'] === 'true' && row.taskId) {
      settleTask(agentId, row.taskId)
      return
    }
    const turn = liveTurns.get(agentId)
    if (!turn) return
    const replyTo = relayReplyTo(row)
    if (turn.replyMessageId === row.id || (replyTo && turn.replyTo === replyTo)) finishTurn(agentId)
    else if (matchText && !turn.replyTo && turn.taskId === row.taskId) {
      const text = normText(mailboxText(row))
      if (text && liveBlocks.value.some(block => block.agentId === agentId && block.taskId === row.taskId
        && Math.abs(timestampMs(block.lastAt) - timestampMs(row.createdAt)) <= LEGACY_REPLY_WINDOW_MS
        && normText(buildStreamText(block)) === text)) finishTurn(agentId)
    }
  }

  function savedAssistantReply(env: AepEnvelope): boolean {
    if (env.type !== 'agent.message' && !isAssistantFinal(env)) return false
    const messageId = (env.payload as MessagePayload).messageId
    if (messageId && (restMessageIds.has(messageId) || wsMessages.has(messageId))) return true
    if (!env.agentId) return false
    const replyTo = relayReplyTo(env.payload as MessagePayload)
    const text = normText(textOf(env))
    const at = timestampMs(env.at)
    const matches = (row: ChannelMessageDto) => row.fromAgentId === env.agentId && !row.toAgentId && !row.metadata['x-aw-system']
      && ((replyTo && relayReplyTo(row) === replyTo) || (text && row.taskId === (env.taskId ?? null)
        && Math.abs(timestampMs(row.createdAt) - at) <= LEGACY_REPLY_WINDOW_MS && normText(mailboxText(row)) === text))
    return restMessages.some(matches) || [...wsMessages.values()].some(matches)
  }

  function applyRestPage(rows: ChannelMessageDto[], prepend = false): void {
    restMessages = prepend ? mergeMessages(rows, restMessages) : mergeMessages(restMessages, rows)
    for (const row of rows) {
      if (!prepend && row.fromAgentId && liveTurns.has(row.fromAgentId)) {
        settleFromMessage(row, !restMessageIds.has(row.id) && !wsMessages.has(row.id))
      }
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

  async function backfillActivity(): Promise<void> {
    const epoch = activityEpoch
    const previous = newestHistorySeq
    let newest = previous
    let beforeSeq: number | undefined
    let backfillOldest: number | undefined
    let more = false
    for (;;) {
      const page = await events.loadSessionHistory(channelId, sessionId, PAGE, beforeSeq)
      if (disposed || epoch !== activityEpoch) return
      if (!page) throw new Error('Session history unavailable')
      const oldest = page.items[0]?.seq
      if (oldest === undefined) break
      mergeActivity(page.items)
      if (beforeSeq === undefined) newest = Math.max(previous ?? 0, page.items.at(-1)!.seq)
      backfillOldest = oldest
      more = page.hasMore
      // On reconnect, fill through the previous durable window even if the gap exceeds one page.
      if (previous === undefined || oldest <= previous || !page.hasMore) break
      beforeSeq = oldest
    }
    if (backfillOldest !== undefined && (oldestActivitySeq === undefined || backfillOldest < oldestActivitySeq)) {
      oldestActivitySeq = backfillOldest
      hasMoreActivity.value = more
    }
    newestHistorySeq = newest
  }

  function loadActivity(): Promise<void> {
    if (!activityRequest) {
      const request = backfillActivity().finally(() => {
        if (activityRequest === request) activityRequest = undefined
      })
      activityRequest = request
    }
    return activityRequest
  }

  async function loadOlderMessages(oldest: Pick<ChannelMessageDto, 'createdAt' | 'id'>): Promise<void> {
    const res = await api.listSessionMessages(channelId, sessionId, { limit: PAGE, before: oldest.createdAt, beforeId: oldest.id })
    const rows = res.data?.items ?? []
    setOlderCursor(rows)
    applyRestPage(rows, true)
  }

  async function loadOlderActivity(beforeSeq: number): Promise<void> {
    const epoch = activityEpoch
    const page = await events.loadSessionHistory(channelId, sessionId, PAGE, beforeSeq)
    if (!page || disposed || epoch !== activityEpoch) return
    mergeActivity(page.items)
    oldestActivitySeq = page.items[0]?.seq ?? beforeSeq
    hasMoreActivity.value = page.hasMore
  }

  async function loadOlder(): Promise<void> {
    if (!hasMore.value || loadingOlder.value) return
    loadingOlder.value = true
    try {
      const results = await Promise.allSettled([
        oldestRestPage && hasMoreMessages.value ? loadOlderMessages(oldestRestPage) : undefined,
        oldestActivitySeq !== undefined && hasMoreActivity.value ? loadOlderActivity(oldestActivitySeq) : undefined,
      ])
      const failed = results.find(result => result.status === 'rejected')
      if (failed?.status === 'rejected') throw failed.reason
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
        loadActivity().catch(() => {}),
      ])
      session.value = sess.data ? (sess.data as ChannelSessionSummaryDto) : null
      members.value = mem.data ?? null
      applyRecentMessages(msgs.data?.items ?? [], request)
      tasks.value = tks.data ?? []
      brief.value = br.data ?? null
      blockPreview.value = blk.data?.block ?? null
      if (!session.value) throw new Error('会话不可见或已被归档')
      if (disposed) return
      lastSync.value = Date.now()
      await chat.loadMembers(channelId).catch(() => {})
      if (!hitl.snapshotLoaded && !hitl.snapshotEdits) void hitl.loadSnapshot()
      startPoll()
    }
    catch (err) {
      error.value = apiErrorMessage(err, '会话加载失败')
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
      const snapshotSeq = ring?.snapshotSeq ?? 0
      if (seenRing) {
        clearLive()
        busyAgents.value = {}
        if (ring && snapshotSeq < seenSeq) {
          // On a sequence rewind, the unflushed tail can be reused by the restarted publisher.
          activityEpoch += 1
          pendingThinking.clear()
          activityRequest = undefined
          for (const seq of activityBySeq.keys()) {
            if (seq <= snapshotSeq) continue
            activityBySeq.delete(seq)
            savedRelays.delete(seq)
          }
          activityOrderDirty = true
          projectionVersion += 1
          activityChange.value += 1
          routeChange.value += 1
          if ((oldestActivitySeq ?? 0) > snapshotSeq) {
            oldestActivitySeq = undefined
            hasMoreActivity.value = false
          }
          if ((newestHistorySeq ?? 0) > snapshotSeq) newestHistorySeq = snapshotSeq
          mountedAtSeq = Math.min(mountedAtSeq, snapshotSeq)
        }
      }
      seenRing = ring
      seenSeq = snapshotSeq
      if (ring && session.value && !loading.value) void loadActivity().catch(() => {})
    }
    // Clone and task membership may be unknown until the session snapshot arrives.
    if (!ring || loading.value || !session.value) return
    let messagesChanged = false
    let hitlChanged = false
    for (const frame of events.liveEventsAfter(channelId, seenSeq)) {
      const env = scopedFrame(frame)
      if (!env) continue
      lastSync.value = Math.max(lastSync.value, timestampMs(env.at) || 0)
      if (env.type !== 'agent.delta') rememberActivity(env)
      if (env.type === 'a2a.message') {
        const payload = env.payload as MessagePayload
        const row = liveMessageRow(payload, env, channelId)
        if (row) {
          const fresh = !wsMessages.has(row.id) && !restMessageIds.has(row.id)
          if (fresh) {
            wsMessages.set(row.id, row)
            messagesChanged = true
          }
          settleFromMessage(row, fresh || (env.seq <= mountedAtSeq && !liveTurns.get(row.fromAgentId ?? '')?.replyTo))
          if (row.metadata['x-aw-system'] === 'session') scheduleMembersReload()
        }
      }
      else if (env.type === 'agent.status' || env.type === 'error') {
        const state = env.type === 'error' ? 'error' : (env.payload as { state?: string }).state
        const agentId = env.agentId
        if (agentId && state === 'busy') {
          if (!busyAgents.value[agentId]) {
            // A settled fallback is retained until a new turn or the saved reply arrives.
            if (liveTurns.get(agentId)?.ended) clearLive(agentId)
            liveTurns.set(agentId, { taskId: env.taskId ?? null })
            allowUnscoped(agentId)
            showLiveAgent(agentId, env.seq)
          }
          busyAgents.value = { ...busyAgents.value, [agentId]: true }
        }
        else if (agentId && (state === 'idle' || state === 'stopped' || state === 'error' || state === 'failed')) {
          const turn = liveTurns.get(agentId)
          if (!env.taskId || env.taskId === turn?.taskId) {
            if (turn) turn.ended = true
            clearBusy(agentId)
            hideLiveAgent(agentId)
            if (env.seq <= mountedAtSeq) clearLive(agentId)
            else if (turn) appendLive(env)
            if (state !== 'idle') markSettled(agentId, env.taskId ?? turn?.taskId ?? null, true)
          }
        }
      }
      else if (env.type === 'agent.delta' || env.type === 'agent.status.message' || env.type === 'agent.thinking' || env.type === 'agent.block' || env.type === 'agent.message') {
        const agentId = env.agentId
        if (env.type === 'agent.block' && !isAgentToolBlock((env.payload as { block?: unknown }).block)) continue
        if (env.type === 'agent.thinking' && isNoiseText(String((env.payload as { text?: string }).text ?? ''))) continue
        if (env.type === 'agent.message') {
          const payload = env.payload as MessagePayload
          if (payload.role === 'ROLE_USER' && !relayReplyTo(payload)) continue
        }
        if (savedAssistantReply(env)) continue
        if ((env.type === 'agent.message' || isAssistantFinal(env)) && env.seq <= mountedAtSeq
          && agentId && !busyAgents.value[agentId] && !liveBlocks.value.some(block => block.agentId === agentId)) continue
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
    if (hitlChanged && !hitl.snapshotLoaded && !hitl.snapshotEdits) void hitl.loadSnapshot()
  }

  watch([() => events.rings[channelId], () => events.lastSeq(channelId)], ingest)

  function stopPollOnAuthError(err: unknown): void {
    if (httpStatusOf(err) === 401) stopPoll()
  }

  function startPoll(): void {
    stopPoll()
    pollTimer = setInterval(() => {
      if (session.value?.status !== 'active') return
      void loadMessages().catch(stopPollOnAuthError)
      void loadTasks().catch(stopPollOnAuthError)
      void loadActivity().catch(stopPollOnAuthError)
    }, 10_000)
  }

  function stopPoll(): void {
    if (pollTimer) {
      clearInterval(pollTimer)
      pollTimer = null
    }
  }

  async function sendMessage(text: string, toAgentId?: string, resumeOf?: string, attachmentIds?: string[], workspaceContext?: IdeWorkspaceContext, workspaceMentions?: WorkspaceMentionRef[]): Promise<{ human: boolean, sent: boolean }> {
    const trimmed = text.trim()
    const mentions = workspaceMentions?.length ? workspaceMentions.map(({ path, kind }) => ({ path, kind })) : undefined
    if ((!trimmed && !attachmentIds?.length && !mentions?.length) || sending.value) return { human: false, sent: false }
    sending.value = true
    const fingerprint = JSON.stringify([trimmed, toAgentId ?? null, resumeOf ?? null, attachmentIds ?? [], workspaceContext ?? null, mentions ?? null])
    try {
      if (!pendingSend || pendingSend.fingerprint !== fingerprint) {
        pendingSend = { fingerprint, clientMessageId: newClientId() }
      }
      const res = await api.sendSessionMessage(channelId, sessionId, {
        text: trimmed,
        clientMessageId: pendingSend.clientMessageId,
        ...(toAgentId ? { toAgentId } : {}),
        ...(resumeOf ? { resumeOf } : {}),
        ...(attachmentIds?.length ? { attachmentIds } : {}),
        ...(workspaceContext ? { workspaceContext } : {}),
        ...(mentions ? { workspaceMentions: mentions } : {}),
        // Workspace 路由作用域随请求上报:服务端用于绑定仍未绑定的会话,忽略也无害
        ...(typeof route.params.wsId === 'string' && route.params.wsId ? { workspaceId: route.params.wsId } : {}),
      })
      // 先刷新再清幂等键:POST 已成功但刷新失败时保留同一 clientMessageId,
      // 用户重试会被服务端幂等去重,不会变成重复消息。
      await Promise.all([loadMessages(), loadTasks()])
      pendingSend = null
      return { human: !res.data?.toAgentId, sent: true }
    }
    finally {
      sending.value = false
    }
  }

  async function sendTask(input: { title: string, description?: string, parts?: Array<{ text: string }>, assigneeId?: string, mode?: SessionTaskMode, workspaceMentions?: WorkspaceMentionRef[] }): Promise<void> {
    if (taskSending.value) return
    taskSending.value = true
    try {
      const { mode = 'goal', ...task } = input
      await api.submitSessionTask(channelId, sessionId, {
        ...task,
        mode,
        ...(mode === 'loop' ? { modeConfig: sessionLoopDefaults } : {}),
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
    const sent = await sendMessage('继续未完成的部分，从上次中断处接续，不要重复已完成的步骤。', target, info.resumeOf ?? undefined)
    if (!sent.sent) return false
    const next = { ...interruptedTurns.value }
    const { [target]: _omit, ...rest } = next
    interruptedTurns.value = rest
    return true
  }

  /** Reconcile durable rows while the WebSocket replays any missed frames. */
  async function resync(): Promise<void> {
    const request = ++syncRequest
    wsConn.sessionSync = { channelId, sessionId, status: 'syncing' }
    ingest()
    const checks = await Promise.allSettled([
      loadMessages(), loadTasks(), loadMembers(), loadSessionSummary(), loadActivity(),
      hitl.loadSnapshot(), chat.loadPermissions(channelId),
    ])
    if (disposed || request !== syncRequest) return
    const permissions = checks[6]
    const complete = permissions.status === 'fulfilled' && permissions.value !== null
      && checks.every(check => check.status === 'fulfilled')
      && hitl.snapshotLoaded && session.value && members.value
    wsConn.sessionSync = complete ? null : { channelId, sessionId, status: 'failed' }
    if (complete) lastSync.value = Date.now()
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
    disposed = true
    if (syncState.value !== 'ready') wsConn.sessionSync = null
    stopPoll()
    for (const timer of liveAgentTimers.values()) clearTimeout(timer)
    liveAgentTimers.clear()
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
    activity,
    messageEventTimes,
    tasks,
    rootTasks,
    brief,
    blockPreview,
    loading,
    loadingOlder,
    hasMore,
    error,
    syncState,
    lastSync,
    sending,
    taskSending,
    joining,
    interrupting,
    interruptedTurns,
    busyAgents,
    live: liveBlocks,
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
    resync,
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
