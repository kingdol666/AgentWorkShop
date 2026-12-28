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
 */
import { existsSync, mkdirSync, copyFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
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
if (homeArg) {
  process.env.AW_HOME = resolve(homeArg)
  process.env.AW_MODE = 'home'
}
if (!homeArg && !dbArg && !process.env.AW_HOME) {
  console.error('用法: --home <agentworkshop-home> 或 --db <workshop.sqlite路径>（默认 dry-run）')
  process.exit(2)
}

const { register } = await import('tsx/esm/api')
const tsconfig = resolveTsconfig()
if (tsconfig) register({ tsconfig })
else register()

const { ensureDataDir } = await import('../shared/config/home.mjs')
const { openWorkshopDb } = await import('../server/services/workshop/db/database')
const { configureAmlRuntime } = await import('../server/services/workshop/aml/runtime')
const { backfillTuningHistory } = await import('../server/services/workshop/dcw/tuning-history/backfill')

const dbPath = dbArg ? resolve(dbArg) : join(ensureDataDir(), 'workshop.sqlite')
if (!existsSync(dbPath)) {
  console.error(`数据库不存在: ${dbPath}`)
  process.exit(1)
}
if (apply) {
  const backup = `${dbPath}.r70-backup-${new Date().toISOString().replace(/[:.]/g, '-')}`
  mkdirSync(dirname(backup), { recursive: true })
  copyFileSync(dbPath, backup)
  console.log(`[backfill] 已备份数据库: ${backup}`)
}
const db = openWorkshopDb(dbPath)
configureAmlRuntime(db)
const report = backfillTuningHistory(db, { dryRun })
console.log(JSON.stringify(report, null, 2))
process.exit(0)
