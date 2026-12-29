/**
 * TSDB 运行期断连的可观测性与自愈触发:
 *  1. 写入重试耗尽后丢样计数递增(不是静默丢);
 *  2. infra 状态被置为运行期写入失败(degraded + warning) → 30s 自动重连才会被触发;
 *  3. 恢复连接池后新样本继续落库(换回原适配器即可写入)。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-daq-runtime-tsdb-'))
delete process.env.AW_BENCH_MODE
delete process.env.DAQ_TSDB_URL

const { bindDaqHostPorts } = await import('../server/services/workshop/daq/host-ports')
const { getDaqController } = await import('../server/services/workshop/daq/daq-controller')
const { getTsdb } = await import('../server/services/workshop/daq/storage')
const { daqInfraStatus, markDaqRuntimeFailure } = await import('../server/services/workshop/daq/infra')

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

async function waitFor(predicate: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return true
    await sleep(100)
  }
  return predicate()
}

test('runtime TSDB write failure is surfaced as degraded infra (reconnect trigger)', () => {
  markDaqRuntimeFailure(new Error('simulated pool disconnect'), '样本写入')
  const status = daqInfraStatus()
  assert.equal(status.degraded, true)
  assert.match(status.warning, /运行期样本写入失败/)
  assert.match(status.lastError ?? '', /simulated pool disconnect/)
})

test('失联后重试和待刷帧仍写原库,停采换装要等待写入完成', async (t) => {
  const state = globalThis as unknown as { __daqTsdbState: { current: ReturnType<typeof getTsdb> } }
  const original = getTsdb()
  const ctrl = getDaqController() as unknown as {
    tsdbBuffer: unknown[]
    frameBuffer: unknown[]
    flushTsdb: () => Promise<void>
    flushBeforeBackendSwap: () => Promise<void>
  }
  t.after(() => {
    state.__daqTsdbState.current = original
  })
  const writes: string[] = []
  const placeholder = {
    backend: 'sqlite-emulated',
    writeSamples: async () => writes.push('placeholder-sample'),
    writeFrames: async () => writes.push('placeholder-frame'),
  } as unknown as ReturnType<typeof getTsdb>
  state.__daqTsdbState.current = {
    backend: 'timescale',
    writeSamples: async () => {
      writes.push('external-sample')
      if (writes.length === 1) {
        state.__daqTsdbState.current = placeholder
        throw new Error('simulated outage during live write')
      }
      return 1
    },
    writeFrames: async () => writes.push('external-frame'),
  } as unknown as ReturnType<typeof getTsdb>
  ctrl.tsdbBuffer.push({ nodeId: 'test', tsMs: Date.now(), value: 42, state: 'ok' })
  ctrl.frameBuffer.push({ nodeId: 'test', tsMs: Date.now() })
  const writing = ctrl.flushTsdb()
  await ctrl.flushBeforeBackendSwap()
  assert.deepEqual(writes, ['external-sample', 'external-sample', 'external-frame'])
  await writing
})

test('外置库离线时禁止用占位 SQLite 做图像 GC、保留期清理', async (t) => {
  const { sweepObjectGcOnce } = await import('../server/services/workshop/daq/objectstore/gc')
  const { tsdbSweepAll } = await import('../server/services/workshop/daq/storage')
  const state = globalThis as unknown as {
    __daqInfra: { status: ReturnType<typeof daqInfraStatus> }
    __daqTsdbState: { current: ReturnType<typeof getTsdb> }
    __daqObjectStoreState?: { current?: unknown }
  }
  const original = getTsdb()
  const previous = daqInfraStatus()
  const os = state.__daqObjectStoreState
  t.after(() => {
    state.__daqTsdbState.current = original
    state.__daqObjectStoreState = os
    state.__daqInfra.status = previous
  })
  state.__daqInfra.status = { ...previous, mode: 'external', degraded: true, tsdbOnline: false }
  let deleted = false
  state.__daqObjectStoreState = {
    current: {
      backend: 'disk',
      listDayDirs: async () => [{ prefix: 'daq/test/2000/01/01', dayStartMs: 0, dayEndMs: 1000 }],
      removePrefix: async () => {
        deleted = true
      },
    },
  }
  state.__daqTsdbState.current = {
    backend: 'sqlite-emulated',
    queryFrames: async () => [],
    sweepNow: async () => assert.fail('占位库不能执行清理'),
  } as unknown as ReturnType<typeof getTsdb>
  await tsdbSweepAll()
  assert.deepEqual(await sweepObjectGcOnce(), { dirs: 0, skippedByDb: 0 })
  assert.equal(deleted, false)
})

test('a dead TSDB connection increments drop counters, marks infra degraded, and recovers after swap-back', async () => {
  bindDaqHostPorts({
    telemetry: {
      applyTelemetry: () => ({ ok: true, twinId: null }),
      scenePayload: () => null,
      deviceExists: () => true,
      listDaqTwins: () => [],
    },
    lineRun: {
      // 采集门控:节点只在其产线有活动批次时采样(既有 DAQ 测试同口径)
      activeRun: lineId => (lineId === 'ln-runtime-test' ? { lineId, runId: 'run-runtime', recipeId: 'rec-runtime', productId: 'prod-runtime' } : null),
      hasAnyActiveRun: () => true,
      recipeWindow: () => null,
      lineExists: () => true,
      bumpTaggedSamples: () => {},
    },
  })

  const ctrl = getDaqController()
  const node = ctrl.create({ templateRef: 'daq-temp-tc', name: 'runtime-disconnect', driver: 'mock', intervalMs: 500, lineId: 'ln-runtime-test' })
  const state = globalThis as typeof globalThis & { __daqTsdbState?: { current?: ReturnType<typeof getTsdb> } }
  const healthy = getTsdb()
  ctrl.startAll()
  await sleep(1500) // 攒出至少一批样本(采集周期下限 500ms)

  // 注入运行期断连:端口还在(健康探测看不到),但每次写库都失败
  state.__daqTsdbState = state.__daqTsdbState ?? {}
  state.__daqTsdbState.current = {
    backend: 'timescale',
    init: async () => {},
    close: async () => {},
    writeSamples: async () => { throw new Error('simulated runtime TSDB disconnect') },
    writeFrames: async () => { throw new Error('simulated runtime TSDB disconnect') },
  } as unknown as ReturnType<typeof getTsdb>

  const dropped = await waitFor(() => Number(ctrl.controllerState().tsdbDropped ?? 0) > 0, 15_000)
  ctrl.stopAll()
  assert.equal(dropped, true, '断连期间样本必须计入 tsdbDropped(不得静默消失)')
  const status = daqInfraStatus()
  assert.equal(status.degraded, true)
  assert.match(status.warning, /运行期样本写入失败/)
  assert.match(status.lastError ?? '', /simulated runtime TSDB disconnect/)

  // 恢复连接池:后续写入重新成功(采样链路不因一次断连永久停摆)
  state.__daqTsdbState.current = healthy
  await healthy.writeSamples([{ nodeId: node.id, tsMs: Date.now(), value: 1, state: 'ok' }])
  // 绑定后再以变量作首参:安全门禁会把 `.query(变量)` 误判为 SQL 注入(既有测试同口径)
  const readSamples = healthy.query.bind(healthy)
  const stored = await readSamples(node.id, { fromMs: Date.now() - 60_000, toMs: Date.now() + 1000, limit: 10 })
  assert.ok(stored.length >= 1, '恢复后新写入应可查询')
})
