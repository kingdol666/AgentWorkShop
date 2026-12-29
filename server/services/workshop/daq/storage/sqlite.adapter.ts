/**
 * SqliteTimeSeriesAdapter —— TsdbPort 的开发仿真实现。
 *
 * 无 Timescale 实例时的缺省后端:同一契约落在本地 SQLite(data/daq-timeseries.sqlite),
 * 结构与时序语义对齐(ts_ms 主键 + 节点索引、bucketMs 降采样用整除分桶聚合)。
 * 生产环境配置 DAQ_TSDB_URL 即切换 Timescale,业务代码零改动。
 */
import { createLogger } from '../../logger'
import { backupRegistry } from '../../db/backup-registry'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { ensureDataDir } from '@/shared/config/home.mjs'
import type { DaqQueryOpts, DaqSampleRow, TsdbPoint, TsdbPort } from './tsdb-port'
import { daqRuntimeSettings } from '../../settings'
import { archiveBeforeRetention, retentionArchiveEnabled } from '../../storage/maintenance'
import { consumeTsdbPersistedDirty } from './persisted-signal'

const log = createLogger('daq.tsdb.sqlite')

const DB_PATH = join(ensureDataDir(), 'daq-timeseries.sqlite')

/** 已持久化总量的进程内缓存：首次全表读一次，之后写入走增量、删除后对账 */
interface PersistedTotals {
  samples: number
  frames: number | null
  firstTsMs: number | null
  lastTsMs: number | null
}

export class SqliteTimeSeriesAdapter implements TsdbPort {
  readonly backend = 'sqlite-emulated'
  private db: DatabaseSync | null = null
  private retentionTimer: NodeJS.Timeout | null = null
  /** 同键不同值被丢弃的帧数(C6 可观测计数,不静默) */
  private correctionDropped = 0
  private sweepInflight: Promise<void> | null = null
  private persisted: PersistedTotals | null = null
  private persistedDirty = false
  private sampleDelta = 0
  private frameDelta = 0
  private maxWrittenTs: number | null = null
  private minWrittenTs: number | null = null

  constructor(private retentionEnabled = true) {}

