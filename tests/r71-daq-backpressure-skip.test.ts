/**
 * R71 P-1:同链路共享连接背压跳帧的语义修正。
 *
 * 旧行为:modbus 驱动在 conn.pending > 8 时 return null,运行时把 null 当"本轮无读数/链路不可用",
 * 直接把健康节点降级为 offline/stale + lastError,并推进 lastSampleAt(整周期后才重试) ——
 * 实测 64 个同链路节点轮转离线(新节点 dn-b0478549 采样值正确却反复显示 offline)。
 *
 * 新契约:背压用 DaqSampleBackpressureError 表达,运行时跳过本拍且不改任何状态/质量/时点,
 * 节点保持到期态在下一拍立即重试;真正的驱动抛错/返回 null 仍按原口径降级。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { DaqNode } from '../server/services/workshop/daq/daq-node'
import { DaqNodeRuntime, type DaqRuntimeHost } from '../server/services/workshop/daq/daq-runtime'
import { DaqSampleBackpressureError } from '../server/services/workshop/daq/drivers/shared'
import { modbusKey, modbusPool, modbusTcpDriver, type ModbusConn } from '../server/services/workshop/daq/drivers/modbus-tcp'
import { modbusRtuDriver } from '../server/services/workshop/daq/drivers/modbus-rtu'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-daq-backpressure-'))
delete process.env.AW_BENCH_MODE

const BASELINE = new Date(Date.now() - 10_000).toISOString()
const T1 = Date.now() - 5_000
const T2 = Date.now()

function makeNode() {
  const node = new DaqNode({ id: 'daq-backpressure-1', templateRef: 'daq-temp-tc', driver: 'modbus-tcp', min: 0, max: 300 })
  // ok↔warn/offline 需连续 3 帧一致才切换(去抖),先喂 3 帧健康读数把基线态收敛为 ok/good
  node.applyReading(160, BASELINE)
  node.applyReading(160, BASELINE)
  node.applyReading(160, BASELINE)
  return node
}

test('背压跳过:不降级 offline、不记 lastError、不推进采样时点,下一拍立即重试成功', async () => {
  const node = makeNode()
  assert.equal(node.quality, 'good')
  assert.equal(node.state, 'ok')
  const published: unknown[] = []
  let errors = 0
  let cycle = 0
  const host: DaqRuntimeHost = {
    defaults: () => ({ intervalMs: 1000, publishIntervalMs: 1000 }),
    sample: async () => {
      if (++cycle === 1) throw new DaqSampleBackpressureError()
      return 161.4
    },
    publishSample: env => published.push(env),
    ingest: () => {},
    broadcastError: () => { errors++ },
  }
  const rt = new DaqNodeRuntime(node, host)

  await rt.tick(T1)

  assert.equal(node.state, 'ok', '背压不得把健康节点置 offline')
  assert.equal(node.quality, 'good', '背压不得降级质量')
  assert.equal(node.lastError, null, '背压不是链路故障,不得写 lastError')
  assert.equal(node.staleSince, null, '背压不得入账 staleSince')
  assert.equal(node.lastAt, BASELINE, '背压不得续新鲜时间戳')
  assert.equal(node.value, 160)
  assert.equal(published.length, 0, '跳过拍不产样本')
  assert.equal(errors, 0, '背压不得广播驱动错误')
  assert.equal(rt.isDue(T2, { intervalMs: 1000, minIntervalMs: 100 }), true, '背压跳过不推进 lastSampleAt,下一拍仍到期')

  await rt.tick(T2)
  assert.equal(published.length, 1, '下一拍立即重试并采样成功')
  const env = published[0] as { value: number, at: string }
  rt.onSample(env)
  assert.equal(node.value, 161.4)
  assert.equal(node.quality, 'good')
  assert.equal(node.lastError, null)
})

test('真正的驱动抛错仍按原口径降级(背压特判不吞真实故障)', async () => {
  const node = makeNode()
  const published: unknown[] = []
  const host: DaqRuntimeHost = {
    defaults: () => ({ intervalMs: 1000, publishIntervalMs: 1000 }),
    sample: async () => { throw new Error('connect ECONNREFUSED 127.0.0.1:502') },
    publishSample: env => published.push(env),
    ingest: () => {},
    broadcastError: () => {},
  }
  const rt = new DaqNodeRuntime(node, host)

  await rt.tick(T1)

  assert.equal(node.state, 'offline')
  assert.equal(node.quality, 'bad')
  assert.ok(/ECONNREFUSED|502|连接/.test(node.lastError ?? ''))
  assert.equal(published.length, 0)
})

test('Modbus TCP 驱动 pending>8 抛背压错误而非返回 null', async () => {
  const cfg = { host: '127.0.0.1', port: 5502, unitId: 1, register: 40001, dataType: 'uint16' }
  const key = modbusKey(cfg)
  const fake = {
    client: { isOpen: true },
    lastUsed: Date.now(),
    tail: Promise.resolve(),
    pending: 9,
    errors: 0,
  } as unknown as ModbusConn
  modbusPool.set(key, fake)
  try {
    await assert.rejects(
      () => Promise.resolve(modbusTcpDriver.sample({ ctx: { nodeId: 'n1', now: Date.now(), ageMs: 1 }, config: { base: 0, amp: 1, min: 0, max: 300 }, driverConfig: cfg })),
      (err: unknown) => err instanceof DaqSampleBackpressureError,
    )
  }
  finally {
    modbusPool.delete(key)
  }
})

test('Modbus RTU 驱动 pending>8 抛背压错误而非返回 null', async () => {
  const cfg = { host: '127.0.0.1', port: 5503, unitId: 1, register: 40001, dataType: 'uint16' }
  const key = modbusKey(cfg, 'rtu-tcp')
  const fake = {
    client: { isOpen: true },
    lastUsed: Date.now(),
    tail: Promise.resolve(),
    pending: 9,
    errors: 0,
  } as unknown as ModbusConn
  modbusPool.set(key, fake)
  try {
    await assert.rejects(
      () => Promise.resolve(modbusRtuDriver.sample({ ctx: { nodeId: 'n2', now: Date.now(), ageMs: 1 }, config: { base: 0, amp: 1, min: 0, max: 300 }, driverConfig: cfg })),
      (err: unknown) => err instanceof DaqSampleBackpressureError,
    )
  }
  finally {
    modbusPool.delete(key)
  }
})
