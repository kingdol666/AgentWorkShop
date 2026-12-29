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
import type { DaqSampleEnvelope } from '../server/services/workshop/daq/bus/queue-port'
import { bindDaqHostPorts, getDaqHostPorts, type DaqHostPorts } from '../server/services/workshop/daq/host-ports'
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
  const published: DaqSampleEnvelope[] = []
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
  rt.onSample(published[0]!)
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

for (const [size, intervalMs] of [[64, 200], [64, 1000], [128, 200]] as const) {
  test(`共享 Modbus 链路在背压下公平轮转（${size} 点，采样周期 ${intervalMs}ms）`, async (t) => {
    const { DaqControllerSweepAlarms } = await import('../server/services/workshop/daq/daq-controller/sweep-alarms')
    const previous = getDaqHostPorts()
    const cfg = { host: '127.0.0.1', port: 5504, unitId: 1, register: 40001, dataType: 'uint16' }
    const key = modbusKey(cfg)
    t.after(() => {
      modbusPool.delete(key)
      if (previous) bindDaqHostPorts(previous)
      else Reflect.deleteProperty(globalThis, '__daqHostPorts')
    })
    bindDaqHostPorts({
      lineRun: { hasAnyActiveRun: () => true, activeRun: () => ({ lineId: 'line' }) },
    } as unknown as DaqHostPorts)
    // 只替换物理连接，使用真实驱动的串行队列与背压阈值。
    modbusPool.set(key, {
      client: { isOpen: true, readHoldingRegisters: async () => ({ data: [111] }) },
      lastUsed: Date.now(), tail: Promise.resolve(), pending: 0, errors: 0,
    } as unknown as ModbusConn)
    let now = Date.now()
    t.mock.method(Date, 'now', () => now)
    const samples = Array.from({ length: size }, (): number[] => [])
    const errors: string[] = []
    const host: DaqRuntimeHost = {
      defaults: () => ({ intervalMs, minIntervalMs: 100, publishIntervalMs: intervalMs }),
      sample: (node, at) => modbusTcpDriver.sample({
        ctx: { nodeId: node.id, now: at, ageMs: 1 },
        config: { base: 0, amp: 1, min: 0, max: 300 },
        driverConfig: cfg,
      }),
      publishSample: env => samples[Number(env.nodeId)]!.push(Date.parse(env.at)),
      broadcastError: (_, message) => errors.push(message),
      ingest: () => {},
    }
    const runtimes = new Map(samples.map((_, i) => {
      const node = new DaqNode({ id: String(i), lineId: 'line', templateRef: 'daq-temp-tc', driver: 'modbus-tcp' })
      return [node.id, new DaqNodeRuntime(node, host)]
    }))
    const controller = Object.assign(Object.create(DaqControllerSweepAlarms.prototype), {
      pipelineReady: true, running: true, samplingInFlight: 0, sweepCursor: 0, runtimes,
      runtimeDefaults: host.defaults, syncPushBindings() {}, checkPushLiveness() {},
    })
    const start = now
    for (let i = 0; i < 120; i++) {
      now = start + i * 250
      controller.sweep()
      if (size === 128 && i === 0) assert.equal(controller.sweepCursor, 64, '部分扫描从下一组继续')
      now += 1
      await new Promise<void>(resolve => setImmediate(resolve))
      assert.equal(controller.samplingInFlight, 0)
    }
    assert.deepEqual(errors, [])
    const counts = samples.map(row => row.length)
    assert.ok(Math.min(...counts) > 0, `${counts.filter(n => !n).length} 个节点始终没有样本`)
    assert.equal(counts.reduce((sum, n) => sum + n, 0), 9 * 120, '每拍使用全部 9 个连接名额')
    assert.ok(Math.max(...counts) - Math.min(...counts) <= size / 64, '同周期节点采样次数应接近')
    const maxGap = Math.ceil(64 / 9) * (size / 64) * 250
    for (const row of samples) {
      const times = [start - 250, ...row, start + 120 * 250]
      assert.ok(times.slice(1).every((time, i) => time - times[i]! <= maxGap), '首次或连续采样等待过久')
    }
  })
}
