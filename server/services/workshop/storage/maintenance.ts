/**
 * 数据存储维护：用量统计、旧时序归档（gzip JSONL + sha256 manifest + 归档后删除）、缓存/旧导出/旧归档清理。
 * 归档按 UTC 日分块流式处理，失败保留源数据（先写临时文件→校验→写 manifest→删除）。
 *
 * R69（2026-12-28）：
 * - 只归档「完整早于截止」的 UTC 日（截止落在一天中间时该日留待完整后再归档，避免半天被 manifest 标成已归档
 *   后其余部分永远不再归档）；已归档日后到达的旧行走增量归档（.late 文件）再删除。
 * - 分页之间让出事件循环、gzip 走线程池：大日块归档不阻塞采集写入与健康探针。
 * - 保留期清理先经 archiveBeforeRetention 归档成功再删（见 SqliteTimeSeriesAdapter），不再出现
 *   「30 分钟一次的保留期清理抢在 6 小时一次的归档之前把过期样本直接删掉」。
 */
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { gzip } from 'node:zlib'
import { dataDirFor, awHome } from '@/shared/config/home.mjs'
import { settingOf } from '../settings'
import { markTsdbPersistedDirty } from '../daq/storage/persisted-signal'

const DAY_MS = 86_400_000

export interface StorageArchiveEntry {
  id: string
  kind: 'daq_samples' | 'daq_frames'
  dayStartMs: number
  dayEndMs: number
  cutoffMs: number
  file: string
  rows: number
  bytes: number
  sha256: string
  createdAt: string
}

export interface StorageManifest {
  version: 1
  entries: StorageArchiveEntry[]
}

function numSetting(key: string, fallback: number): number {
  const v = Number(settingOf(key))
  return Number.isFinite(v) ? v : fallback
}

function boolSetting(key: string, fallback: boolean): boolean {
  const v = settingOf(key)
  return typeof v === 'boolean' ? v : fallback
}

export function tsdbPath(): string {
  return join(dataDirFor(), 'daq-timeseries.sqlite')
}

export function archiveDirPath(): string {
  const raw = settingOf('storage.archiveDir')
  const base = dataDirFor()
  if (typeof raw === 'string' && raw.trim()) return resolve(base, raw.trim())
  return join(base, 'archives')
}

function manifestPath(dir = archiveDirPath()): string {
  return join(dir, 'manifest.json')
}

export function readArchiveManifest(dir = archiveDirPath()): StorageManifest {
  try {
    const parsed = JSON.parse(readFileSync(manifestPath(dir), 'utf8')) as StorageManifest
    if (parsed && Array.isArray(parsed.entries)) return { version: 1, entries: parsed.entries }
  }
  catch { /* 不存在/损坏 → 空 manifest */ }
  return { version: 1, entries: [] }
}

function writeArchiveManifest(manifest: StorageManifest, dir = archiveDirPath()): void {
  mkdirSync(dir, { recursive: true })
  const tmp = `${manifestPath(dir)}.tmp`
  const fd = openSync(tmp, 'w')
  try {
    writeSync(fd, JSON.stringify(manifest, null, 2), 0, 'utf8')
    try {
      fsyncSync(fd)
    }
    catch { /* some filesystems do not support fsync on files */ }
  }
  finally {
    closeSync(fd)
  }
  renameSync(tmp, manifestPath(dir))
}

// 同一进程内管理员归档、保留期清理与手动维护必须串行读写 manifest，避免丢条目/重复归档。
let archiveTail: Promise<void> = Promise.resolve()
function serializeArchive<T>(work: () => Promise<T>): Promise<T> {
  const run = archiveTail.then(work, work)
  archiveTail = run.then(() => undefined, () => undefined)
  return run
}

function dirBytes(dir: string): number {
  let total = 0
  try {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name)
      try {
        if (e.isDirectory()) total += dirBytes(p)
        else total += statSync(p).size
      }
      catch { /* 忽略瞬时文件 */ }
    }
  }
  catch { /* 目录不存在 */ }
  return total
}

function safeCountRows(dbPath: string, table: string): number | null {
  if (!existsSync(dbPath)) return null
  try {
    const db = new DatabaseSync(dbPath, { readOnly: true })
    const row = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number } | undefined
    db.close()
    return row?.n ?? 0
  }
  catch { return null }
}

