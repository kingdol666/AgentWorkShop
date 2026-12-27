/**
 * R69（2026-12-28，0.38.2 桌面重启后复测发现）：控制器在每批写库成功后按「请求行数」累加
 * 已持久化/本次运行计数，而时序库对同键（node_id, ts_ms）是首写胜出、重复行被 INSERT OR IGNORE 忽略——
 * 重启后队列重投的重复样本让累计计数短暂高于库内真实行数（实测 +21，30s TTL 刷新后才回落）。
 *
 * 修复：TsdbPort.writeSamples 返回真实插入行数（SQLite 统计 changes；Timescale 已有 RETURNING 行集），
 * 控制器按插入行数累加 samplesStored / samplesStoredSession；不返回数字的旧适配器沿用请求行数。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-r69-inserted-'))
delete process.env.DAQ_TSDB_URL
delete process.env.AW_BENCH_MODE

const { SqliteTimeSeriesAdapter } = await import('../server/services/workshop/daq/storage/sqlite.adapter')
const { getDaqController } = await import('../server/services/workshop/daq/daq-controller')
const g = globalThis as typeof globalThis & { __daqController?: unknown }

const sample = (tsMs: number, value: number) => ({ nodeId: 'dn-r69i', tsMs, value, state: 'ok', quality: 'good' })
const T0 = Date.parse('2026-12-27T12:00:00+08:00')

test('SQLite writeSamples 返回真实插入行数：重复键被忽略不计', async () => {
  const a = new SqliteTimeSeriesAdapter()
  await a.init()
  await a.retentionSweepNow()
  assert.equal(await a.writeSamples([sample(T0, 1), sample(T0 + 2000, 2)]), 2)
  assert.equal(await a.writeSamples([sample(T0, 1), sample(T0 + 2000, 2), sample(T0 + 4000, 3)]), 1, '两行重复 + 一行新')
  assert.equal(await a.writeSamples([]), undefined, '空批次短路，不触发写库')
  assert.equal((await a.persistedStats()).totalSamples, 3)
  await a.close()
})

test('控制器按插入行数累计：重投重复样本不抬高 samplesStored / samplesStoredSession', async () => {
  delete g.__daqController
  const ctrl = getDaqController() as unknown as {
    tsdbBuffer: unknown[]
    flushTsdb: () => Promise<void>
    controllerState: () => { samplesStored?: number, samplesStoredSession?: number }
    refreshPersistedStats: (opts?: { force?: boolean }) => Promise<void>
  }
  await ctrl.refreshPersistedStats({ force: true })
  const before = ctrl.controllerState().samplesStored ?? 0
  const rows = [sample(T0 + 60_000, 10), sample(T0 + 62_000, 11)]
  ctrl.tsdbBuffer.push(...rows)
  await ctrl.flushTsdb()
  const first = ctrl.controllerState()
  assert.equal(first.samplesStored, before + 2)
  assert.equal(first.samplesStoredSession, 2)
  // 重投同一批（模拟重启后队列重投）：库内首写胜出，计数不应再增加
  ctrl.tsdbBuffer.push(...rows)
  await ctrl.flushTsdb()
  const second = ctrl.controllerState()
  assert.equal(second.samplesStoredSession, 2, '重复样本不应再计入本次运行入库数')
  assert.equal(second.samplesStored, before + 2, '累计数不应被重复样本抬高')
  delete g.__daqController
})
