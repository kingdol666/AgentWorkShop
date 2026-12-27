/**
 * 数据存储维护：用量统计、旧时序归档（gzip JSONL + sha256 manifest + 归档后删除）、缓存/旧导出/旧归档清理。
 * 归档按 UTC 日分块流式处理，失败保留源数据（先写临时文件→校验→写 manifest→事务删除）。
 */
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { gzipSync } from 'node:zlib'
import { dataDirFor, awHome } from '@/shared/config/home.mjs'
import { settingOf } from '../settings'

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
  writeFileSync(tmp, JSON.stringify(manifest, null, 2), 'utf8')
  renameSync(tmp, manifestPath(dir))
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

export function archiveTsdb(opts: ArchiveOptions = {}): ArchiveResult {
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
    const tables = [
      { name: 'daq_samples', hasIngested: true },
      { name: 'daq_frames', hasIngested: false },
    ] as const
    for (const table of tables) {
      const cond = table.hasIngested
        ? 'ts_ms < ? AND (ingested_at IS NULL OR ingested_at < ?)'
        : 'ts_ms < ?'
      const bind = table.hasIngested ? [cutoffMs, cutoffMs] : [cutoffMs]
      let days: number[] = []
      try {
        const rows = db.prepare(`SELECT DISTINCT CAST(ts_ms / ${DAY_MS} AS INTEGER) AS d FROM ${table.name} WHERE ${cond} ORDER BY d ASC LIMIT ?`).all(...bind, maxDays) as Array<{ d: number }>
        days = rows.map(r => r.d)
      }
      catch { continue }
      for (const day of days) {
        const dayStartMs = day * DAY_MS
        const dayEndMs = dayStartMs + DAY_MS
        const date = new Date(dayStartMs).toISOString().slice(0, 10)
        const already = manifest.entries.find(e => e.kind === table.name && e.dayStartMs === dayStartMs)
        if (already) continue
        if (dryRun) {
          const countRow = db.prepare(`SELECT COUNT(*) AS n FROM ${table.name} WHERE ts_ms >= ? AND ts_ms < ? AND ${cond}`).get(dayStartMs, dayEndMs, ...bind) as { n: number }
          result.plan.push({ kind: table.name, dayStartMs, dayEndMs, rows: countRow.n })
          continue
        }
        mkdirSync(archiveDir, { recursive: true })
        const finalFile = join(archiveDir, `${table.name}-${date}.jsonl.gz`)
        const tmpFile = `${finalFile}.tmp`
        const hash = createHash('sha256')
        let rows = 0
        let lastRowid = 0
        let bytes = 0
        const fd = openSync(tmpFile, 'w')
        try {
          for (;;) {
            const chunk = db.prepare(`SELECT rowid AS __rowid, * FROM ${table.name} WHERE rowid > ? AND ts_ms >= ? AND ts_ms < ? AND ${cond} ORDER BY rowid ASC LIMIT 5000`).all(lastRowid, dayStartMs, dayEndMs, ...bind) as Array<Record<string, unknown>>
            if (chunk.length === 0) break
            const lines = chunk.map((r) => {
              const copy = { ...r }
              delete copy.__rowid
              return JSON.stringify(copy)
            }).join('\n') + '\n'
            lastRowid = Number(chunk[chunk.length - 1]!.__rowid)
            const gz = gzipSync(Buffer.from(lines, 'utf8'), { level: 9 })
            writeSync(fd, gz)
            hash.update(gz)
            bytes += gz.length
            rows += chunk.length
          }
        }
        finally {
          closeSync(fd)
        }
        if (rows === 0) {
          rmSync(tmpFile, { force: true })
          continue
        }
        renameSync(tmpFile, finalFile)
        const sha256 = hash.digest('hex')
        const entry: StorageArchiveEntry = {
          id: `arc-${table.name}-${date}-${Date.now().toString(36)}`,
          kind: table.name,
          dayStartMs,
          dayEndMs,
          cutoffMs,
          file: finalFile,
          rows,
          bytes,
          sha256,
          createdAt: new Date().toISOString(),
        }
        manifest.entries.push(entry)
        writeArchiveManifest(manifest, archiveDir)
        result.entries.push(entry)
        result.bytes += bytes
        const del = db.prepare(`DELETE FROM ${table.name} WHERE ts_ms >= ? AND ts_ms < ? AND rowid IN (SELECT rowid FROM ${table.name} WHERE ts_ms >= ? AND ts_ms < ? AND ${cond})`).run(dayStartMs, dayEndMs, dayStartMs, dayEndMs, ...bind)
        result.deleted[table.name] += Number(del.changes || 0)
      }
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

export function runStorageMaintenance(opts: { dryRun?: boolean, olderThanDays?: number, maxDays?: number } = {}): Record<string, unknown> {
  const archive = archiveTsdb({ olderThanDays: opts.olderThanDays, dryRun: opts.dryRun, maxDays: opts.maxDays })
  const cleanup = cleanupStorage({ dryRun: opts.dryRun })
  return { at: new Date().toISOString(), dryRun: opts.dryRun === true, archive, cleanup, usage: storageUsage() }
}

const g = globalThis as typeof globalThis & { __awStorageMaintenanceTimer?: NodeJS.Timeout }
export function startStorageMaintenanceTimer(): void {
  if (g.__awStorageMaintenanceTimer) return
  const interval = Math.min(86_400_000, Math.max(600_000, numSetting('storage.maintenanceIntervalMs', 21_600_000)))
  g.__awStorageMaintenanceTimer = setInterval(() => {
    try {
      if (!boolSetting('storage.autoMaintenanceEnabled', true)) return
      runStorageMaintenance({ dryRun: false })
    }
    catch (err) {
      console.warn('[storage] 自动维护失败:', err instanceof Error ? err.message : String(err))
    }
  }, interval)
  g.__awStorageMaintenanceTimer.unref?.()
}