export function storageUsage(): Record<string, unknown> {
  const dataDir = dataDirFor()
  const dbPath = tsdbPath()
  const archiveDir = archiveDirPath()
  const manifest = readArchiveManifest(archiveDir)
  const top: Record<string, number> = {}
  try {
    for (const e of readdirSync(dataDir, { withFileTypes: true })) {
      const p = join(dataDir, e.name)
      try {
        top[e.name] = e.isDirectory() ? dirBytes(p) : statSync(p).size
      }
      catch { /* ignore */ }
    }
  }
  catch { /* 数据目录尚不存在 */ }
  const cacheDirs = [join(awHome(), 'cache'), join(dataDir, 'cache'), join(dataDir, 'tmp'), join(dataDir, '.tmp')]
  const cache: Record<string, number> = {}
  for (const d of cacheDirs) cache[d] = existsSync(d) ? dirBytes(d) : 0
  return {
    at: new Date().toISOString(),
    dataDir,
    tsdb: {
      file: dbPath,
      exists: existsSync(dbPath),
      bytes: existsSync(dbPath) ? statSync(dbPath).size : 0,
      samples: safeCountRows(dbPath, 'daq_samples'),
      frames: safeCountRows(dbPath, 'daq_frames'),
    },
    dirs: top,
    archives: {
      dir: archiveDir,
      count: manifest.entries.length,
      bytes: existsSync(archiveDir) ? dirBytes(archiveDir) : 0,
      entries: manifest.entries.slice(-20),
    },
    cache,
    settings: {
      archiveAfterDays: numSetting('storage.archiveAfterDays', 30),
      archiveRetentionDays: numSetting('storage.archiveRetentionDays', 365),
      cacheRetentionDays: numSetting('storage.cacheRetentionDays', 7),
      keepExports: numSetting('storage.keepExports', 50),
      autoMaintenanceEnabled: boolSetting('storage.autoMaintenanceEnabled', true),
      maintenanceIntervalMs: numSetting('storage.maintenanceIntervalMs', 21_600_000),
      vacuumAfterArchive: boolSetting('storage.vacuumAfterArchive', true),
      sampleRetentionH: numSetting('daq.tsRetentionH', 720),
      frameRetentionH: numSetting('daq.frameRetentionH', 720),
    },
  }
}

export interface ArchiveOptions {
  olderThanDays?: number
  dryRun?: boolean
  maxDays?: number
  vacuum?: boolean
  nowMs?: number
}

export interface ArchiveResult {
  ok: boolean
  skipped?: string
  dryRun: boolean
  cutoffMs: number
  archiveDir: string
  plan: Array<{ kind: string, dayStartMs: number, dayEndMs: number, rows: number }>
  entries: StorageArchiveEntry[]
  deleted: { daq_samples: number, daq_frames: number }
  bytes: number
  vacuumed: boolean
  error?: string
}

interface ArchiveTable {
  name: 'daq_samples' | 'daq_frames'
  hasIngested: boolean
}

const ARCHIVE_TABLES: ArchiveTable[] = [
  { name: 'daq_samples', hasIngested: true },
  { name: 'daq_frames', hasIngested: false },
]

interface ArchiveContext {
  archiveDir: string
  manifest: StorageManifest
  dryRun: boolean
  maxDays: number
}

const condOf = (table: ArchiveTable) => (table.hasIngested
  ? 'ts_ms < ? AND (ingested_at IS NULL OR ingested_at < ?)'
  : 'ts_ms < ?')
const bindOf = (table: ArchiveTable, cutoffMs: number) => (table.hasIngested ? [cutoffMs, cutoffMs] : [cutoffMs])

const gzipAsync = (buf: Buffer): Promise<Buffer> => new Promise((resolveP, reject) => {
  gzip(buf, { level: 9 }, (err, out) => (err ? reject(err) : resolveP(out)))
})
const yieldToEventLoop = () => new Promise<void>(resolveP => setImmediate(resolveP))

type ArchivedKey = [number, string, number]

