import assert from 'node:assert/strict'
import { once } from 'node:events'
import net from 'node:net'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { crc16 } from '../src/server/engine/registers'
import { startModbusRtu } from '../src/server/protocols/modbus-rtu'
import type { DeviceNode } from '../src/shared/types'

// 不启动整机或使用预设端口。只写未映射的内存寄存器,不会触发配置落盘。
const host = '127.0.0.1'
async function endpoint(mode: 'mbap' | 'raw-rtu') {
  const temp = net.createServer()
  temp.listen(0, host)
  await once(temp, 'listening')
  const port = (temp.address() as net.AddressInfo).port
  await new Promise<void>(resolve => temp.close(() => resolve()))
  const config = { host, port, rtuMode: mode }
  const node: DeviceNode = {
    id: 'test', name: 'loopback', protocol: 'modbus-rtu', enabled: true, tickMs: 100, config,
    signals: [{ id: 'offline', name: 'offline', strategy: { kind: 'manual', value: 0 }, runtime: { value: 0 } }],
  }
  const handle = await startModbusRtu(node)
  const connect = async () => {
    const client = net.connect({ host, port })
    await once(client, 'connect')
    return client
  }
  return { handle, node, connect }
}

function raw(bytes: number[]) {
  const packet = Buffer.from([...bytes, 0, 0])
  packet.writeUInt16LE(crc16(packet.subarray(0, -2)), bytes.length)
  return packet
}

async function read(socket: net.Socket, size: number) {
  const signal = AbortSignal.timeout(2000)
  let buf = Buffer.alloc(0)
  while (buf.length < size) {
    const [chunk] = await once(socket, 'data', { signal })
    buf = Buffer.concat([buf, chunk])
  }
  return buf
}

test('raw RTU FC16:分片写两个字,精确回显数量并通过 FC03 读回二进制原值', async () => {
  const { handle, connect } = await endpoint('raw-rtu')
  const client = await connect()
  try {
    const packet = raw([1, 16, 0, 20, 0, 2, 4, 0x80, 0xff, 0x12, 0x34])
    client.write(packet.subarray(0, 6))
    client.write(packet.subarray(6))
    assert.deepEqual(await read(client, 8), raw([1, 16, 0, 20, 0, 2]))
    client.write(raw([1, 3, 0, 20, 0, 2]))
    assert.deepEqual(await read(client, 9), raw([1, 3, 4, 0x80, 0xff, 0x12, 0x34]))
  }
  finally {
    client.destroy()
    await handle.close()
  }
})

test('RTU 故障窗断开已连接的客户端,恢复后可重连,切预设时销毁重连后的连接', async () => {
  const { handle, node, connect } = await endpoint('mbap')
  const clients = [await connect(), await connect()]
  try {
    const closed = clients.map(s => once(s, 'close', { signal: AbortSignal.timeout(3500) }))
    node.signals[0].runtime!.disconnectUntil = Date.now() + 10_000
    await Promise.all(closed)
    assert.equal(handle.summary().listening, false)
    node.signals[0].runtime!.disconnectUntil = 0
    for (let i = 0; i < 60 && !handle.summary().listening; i++) await delay(50)
    const next = await connect()
    clients.push(next)
    const done = once(next, 'close', { signal: AbortSignal.timeout(3500) })
    await handle.close()
    await done
    assert.equal(handle.summary().listening, false)
  }
  finally {
    for (const client of clients) client.destroy()
    await handle.close()
  }
})
