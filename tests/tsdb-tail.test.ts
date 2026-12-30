/**
 * 实时窗口取数(tail)契约单测 —— 2026-10-27 MQTT 审计配套回归锁。
 *
 * 病根:query()/queryTagged() 的 limit 截断的是窗口**最旧**段(导出/AML 历史链路的既定
 * 契约)。实时面(/samples、daq_query、EDA)直接复用同一调用,窗口超 limit 时"最新"
 * 实为最旧段 —— 20 分钟窗口 limit=1 返回 20 分钟前的点,Agent 却当作当前值。
 *
 * 锁定的行为:
 *  ① 桶窗口被 limit 截断 → 返回**末尾** limit 个桶(仍严格升序);
 *  ② 未截断(桶数 ≤ limit) → 原样返回,不丢稀疏段;
 *  ③ 稀疏数据(桶间有空洞) → 仍取末尾 limit 个非空桶;
 *  ④ 多节点 queryTaggedLatest → 每节点各取末尾 limit 个;
 *  ⑤ 旧契约(query 默认)不变:窗口超 limit 仍返回最旧段(导出/训练集依赖)。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-tsdb-tail-test-'))
delete process.env.AW_BENCH_MODE

const { SqliteTimeSeriesAdapter } = await import('../server/services/workshop/daq/storage/sqlite.adapter')
const { queryLatest, queryTaggedLatest, freshnessOf } = await import('../server/services/workshop/daq/storage/latest-window')

const BASE = 1_700_000_000_000

test('Timescale 历史与原始段拼接:同产线、源桶无重叠、同一展示桶合计极值和权重', async (t) => {
  const { TimescaleRollupStore } = await import('../server/services/workshop/daq/storage/timescale-rollup')
  const store = new TimescaleRollupStore('', { retentionH: 1, frameRetentionH: 1, minuteRetentionH: 720, hourRetentionH: 0 })
  const start = Math.floor(BASE / 300_000) * 300_000
  t.mock.method(Date, 'now', () => start + 3_600_000 + 75_000)
  const bucket = new Date(start)
  const boundary = new Date(start + 120_000).toISOString()
  // SQL 契约替身:保留边界落在第 2 分钟中间,该分钟已完整聚合。
  const query = async (sql: string, params: unknown[]) => {
    if (sql.includes('FROM daq_rollup')) {
      assert.match(sql, /line_id = \$10/)
      assert.match(sql, /ts < \$5/)
      assert.equal(params[9], 'ln-film')
      assert.equal(params[4], boundary)
      return { rows: [{ b_at: bucket, avg_v: 119.5, min_v: 12.7, max_v: 224.6, cnt_v: 3, last_ts: new Date(start + 60_000) }] }
    }
    assert.match(sql, /FROM daq_samples/)
    assert.equal(params[8], 'ln-film')
    assert.equal(params[2], boundary)
    return { rows: [{ b_at: bucket, avg_v: 81.5, min_v: 81.5, max_v: 81.5, cnt_v: 1 }] }
  }
  Object.assign(store, { loaded: true, pool: { query } })
  const result = await store.queryHistory('n-film', { lineId: 'ln-film', fromMs: start, toMs: start + 200_000, bucketMs: 300_000 })
  assert.equal(result.resolution, 'mixed')
  assert.deepEqual(result.points, [{ at: start, cnt: 4, avg: 110, min: 12.7, max: 224.6 }])
})

test('节点换线后,原始和末桶查询都仅使用指定产线,排除无标签样本', async () => {
  const a = new SqliteTimeSeriesAdapter()
  await a.init()
  const nodeId = 'n-rebound'
  await a.writeSamples(['new', 'old', null, 'new', 'old'].map((lineId, i) => ({
    nodeId, lineId, tsMs: BASE + i * 500, value: i, state: 'ok',
  })))
  const opts = { fromMs: BASE, toMs: BASE + 3000, lineId: 'new' }
  const raw = await queryLatest(a, nodeId, opts)
  assert.deepEqual(raw.map(p => p.value), [0, 3])
  const pts = await queryLatest(a, nodeId, { ...opts, bucketMs: 1000, limit: 1 })
  assert.equal(pts.length, 1)
  assert.equal(pts[0]!.cnt, 1)
  assert.equal(pts[0]!.avg, 3)
  assert.deepEqual(await queryLatest(a, nodeId, { ...opts, lineId: 'absent' }), [])
  await assert.rejects(queryLatest(a, nodeId, { ...opts, lineId: '' }), /lineId/)
})

test('稀疏末段命中限额时,从完整桶起点保留较早的尖峰', async () => {
  const a = new SqliteTimeSeriesAdapter()
  await a.init()
  const nodeId = 'n-edge'
  await a.writeSamples([100, 800, 3500].map((ms, i) => ({
    nodeId, lineId: 'ln-edge', tsMs: BASE + ms, value: i ? 120 : 224.6, state: 'ok',
  })))
  const opts = { fromMs: BASE - 2000, toMs: BASE + 4500, bucketMs: 1000, limit: 2 }
  const pts = await queryLatest(a, nodeId, opts)
  const tagged = await queryTaggedLatest(a, { ...opts, nodeIds: [nodeId], lineId: 'ln-edge' })
  for (const result of [pts, tagged.get(nodeId)!]) {
    assert.equal(result[0]!.cnt, 2)
    assert.equal(result[0]!.max, 224.6)
  }
  const clipped = await queryLatest(a, nodeId, { ...opts, fromMs: BASE + 500 })
  assert.equal(clipped[0]!.max, 120, '显式时间窗之外的尖峰不可引入')
})

test('tail:桶窗口超 limit 时返回末尾 limit 个桶(升序)', async () => {
  const a = new SqliteTimeSeriesAdapter()
  await a.init()
  // 12 个 1s 样本,2s 桶 → 6 个桶;limit=2 应取最后两个桶(值 10/11)
  await a.writeSamples(Array.from({ length: 12 }, (_, i) => ({ nodeId: 'n-tail', tsMs: BASE + i * 1000, value: i, state: 'ok' })))
  const pts = await queryLatest(a, 'n-tail', { fromMs: BASE - 1, toMs: BASE + 60_000, bucketMs: 2000, limit: 2 })
  assert.equal(pts.length, 2)
  assert.ok(pts[0]!.at < pts[1]!.at, '仍严格升序')
  assert.equal(pts[0]!.avg, 8.5, '倒数第二个桶 = (8+9)/2')
  assert.equal(pts[1]!.avg, 10.5, '最后一个桶 = (10+11)/2')
  assert.equal(pts[1]!.cnt, 2)
})

test('tail:桶数 ≤ limit 时原样全量返回(稀疏窗口不丢历史段)', async () => {
  const a = new SqliteTimeSeriesAdapter()
  await a.init()
  await a.writeSamples(Array.from({ length: 4 }, (_, i) => ({ nodeId: 'n-few', tsMs: BASE + i * 10_000, value: i, state: 'ok' })))
  const pts = await queryLatest(a, 'n-few', { fromMs: BASE - 1, toMs: BASE + 60_000, bucketMs: 2000, limit: 100 })
  assert.equal(pts.length, 4)
  assert.deepEqual(pts.map(p => p.avg), [0, 1, 2, 3])
})

test('tail:桶间有空洞时仍取末尾 limit 个非空桶', async () => {
  const a = new SqliteTimeSeriesAdapter()
  await a.init()
  // 只有 3 个相距很远的非空桶(中间大段无数据);limit=2 必须取最后两个桶,
  // 不能因为「最后 2s 窗口内只有 1 个桶」而少返回。
  const rows = [
    { nodeId: 'n-gap', tsMs: BASE, value: 1, state: 'ok' },
    { nodeId: 'n-gap', tsMs: BASE + 3_600_000, value: 2, state: 'ok' },
    { nodeId: 'n-gap', tsMs: BASE + 7_200_000, value: 3, state: 'ok' },
  ]
  await a.writeSamples(rows)
  const pts = await queryLatest(a, 'n-gap', { fromMs: BASE - 1, toMs: BASE + 7_200_000 + 1, bucketMs: 1000, limit: 2 })
  assert.equal(pts.length, 2)
  assert.deepEqual(pts.map(p => p.avg), [2, 3])
})

test('tail:limit=1 返回窗口内最后一个桶(不是最旧)', async () => {
  const a = new SqliteTimeSeriesAdapter()
  await a.init()
  await a.writeSamples(Array.from({ length: 10 }, (_, i) => ({ nodeId: 'n-one', tsMs: BASE + i * 1000, value: i, state: 'ok' })))
  const pts = await queryLatest(a, 'n-one', { fromMs: BASE - 1, toMs: BASE + 60_000, bucketMs: 1000, limit: 1 })
  assert.equal(pts.length, 1)
  assert.equal(pts[0]!.avg, 9)
})

test('tail:多节点每节点各取末尾 limit 个(queryTaggedLatest)', async () => {
  const a = new SqliteTimeSeriesAdapter()
  await a.init()
  await a.writeSamples([
    ...Array.from({ length: 6 }, (_, i) => ({ nodeId: 'n-a', tsMs: BASE + i * 1000, value: i, state: 'ok' })),
    ...Array.from({ length: 6 }, (_, i) => ({ nodeId: 'n-b', tsMs: BASE + i * 1000, value: 100 + i, state: 'ok' })),
  ])
  const m = await queryTaggedLatest(a, { nodeIds: ['n-a', 'n-b'], fromMs: BASE - 1, toMs: BASE + 60_000, bucketMs: 2000, limit: 2 })
  // 每节点 3 个桶:0/2/4s。末尾两个桶 = (2,3) 与 (4,5)
  assert.deepEqual(m.get('n-a')!.map(p => p.avg), [2.5, 4.5])
  assert.deepEqual(m.get('n-b')!.map(p => p.avg), [102.5, 104.5])
})

test('旧契约不变:query() 默认仍取窗口最旧段(导出/训练集依赖)', async () => {
  const a = new SqliteTimeSeriesAdapter()
  await a.init()
  await a.writeSamples(Array.from({ length: 12 }, (_, i) => ({ nodeId: 'n-old', tsMs: BASE + i * 1000, value: i, state: 'ok' })))
  const pts = await a.query('n-old', { fromMs: BASE - 1, toMs: BASE + 60_000, bucketMs: 2000, limit: 2 })
  assert.deepEqual(pts.map(p => p.avg), [0.5, 2.5])
})

test('freshnessOf:返回最后一点的时间与滞后', async () => {
  const pts = [{ at: 1000, avg: 1 }, { at: 5000, avg: 2 }]
  const f = freshnessOf(pts, 8000)
  assert.equal(f.latestAt, 5000)
  assert.equal(f.ageMs, 3000)
  assert.equal(freshnessOf([], 8000).latestAt, null)
})

test('tail:from 缺省(UI 趋势路径)也必须取最新段,不能退化为 epoch 级旧段', async () => {
  const a = new SqliteTimeSeriesAdapter()
  await a.init()
  const n = 20_000
  // 分批写,避免单事务过大
  for (let off = 0; off < n; off += 5000) {
    await a.writeSamples(Array.from({ length: Math.min(5000, n - off) }, (_, i) => ({
      nodeId: 'n-unbounded', tsMs: BASE + (off + i) * 1000, value: off + i, state: 'ok',
    })))
  }
  const to = BASE + n * 1000
  const one = await queryLatest(a, 'n-unbounded', { toMs: to, bucketMs: 1000, limit: 1 })
  assert.equal(one.length, 1)
  assert.equal(one[0]!.avg, n - 1, 'limit=1 必须是最新桶')
  const many = await queryLatest(a, 'n-unbounded', { toMs: to, bucketMs: 1000, limit: 400 })
  assert.equal(many.length, 400)
  assert.equal(many[0]!.avg, n - 400, '末尾 400 个桶的起点')
  assert.equal(many[many.length - 1]!.avg, n - 1, '末元素=最新')
})

test('tail:limit=5000(适配器单次行数上限)仍能取到最新桶', async () => {
  const a = new SqliteTimeSeriesAdapter()
  await a.init()
  const n = 6000
  await a.writeSamples(Array.from({ length: n }, (_, i) => ({ nodeId: 'n-cap', tsMs: BASE + i * 1000, value: i, state: 'ok' })))
  const pts = await queryLatest(a, 'n-cap', { fromMs: BASE - 1, toMs: BASE + n * 1000, bucketMs: 1000, limit: 5000 })
  assert.equal(pts.length, 5000)
  assert.equal(pts[0]!.avg, n - 5000)
  assert.equal(pts[pts.length - 1]!.avg, n - 1, '不能因 5000 行上限丢掉最新桶')
})

test('tail:from 缺省 + 稀疏数据仍取末尾 limit 个非空桶', async () => {
  const a = new SqliteTimeSeriesAdapter()
  await a.init()
  await a.writeSamples([
    { nodeId: 'n-sparse', tsMs: BASE, value: 1, state: 'ok' },
    { nodeId: 'n-sparse', tsMs: BASE + 3_600_000, value: 2, state: 'ok' },
    { nodeId: 'n-sparse', tsMs: BASE + 7_200_000, value: 3, state: 'ok' },
  ])
  const pts = await queryLatest(a, 'n-sparse', { toMs: BASE + 7_200_001, bucketMs: 1000, limit: 2 })
  assert.deepEqual(pts.map(p => p.avg), [2, 3])
})