/** 归档一个完整 UTC 日内早于截止的行：分页 gzip 追加，并记录实际写入的行键。 */
async function archiveDay(db: DatabaseSync, table: ArchiveTable, o: {
  dayStartMs: number
  dayEndMs: number
  cutoffMs: number
  archiveDir: string
  date: string
  late: boolean
}): Promise<{ entry: StorageArchiveEntry, keys: ArchivedKey[][] } | null> {
  // 目录不可用等 → 直接抛出，由调用方记 ok:false；此时源数据一行未动
  mkdirSync(o.archiveDir, { recursive: true })
  const stem = `${table.name}-${o.date}`
  const nonce = `${Date.now().toString(36)}-${Math.floor(Math.random() * 0x100000000).toString(36)}`
  const finalFile = join(o.archiveDir, o.late ? `${stem}.late-${nonce}.jsonl.gz` : `${stem}-${nonce}.jsonl.gz`)
  const tmpFile = `${finalFile}.tmp`
  const cond = condOf(table)
  const hash = createHash('sha256')
  const select = db.prepare(`SELECT rowid AS __rowid, * FROM ${table.name} WHERE ts_ms >= ? AND ts_ms < ? AND (ts_ms, rowid) > (?, ?) AND ${cond} ORDER BY ts_ms, rowid LIMIT 5000`)
  const keys: ArchivedKey[][] = []
  let rows = 0
  let lastTs = o.dayStartMs - 1
  let lastRowid = 0
  let bytes = 0
  const fd = openSync(tmpFile, 'w')
  try {
    for (;;) {
      const chunk = select.all(o.dayStartMs, o.dayEndMs, lastTs, lastRowid, ...bindOf(table, o.cutoffMs)) as Array<Record<string, unknown> & { __rowid: number, node_id: string, ts_ms: number }>
      if (chunk.length === 0) break
      const lines = chunk.map(({ __rowid, ...row }) => JSON.stringify(row)).join('\n') + '\n'
      const last = chunk[chunk.length - 1]!
      lastTs = last.ts_ms
      lastRowid = last.__rowid
      keys.push(chunk.map(r => [r.__rowid, r.node_id, r.ts_ms]))
      // gzip 走线程池、每页让出事件循环：采集写入与健康探针在归档期间照常运行
      const gz = await gzipAsync(Buffer.from(lines, 'utf8'))
      writeSync(fd, gz)
      hash.update(gz)
      bytes += gz.length
      rows += chunk.length
      await yieldToEventLoop()
    }
  }
  catch (err) {
    rmSync(tmpFile, { force: true })
    throw err
  }
  finally {
    try {
      fsyncSync(fd)
    }
    catch { /* best effort durable file bytes before publish */ }
    closeSync(fd)
  }
  if (rows === 0) {
    rmSync(tmpFile, { force: true })
    return null
  }
  renameSync(tmpFile, finalFile)
  return {
    entry: {
      id: `arc-${table.name}-${o.date}-${o.late ? 'late-' : ''}${Date.now().toString(36)}`,
      kind: table.name,
      dayStartMs: o.dayStartMs,
      dayEndMs: o.dayEndMs,
      cutoffMs: o.cutoffMs,
      file: finalFile,
      rows,
      bytes,
      sha256: hash.digest('hex'),
      createdAt: new Date().toISOString(),
    },
    keys,
  }
}

/** 早于截止的样本分布在哪些 UTC 日（按日升序，最多 limit 个）；表不存在等读取失败返回 null */
function listExpiredDays(db: DatabaseSync, table: ArchiveTable, cutoffMs: number, limit: number): number[] | null {
  try {
    const rows = db.prepare(`SELECT DISTINCT CAST(ts_ms / ${DAY_MS} AS INTEGER) AS d FROM ${table.name} WHERE ${condOf(table)} ORDER BY d ASC LIMIT ?`)
      .all(...bindOf(table, cutoffMs), limit) as Array<{ d: number }>
    return rows.map(r => Number(r.d))
  }
  catch {
    return null
  }
}

