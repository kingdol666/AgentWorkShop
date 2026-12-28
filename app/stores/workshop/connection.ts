import { defineStore } from 'pinia'
import type { AepEnvelope } from '#shared/workshop-protocol'
import { emitBackendSignal, wsRetryDelayMs } from '~/utils/backend-connectivity'

export type WsState = 'connecting' | 'open' | 'closed'
type TicketProvider = () => Promise<string | null>

const STALE_MS = 45_000
const DATA_STALE_MS = 90_000

export const useWsConnectionStore = defineStore('workshop.connection', {
  state: () => ({
    state: 'closed' as WsState,
    cursors: {} as Record<string, number>,
    lastDataAt: 0,
    pendingReplay: false,
    // The socket can reopen before the active conversation has refreshed its history and requests.
    sessionSync: null as { channelId: string, sessionId: string, status: 'syncing' | 'failed' } | null,
    lastError: '' as string,
    retryCount: 0,
  }),
})

/** WS 会话对象：浏览器握手使用短时一次性 ticket，不把长期用户 token 放入 URL 或帧。 */
export class WorkshopWsSession {
  private ws: WebSocket | null = null
  private retry = 0
  private closedByUser = false
  private connecting = false
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private connectGeneration = 0
  private subscribed = new Set<string>()
  private refCounts = new Map<string, number>()
  private lastSeqByChannel = new Map<string, number>()
  private lastFrameAt = 0
  private lastDataAt = 0
  /**
   * 每次连接只触发一次 onDataRecovered(首帧确认)。
   * 消费方会借此发 subNotifications + backfill;若按“每帧”触发,
   * DAQ 高频帧会把 200 条通知补发/未读数查询打成事件循环热点(实测 196 节点时后端持续 100% CPU)。
   */
  private dataRecoveryPending = false
  private ticketProvider: TicketProvider | null = null

  constructor(
    private readonly onEvent: (e: AepEnvelope) => void,
    private readonly onStateChange: (s: WsState, retry: number) => void,
    private readonly onPendingReplay: () => void = () => {},
    private readonly onDataRecovered: () => void = () => {},
  ) {}

  setTicketProvider(provider: TicketProvider): void {
    this.ticketProvider = provider
  }

  updateCursor(channelId: string, seq: number): void {
    if (Number.isFinite(seq)) this.lastSeqByChannel.set(channelId, seq)
  }

  private url(): string {
    if (typeof location === 'undefined') return 'ws://localhost/api/workshop/ws'
    const proto = location.protocol === 'https:' ? 'wss' : 'ws'
    return `${proto}://${location.host}/api/workshop/ws`
  }

  private clearRetryTimer(): void {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
  }

