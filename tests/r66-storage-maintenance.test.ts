import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { gunzipSync } from 'node:zlib'
import { DatabaseSync } from 'node:sqlite'

const HOME = mkdtempSync(join(tmpdir(), 'aw-r66-storage-'))
const DATA_DIR = resolve(HOME, 'data')
process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = HOME
process.env.AW_DATA_DIR = DATA_DIR
// runtime-settings.json 正式结构：覆盖项在 overrides 层（readSettings 只读这一层）
const SETTINGS = { 'storage.archiveAfterDays': 30, 'storage.vacuumAfterArchive': false, 'storage.cacheRetentionDays': 7, 'storage.keepExports': 2, 'storage.archiveRetentionDays': 365 }
writeFileSync(join(HOME, 'runtime-settings.json'), JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), overrides: SETTINGS }))
mkdirSync(DATA_DIR, { recursive: true })

const { resolveRunMode, dataDirFor } = await import('../shared/config/home.mjs')
const { archiveTsdb, cleanupStorage, storageUsage, tsdbPath, archiveDirPath } = await import('../server/services/workshop/storage/maintenance')

const SAMPLES_DDL = 'CREATE TABLE IF NOT EXISTS daq_samples (node_id TEXT NOT NULL, ts_ms INTEGER NOT NULL, value REAL NOT NULL, state TEXT NOT NULL DEFAULT \'ok\', quality TEXT NOT NULL DEFAULT \'good\', line_id TEXT, product_id TEXT, recipe_id TEXT, run_id TEXT, ingested_at INTEGER, PRIMARY KEY (node_id, ts_ms))'
const FRAMES_DDL = 'CREATE TABLE IF NOT EXISTS daq_frames (node_id TEXT NOT NULL, ts_ms INTEGER NOT NULL, kind TEXT NOT NULL, template_key TEXT, device_binding_id TEXT, line_id TEXT, product_id TEXT, recipe_id TEXT, run_id TEXT, points INTEGER NOT NULL DEFAULT 0, meta TEXT NOT NULL DEFAULT \'{}\', metrics TEXT NOT NULL DEFAULT \'{}\', PRIMARY KEY (node_id, ts_ms))'

function seedTsdb(): void {
  const db = new DatabaseSync(tsdbPath())
  db.prepare(SAMPLES_DDL).run()
  db.prepare(FRAMES_DDL).run()
  const now = Date.now()
  const old = now - 45 * 86_400_000
  const recent = now - 2 * 86_400_000
  const ins = db.prepare('INSERT INTO daq_samples (node_id,ts_ms,value,state,quality,line_id,product_id,recipe_id,run_id,ingested_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
  ins.run('dn-1', old, 10.5, 'ok', 'good', 'ln-1', 'pd-1', 'rc-1', 'rr-1', old)
  ins.run('dn-1', old + 1000, 11.5, 'ok', 'good', 'ln-1', 'pd-1', 'rc-1', 'rr-1', old)
  ins.run('dn-2', old + 2000, 12.5, 'ok', 'good', 'ln-1', 'pd-1', 'rc-1', 'rr-1', old)
  ins.run('dn-1', recent, 20, 'ok', 'good', 'ln-1', 'pd-1', 'rc-1', 'rr-1', recent)
  db.prepare('INSERT INTO daq_frames (node_id,ts_ms,kind,line_id,points,meta,metrics) VALUES (?,?,?,?,?,?,?)').run('dn-f', old + 500, 'vector', 'ln-1', 3, '{}', '{}')
  db.prepare('INSERT INTO daq_frames (node_id,ts_ms,kind,line_id,points,meta,metrics) VALUES (?,?,?,?,?,?,?)').run('dn-f', recent, 'vector', 'ln-1', 2, '{}', '{}')
  db.close()
}

test('R66 存储: storage.dataDir 设置可覆盖默认数据根，AW_DATA_DIR 环境变量优先', () => {
  const custom = resolve(HOME, 'custom-data')
  writeFileSync(join(HOME, 'runtime-settings.json'), JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), overrides: { ...SETTINGS, 'storage.dataDir': custom } }))
  const rm = resolveRunMode({ cwd: HOME, env: { AW_MODE: 'home', AW_HOME: HOME } })
  assert.equal(rm.dataDir, custom, 'overrides 层的 storage.dataDir 必须生效（R69：此前只读平铺键，设置页写入永不生效）')
  assert.equal(dataDirFor(HOME, { AW_MODE: 'home', AW_HOME: HOME }), custom)
  assert.equal(dataDirFor(HOME, { AW_MODE: 'home', AW_HOME: HOME, AW_DATA_DIR: resolve(HOME, 'forced') }), resolve(HOME, 'forced'))
  writeFileSync(join(HOME, 'runtime-settings.json'), JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), overrides: SETTINGS }))
})

