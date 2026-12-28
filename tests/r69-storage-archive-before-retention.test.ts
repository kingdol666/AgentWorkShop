/**
 * R69（2026-12-28，编写存储指南核对代码时发现）：
 * 默认配置下 daq.tsRetentionH=720h 的保留期清理（启动 + 每 30min）先于 storage.archiveAfterDays=30 天的
 * 归档任务（每 6h）直接删掉过期原始样本 →「归档后再删」实际不成立，30 天前的数据静默丢失而不是进归档；
 * 且归档按 UTC 日写 manifest 只看日起点：截止落在一天中间时，该日剩余部分永远不会再被归档。
 *
 * 修复：
 *  1) 归档只处理「完整早于截止」的 UTC 日；已归档日后到达的旧行走增量归档（.late 文件）再删；
 *  2) SQLite 保留期清理：归档开启 → 先归档成功、再由归档器删除（归档失败保留源数据下次重试）；
 *     归档关闭 → 维持原来的直接分批删除；
 *  3) 归档分页让出事件循环 + 线程池 gzip，大库归档不阻塞采集与健康探针；
 *  4) persistedStats 进程内缓存 + 写入增量，不再每 30s 全表 COUNT（R57 规模时序库上会周期性卡顿）。
 */
import { test } from 'node:test'
import { syncBuiltinESMExports } from 'node:module'
import assert from 'node:assert/strict'
import fs, { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { DatabaseSync } from 'node:sqlite'

const HOME = mkdtempSync(join(tmpdir(), 'aw-r69-archive-'))
const DATA_DIR = resolve(HOME, 'data')
process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = HOME
process.env.AW_DATA_DIR = DATA_DIR
delete process.env.DAQ_TSDB_URL
// runtime-settings.json 的正式结构是 { version, updatedAt, overrides: {...} }（readSettings 只读 overrides 层）
const writeSettings = (extra: Record<string, unknown>) => {
  writeFileSync(join(HOME, 'runtime-settings.json'), JSON.stringify({
    version: 1,
    updatedAt: new Date().toISOString(),
    overrides: {
      'storage.archiveAfterDays': 30,
      'storage.vacuumAfterArchive': false,
      'storage.archiveRetentionDays': 365,
      'daq.tsRetentionH': 720,
      'daq.frameRetentionH': 720,
      ...extra,
    },
  }))
}
writeSettings({})
mkdirSync(DATA_DIR, { recursive: true })

const { invalidateRuntimeSettingsCache } = await import('../server/services/workshop/settings')
const { archiveTsdb, archiveDirPath, readArchiveManifest, tsdbPath } = await import('../server/services/workshop/storage/maintenance')
const { SqliteTimeSeriesAdapter } = await import('../server/services/workshop/daq/storage/sqlite.adapter')
const { markTsdbPersistedDirty } = await import('../server/services/workshop/daq/storage/persisted-signal')

const DAY = 86_400_000
const HOUR = 3600_000
const dayStart = (ts: number) => Math.floor(ts / DAY) * DAY
/** 固定“现在”为某个 UTC 日正午，让 30 天截止点落在一个 UTC 日中间（12:00），边界日可复现 */
const NOW = dayStart(Date.now()) + 12 * HOUR
const CUTOFF = NOW - 30 * DAY
const BOUNDARY_DAY = dayStart(CUTOFF)
const OLD_DAY = BOUNDARY_DAY - 5 * DAY

type Row = { nodeId: string, tsMs: number, value: number, state: 'ok', ingestedAt: number }
const sample = (nodeId: string, tsMs: number, value: number): Row => ({ nodeId, tsMs, value, state: 'ok', ingestedAt: tsMs })

/** 新建适配器并等启动触发的首轮保留期清理跑完，避免它与后续写入竞态 */
async function freshAdapter(): Promise<SqliteTimeSeriesAdapter> {
  const a = new SqliteTimeSeriesAdapter()
  await a.init()
  await a.retentionSweepNow()
  return a
}

/** 各用例共用同一时序库与归档目录：每个用例开始时清空，断言不串数 */
function resetStore(): void {
  const db = new DatabaseSync(tsdbPath())
  db.exec('DELETE FROM daq_samples; DELETE FROM daq_frames;')
  db.close()
  rmSync(archiveDirPath(), { recursive: true, force: true })
}
const rowValues = (rows: Row[]) => rows.map(r => r.value).sort((a, b) => a - b)

function mockNow(t: { mock: { timers: { enable: (o: object) => void, tick: (ms: number) => void } } }): void {
  t.mock.timers.enable({ apis: ['Date'], now: NOW })
}

function gzValues(file: string): number[] {
  return gunzipSync(readFileSync(file)).toString('utf8').trim().split('\n').map(l => JSON.parse(l) as { value: number }).map(r => r.value).sort((a, b) => a - b)
}

function countRows(table: string): number {
  const db = new DatabaseSync(tsdbPath(), { readOnly: true })
  const n = (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n
  db.close()
  return Number(n)
}

test('R69-A1 归档只处理完整 UTC 日：截止落在一天中间时该日不归档也不删除，完整后整日归档', async () => {
  const a = await freshAdapter()
  resetStore()
  await a.writeSamples([
    sample('n-a1', OLD_DAY + HOUR, 1),
    sample('n-a1', OLD_DAY + 2 * HOUR, 2),
    sample('n-a1', BOUNDARY_DAY + 10 * HOUR, 3), // 已过期，但所在日尚未完整
    sample('n-a1', BOUNDARY_DAY + 14 * HOUR, 4), // 未过期
  ])
  await a.close()

  const first = await archiveTsdb({ olderThanDays: 30, nowMs: NOW })
  assert.equal(first.ok, true, first.error)
  assert.equal(first.deleted.daq_samples, 2)
  assert.equal(first.entries.length, 1)
  assert.equal(first.entries[0]!.dayStartMs, OLD_DAY)
  assert.equal(countRows('daq_samples'), 2, '边界日两行必须仍在热库')

  // 两天后：边界日已完整过期 → 整日归档（含当初未过期的那行）后删除
  const second = await archiveTsdb({ olderThanDays: 30, nowMs: NOW + 2 * DAY })
  assert.equal(second.ok, true, second.error)
  assert.equal(second.deleted.daq_samples, 2)
  const boundaryEntry = second.entries.find(e => e.dayStartMs === BOUNDARY_DAY)!
  assert.ok(boundaryEntry, '边界日应被整日归档')
  assert.deepEqual(gzValues(boundaryEntry.file), [3, 4])
  assert.equal(countRows('daq_samples'), 0)
})

test('R69-A2 已归档日后到达的旧行走增量归档（.late 文件）再删除，不丢数', async () => {
  const a = await freshAdapter()
  resetStore()
  await a.writeSamples([sample('n-a2', OLD_DAY + HOUR, 7)])
  await a.close()
  const first = await archiveTsdb({ olderThanDays: 30, nowMs: NOW })
  assert.equal(first.entries.length, 1)

  // 迟到旧行：事件时间与入库时间都早于截止（例如离线补采后回放）
  const b = await freshAdapter()
  await b.writeSamples([sample('n-a2', OLD_DAY + 3 * HOUR, 8)])
  await b.close()
  const again = await archiveTsdb({ olderThanDays: 30, nowMs: NOW })
  assert.equal(again.ok, true, again.error)
  assert.equal(again.deleted.daq_samples, 1, '迟到旧行应在增量归档后删除')
  const dayEntries = readArchiveManifest().entries.filter(e => e.kind === 'daq_samples' && e.dayStartMs === OLD_DAY)
  assert.equal(dayEntries.length, 2, '同一天两个归档块：整日 + 迟到增量')
  assert.ok(/\.late-/.test(dayEntries[1]!.file), `增量文件应带 .late 标记: ${dayEntries[1]!.file}`)
  assert.deepEqual(gzValues(dayEntries[0]!.file), [7])
  assert.deepEqual(gzValues(dayEntries[1]!.file), [8])
  assert.equal(countRows('daq_samples'), 0)
})

test('归档仅删除已经写入归档的行，发布时到达的旧帧留待补归档', async () => {
  const adapter = await freshAdapter()
  resetStore()
  await adapter.close()
  const writer = new DatabaseSync(tsdbPath())
  const insert = writer.prepare('INSERT INTO daq_frames (node_id, ts_ms, kind) VALUES (?, ?, ?)')
  insert.run('archived-frame', OLD_DAY + HOUR, 'profile')
  const rename = fs.renameSync
  let lateWrites = 0
  try {
    fs.renameSync = (from, to) => {
      if (!lateWrites && String(to).endsWith('.jsonl.gz')) {
        lateWrites = Number(insert.run('late-frame', OLD_DAY + 2 * HOUR, 'profile').changes)
      }
      return rename(from, to)
    }
    syncBuiltinESMExports()
    const first = await archiveTsdb({ olderThanDays: 30, nowMs: NOW, vacuum: false })
    assert.equal(first.ok, true, first.error)
    assert.equal(lateWrites, 1)
    assert.equal(first.entries[0]?.rows, 1)
    assert.equal(first.deleted.daq_frames, 1)
    assert.equal(countRows('daq_frames'), 1)
    assert.equal(writer.prepare('SELECT node_id FROM daq_frames').get()?.node_id, 'late-frame')
    fs.renameSync = rename
    syncBuiltinESMExports()
    const second = await archiveTsdb({ olderThanDays: 30, nowMs: NOW, vacuum: false })
    assert.equal(second.ok, true, second.error)
    assert.equal(second.deleted.daq_frames, 1)
    assert.match(second.entries[0]!.file, /.late-/)
    assert.equal(JSON.parse(gunzipSync(readFileSync(second.entries[0]!.file)).toString()).node_id, 'late-frame')
    assert.equal(countRows('daq_frames'), 0)
  }
  finally {
    fs.renameSync = rename
    syncBuiltinESMExports()
    writer.close()
  }
})

test('R69-A3 归档分页让出事件循环：大日块归档期间定时器仍在运行', async () => {
  const a = await freshAdapter()
  resetStore()
  const rows: Row[] = []
  // 同一时间戳跨多个归档页，游标必须用第二排序键续页。
  for (let i = 0; i < 30_000; i++) rows.push(sample(`n-a3-${i}`, OLD_DAY + HOUR, i % 97))
  await a.writeSamples(rows)
  await a.close()
  let ticks = 0
  const timer = setInterval(() => ticks++, 0)
  try {
    const res = await archiveTsdb({ olderThanDays: 30, nowMs: NOW })
    assert.equal(res.ok, true, res.error)
    assert.equal(res.entries[0]!.rows, 30_000)
    assert.equal(res.deleted.daq_samples, 30_000)
  }
  finally {
    clearInterval(timer)
  }
  assert.ok(ticks >= 5, `归档 30000 行（6 页）期间事件循环应多次让出，实际 tick=${ticks}`)
})

test('R69-B2 归档关闭时保留期清理保持直接分批删除，且不产生归档', async (t) => {
  mockNow(t)
  writeSettings({ 'storage.archiveAfterDays': 0 })
  invalidateRuntimeSettingsCache()
  const a = await freshAdapter()
  resetStore()
  await a.writeSamples([
    sample('n-b2', OLD_DAY + HOUR, 1),
    sample('n-b2', NOW - HOUR, 2),
  ])
  await a.retentionSweepNow()
  assert.equal(countRows('daq_samples'), 1, '归档关闭：过期行直接删除')
  assert.equal(existsSync(archiveDirPath()), false, '归档关闭不应创建归档目录')
  await a.close()
  writeSettings({})
  invalidateRuntimeSettingsCache()
})

test('R69-B1 保留期清理：归档开启时先归档成功再删除；未完整过期的边界日与近期行保留', async (t) => {
  mockNow(t)
  const a = await freshAdapter()
  resetStore()
  await a.writeSamples([
    sample('n-b1', OLD_DAY + HOUR, 1),
    sample('n-b1', OLD_DAY + 2 * HOUR, 2),
    sample('n-b1', BOUNDARY_DAY + 10 * HOUR, 3), // 已过期但所在日未完整 → 不删不归档
    sample('n-b1', BOUNDARY_DAY + 14 * HOUR, 4), // 未过期
    sample('n-b1', NOW - HOUR, 5), // 近期
  ])
  await a.retentionSweepNow()
  const remaining = await a.query('n-b1', { fromMs: 0, toMs: NOW + 1000 })
  assert.deepEqual(rowValues(remaining.map(p => sample('n-b1', p.at, p.value as number))), [3, 4, 5])
  const entries = readArchiveManifest().entries.filter(e => e.kind === 'daq_samples')
  assert.equal(entries.length, 1, '只有完整过期日被归档')
  assert.equal(entries[0]!.dayStartMs, OLD_DAY)
  assert.deepEqual(gzValues(entries[0]!.file), [1, 2])
  assert.equal((await a.persistedStats()).totalSamples, 3)

  // 两天后边界日完整过期 → 归档后删除；近期行保留
  t.mock.timers.tick(2 * DAY)
  await a.retentionSweepNow()
  const later = await a.query('n-b1', { fromMs: 0, toMs: NOW + 3 * DAY })
  assert.deepEqual(rowValues(later.map(p => sample('n-b1', p.at, p.value as number))), [5])
  const boundary = readArchiveManifest().entries.find(e => e.kind === 'daq_samples' && e.dayStartMs === BOUNDARY_DAY)
  assert.ok(boundary)
  assert.deepEqual(gzValues(boundary.file), [3, 4])
  await a.close()
})

test('R69-B3 归档失败时保留期清理保留源数据（不静默丢数），恢复后补归档', async (t) => {
  mockNow(t)
  const a = await freshAdapter()
  resetStore()
  await a.writeSamples([sample('n-b3', OLD_DAY + HOUR, 11), sample('n-b3', OLD_DAY + 2 * HOUR, 12)])
  // 归档目录落在普通文件之下 → mkdir 必然失败（ENOTDIR）
  const blocker = join(DATA_DIR, 'blocker')
  writeFileSync(blocker, 'not a directory')
  writeSettings({ 'storage.archiveDir': 'blocker/archives' })
  invalidateRuntimeSettingsCache()
  await a.retentionSweepNow()
  assert.equal(countRows('daq_samples'), 2, '归档失败：过期行必须原样保留')
  writeSettings({})
  invalidateRuntimeSettingsCache()
  await a.retentionSweepNow()
  assert.equal(countRows('daq_samples'), 0, '归档恢复后：归档成功再删除')
  const entry = readArchiveManifest().entries.find(e => e.kind === 'daq_samples' && e.dayStartMs === OLD_DAY)
  assert.ok(entry)
  assert.deepEqual(gzValues(entry.file), [11, 12])
  await a.close()
})

test('R69-B4 帧表同口径：过期完整日的帧先归档再删，边界日帧保留', async (t) => {
  mockNow(t)
  const a = await freshAdapter()
  resetStore()
  await a.writeFrames([
    { nodeId: 'f-r69', tsMs: OLD_DAY + HOUR, kind: 'vector', points: 3, meta: { points: [1, 2, 3] }, metrics: { m: 1 } },
    { nodeId: 'f-r69', tsMs: BOUNDARY_DAY + 10 * HOUR, kind: 'vector', points: 2, meta: { points: [1, 2] }, metrics: { m: 2 } },
  ])
  await a.retentionSweepNow()
  assert.equal(countRows('daq_frames'), 1)
  const frameEntry = readArchiveManifest().entries.find(e => e.kind === 'daq_frames' && e.dayStartMs === OLD_DAY)
  assert.ok(frameEntry, '过期完整日的帧应已归档')
  assert.equal((await a.persistedStats()).totalFrames, 1)
  await a.close()
})

test('R69-C1 persistedStats 进程内缓存：写入后不再全表 COUNT，删除后与真实行数对账', async (t) => {
  mockNow(t)
  const a = await freshAdapter()
  resetStore()
  type Db = { prepare: (sql: string) => unknown }
  const db = (a as unknown as { db: Db }).db
  const original = db.prepare.bind(db)
  let countScans = 0
  db.prepare = (sql: string) => {
    if (/COUNT\(\*\)/.test(sql) && /daq_samples/.test(sql)) countScans++
    return original(sql)
  }
  // 先写一行再取基线：空库基线没有 firstTsMs，首行写入后需要再对账一次才能确定首末时间
  await a.writeSamples([sample('n-c1', NOW - 4 * HOUR, 0)])
  const stats0 = await a.persistedStats()
  assert.equal(stats0.totalSamples, 1)
  assert.equal(countScans, 1, '首次读取做一次 COUNT 建立基线')
  await a.writeSamples([sample('n-c1', NOW - 3 * HOUR, 1), sample('n-c1', NOW - 2 * HOUR, 2)])
  for (let i = 0; i < 5; i++) {
    const s = await a.persistedStats()
    assert.equal(s.totalSamples, 3)
    assert.equal(s.lastTsMs, NOW - 2 * HOUR)
  }
  assert.equal(countScans, 1, '写入后的 5 次读取不应再全表 COUNT')

  // 外部连接删除（如管理员归档 API）→ 脏标记 → 下次读取重新对账
  const ext = new DatabaseSync(tsdbPath())
  ext.prepare('DELETE FROM daq_samples WHERE node_id = ? AND ts_ms = ?').run('n-c1', NOW - 3 * HOUR)
  ext.close()
  markTsdbPersistedDirty()
  const s2 = await a.persistedStats()
  assert.equal(s2.totalSamples, 2)
  assert.equal(countScans, 2, '脏标记后恰好重新对账一次')
  db.prepare = original
  await a.close()
})

test('R69-D1 storage.dataDir 写在 overrides 层（设置页/CLI 的正式结构）时生效', async () => {
  const { resolveRunMode } = await import('../shared/config/home.mjs')
  const custom = resolve(HOME, 'custom-data')
  writeSettings({ 'storage.dataDir': custom })
  assert.equal(resolveRunMode({ cwd: HOME, env: { AW_MODE: 'home', AW_HOME: HOME } }).dataDir, custom)
  writeSettings({})
})