/** 归档某张表里「完整早于 cutoffMs」的 UTC 日：先写文件+manifest，再删同一批行。 */
async function archiveCutoffRange(db: DatabaseSync, table: ArchiveTable, cutoffMs: number, ctx: ArchiveContext): Promise<{
  plan: ArchiveResult['plan']
  entries: StorageArchiveEntry[]
  deleted: number
  bytes: number
}> {
  const out = { plan: [], entries: [], deleted: 0, bytes: 0 } as { plan: ArchiveResult['plan'], entries: StorageArchiveEntry[], deleted: number, bytes: number }
  const cond = condOf(table)
  const bind = bindOf(table, cutoffMs)
  // 多取一天：返回的最新那天可能尚未完整过期，过滤后仍能凑满 maxDays 个可归档日；旧库无帧表等 → null
  const days = listExpiredDays(db, table, cutoffMs, ctx.maxDays + 1)
  if (!days) return out
  for (const day of days) {
    const dayStartMs = day * DAY_MS
    const dayEndMs = dayStartMs + DAY_MS
    // 当日尚未完整过期：留待完整后再整日归档，不删
    if (dayEndMs > cutoffMs) continue
    const date = new Date(dayStartMs).toISOString().slice(0, 10)
    if (ctx.dryRun) {
      const countRow = db.prepare(`SELECT COUNT(*) AS n FROM ${table.name} WHERE ts_ms >= ? AND ts_ms < ? AND ${cond}`).get(dayStartMs, dayEndMs, ...bind) as { n: number }
      if (Number(countRow.n) > 0) out.plan.push({ kind: table.name, dayStartMs, dayEndMs, rows: Number(countRow.n) })
      continue
    }
    // 已归档日里后来到达的旧行（离线补采回放等）→ 增量归档后再删，同样不丢数
    const late = ctx.manifest.entries.some(e => e.kind === table.name && e.dayStartMs === dayStartMs)
    const archived = await archiveDay(db, table, { dayStartMs, dayEndMs, cutoffMs, archiveDir: ctx.archiveDir, date, late })
    if (!archived) continue
    const { entry, keys } = archived
    ctx.manifest.entries.push(entry)
    writeArchiveManifest(ctx.manifest, ctx.archiveDir)
    out.entries.push(entry)
    out.bytes += entry.bytes
    // 只删实际写入的行；归档分页期间新到达的行不一定在文件里。
    const remove = db.prepare(`DELETE FROM ${table.name} WHERE (node_id, ts_ms) IN (SELECT value ->> 1, value ->> 2 FROM json_each(?)) AND (rowid, node_id, ts_ms) IN (SELECT value ->> 0, value ->> 1, value ->> 2 FROM json_each(?))`)
    for (const page of keys) {
      const serialized = JSON.stringify(page)
      out.deleted += Number(remove.run(serialized, serialized).changes)
      await yieldToEventLoop()
    }
    if (out.deleted > 0) markTsdbPersistedDirty()
  }
  return out
}

async function archiveTsdbUnlocked(opts: ArchiveOptions = {}): Promise<ArchiveResult> {
  const olderThanDays = opts.olderThanDays ?? numSetting('storage.archiveAfterDays', 30)
  const dryRun = opts.dryRun === true
  const archiveDir = archiveDirPath()
  const dbPath = tsdbPath()
  const empty: ArchiveResult = { ok: true, dryRun, cutoffMs: 0, archiveDir, plan: [], entries: [], deleted: { daq_samples: 0, daq_frames: 0 }, bytes: 0, vacuumed: false }
  if (!(olderThanDays > 0)) return { ...empty, skipped: '归档阈值<=0（已关闭）' }
  if (!existsSync(dbPath)) return { ...empty, skipped: '时序库不存在' }
  const nowMs = Number.isFinite(opts.nowMs) ? Number(opts.nowMs) : Date.now()
  const cutoffMs = nowMs - olderThanDays * DAY_MS
  const maxDays = Math.min(366, Math.max(1, Math.round(opts.maxDays ?? 31)))
  const manifest = readArchiveManifest(archiveDir)
  const result: ArchiveResult = { ...empty, cutoffMs }

  let db: DatabaseSync | null = null
  try {
    db = new DatabaseSync(dbPath)
    db.exec('PRAGMA busy_timeout = 5000')
    const ctx: ArchiveContext = { archiveDir, manifest, dryRun, maxDays }
    for (const table of ARCHIVE_TABLES) {
      const part = await archiveCutoffRange(db, table, cutoffMs, ctx)
      result.plan.push(...part.plan)
      result.entries.push(...part.entries)
      result.deleted[table.name] = part.deleted
      result.bytes += part.bytes
    }
    if (!dryRun && result.entries.length > 0) {
      try {
        db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
      }
      catch { /* ignore */ }
      const wantVacuum = opts.vacuum ?? boolSetting('storage.vacuumAfterArchive', true)
      if (wantVacuum) {
        db.close()
        db = null
        const vdb = new DatabaseSync(dbPath)
        vdb.exec('VACUUM')
        vdb.close()
        result.vacuumed = true
      }
    }
    // 本连接删除过行：适配器的已持久化总量缓存需要对账
    if (!dryRun && result.deleted.daq_samples + result.deleted.daq_frames > 0) markTsdbPersistedDirty()
    return result
  }
  catch (err) {
    return { ...result, ok: false, error: err instanceof Error ? err.message : String(err) }
  }
  finally {
    try {
      db?.close()
    }
    catch { /* ignore */ }
  }
}