test('R66 存储: 预演不落盘；归档 gzip JSONL 可读、sha256 校验、旧行删除新行保留、幂等', async () => {
  seedTsdb()
  const dry = await archiveTsdb({ dryRun: true, olderThanDays: 30 })
  assert.equal(dry.ok, true)
  assert.equal(dry.plan.find(p => p.kind === 'daq_samples')?.rows, 3)
  assert.equal(dry.plan.find(p => p.kind === 'daq_frames')?.rows, 1)
  assert.equal(dry.entries.length, 0)
  assert.equal(existsSync(archiveDirPath()), false)

  const res = await archiveTsdb({ olderThanDays: 30 })
  assert.equal(res.ok, true, res.error)
  assert.equal(res.deleted.daq_samples, 3)
  assert.equal(res.deleted.daq_frames, 1)
  assert.equal(res.entries.length, 2)
  const sampleEntry = res.entries.find(e => e.kind === 'daq_samples')!
  assert.equal(sampleEntry.rows, 3)
  assert.ok(existsSync(sampleEntry.file))
  const gzBytes = readFileSync(sampleEntry.file)
  const sha = createHash('sha256').update(gzBytes).digest('hex')
  assert.equal(sha, sampleEntry.sha256)
  const text = gunzipSync(gzBytes).toString('utf8').trim()
  const lines = text.split('\n').map(l => JSON.parse(l) as Record<string, unknown>)
  assert.equal(lines.length, 3)
  assert.equal(lines[0]!.node_id, 'dn-1')
  const manifest = JSON.parse(readFileSync(join(archiveDirPath(), 'manifest.json'), 'utf8')) as { entries: unknown[] }
  assert.equal(manifest.entries.length, 2)

  const db = new DatabaseSync(tsdbPath(), { readOnly: true })
  const remaining = db.prepare('SELECT COUNT(*) AS n FROM daq_samples').get() as { n: number }
  const frames = db.prepare('SELECT COUNT(*) AS n FROM daq_frames').get() as { n: number }
  db.close()
  assert.equal(remaining.n, 1)
  assert.equal(frames.n, 1)

  const again = await archiveTsdb({ olderThanDays: 30 })
  assert.equal(again.ok, true)
  assert.equal(again.entries.length, 0)
  assert.equal(again.deleted.daq_samples, 0)
})

test('R66 存储: 清理缓存/旧导出/旧归档（dry-run 不删，真实执行删除）', () => {
  const cacheDir = join(HOME, 'cache')
  mkdirSync(cacheDir, { recursive: true })
  const oldCache = join(cacheDir, 'old.tmp')
  const newCache = join(cacheDir, 'new.tmp')
  writeFileSync(oldCache, 'old')
  writeFileSync(newCache, 'new')
  const oldTime = new Date(Date.now() - 30 * 86_400_000)
  utimesSync(oldCache, oldTime, oldTime)
  const exportDir = join(DATA_DIR, 'api-exports')
  mkdirSync(exportDir, { recursive: true })
  const names = ['exp-a', 'exp-b', 'exp-c']
  names.forEach((name, i) => {
    const d = join(exportDir, name)
    mkdirSync(d, { recursive: true })
    writeFileSync(join(d, 'f.json'), '{}')
    const t = new Date(Date.now() - (3 - i) * 60_000)
    utimesSync(d, t, t)
  })
  const dry = cleanupStorage({ dryRun: true, keepExports: 2, cacheRetentionDays: 7 })
  assert.equal(dry.ok, true)
  assert.ok(dry.removed.some(r => r.path === oldCache))
  assert.equal(existsSync(oldCache), true)
  const real = cleanupStorage({ keepExports: 2, cacheRetentionDays: 7 })
  assert.equal(real.ok, true)
  assert.equal(existsSync(oldCache), false)
  assert.equal(existsSync(newCache), true)
  assert.equal(existsSync(join(exportDir, 'exp-a')), false)
  assert.equal(existsSync(join(exportDir, 'exp-c')), true)
  assert.ok(real.bytes > 0)
})

test('R66 存储: 用量统计包含数据根、TSDB 行数、归档与缓存', () => {
  const u = storageUsage() as { dataDir: string, tsdb: { samples: number | null, frames: number | null, bytes: number }, archives: { count: number }, cache: Record<string, number> }
  assert.equal(u.dataDir, resolve(process.env.AW_DATA_DIR!))
  assert.equal(u.tsdb.samples, 1)
  assert.equal(u.tsdb.frames, 1)
  assert.ok(u.tsdb.bytes > 0)
  assert.equal(u.archives.count, 2)
  assert.ok(Object.values(u.cache).some(v => v > 0))
})
