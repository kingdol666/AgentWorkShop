/* eslint-disable @typescript-eslint/no-explicit-any, @stylistic/max-statements-per-line */
import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { DcwNode } from '../server/services/workshop/dcw/dcw-node'
import {
  checkHardLimits,
  checkLiveGate,
  __setLiveStateFetcherForTests,
  __resetLiveStateForTests,
  verifyWriteOutcome,
} from '../server/services/workshop/dcw/recipe-write-guard'

function mkNode(extra: Record<string, unknown> = {}) {
  return new DcwNode({
    id: 'dw-r42-1', templateRef: 'cw-test', driver: 'modbus-tcp',
    min: 180, max: 220, unit: 'C', decimals: 1, lineId: 'ln-r42', stepLimit: 10,
    driverConfig: { host: '127.0.0.1', port: 502, register: 40001, dataType: 'int16', rawMin: 1800, rawMax: 2200 },
    ...extra,
  } as any)
}

afterEach(() => { __resetLiveStateForTests() })

test('硬界限：绝对上限不可越界，非有限值 fail-closed', () => {
  const n = mkNode()
  assert.equal(checkHardLimits(n, 200).ok, true)
  const hi = checkHardLimits(n, 221)
  assert.equal(hi.ok, false)
  assert.equal((hi as any).code, 'ABSOLUTE_LIMIT')
  for (const bad of [NaN, Infinity, -Infinity, '' as any, undefined as any, null as any]) {
    const r = checkHardLimits(n, bad as any)
    assert.equal(r.ok, false)
    assert.equal((r as any).code, 'ABSOLUTE_LIMIT')
  }
})

test('硬界限：dataType/缩放溢出与未知类型返回 REGISTER_RANGE', () => {
  const n = mkNode({ driverConfig: { host: 'x', register: 1, dataType: 'int16', scale: 1000 }, min: 0, max: 100 })
  const r = checkHardLimits(n, 99)
  assert.equal(r.ok, false)
  assert.equal((r as any).code, 'REGISTER_RANGE')
  const unk = mkNode({ driverConfig: { host: 'x', register: 1, dataType: 'weird' } })
  assert.equal((checkHardLimits(unk, 200) as any).code, 'REGISTER_RANGE')
  const u16 = mkNode({ driverConfig: { host: 'x', register: 1, dataType: 'uint16', scale: 10 }, min: -100, max: 10000 })
  assert.equal(checkHardLimits(u16, -1).ok, false)
  assert.equal((checkHardLimits(u16, -1) as any).code, 'REGISTER_RANGE')
  assert.equal(checkHardLimits(u16, 6553).ok, true)
  assert.equal((checkHardLimits(u16, 6554) as any).code, 'REGISTER_RANGE')
})

test('live gate：仅 state=3 trip=0 link ok 且快照≤5s 放行', async () => {
  const now = Date.now()
  const okCase = { snapshot: { ts: now, state: 3, tripCode: 0, link: { state: 'ok' } } }
  __setLiveStateFetcherForTests(async () => okCase)
  assert.equal((await checkLiveGate('ln-r42')).ok, true)
  __resetLiveStateForTests(); __setLiveStateFetcherForTests(async () => ({ snapshot: { ts: now, state: 0, tripCode: 0, link: { state: 'ok' } } }))
  const stopped = await checkLiveGate('ln-r42')
  assert.equal(stopped.ok, false); assert.equal((stopped as any).code, 'LINE_NOT_RUNNING')
  __resetLiveStateForTests(); __setLiveStateFetcherForTests(async () => ({ snapshot: { ts: now, state: 3, tripCode: 2, link: { state: 'ok' } } }))
  assert.equal((await checkLiveGate('ln-r42') as any).code, 'LINE_NOT_RUNNING')
  __resetLiveStateForTests(); __setLiveStateFetcherForTests(async () => ({ snapshot: { ts: now, state: 3, tripCode: 0, link: { state: 'offline' } } }))
  assert.equal((await checkLiveGate('ln-r42') as any).code, 'PLC_OFFLINE')
  __resetLiveStateForTests(); __setLiveStateFetcherForTests(async () => ({ snapshot: { ts: now - 9000, state: 3, tripCode: 0, link: { state: 'ok' } } }))
  assert.equal((await checkLiveGate('ln-r42') as any).code, 'LIVE_STATE_UNAVAILABLE')
  __resetLiveStateForTests(); __setLiveStateFetcherForTests(async () => { throw new Error('ECONNREFUSED') })
  assert.equal((await checkLiveGate('ln-r42') as any).code, 'LIVE_STATE_UNAVAILABLE')
})

