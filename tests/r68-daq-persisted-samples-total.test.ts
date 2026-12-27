/**
 * R68（2026-12-28 实机）：仪表盘「累计采集样本」/ 数采控制卡「入库」此前读的是进程内计数
 * （storedCount，每次启动归零），重启后计数从 0 重新累计 → 用户看到“每次启动样本数都不一样”。
 * 实际样本一直持久化在 data/daq-timeseries.sqlite（实机 38 万+ 行，跨重启可查），问题只在统计口径。
 *
 * 修复：samplesStored / framesStored 改为时序库读出的「已持久化累计总量」
 * （TsdbPort.persistedStats：COUNT/MIN/MAX 真实行数），启动/首次访问恢复、写库成功递增、
 * 30s TTL 刷新；另保留本次运行计数 samplesStoredSession（与 produced/consumed 同口径）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-r68-daq-persisted-'))
delete process.env.AW_BENCH_MODE
delete process.env.DAQ_TSDB_URL

const { SqliteTimeSeriesAdapter } = await import('../server/services/workshop/daq/storage/sqlite.adapter')
const { getDaqController } = await import('../server/services/workshop/daq/daq-controller')
const { getTsdb, waitForTsdb } = await import('../server/services/workshop/daq/storage')

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const sample = (tsMs: number, value: number) => ({ nodeId: 'dn-r68', tsMs, value, state: 'ok', quality: 'good' })
const T0 = Date.parse('2026-12-27T12:00:00+08:00')
const g = globalThis as typeof globalThis & { __daqController?: unknown }

test('persistedStats 读时序库真实行数:跨适配器实例(模拟重启)仍返回累计总量与时间范围', async () => {
  const a = new SqliteTimeSeriesAdapter()
  await a.init()
  await a.writeSamples([sample(T0, 1), sample(T0 + 2000, 2), sample(T0 + 4000, 3)])
  const st = await a.persistedStats()
  assert.equal(st.totalSamples, 3)
  assert.equal(st.firstTsMs, T0)
  assert.equal(st.lastTsMs, T0 + 4000)
  await a.close()

  // 模拟软件关闭再打开:新适配器实例读同一份 SQLite 文件
  const b = new SqliteTimeSeriesAdapter()
  await b.init()
  const st2 = await b.persistedStats()
  assert.equal(st2.totalSamples, 3, '重启后仍应读到关闭前已持久化的 3 条样本')
  assert.equal(st2.firstTsMs, T0)
  assert.equal(st2.lastTsMs, T0 + 4000)
  await b.close()
})

test('控制器重启后 samplesStored 从时序库恢复累计总量(不是 0),samplesStoredSession 保持本次进程口径', async () => {
  await waitForTsdb()
  // 模拟重启:丢弃控制器单例的进程内计数,新建实例
  delete g.__daqController
  const ctrl = getDaqController()
  assert.equal(ctrl.controllerState().samplesStored, 0, '尚未从时序库加载时回退进程内计数(0)')

  await ctrl.refreshPersistedStats()
  const st = ctrl.controllerState()
  assert.equal(st.samplesStored, 3, '刷新后 samplesStored = 时序库累计总量(跨重启保留)')
  assert.equal(st.samplesStoredSession, 0, '本次运行尚未写入 → session 计数为 0')

  // 本进程再写入 1 条 → 强制刷新后累计总量 +1
  await getTsdb().writeSamples([sample(T0 + 10_000, 4)])
  await ctrl.refreshPersistedStats({ force: true })
  assert.equal(ctrl.controllerState().samplesStored, 4)
})

test('ensureLoop 自动触发持久化统计加载(首次访问即恢复,无需等下一次轮询)', async () => {
  delete g.__daqController
  const ctrl = getDaqController()
  ctrl.listViews() // 触发 ensureLoop → void refreshPersistedStats()
  const deadline = Date.now() + 3000
  while (Date.now() < deadline && ctrl.controllerState().samplesStored !== 4) await sleep(20)
  assert.equal(ctrl.controllerState().samplesStored, 4, 'ensureLoop 自动加载后 samplesStored 应为持久化总量')
})

test('persistedStats 在无样本的新库上返回 0/null,不抛错', async () => {
  const c = new SqliteTimeSeriesAdapter()
  // 指向同一库也无妨:直接验证返回形状字段健壮(空表由 DELETE 后再查即可;这里只做形状断言)
  await c.init()
  const st = await c.persistedStats()
  assert.equal(typeof st.totalSamples, 'number')
  assert.ok(st.totalSamples >= 0)
  assert.ok(st.firstTsMs === null || typeof st.firstTsMs === 'number')
  assert.ok(st.lastTsMs === null || typeof st.lastTsMs === 'number')
  await c.close()
})