export function archiveTsdb(opts: ArchiveOptions = {}): Promise<ArchiveResult> {
  return serializeArchive(() => archiveTsdbUnlocked(opts))
}

export interface RetentionArchiveResult {
  enabled: boolean
  ok: boolean
  days: number
  deleted: number
  error?: string
}

/** 归档开关（storage.archiveAfterDays > 0）。保留期清理在同步路径上先行判断，归档关闭时不引入任何 await。 */
export function retentionArchiveEnabled(): boolean {
  return numSetting('storage.archiveAfterDays', 30) > 0
}

const RETENTION_ARCHIVE_MAX_DAYS = 7

/**
 * 保留期清理前的归档钩子（SQLite 后端）：把「完整早于保留截止」的 UTC 日归档成功后再删除。
 * 归档阈值晚于保留期时以保留期为准——保留期是硬上限，到期的数据必须先归档。
 * 每次最多处理 7 个日块，其余留到下一轮清理（期间不会被删除）。ok=false 表示本次归档失败，调用方必须保留源数据。
 */
async function archiveBeforeRetentionUnlocked(cutoffs: { samplesCutoffMs: number, framesCutoffMs: number }, conn?: DatabaseSync): Promise<RetentionArchiveResult> {
  if (!retentionArchiveEnabled()) return { enabled: false, ok: true, days: 0, deleted: 0 }
  const dbPath = tsdbPath()
  if (!existsSync(dbPath)) return { enabled: true, ok: true, days: 0, deleted: 0 }
  const done = { days: 0, deleted: 0 }
  let db = conn ?? null
  let opened = false
  try {
    if (!db) {
      db = new DatabaseSync(dbPath)
      db.exec('PRAGMA busy_timeout = 5000')
      opened = true
    }
    const ctx: ArchiveContext = { archiveDir: archiveDirPath(), manifest: readArchiveManifest(), dryRun: false, maxDays: RETENTION_ARCHIVE_MAX_DAYS }
    const samples = await archiveCutoffRange(db, ARCHIVE_TABLES[0]!, cutoffs.samplesCutoffMs, ctx)
    done.days += samples.entries.length
    done.deleted += samples.deleted
    const frames = await archiveCutoffRange(db, ARCHIVE_TABLES[1]!, cutoffs.framesCutoffMs, ctx)
    done.days += frames.entries.length
    done.deleted += frames.deleted
    return { enabled: true, ok: true, ...done }
  }
  catch (err) {
    return { enabled: true, ok: false, ...done, error: err instanceof Error ? err.message : String(err) }
  }
  finally {
    if (opened) {
      try {
        db?.close()
      }
      catch { /* ignore */ }
    }
    else if (done.deleted > 0) markTsdbPersistedDirty()
  }
}

export function archiveBeforeRetention(cutoffs: { samplesCutoffMs: number, framesCutoffMs: number }, conn?: DatabaseSync): Promise<RetentionArchiveResult> {
  return serializeArchive(() => archiveBeforeRetentionUnlocked(cutoffs, conn))
}

export interface CleanupOptions {
  dryRun?: boolean
  cacheRetentionDays?: number
  keepExports?: number
  archiveRetentionDays?: number
  nowMs?: number
}

export interface CleanupResult {
  ok: boolean
  dryRun: boolean
  removed: Array<{ path: string, bytes: number, reason: string }>
  bytes: number
  error?: string
}