  /** 统一退避调度:同一时刻只保留一个重连定时器,带抖动避免多端同步风暴 */
  private scheduleReconnect(): void {
    if (this.closedByUser || this.retryTimer) return
    const delay = wsRetryDelayMs(this.retry)
    this.retry += 1
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      if (!this.closedByUser) void this.connect()
    }, delay)
  }

  private async connect(): Promise<void> {
    if (typeof window === 'undefined' || this.ws || this.connecting || this.closedByUser) return
    this.clearRetryTimer()
    this.connecting = true
    const generation = ++this.connectGeneration
    this.onStateChange('connecting', this.retry)
    let ticket: string | null = null
    try {
      ticket = await this.ticketProvider?.() ?? null
    }
    catch {
      ticket = null
    }
    // 取票期间被 reconnectNow/close 抢占:旧结果直接作废,避免建出第二条连接。
    if (generation !== this.connectGeneration) return
    if (!ticket || this.closedByUser) {
      this.connecting = false
      if (!this.closedByUser) {
        this.onStateChange('closed', this.retry)
        this.scheduleReconnect()
      }
      else this.onStateChange('closed', 0)
      return
    }

    const ws = new WebSocket(this.url())
    this.ws = ws
    this.connecting = false
    this.lastFrameAt = Date.now()
    this.lastDataAt = Date.now()
    ws.onopen = () => {
      if (this.ws !== ws) return
      this.retry = 0
      this.clearRetryTimer()
      this.dataRecoveryPending = true
      this.onStateChange('open', 0)
      emitBackendSignal({ type: 'ws-open' })
      // auth 必须先于 sub；服务端按同一连接的消息顺序绑定 peer 身份。
      ws.send(JSON.stringify({ type: 'auth', ticket }))
      for (const channelId of this.subscribed) this.sendSub(channelId, this.lastSeqByChannel.get(channelId))
    }
    ws.onmessage = (ev) => {
      if (this.ws !== ws) return
      this.lastFrameAt = Date.now()
      try {
        const e = JSON.parse(ev.data as string) as AepEnvelope
        if (e.type !== 'pong') {
          this.lastDataAt = Date.now()
          // 首帧(通常是 auth.ok)证明服务端已处理 auth;此后每帧不再重复回调。
          if (this.dataRecoveryPending) {
            this.dataRecoveryPending = false
            this.onDataRecovered()
          }
        }
        this.onEvent(e)
      }
      catch { /* 非 JSON 帧忽略 */ }
    }
    ws.onclose = () => {
      if (this.ws !== ws) return
      this.ws = null
      this.dataRecoveryPending = false
      if (this.closedByUser) {
        this.onStateChange('closed', 0)
        return
      }
      this.onStateChange('closed', this.retry)
      emitBackendSignal({ type: 'ws-closed' })
      if (this.subscribed.size > 0) this.onPendingReplay()
      this.scheduleReconnect()
    }
    ws.onerror = () => { /* onclose 兜底重连 */ }
  }

  checkStale(): void {
    const ws = this.ws
    if (!ws || ws.readyState !== WebSocket.OPEN) return
    if (Date.now() - this.lastFrameAt > STALE_MS) ws.close()
    else if (Date.now() - this.lastDataAt > DATA_STALE_MS) ws.close()
  }

  private sendSub(channelId: string, lastSeq?: number): void {
    const frame: Record<string, unknown> = { type: 'sub', channelId }
    if (typeof lastSeq === 'number') frame.lastSeq = lastSeq
    this.ws?.send(JSON.stringify(frame))
  }

  subscribe(channelId: string, lastSeq?: number): void {
    const prev = this.refCounts.get(channelId) ?? 0
    this.refCounts.set(channelId, prev + 1)
    if (prev > 0) return
    this.subscribed.add(channelId)
    if (typeof lastSeq === 'number') this.lastSeqByChannel.set(channelId, lastSeq)
    if (this.ws?.readyState === WebSocket.OPEN) this.sendSub(channelId, this.lastSeqByChannel.get(channelId))
    else void this.connect()
  }

  ensureConnected(): void {
    if (typeof window === 'undefined') return
    void this.connect()
  }

  unsubscribe(channelId: string): void {
    const prev = this.refCounts.get(channelId) ?? 0
    if (prev <= 1) {
      this.refCounts.delete(channelId)
      this.subscribed.delete(channelId)
      if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ type: 'unsub', channelId }))
    }
    else {
      this.refCounts.set(channelId, prev - 1)
    }
  }

  refCount(channelId: string): number {
    return this.refCounts.get(channelId) ?? 0
  }

  ping(): void {
    try {
      this.ws?.send(JSON.stringify({ type: 'ping' }))
    }
    catch {
      try {
        this.ws?.close()
      }
      catch { /* 已关闭 */ }
    }
  }

  /**
   * 立即重连(跳过当前退避等待):
   * - 已 OPEN:发一次 ping 确认半开连接,交给心跳/pong 超时处理;
   * - 正在 CONNECTING/CLOSING:解绑并淘汰旧 socket,再按当前 ticket 重连;
   * - 正在取票:递增 generation 作废旧请求,立刻重新取票。
   */
  reconnectNow(): void {
    if (typeof window === 'undefined') return
    this.closedByUser = false
    this.retry = 0
    this.clearRetryTimer()
    const ws = this.ws
    if (ws && ws.readyState === WebSocket.OPEN) {
      this.ping()
      return
    }
    if (ws) {
      ws.onopen = null
      ws.onmessage = null
      ws.onclose = null
      ws.onerror = null
      this.ws = null
      try {
        ws.close()
      }
      catch { /* 已关闭 */ }
    }
    this.connecting = false
    this.connectGeneration += 1
    void this.connect()
  }

  close(): void {
    this.closedByUser = true
    this.clearRetryTimer()
    this.connectGeneration += 1
    this.connecting = false
    this.ws?.close()
  }

  reopen(): void {
    this.closedByUser = false
    this.reconnectNow()
  }
}
