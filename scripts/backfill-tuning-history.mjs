#!/usr/bin/env node
/**
 * R70 调控历史回填（默认 dry-run；--apply 才写入）。
 * 只从既有 DCW JSON 权威记录生成 legacy 档案，不触设备、不生成建议/审批。
 *
 * 用法：
 *   node scripts/backfill-tuning-history.mjs --home D:/aw-home --dry-run
 *   node scripts/backfill-tuning-history.mjs --home D:/aw-home --apply
 *   node scripts/backfill-tuning-history.mjs --db D:/aw-home/data/workshop.sqlite --dry-run
 *   可选 --tsconfig <path> 指定 tsconfig；默认自动使用 .nuxt/tsconfig.server.json。
 *
 * dry-run 以只读 SQLite 连接读取目标库，不跑 openWorkshopDb 初始化/建表/种子/AML 迁移；
 * apply 前使用 SQLite backup API 生成包含 WAL 帧的一致备份，正常关闭连接后退出。
 */
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

function arg(name) {
  const i = process.argv.indexOf(name)
  return i >= 0 ? process.argv[i + 1] : undefined
}
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
function resolveTsconfig() {
  const explicit = arg('--tsconfig')
  if (explicit) return resolve(explicit)
  for (const rel of ['tsconfig.server.json', 'tsconfig.json']) {
    const candidate = join(repoRoot, '.nuxt', rel)
    if (existsSync(candidate)) return candidate
  }
  return undefined
}
const apply = process.argv.includes('--apply')
const dryRun = !apply
const homeArg = arg('--home')
const dbArg = arg('--db')
if (!homeArg && !dbArg && !process.env.AW_HOME) {
  console.error('用法: --home <agentworkshop-home> 或 --db <workshop.sqlite路径>（默认 dry-run）')
  process.exit(2)
}
if (homeArg) {
  process.env.AW_HOME = resolve(homeArg)
  process.env.AW_MODE = 'home'
}
else if (dbArg) {
  const targetDb = resolve(dbArg)
  const dataDir = dirname(targetDb)
  process.env.AW_DATA_DIR = dataDir
  // JSON 权威仓储与数据库必须来自同一隔离 home；--db <home>/data/workshop.sqlite 时推导 home。
  process.env.AW_HOME = basename(dataDir).toLowerCase() === 'data' ? dirname(dataDir) : dataDir
  process.env.AW_MODE = 'home'
}
if (process.env.AW_TUNING_HISTORY_DISABLED === '1') {
  console.error('[backfill] AW_TUNING_HISTORY_DISABLED=1：调控历史维护中，拒绝执行回填（不写库、不创建回执）')
  process.exit(3)
}

const { register } = await import('tsx/esm/api')
const tsconfig = resolveTsconfig()
if (tsconfig) register({ tsconfig })
else register()

const { DatabaseSync, backup } = await import('node:sqlite')
const { ensureDataDir } = await import('../shared/config/home.mjs')

const dbPath = dbArg ? resolve(dbArg) : join(ensureDataDir(), 'workshop.sqlite')
if (!existsSync(dbPath)) {
  console.error(`数据库不存在: ${dbPath}`)
  process.exit(1)
}

let db = null
let exitCode = 0
let tempDir = null
try {
  if (apply) {
    const backupPath = `${dbPath}.r70-backup-${new Date().toISOString().replace(/[:.]/g, '-')}`
    mkdirSync(dirname(backupPath), { recursive: true })
    const source = new DatabaseSync(dbPath, { readOnly: true })
    try {
      await backup(source, backupPath)
    }
    finally {
      source.close()
    }
    console.log(`[backfill] 已备份数据库(WAL 一致快照): ${backupPath}`)
    const { openWorkshopDb } = await import('../server/services/workshop/db/database')
    db = openWorkshopDb(dbPath)
  }
  else {
    // dry-run 在临时副本上读取；原库/原 WAL/原 shm 均不被打开或改写。
    tempDir = mkdtempSync(join(tmpdir(), 'aw-r70-backfill-'))
    const snapshot = join(tempDir, 'workshop.sqlite')
    copyFileSync(dbPath, snapshot)
    for (const suffix of ['-wal', '-shm']) {
      if (existsSync(`${dbPath}${suffix}`)) copyFileSync(`${dbPath}${suffix}`, `${snapshot}${suffix}`)
    }
    db = new DatabaseSync(snapshot, { readOnly: true })
  }
  const { backfillTuningHistory } = await import('../server/services/workshop/dcw/tuning-history/backfill')
  const report = backfillTuningHistory(db, { dryRun })
  console.log(JSON.stringify(report, null, 2))
  if (apply) {
    try {
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    }
    catch { /* best effort after commit */ }
  }
}
catch (err) {
  console.error(`[backfill] 失败: ${err instanceof Error ? err.message : String(err)}`)
  exitCode = 1
}
finally {
  try {
    db?.close()
  }
  catch { /* ignore close error */ }
  if (tempDir) {
    try {
      rmSync(tempDir, { recursive: true, force: true })
    }
    catch { /* ignore temp cleanup */ }
  }
}
process.exitCode = exitCode
