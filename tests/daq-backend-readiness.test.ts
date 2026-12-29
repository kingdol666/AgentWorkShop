import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { getDaqQueue, rebuildDaqQueue } from '../server/services/workshop/daq/bus'
import { daqInfraStatus } from '../server/services/workshop/daq/infra'

/** 本机隔离监听,完成 MQTT 3.1.1 首次握手,按场景拒绝或确认订阅。 */
async function broker(t: TestContext, mode: 'silent' | 'denied' | 'ready', connected?: (socket: Socket) => void): Promise<string> {
  const sockets = new Set<Socket>()
  const server = createServer((socket) => {
    sockets.add(socket)
    connected?.(socket)
    socket.on('error', () => {})
    let pending = Buffer.alloc(0)
    socket.on('data', (data: Buffer) => {
      if (mode === 'silent') return
      pending = Buffer.concat([pending, data])
      // 此处只处理测试握手使用的短报文(剩余长度 < 128),收齐后再响应。
      while (pending.length >= 2 && pending.length >= pending.readUInt8(1) + 2) {
        const packet = pending.subarray(0, pending.readUInt8(1) + 2)
        pending = pending.subarray(packet.length)
        if (packet[0] === 0x10) socket.write(Buffer.from([0x20, 2, 0, 0]))
        if (packet[0] === 0x82 && packet.length >= 4) {
          socket.write(Buffer.from([0x90, 3, packet.readUInt8(2), packet.readUInt8(3), mode === 'denied' ? 128 : 0]))
        }
      }
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => {
    await (await getDaqQueue()).close?.()
    for (const socket of sockets) socket.destroy()
    await new Promise<void>(resolve => server.close(() => resolve()))
  })
  return `mqtt://127.0.0.1:${(server.address() as { port: number }).port}`
}

test('MQTT 只接受 TCP 没有协议应答时限时退出,不得报告真实队列在线', async (t) => {
  let acceptedAt = 0
  const url = await broker(t, 'silent', () => {
    acceptedAt = Date.now()
  })
  await assert.rejects(rebuildDaqQueue(true, url), /MQTT 连接或订阅超时/)
  assert.ok(acceptedAt > 0 && Date.now() - acceptedAt < 8500)
  assert.equal((await getDaqQueue()).backend, 'inproc')
  // 越过 mqtt.js 内部 CONNACK 超时,防止 close() 提前移除内部监听导致迟到的未捕获 error。
  await new Promise(resolve => setTimeout(resolve, 1300))
})

test('MQTT 拒绝订阅时显式失败,重新握手成功才能恢复', async (t) => {
  const denied = await broker(t, 'denied')
  await assert.rejects(rebuildDaqQueue(true, denied))
  assert.equal((await getDaqQueue()).backend, 'inproc')
  const ready = await broker(t, 'ready')
  assert.equal((await rebuildDaqQueue(true, ready)).backend, 'mqtt')
})

test('MQTT 运行期掉线立即显示离线,再次订阅后恢复在线', async (t) => {
  let connection: Socket | undefined
  const url = await broker(t, 'ready', (socket) => {
    connection = socket
  })
  await rebuildDaqQueue(true, url)
  assert.equal(daqInfraStatus().mqttOnline, true)
  connection?.destroy()
  const waitFor = async (online: boolean) => {
    const until = Date.now() + 5000
    while (Date.now() < until && daqInfraStatus().mqttOnline !== online) {
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    assert.equal(daqInfraStatus().mqttOnline, online)
  }
  await waitFor(false)
  assert.match(daqInfraStatus().warning, /MQTT 已断开/)
  await waitFor(true)
  assert.doesNotMatch(daqInfraStatus().warning, /MQTT 已断开/)
  connection?.destroy()
  await waitFor(false)
  const disconnected = await getDaqQueue()
  const lost = disconnected.lost
  disconnected.publish({ nodeId: 'sensor', templateRef: 'daq-temp-tc', value: 1, at: new Date().toISOString(), state: 'ok' })
  const local = await rebuildDaqQueue(false, null, { embedded: true })
  assert.equal(local.lost, lost + 1)
})

test('本地对象存储路径被文件占用时初始化失败可见,修复目录后可写入和读回', async (t) => {
  const saved = { AW_MODE: process.env.AW_MODE, AW_HOME: process.env.AW_HOME }
  const dir = mkdtempSync(join(tmpdir(), 'aw-objectstore-'))
  process.env.AW_MODE = 'home'
  process.env.AW_HOME = dir
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) Reflect.deleteProperty(process.env, key)
      else process.env[key] = value
    }
    rmSync(dir, { recursive: true, force: true })
  })
  mkdirSync(join(dir, 'data'))
  const path = join(dir, 'data', 'daq-objects')
  writeFileSync(path, 'blocked')
  const { getObjectStore, parseObjectStoreUrl, rebuildObjectStore } = await import('../server/services/workshop/daq/objectstore')
  assert.equal(parseObjectStoreUrl('https://id:secret@localhost/bucket')?.useSSL, true)
  await assert.rejects(rebuildObjectStore(false, null, { embedded: true }), /EEXIST|ENOTDIR/)
  rmSync(path)
  await rebuildObjectStore(false, null, { embedded: true })
  const store = getObjectStore()
  assert.equal(store.backend, 'disk')
  await store.put('probe/frame', Buffer.from('value'), 'text/plain')
  assert.equal((await store.get('probe/frame')).toString(), 'value')
})
