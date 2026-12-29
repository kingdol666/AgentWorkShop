/**
 * 资料空间维护插件（R34）。
 *
 * 启动 2 分钟后首跑，此后每 24h：
 *  - 恢复中断的解析任务（running 超 15 分钟：未达 3 次回队列，达到则 TIMEOUT 失败），
 *    并唤醒解析泵把积压任务跑完（否则重启前 queued 的任务永远没人消费）；
 *  - 清理超过 purge_after 的软删文档（块/向量/blob 一起清）。
 * 调度模式同 retention.ts：setInterval + globalThis key 防 HMR 重复 + unref()。
 * SPACES_GC_DISABLED=1 可整体关闭。
 */
import { createRequire } from 'node:module'
import { DatabaseSync } from 'node:sqlite'
import type * as sqliteVec from 'sqlite-vec'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { ensureDataDir } from '@/shared/config/home.mjs'
import { createSpacesRepo } from '../services/workshop/spaces/repo'
import { removeSpaceBlob } from '../services/workshop/spaces/storage'

const g = globalThis as typeof globalThis & { __awSpacesGcTimer?: NodeJS.Timeout }
const require = createRequire(import.meta.url)

async function wakeParser() {
  const { getWorkshopManager } = await import('../plugins/workshop')
  const { spacesPipelineOf } = await import('../services/workshop/spaces/service')
  spacesPipelineOf(getWorkshopManager().deps.db).kick()
}

export async function sweepOnce(dataDir: string, wake = wakeParser): Promise<void> {
  const dbPath = resolve(dataDir, 'workshop.sqlite')
  if (!existsSync(dbPath)) return
  const db = new DatabaseSync(dbPath, { allowExtension: true })
  try {
    db.exec('PRAGMA busy_timeout = 5000')
    db.exec('PRAGMA foreign_keys = ON')
    const repo = createSpacesRepo(db)
    const staleBefore = new Date(Date.now() - 15 * 60_000).toISOString()
    // 空闲维护只读，避免无效 UPDATE 竞争主库写锁。
    const stale = db.prepare(`SELECT 1 FROM parse_jobs WHERE status = 'running' AND claimed_at < ? LIMIT 1`).get(staleBefore)
    const requeued = stale ? repo.requeueStaleJobs(staleBefore, 3) : 0
    // 清理和文件清单使用同一截止时间，避免漏删跨过窗口边界的文件。
    const cutoff = new Date().toISOString()
    const expiring = db.prepare(
      `SELECT blob_path AS blobPath FROM space_documents
       WHERE deleted_at IS NOT NULL AND purge_after IS NOT NULL AND purge_after <= ?`,
    ).all(cutoff) as Array<{ blobPath: string }>
    let purged = 0
    if (expiring.length) {
      try {
        const { getLoadablePath } = require('sqlite-vec') as typeof sqliteVec
        db.loadExtension(getLoadablePath())
      }
      catch { /* 扩展不可用时沿用 FTS 清理 */ }
      purged = repo.purgeExpired(cutoff)
      for (const row of expiring) {
        if (row.blobPath) removeSpaceBlob(row.blobPath, dataDir)
      }
    }
    if (requeued > 0 || purged > 0) {
      console.log(`[spaces-gc] 恢复解析任务 ${requeued} 个，清理过期资料 ${purged} 份`)
    }
    // 回收会重新排队，清理会删除任务。仅在最终队列非空时加载解析服务。
    if (!db.prepare(`SELECT 1 FROM parse_jobs WHERE status = 'queued' LIMIT 1`).get()) return
  }
  finally {
    db.close()
  }
  try {
    await wake()
  }
  catch { /* 启动早期 manager 未就绪：下次 tick 再试 */ }
}

export default function spacesGcPlugin() {
  if (process.env.SPACES_GC_DISABLED === '1') return
  if (g.__awSpacesGcTimer) return
  const dataDir = ensureDataDir()

  const first = setTimeout(() => {
    void sweepOnce(dataDir).catch((err) => {
      console.error('[spaces-gc] 首轮维护失败:', err instanceof Error ? err.message : err)
    })
  }, 120_000)
  first.unref?.()

  const timer = setInterval(() => {
    void sweepOnce(dataDir).catch((err) => {
      console.error('[spaces-gc] 定时维护失败:', err instanceof Error ? err.message : err)
    })
  }, 24 * 3_600_000)
  timer.unref?.()
  g.__awSpacesGcTimer = timer
}