export function cleanupStorage(opts: CleanupOptions = {}): CleanupResult {
  const dryRun = opts.dryRun === true
  const nowMs = Number.isFinite(opts.nowMs) ? Number(opts.nowMs) : Date.now()
  const cacheDays = opts.cacheRetentionDays ?? numSetting('storage.cacheRetentionDays', 7)
  const keepExports = Math.max(1, Math.round(opts.keepExports ?? numSetting('storage.keepExports', 50)))
  const archiveDays = opts.archiveRetentionDays ?? numSetting('storage.archiveRetentionDays', 365)
  const dataDir = dataDirFor()
  const removed: Array<{ path: string, bytes: number, reason: string }> = []
  const doRemove = (p: string, bytes: number, reason: string): void => {
    removed.push({ path: p, bytes, reason })
    if (!dryRun) {
      try {
        rmSync(p, { recursive: true, force: true })
      }
      catch { /* 已不存在/占用 */ }
    }
  }
  try {
    // 1) cache/tmp 目录中过期条目
    if (cacheDays > 0) {
      const cutoff = nowMs - cacheDays * DAY_MS
      for (const dir of [join(awHome(), 'cache'), join(dataDir, 'cache'), join(dataDir, 'tmp'), join(dataDir, '.tmp')]) {
        if (!existsSync(dir)) continue
        for (const e of readdirSync(dir, { withFileTypes: true })) {
          const p = join(dir, e.name)
          try {
            const st = statSync(p)
            if (st.mtimeMs < cutoff) doRemove(p, e.isDirectory() ? dirBytes(p) : st.size, `cache>${cacheDays}d`)
          }
          catch { /* ignore */ }
        }
      }
    }
    // 2) 导出目录：保留最近 keepExports 且清理过期
    const exportCutoff = cacheDays > 0 ? nowMs - cacheDays * DAY_MS : 0
    for (const sub of ['daq-exports', 'api-exports', 'mes-exports', 'datasets']) {
      const dir = join(dataDir, sub)
      if (!existsSync(dir)) continue
      const entries = readdirSync(dir, { withFileTypes: true }).map((e) => {
        const p = join(dir, e.name)
        let st: ReturnType<typeof statSync> | null = null
        try {
          st = statSync(p)
        }
        catch { /* ignore */ }
        return { p, e, mtimeMs: st?.mtimeMs ?? 0, size: e.isDirectory() ? dirBytes(p) : (st?.size ?? 0) }
      }).sort((a, b) => b.mtimeMs - a.mtimeMs)
      entries.forEach((it, idx) => {
        const tooMany = idx >= keepExports
        const tooOld = exportCutoff > 0 && it.mtimeMs < exportCutoff
        if (tooMany || tooOld) doRemove(it.p, it.size, tooMany ? `keepExports>${keepExports}` : `export>${cacheDays}d`)
      })
    }
    // 3) 旧归档：按保留期清理文件并同步 manifest
    const archiveDir = archiveDirPath()
    if (archiveDays > 0 && existsSync(archiveDir)) {
      const cutoff = nowMs - archiveDays * DAY_MS
      const manifest = readArchiveManifest(archiveDir)
      let changed = false
      for (const e of [...manifest.entries]) {
        if (!existsSync(e.file)) {
          manifest.entries = manifest.entries.filter(x => x.id !== e.id)
          changed = true
          continue
        }
        try {
          const st = statSync(e.file)
          if (st.mtimeMs < cutoff) {
            doRemove(e.file, st.size, `archive>${archiveDays}d`)
            manifest.entries = manifest.entries.filter(x => x.id !== e.id)
            changed = true
          }
        }
        catch { /* ignore */ }
      }
      if (changed && !dryRun) writeArchiveManifest(manifest, archiveDir)
    }
    return { ok: true, dryRun, removed, bytes: removed.reduce((a, b) => a + b.bytes, 0) }
  }
  catch (err) {
    return { ok: false, dryRun, removed, bytes: removed.reduce((a, b) => a + b.bytes, 0), error: err instanceof Error ? err.message : String(err) }
  }
}

export async function runStorageMaintenance(opts: { dryRun?: boolean, olderThanDays?: number, maxDays?: number } = {}): Promise<Record<string, unknown>> {
  const archive = await archiveTsdb({ olderThanDays: opts.olderThanDays, dryRun: opts.dryRun, maxDays: opts.maxDays })
  const cleanup = cleanupStorage({ dryRun: opts.dryRun })
  return { at: new Date().toISOString(), dryRun: opts.dryRun === true, archive, cleanup, usage: storageUsage() }
}

const g = globalThis as typeof globalThis & { __awStorageMaintenanceTimer?: NodeJS.Timeout }
export function startStorageMaintenanceTimer(): void {
  if (g.__awStorageMaintenanceTimer) return
  const interval = Math.min(86_400_000, Math.max(600_000, numSetting('storage.maintenanceIntervalMs', 21_600_000)))
  g.__awStorageMaintenanceTimer = setInterval(() => {
    if (!boolSetting('storage.autoMaintenanceEnabled', true)) return
    void runStorageMaintenance({ dryRun: false }).catch((err: unknown) => {
      console.warn('[storage] 自动维护失败:', err instanceof Error ? err.message : String(err))
    })
  }, interval)
  g.__awStorageMaintenanceTimer.unref?.()
}
