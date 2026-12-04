/**
 * WS-R1: onDataRecovered 必须每次连接只触发一次(首帧),不能每帧触发。
 *
 * 背景:该回调的消费方会发 subNotifications + 通知 backfill。DAQ 页面每秒有大量
 * daq.reading 帧,若每帧都重发通知订阅,服务端会反复查 200 条通知并逐条回发,
 * 196 节点时实测把后端事件循环打到 100% CPU(页面/健康检查全部超时)。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { WorkshopWsSession } from '../app/stores/workshop/connection'

class FakeWebSocket {
  static OPEN = 1
  static instances: FakeWebSocket[] = []
  readyState = 0
  sent: string[] = []
  onopen: (() => void) | null = null
  onmessage: ((ev: { data: string }) => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  constructor(public url: string) {
    FakeWebSocket.instances.push(this)
  }

  send(data: string): void {
    this.sent.push(data)
  }

  close(): void {
    this.readyState = 3
    this.onclose?.()
  }
}

test('WS-R1 onDataRecovered 只在连接首帧触发一次', async (t) => {
  const g = globalThis as Record<string, unknown>
  const saved = { window: g.window, location: g.location, WebSocket: g.WebSocket }
  t.after(() => {
    g.window = saved.window
    g.location = saved.location
    g.WebSocket = saved.WebSocket
    FakeWebSocket.instances = []
  })
  g.window = {}
  g.location = { protocol: 'http:', host: '127.0.0.1:4094' }
  g.WebSocket = FakeWebSocket

  const events: string[] = []
  let recovered = 0
  const session = new WorkshopWsSession(
    e => events.push(String(e.type)),
    () => {},
    () => {},
    () => { recovered++ },
  )
  session.setTicketProvider(async () => 'test-ticket')
  session.ensureConnected()
  await new Promise(resolve => setTimeout(resolve, 0))

  const ws = FakeWebSocket.instances[0]
  assert.ok(ws, '应建立一条 WS 连接')
  ws.readyState = FakeWebSocket.OPEN
  ws.onopen?.()
  assert.deepEqual(ws.sent.map(s => JSON.parse(s).type), ['auth'], '连接建立后先发 auth')

  // 首帧(auth.ok)触发一次恢复回调;后续高频数据帧不得重复触发。
  ws.onmessage?.({ data: JSON.stringify({ v: 1, type: 'auth.ok', seq: 0, channelId: '', payload: {} }) })
  for (let i = 0; i < 20; i++)
    ws.onmessage?.({ data: JSON.stringify({ v: 1, type: 'daq.reading', seq: 0, channelId: 'ch-1', payload: { i } }) })

  assert.equal(events.length, 21, '所有非 pong 帧仍应进入 onEvent')
  assert.equal(recovered, 1, '20 个数据帧后 onDataRecovered 只应触发 1 次')

  // pong 不算数据恢复,也不改变已消费状态。
  ws.onmessage?.({ data: JSON.stringify({ v: 1, type: 'pong', seq: 0, channelId: '', payload: {} }) })
  assert.equal(recovered, 1)
})