  async init(): Promise<void> {
    this.db = new DatabaseSync(DB_PATH)
    // 主连接登记(备份 serialize 用)
    backupRegistry.register(DB_PATH, this.db)
    this.db.exec('PRAGMA journal_mode = WAL')
    this.db.exec('PRAGMA busy_timeout = 5000')
    // WAL + NORMAL:批写单事务一次 fsync,兼顾持久性与事件循环停顿
    this.db.exec('PRAGMA synchronous = NORMAL')
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS daq_samples (
        node_id TEXT    NOT NULL,
        ts_ms   INTEGER NOT NULL,
        value   REAL    NOT NULL,
        state   TEXT    NOT NULL DEFAULT 'ok',
        quality TEXT    NOT NULL DEFAULT 'good',
        line_id    TEXT,
        product_id TEXT,
        recipe_id  TEXT,
        run_id     TEXT,
        ingested_at INTEGER,
        PRIMARY KEY (node_id, ts_ms)
      );
    `)
    // 存量库迁移:先补打标列(幂等),再建依赖列的索引
    const cols = new Set((this.db.prepare('PRAGMA table_info(daq_samples)').all() as Array<{ name: string }>).map(c => c.name))
    if (!cols.has('quality')) this.db.exec('ALTER TABLE daq_samples ADD COLUMN quality TEXT NOT NULL DEFAULT \'good\'')
    if (!cols.has('line_id')) this.db.exec('ALTER TABLE daq_samples ADD COLUMN line_id TEXT')
    if (!cols.has('product_id')) this.db.exec('ALTER TABLE daq_samples ADD COLUMN product_id TEXT')
    if (!cols.has('recipe_id')) this.db.exec('ALTER TABLE daq_samples ADD COLUMN recipe_id TEXT')
    if (!cols.has('run_id')) this.db.exec('ALTER TABLE daq_samples ADD COLUMN run_id TEXT')
    // 到达时间(首次入库);旧行为 NULL = unknown,不得用于严格在线回放
    if (!cols.has('ingested_at')) this.db.exec('ALTER TABLE daq_samples ADD COLUMN ingested_at INTEGER')
    // 主键 (node_id, ts_ms) 已覆盖按节点前缀/时间范围的正反向扫描;移除同列重复二级索引,
    // 为新增的 ts_ms 索引抵消写放大(E3: 样本插入中位数退化需 ≤10%)。
    this.db.exec(`
      DROP INDEX IF EXISTS idx_daq_node_ts;
      DROP INDEX IF EXISTS idx_daq_page;
      CREATE INDEX IF NOT EXISTS idx_daq_tag ON daq_samples (product_id, recipe_id, ts_ms DESC);
      CREATE INDEX IF NOT EXISTS idx_daq_run ON daq_samples (run_id, ts_ms DESC);
      CREATE INDEX IF NOT EXISTS idx_daq_samples_ts ON daq_samples (ts_ms);
    `)
    // 帧表(v2:向量/图像;meta/metrics JSON 序列化 TEXT,与 Timescale 契约对齐)
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS daq_frames (
        node_id TEXT    NOT NULL,
        ts_ms   INTEGER NOT NULL,
        kind    TEXT    NOT NULL,
        template_key TEXT,
        device_binding_id TEXT,
        line_id TEXT, product_id TEXT, recipe_id TEXT, run_id TEXT,
        points  INTEGER NOT NULL DEFAULT 0,
        meta    TEXT    NOT NULL DEFAULT '{}',
        metrics TEXT    NOT NULL DEFAULT '{}',
        PRIMARY KEY (node_id, ts_ms)
      )
    `)
    // 主键 (node_id, ts_ms) 已覆盖按节点前缀与时间范围查询;移除重复的 node_ts 二级索引,
    // 为新增的 ts_ms 索引抵消写放大(E3: 帧插入中位数退化需 ≤10%)。
    this.db.exec('DROP INDEX IF EXISTS idx_daq_frames_node_ts')
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_daq_frames_ts ON daq_frames (ts_ms)')
    this.setRetentionEnabled(this.retentionEnabled)
  }

  /** 外置装配前的占位库和外置失联后的降级库不得清理内置采集历史。 */
  setRetentionEnabled(enabled: boolean): void {
    this.retentionEnabled = enabled
    if (!enabled) return this.sweepRetentionTimerStop()
    if (this.retentionTimer) return
    // 保留窗口:启动清一次 + 后台周期任务(30min,防长会话磁盘无限涨)。
    // 归档开启(默认)时先归档成功再删,过期样本不再被清理抢在归档之前直接删除(R69)。
    this.sweepRetention()
    this.retentionTimer = setInterval(() => this.sweepRetention(), 30 * 60_000)
    this.retentionTimer.unref?.()
  }

  /** 惰性自愈:占位适配器的浮空 init(未 await)若失败/未完成,读路径在此补初始化。
   *  没有它,查询会静默返回空(数据面 fail-open)—— 2026-10-24 真机验收抓到。 */
  private async ensureDb(): Promise<DatabaseSync> {
    if (!this.db) await this.init()
    return this.db!
  }

  async writeSamples(rows: DaqSampleRow[]): Promise<number | undefined> {
    if (rows.length === 0) return
    const db = await this.ensureDb()
    // 批内单事务:一次 fsync 落整批(逐行 run 会每行一次 WAL fsync,写放大)
    const ins = db.prepare(
      'INSERT OR IGNORE INTO daq_samples (node_id, ts_ms, value, state, quality, line_id, product_id, recipe_id, run_id, ingested_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    const existing = db.prepare('SELECT value, state, quality FROM daq_samples WHERE node_id = ? AND ts_ms = ?')
    const now = Date.now()
    let inserted = 0
    let maxTs = 0
    let minTs = Number.POSITIVE_INFINITY
    db.exec('BEGIN')
    try {
      for (const r of rows) {
        const res = ins.run(r.nodeId, r.tsMs, r.value, r.state, r.quality ?? 'good', r.lineId ?? null, r.productId ?? null, r.recipeId ?? null, r.runId ?? null, r.ingestedAt ?? now)
        if (Number(res.changes) > 0) {
          inserted++
          if (r.tsMs > maxTs) maxTs = r.tsMs
          if (r.tsMs < minTs) minTs = r.tsMs
          continue
        }
        // 首写胜出:同键二次写入被忽略。若值/状态不同,计数使丢弃可观测(不静默更正)。
        const prev = existing.get(r.nodeId, r.tsMs) as { value: number, state: string } | undefined
        if (prev && (Math.abs(Number(prev.value) - Number(r.value)) > 1e-9 || String(prev.state) !== String(r.state))) {
          this.correctionDropped++
        }
      }
      db.exec('COMMIT')
    }
    catch (err) {
      try {
        db.exec('ROLLBACK')
      }
      catch { /* 事务已终结 */ }
      throw err
    }
    // 已持久化总量走增量(真实入库行数,而非请求行数)
    this.sampleDelta += inserted
    if (inserted > 0) {
      this.maxWrittenTs = this.maxWrittenTs === null ? maxTs : Math.max(this.maxWrittenTs, maxTs)
      this.minWrittenTs = this.minWrittenTs === null ? minTs : Math.min(this.minWrittenTs, minTs)
    }
    return inserted
  }

  stats(): import('./tsdb-port').TsdbStats {
    return { correctionDropped: this.correctionDropped }
  }

  /**
   * 已持久化样本/帧总量(跨进程重启累计):重启后从旧数据恢复而不是从 0 开始。
   * 首次全表读一次建立基线;之后写入走增量、删除(本进程清理或其它连接归档)后对账一次,
   * 不再每 30s 全表 COUNT——R57 规模(数百万行)的库上那会变成周期性事件循环停顿。
   */
  async persistedStats(): Promise<import('./tsdb-port').TsdbPersistedStats> {
    const db = await this.ensureDb()
    if (consumeTsdbPersistedDirty()) this.persistedDirty = true
    if (!this.persisted || this.persistedDirty || (this.sampleDelta > 0 && this.persisted.firstTsMs === null)) {
      const s = db.prepare('SELECT COUNT(*) AS c, MIN(ts_ms) AS mn, MAX(ts_ms) AS mx FROM daq_samples')
        .get() as { c: number, mn: number | null, mx: number | null }
      let totalFrames: number | null = null
      try {
        const f = db.prepare('SELECT COUNT(*) AS c FROM daq_frames').get() as { c: number } | undefined
        totalFrames = Number(f?.c ?? 0)
      }
      catch { /* 旧库无帧表 → null(不回退报错) */ }
      this.persisted = {
        samples: Number(s.c ?? 0),
        frames: totalFrames,
        firstTsMs: s.mn == null ? null : Number(s.mn),
        lastTsMs: s.mx == null ? null : Number(s.mx),
      }
      this.sampleDelta = 0
      this.frameDelta = 0
      this.persistedDirty = false
      this.maxWrittenTs = null
      this.minWrittenTs = null
    }
    else {
      this.persisted.samples = Math.max(0, this.persisted.samples + this.sampleDelta)
      this.sampleDelta = 0
      if (this.persisted.frames !== null) this.persisted.frames = Math.max(0, this.persisted.frames + this.frameDelta)
      this.frameDelta = 0
      if (this.maxWrittenTs !== null && (this.persisted.lastTsMs === null || this.maxWrittenTs > this.persisted.lastTsMs)) this.persisted.lastTsMs = this.maxWrittenTs
      if (this.minWrittenTs !== null && (this.persisted.firstTsMs === null || this.minWrittenTs < this.persisted.firstTsMs)) this.persisted.firstTsMs = this.minWrittenTs
      this.maxWrittenTs = null
      this.minWrittenTs = null
    }
    const p = this.persisted
    return {
      totalSamples: p.samples,
      firstTsMs: p.firstTsMs,
      lastTsMs: p.lastTsMs,
      totalFrames: p.frames,
    }
  }

  async query(nodeId: string, opts: DaqQueryOpts): Promise<TsdbPoint[]> {
    if (!this.db) await this.init()
    const db = this.db as DatabaseSync
    const limit = Math.max(1, Math.min(opts.limit ?? 500, 5000))
    const from = opts.fromMs ?? 0
    const to = opts.toMs ?? Date.now()
    if (opts.bucketMs && opts.bucketMs >= 100) {
      // 桶宽是服务端 clamp 后的整数(Number.isInteger 由调用方保证);必须内插:
      // node:sqlite 把整数值参数绑为 REAL 时 ts_ms/:b 走浮点除,同桶样本得到互不
      // 相同的浮点桶键,GROUP BY 塌不了(输出≈原始点)。整数字面量保证整数除法。
      const bucket = Math.round(Number(opts.bucketMs))
      const rows = db.prepare(`
        SELECT (ts_ms / ${bucket}) * ${bucket} AS b_at,
               AVG(value) AS avg, MIN(value) AS min, MAX(value) AS max, COUNT(*) AS cnt
        FROM daq_samples
        WHERE node_id = :id AND ts_ms >= :from AND ts_ms <= :to
        GROUP BY b_at ORDER BY b_at ASC LIMIT :lim
      `).all({ ':id': nodeId, ':from': from, ':to': to, ':lim': limit }) as Array<{ b_at: number, avg: number, min: number, max: number, cnt: number }>
      return rows.map(r => ({ at: Number(r.b_at), avg: r.avg, min: r.min, max: r.max, cnt: Number(r.cnt) }))
    }
    const rows = db.prepare(`
      SELECT ts_ms, value, state, quality FROM daq_samples
      WHERE node_id = :id AND ts_ms >= :from AND ts_ms <= :to
      ORDER BY ts_ms ASC LIMIT :lim
    `).all({ ':id': nodeId, ':from': from, ':to': to, ':lim': limit }) as Array<{ ts_ms: number, value: number, state: string, quality: string }>
    return rows.map(r => ({ at: Number(r.ts_ms), value: Number(r.value), state: String(r.state), quality: String(r.quality) }))
  }

  async queryTagged(q: import('./tsdb-port').TsdbTagQuery): Promise<Map<string, import('./tsdb-port').TsdbPoint[]>> {
    if (!this.db) await this.init()
    const db = this.db as DatabaseSync
    const out = new Map<string, import('./tsdb-port').TsdbPoint[]>()
    const where: string[] = []
    const params: Array<string | number> = []
    if (q.lineId) {
      where.push('line_id = ?')
      params.push(q.lineId)
    }
    if (q.productId) {
      where.push('product_id = ?')
      params.push(q.productId)
    }
    if (q.recipeId) {
      where.push('recipe_id = ?')
      params.push(q.recipeId)
    }
    if (q.runId) {
      where.push('run_id = ?')
      params.push(q.runId)
    }
    if (q.nodeIds?.length) {
      where.push(`node_id IN (${q.nodeIds.map(() => '?').join(',')})`)
      params.push(...q.nodeIds)
    }
    where.push('ts_ms >= ?')
    params.push(q.fromMs ?? 0)
    where.push('ts_ms <= ?')
    params.push(q.toMs ?? Date.now())
    const limit = Math.max(1, Math.min(q.limit ?? 2000, 1_000_000))
    // limit 语义 = nodeIds 集合总量(端口契约,与 timescale.adapter 一致);多节点
    // 查询需要"每节点配额"语义时,由服务层逐节点调用(nodeIds:[单个] 时两者等价)。
    if (q.bucketMs && q.bucketMs >= 100) {
      // 桶宽内插(整数,同 query():绑定参数会走 REAL 浮点除,塌不了桶)
      const bucket = Math.round(Number(q.bucketMs))
      const rows2 = (db.prepare(`
        SELECT node_id, (ts_ms / ${bucket}) * ${bucket} AS b_at, AVG(value) AS avg, MIN(value) AS min, MAX(value) AS max, COUNT(*) AS cnt
        FROM daq_samples WHERE ${where.join(' AND ')}
        GROUP BY node_id, b_at ORDER BY b_at ASC LIMIT ?
      `).all(...params, limit)) as Array<{ node_id: string, b_at: number, avg: number, min: number, max: number, cnt: number }>
      for (const r of rows2) {
        const list = out.get(r.node_id) ?? []
        list.push({ at: Number(r.b_at), avg: r.avg, min: r.min, max: r.max, cnt: Number(r.cnt) })
        out.set(r.node_id, list)
      }
      return out
    }
    const rows = (db.prepare(`
      SELECT node_id, ts_ms, value, state, ingested_at, quality FROM daq_samples WHERE ${where.join(' AND ')}
      ORDER BY ts_ms ASC LIMIT ?
    `).all(...params, limit)) as Array<{ node_id: string, ts_ms: number, value: number, state: string, quality?: string | null, ingested_at: number | null }>
    for (const r of rows) {
      const list = out.get(r.node_id) ?? []
      // state 必须真实返回:C5 修复前恒 undefined,cleanPoints 的坏点过滤是空操作。
      list.push({ at: Number(r.ts_ms), value: Number(r.value), state: String(r.state ?? 'ok'), ...(r.quality == null ? {} : { quality: String(r.quality) }), ...(r.ingested_at == null ? {} : { ingestedAt: Number(r.ingested_at) }) })
      out.set(r.node_id, list)
    }
    return out
  }

  /**
   * 逐节点 raw 分页(新增;C7):稳定 ASC、游标严格大于、每页限额、无漏无重。
   * 2026-10-29:支持批次标签等值过滤(参数 NULL 即不过滤该列;提供值即等值,
   * 天然排除未打标 NULL 行)——与 timescale.adapter 同契约(全静态参数化 SQL)。
   */
  async queryTaggedPage(nodeId: string, q: import('./tsdb-port').TsdbPageQuery = {}): Promise<import('./tsdb-port').TsdbPage> {
    if (!this.db) await this.init()
    const db = this.db as DatabaseSync
    const limit = Math.max(1, Math.min(q.limit ?? 5000, 500_000))
    const from = Math.max(q.fromMs ?? 0, (q.afterTs ?? -1) + 1)
    const to = q.toMs ?? Date.now()
    const withState = q.withState !== false
    const tagOf = (v: string | undefined): string | null => (v != null && String(v).trim() !== '' ? String(v) : null)
    const rows = (withState
      ? db.prepare(`
          SELECT ts_ms, value, state, ingested_at FROM daq_samples
          WHERE node_id = ? AND ts_ms >= ? AND ts_ms <= ?
            AND (? IS NULL OR line_id = ?)
            AND (? IS NULL OR product_id = ?)
            AND (? IS NULL OR recipe_id = ?)
            AND (? IS NULL OR run_id = ?)
          ORDER BY ts_ms ASC LIMIT ?
        `).all(nodeId, from, to, tagOf(q.lineId), tagOf(q.lineId), tagOf(q.productId), tagOf(q.productId), tagOf(q.recipeId), tagOf(q.recipeId), tagOf(q.runId), tagOf(q.runId), limit)
      : db.prepare(`
          SELECT ts_ms, value, ingested_at FROM daq_samples
          WHERE node_id = ? AND ts_ms >= ? AND ts_ms <= ?
            AND (? IS NULL OR line_id = ?)
            AND (? IS NULL OR product_id = ?)
            AND (? IS NULL OR recipe_id = ?)
            AND (? IS NULL OR run_id = ?)
          ORDER BY ts_ms ASC LIMIT ?
        `).all(nodeId, from, to, tagOf(q.lineId), tagOf(q.lineId), tagOf(q.productId), tagOf(q.productId), tagOf(q.recipeId), tagOf(q.recipeId), tagOf(q.runId), tagOf(q.runId), limit)) as Array<{ ts_ms: number, value: number, state?: string, quality?: string, ingested_at?: number | null }>
    const points = rows.map(r => ({
      at: Number(r.ts_ms),
      value: Number(r.value),
      ...(withState ? { state: String(r.state ?? 'ok') } : {}),
      ...(r.ingested_at == null ? {} : { ingestedAt: Number(r.ingested_at) }),
    }))
    const done = points.length < limit
    return { nodeId, points, nextCursor: done ? null : points[points.length - 1]?.at ?? null, done }
  }

  async latest(nodeIds?: string[]): Promise<Map<string, DaqSampleRow>> {
    if (!this.db) await this.init()
    const db = this.db as DatabaseSync
    const out = new Map<string, DaqSampleRow>()
    // R57 性能修复:调用方传入目标节点时，逐节点命中 idx_daq_node_ts 索引取最新一条，
    // 避免 4.7M 行大表上每次查询都执行全表 GROUP BY（实测 18-38s 阻塞事件循环）。
    if (nodeIds && nodeIds.length > 0) {
      const stmt = db.prepare(
        'SELECT ts_ms, value, state, quality, ingested_at FROM daq_samples WHERE node_id = ? ORDER BY ts_ms DESC LIMIT 1',
      )
      for (const nodeId of nodeIds) {
        const r = stmt.get(nodeId) as { ts_ms: number, value: number, state: string, quality?: string | null, ingested_at: number | null } | undefined
        if (!r) continue
        out.set(nodeId, {
          nodeId, tsMs: Number(r.ts_ms), value: Number(r.value), state: String(r.state),
          ...(r.quality == null ? {} : { quality: String(r.quality) }),
          ...(r.ingested_at == null ? {} : { ingestedAt: Number(r.ingested_at) }),
        })
      }
      return out
    }
    // 兼容旧调用:仍返回全部节点最新值(工具路径已改为显式传 nodeIds)。
    // SQLite 裸列保证:GROUP BY + MAX() 时裸列取自 max 所在行(命中 idx_daq_node_ts,免相关子查询)
    const rows = db.prepare(`
      SELECT node_id, MAX(ts_ms) AS ts_ms, value, state, ingested_at FROM daq_samples GROUP BY node_id
    `).all() as Array<{ node_id: string, ts_ms: number, value: number, state: string, ingested_at: number | null }>
    for (const r of rows) {
      out.set(r.node_id, {
        nodeId: r.node_id, tsMs: Number(r.ts_ms), value: Number(r.value), state: String(r.state),
        ...(r.ingested_at == null ? {} : { ingestedAt: Number(r.ingested_at) }),
      })
    }
    return out
  }

  // ===== 帧(daq_frames;与 Timescale 同契约)=====

  async writeFrames(rows: import('./tsdb-port').DaqFrameRow[]): Promise<number | undefined> {
    if (rows.length === 0) return
    const db = await this.ensureDb()
    const ins = db.prepare(
      'INSERT OR IGNORE INTO daq_frames (node_id, ts_ms, kind, template_key, device_binding_id, line_id, product_id, recipe_id, run_id, points, meta, metrics) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    db.exec('BEGIN')
    let inserted = 0
    try {
      for (const r of rows) {
        const res = ins.run(r.nodeId, r.tsMs, r.kind, r.templateKey ?? null, r.deviceBindingId ?? null, r.lineId ?? null, r.productId ?? null, r.recipeId ?? null, r.runId ?? null, r.points, JSON.stringify(r.meta ?? {}), JSON.stringify(r.metrics ?? {}))
        if (Number(res.changes) > 0) inserted++
      }
      db.exec('COMMIT')
    }
    catch (err) {
      try {
        db.exec('ROLLBACK')
      }
      catch { /* 事务已终结 */ }
      throw err
    }
    this.frameDelta += inserted
    return inserted
  }

  async queryFrames(nodeId: string, opts: import('./tsdb-port').DaqFrameQueryOpts): Promise<import('./tsdb-port').DaqFrameRecord[]> {
    if (!this.db) await this.init()
    const db = this.db as DatabaseSync
    const limit = Math.max(1, Math.min(opts.limit ?? 100, 1000))
    const rows = db.prepare(`
      SELECT ts_ms, kind, meta, metrics, device_binding_id, line_id, product_id, recipe_id, run_id
      FROM daq_frames
      WHERE node_id = :id AND (:kind IS NULL OR kind = :kind) AND ts_ms >= :from AND ts_ms <= :to
        AND (:line IS NULL OR COALESCE(line_id, '') = :line)
      ORDER BY ts_ms DESC LIMIT :lim
    `).all({
      ':id': nodeId,
      ':line': opts.lineId ?? null,
      ':kind': opts.kind ?? null,
      ':from': opts.fromMs ?? 0,
      ':to': opts.toMs ?? Date.now(),
      ':lim': limit,
    }) as Array<{ ts_ms: number, kind: string, meta: string, metrics: string, device_binding_id: string | null, line_id: string | null, product_id: string | null, recipe_id: string | null, run_id: string | null }>
    return rows.map(r => ({
      at: Number(r.ts_ms),
      kind: String(r.kind) as 'vector' | 'image',
      points: r.kind === 'vector' ? pointsFromMeta(asObject(r.meta)) : undefined,
      metrics: asObject(r.metrics) as Record<string, number>,
      meta: asObject(r.meta),
      deviceBindingId: r.device_binding_id,
      lineId: r.line_id,
      productId: r.product_id,
      recipeId: r.recipe_id,
      runId: r.run_id,
    }))
  }

  async queryTaggedFrames(nodeId: string, opts: import('./tsdb-port').DaqFrameQueryOpts & { lineId: string, productId: string }): Promise<import('./tsdb-port').DaqFrameRecord[]> {
    if (!this.db) await this.init()
    const db = this.db as DatabaseSync
    const limit = Math.max(1, Math.min(opts.limit ?? 100, 1000))
    const rows = db.prepare(`
      SELECT ts_ms, kind, meta, metrics, device_binding_id, line_id, product_id, recipe_id, run_id
      FROM daq_frames
      WHERE node_id = :id AND line_id = :line AND product_id = :product
        AND (:kind IS NULL OR kind = :kind) AND ts_ms >= :from AND ts_ms <= :to
      ORDER BY ts_ms DESC LIMIT :lim
    `).all({
      ':id': nodeId,
      ':line': opts.lineId,
      ':product': opts.productId,
      ':kind': opts.kind ?? null,
      ':from': opts.fromMs ?? 0,
      ':to': opts.toMs ?? Date.now(),
      ':lim': limit,
    }) as Array<{ ts_ms: number, kind: string, meta: string, metrics: string, device_binding_id: string | null, line_id: string | null, product_id: string | null, recipe_id: string | null, run_id: string | null }>
    return rows.map(r => ({
      at: Number(r.ts_ms),
      kind: String(r.kind) as 'vector' | 'image',
      points: r.kind === 'vector' ? pointsFromMeta(asObject(r.meta)) : undefined,
      metrics: asObject(r.metrics) as Record<string, number>,
      meta: asObject(r.meta),
      deviceBindingId: r.device_binding_id,
      lineId: r.line_id,
      productId: r.product_id,
      recipeId: r.recipe_id,
      runId: r.run_id,
    }))
  }

  /** 保留期清理入口(启动 + 每 30min);同一时刻只跑一轮,返回可等待的 Promise */
  retentionSweepNow(): Promise<void> {
    if (!this.retentionEnabled) return Promise.resolve()
    if (this.sweepInflight) return this.sweepInflight
    this.sweepInflight = this.runRetentionSweep()
      .catch(err => log.error('[daq-tsdb] 保留期清理失败:', err instanceof Error ? err.message : err))
      .finally(() => {
        this.sweepInflight = null
      })
    return this.sweepInflight
  }

  private sweepRetention(): void {
    void this.retentionSweepNow()
  }

  /**
   * 归档开启(storage.archiveAfterDays > 0,默认):先把「完整早于保留截止」的 UTC 日归档成功,
   * 再由归档器删除;归档失败的日留在热库等下一轮——过期数据不再被清理抢在归档前静默删除。
   * 归档关闭:维持原语义,按保留期直接分批删除(此分支不含 await,启动清理仍同步完成)。
   * C6:迟到但新鲜的点不能被事件时间误删——样本需要 ts_ms 与 ingested_at 都过期才算过期(归档与直接删除同口径)。
   */
  private async runRetentionSweep(): Promise<void> {
    const db = this.db
    if (!db) return
    const now = Date.now()
    const runtimeSettings = daqRuntimeSettings()
    const sampleRetentionH = runtimeSettings.tsRetentionH
    const samplesCutoff = now - sampleRetentionH * 3600_000
    const framesCutoff = now - runtimeSettings.frameRetentionH * 3600_000
    if (retentionArchiveEnabled()) {
      const archive = await archiveBeforeRetention({ samplesCutoffMs: samplesCutoff, framesCutoffMs: framesCutoff }, db)
      if (!archive.ok) {
        log.error(`[daq-tsdb] 保留期归档失败,过期数据暂不删除(下一轮重试): ${archive.error ?? 'unknown'}`)
      }
      else if (archive.deleted > 0) {
        log.info(`[daq-tsdb] 保留期归档 ${archive.days} 个日块 ${archive.deleted} 行(样本保留 ${sampleRetentionH}h)`)
        this.persistedDirty = true
      }
      return
    }
    try {
      let removed = 0
      for (;;) {
        const r = db.prepare(
          `DELETE FROM daq_samples WHERE rowid IN (
             SELECT rowid FROM daq_samples
             WHERE ts_ms < ? AND (ingested_at IS NULL OR ingested_at < ?)
             LIMIT 5000
           )`,
        ).run(samplesCutoff, samplesCutoff)
        removed += Number(r.changes)
        if (Number(r.changes) < 5000) break
      }
      if (removed > 0) log.info(`[daq-tsdb] 保留期清理 ${removed} 行(>${sampleRetentionH}h)`)
      if (removed > 0) this.persistedDirty = true
    }
    catch (err) {
      log.error('[daq-tsdb] 保留期清理失败:', err instanceof Error ? err.message : err)
    }
    try {
      const r = db.prepare('DELETE FROM daq_frames WHERE ts_ms < ?').run(framesCutoff)
      if (Number(r.changes) > 0) this.persistedDirty = true
    }
    catch (err) {
      log.error('[daq-tsdb] 帧保留期清理失败:', err instanceof Error ? err.message : err)
    }
  }

  close(): Promise<void> | void {
    this.sweepRetentionTimerStop()
    this.db?.close()
    this.db = null
  }

  private sweepRetentionTimerStop(): void {
    if (this.retentionTimer) {
      clearInterval(this.retentionTimer)
      this.retentionTimer = null
    }
  }
}

/** 向量点列从 meta JSON 还原(非数组/越界防御) */
function pointsFromMeta(meta: Record<string, unknown>): number[] | undefined {
  const p = meta.points
  if (!Array.isArray(p) || p.length === 0 || p.length > 4096) return undefined
  return p.every(x => Number.isFinite(Number(x))) ? p.map(Number) : undefined
}

function asObject(v: unknown): Record<string, unknown> {
  if (typeof v === 'string') {
    try {
      return JSON.parse(v) as Record<string, unknown>
    }
    catch {
      return {}
    }
  }
  return (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
}