test('live gate：基准模式仅在双开关确认后才能跳过离线检查', async () => {
  const mode = process.env.AW_BENCH_MODE
  const ack = process.env.AW_BENCH_ACK
  try {
    __setLiveStateFetcherForTests(async () => ({ snapshot: { ts: Date.now(), state: 3, tripCode: 0, link: { state: 'offline' } } }))
    process.env.AW_BENCH_MODE = '1'
    delete process.env.AW_BENCH_ACK
    const denied = await checkLiveGate('ln-r42')
    assert.equal(denied.ok, false)
    if (!denied.ok) assert.equal(denied.code, 'PLC_OFFLINE')
    process.env.AW_BENCH_ACK = '1'
    assert.equal((await checkLiveGate('ln-r42')).ok, true)
    delete process.env.AW_BENCH_MODE
    assert.equal((await checkLiveGate('ln-r42')).ok, false)
  }
  finally {
    if (mode === undefined) delete process.env.AW_BENCH_MODE
    else process.env.AW_BENCH_MODE = mode
    if (ack === undefined) delete process.env.AW_BENCH_ACK
    else process.env.AW_BENCH_ACK = ack
  }
})

test('写后鉴定：无 ACK 或新鲜回读不一致 => ACK_UNVERIFIED', async () => {
  const n = mkNode()
  const bad = await verifyWriteOutcome({ node: n, eng: 200, outcome: { ok: true, ack: 'transport-ack', readback: null, message: 'ack' }, readFresh: async () => ({ ok: true, value: 199 }), tolerance: 0.05 })
  assert.equal(bad.ok, false); assert.equal((bad as any).code, 'ACK_UNVERIFIED')
  const noRead = await verifyWriteOutcome({ node: n, eng: 200, outcome: { ok: true, ack: 'unverified', readback: null, message: 'ack' }, readFresh: async () => ({ ok: false, value: null, message: 'no read' }), tolerance: 0.05 })
  assert.equal(noRead.ok, false); assert.equal((noRead as any).code, 'ACK_UNVERIFIED')
  const good = await verifyWriteOutcome({ node: n, eng: 200, outcome: { ok: true, ack: 'transport-ack', readback: null, message: 'ack' }, readFresh: async () => ({ ok: true, value: 200 }), tolerance: 0.05 })
  assert.equal(good.ok, true)
  // 驱动自称 readback-verified（寄存器回声/缓存）不能冒充 ACK：仍以独立新鲜回读为准
  const echo = await verifyWriteOutcome({ node: n, eng: 200, outcome: { ok: true, ack: 'readback-verified', readback: 200, message: 'echo' }, readFresh: async () => ({ ok: true, value: 199 }), tolerance: 0.05 })
  assert.equal(echo.ok, false); assert.equal((echo as any).code, 'ACK_UNVERIFIED')
  const noFresh = await verifyWriteOutcome({ node: n, eng: 200, outcome: { ok: true, ack: 'readback-verified', readback: 200, message: 'echo' }, readFresh: async () => ({ ok: false, value: null, message: 'no fresh' }), tolerance: 0.05 })
  assert.equal(noFresh.ok, false); assert.equal((noFresh as any).code, 'ACK_UNVERIFIED')
})
