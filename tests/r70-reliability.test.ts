import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-r70-reliability-'))
delete process.env.DAQ_TSDB_URL
delete process.env.AW_BENCH_MODE

const { openWorkshopDb } = await import('../server/services/workshop/db/database')
const { configureAmlRuntime } = await import('../server/services/workshop/aml/runtime')
const { getDcwController } = await import('../server/services/workshop/dcw/dcw-controller')
const { recordWriteIntent, markWriteDispatched, settleWriteAttempt } = await import('../server/services/workshop/dcw/write-attempt-ledger')
const { SqliteTimeSeriesAdapter } = await import('../server/services/workshop/daq/storage/sqlite.adapter')
const { setActiveLineRun, clearActiveLineRun, bumpTaggedSamples, countPersistedRunSamples, getActiveLineRun } = await import('../server/services/workshop/dcw/line-run')
const { getDcwLineRepo } = await import('../server/services/workshop/dcw/dcw-line.repo')
const { getDcwProductRepo } = await import('../server/services/workshop/dcw/dcw-product.repo')
const { getDcwNodeRepo } = await import('../server/services/workshop/dcw/dcw-node.repo')
const { getDcwRecipeRepo } = await import('../server/services/workshop/dcw/dcw-recipe.repo')
const { DcwNode } = await import('../server/services/workshop/dcw/dcw-node')
const { detectLineDrift, pollDriftWatchdog, getLineDriftState } = await import('../server/services/workshop/dcw/drift-watchdog')

const db = openWorkshopDb(join(process.env.AW_HOME!, 'data', 'workshop.sqlite'))
configureAmlRuntime(db)
const g = globalThis as typeof globalThis & { __daqController?: unknown, __dcwController?: unknown }
delete g.__daqController
delete g.__dcwController

test('R70-E4a 写计数从持久写尝试账派生，重启后不归零且失败分母明确', () => {
  const a1 = recordWriteIntent(db, { nodeId: 'dw-cnt-1', lineId: 'ln-cnt', payloadHash: 'h1', payload: { v: 1 } })
  markWriteDispatched(db, a1)
  settleWriteAttempt(db, a1, 'verified', 'ok')
  const a2 = recordWriteIntent(db, { nodeId: 'dw-cnt-2', lineId: 'ln-cnt', payloadHash: 'h2', payload: { v: 2 } })
  markWriteDispatched(db, a2)
  settleWriteAttempt(db, a2, 'rejected', 'refused')
  const first = getDcwController().controllerState()
  assert.equal(first.writesTotal, 2)
  assert.equal(first.writesFailed, 1)
  // 模拟重启：清掉控制器单例，持久计数仍在
  delete g.__dcwController
  const second = getDcwController().controllerState()
  assert.equal(second.writesTotal, 2)
  assert.equal(second.writesFailed, 1)
})

test('R70-E3 SQLite 时间索引存在且范围删除走 ts_ms 索引，旧库初始化幂等', async () => {
  const adapter = new SqliteTimeSeriesAdapter()
  await adapter.init()
  await adapter.retentionSweepNow()
  const raw = new (await import('node:sqlite')).DatabaseSync(join(process.env.AW_HOME!, 'data', 'daq-timeseries.sqlite'))
  try {
    const sampleIdx = (raw.prepare('PRAGMA index_list(daq_samples)').all() as Array<{ name: string }>).map(r => r.name)
    const frameIdx = (raw.prepare('PRAGMA index_list(daq_frames)').all() as Array<{ name: string }>).map(r => r.name)
    assert.ok(sampleIdx.includes('idx_daq_samples_ts'), `samples indexes: ${sampleIdx.join(',')}`)
    assert.ok(frameIdx.includes('idx_daq_frames_ts'), `frames indexes: ${frameIdx.join(',')}`)
    const q1 = raw.prepare('EXPLAIN QUERY PLAN SELECT rowid FROM daq_samples WHERE ts_ms < ? LIMIT 100').all(Date.now()) as Array<{ detail: string }>
    assert.ok(q1.some(r => /idx_daq_samples_ts/.test(r.detail)), JSON.stringify(q1))
    const q2 = raw.prepare('EXPLAIN QUERY PLAN SELECT node_id FROM daq_frames WHERE ts_ms < ?').all(Date.now()) as Array<{ detail: string }>
    assert.ok(q2.some(r => /idx_daq_frames_ts/.test(r.detail)), JSON.stringify(q2))
  }
  finally {
    raw.close()
  }
})

test('R70-E4b 运行窗打标数以 TSDB 实际带 runId 行数为准，排除重复且重启可复算', async () => {
  const line = getDcwLineRepo().create({ name: 'Tag line', simulated: true })
  const adapter = new SqliteTimeSeriesAdapter()
  await adapter.init()
  await adapter.retentionSweepNow()
  const runId = 'rr-r70-tag'
  setActiveLineRun({ lineId: line.id, runId, recipeId: 'rc-tag', recipeVersion: 1, recipeName: 'Tag recipe', productId: 'pd-tag', productName: 'Tag product', startedAt: new Date().toISOString(), taggedSamples: 0 })
  const base = Date.now() - 60_000
  const row = (ts: number) => ({ nodeId: 'dn-tag', tsMs: base + ts, value: ts, state: 'ok' as const, quality: 'good' as const, runId })
  assert.equal(await adapter.writeSamples([row(0), row(2000), row(2000), row(4000)]), 3, '重复键首写胜出，只插 3 行')
  bumpTaggedSamples(line.id, 99) // 故意制造进程内虚高，权威读取必须忽略
  assert.equal(countPersistedRunSamples(runId), 3)
  const st = getDcwController().lineState(line.id)
  assert.equal(st.taggedSamples, 3, 'lineState 优先读 TSDB 实际行数')
  // 模拟重启：清内存窗口再从磁盘恢复，计数仍来自持久 TSDB 行
  clearActiveLineRun(line.id)
  setActiveLineRun(JSON.parse(JSON.stringify(getActiveLineRun(line.id) ?? { lineId: line.id, runId, recipeId: 'rc-tag', recipeVersion: 1, recipeName: 'Tag recipe', productId: 'pd-tag', productName: 'Tag product', startedAt: new Date().toISOString(), taggedSamples: 0 })))
  assert.equal(getDcwController().lineState(line.id).taggedSamples, 3)
  clearActiveLineRun(line.id)
  await adapter.close()
})

test('R70-E1 漂移看门狗只读识别漂移/同步/未知，独立回读不触碰写计数', async () => {
  const line = getDcwLineRepo().create({ name: 'Drift line', simulated: true })
  const product = getDcwProductRepo().create({ name: 'Drift product', lineId: line.id })
  const node = new DcwNode({ id: 'dw-drift-1', name: 'Drift温度', templateRef: 'dcw-temp-sp', lineId: line.id, min: 0, max: 100, unit: '℃', decimals: 1, value: 50 })
  node.value = 50
  getDcwNodeRepo().insert(node)
  const recipe = getDcwRecipeRepo().create({ name: 'Drift recipe', productId: product.id, params: [{ nodeId: node.id, value: 50, min: 0, max: 100, stepLimit: 5 }] })
  const run = getDcwRecipeRepo().createRun(recipe)
  setActiveLineRun({ lineId: line.id, runId: run.id, recipeId: recipe.id, recipeVersion: recipe.version ?? 1, recipeName: recipe.name, productId: product.id, productName: product.name, startedAt: run.startedAt, taggedSamples: 0 })
  try {
    let readStatus: 'drift' | 'sync' | 'fail' = 'drift'
    let reads = 0
    const port = {
      byId: (id: string) => id === node.id ? { ...node, name: node.name, lineId: node.lineId, enabled: true, decimals: node.decimals } : undefined,
      async readNow() {
        reads++
        if (readStatus === 'fail') return { ok: false, value: null, message: 'offline' }
        return { ok: true, value: readStatus === 'drift' ? 52 : 50, message: 'ok' }
      },
    }
    const before = getDcwController().controllerState().writesTotal
    const drift = await detectLineDrift(line.id, port as never)
    assert.equal(drift.status, 'drifted')
    assert.equal(drift.drifted.length, 1)
    assert.equal(drift.drifted[0]!.expected, 50)
    assert.equal(drift.drifted[0]!.actual, 52)
    assert.equal(reads, 1)
    assert.equal(getDcwController().controllerState().writesTotal, before, '检测只读，不得增加写计数')

    readStatus = 'sync'
    const sync = await detectLineDrift(line.id, port as never)
    assert.equal(sync.status, 'in_sync')
    assert.equal(sync.drifted.length, 0)

    readStatus = 'fail'
    const unknown = await detectLineDrift(line.id, port as never)
    assert.equal(unknown.status, 'unknown')
    assert.equal(unknown.drifted.length, 0)
    assert.equal(unknown.unknown.length, 1)
    assert.equal(unknown.unknown[0]!.actual, null)

    // 周期入口也保持只读并写入缓存快照
    readStatus = 'drift'
    await pollDriftWatchdog(port as never)
    assert.equal(getLineDriftState(line.id)?.status, 'drifted')
    assert.equal(getDcwController().controllerState().writesTotal, before)
  }
  finally {
    clearActiveLineRun(line.id)
    getDcwRecipeRepo().closeRun(run.id)
  }
})

test('R70-E2 自定义 API 面板无硬编码 CJK 文案，双语键存在；E1 渐进恢复提示存在', () => {
  const panel = readFileSync(join(process.cwd(), 'app/components/data/DataCustomApiPanel.vue'), 'utf8')
  assert.ok(!/[\u4e00-\u9fff]/.test(panel), 'DataCustomApiPanel 不应残留中文字面量')
  const zh = readFileSync(join(process.cwd(), 'i18n/locales/zh-CN.ts'), 'utf8')
  const en = readFileSync(join(process.cwd(), 'i18n/locales/en.ts'), 'utf8')
  assert.match(zh, /customApi: \{/)
  assert.match(en, /customApi: \{/)
  for (const key of ['title', 'hint', 'confirmDelete', 'jsonInvalid']) {
    assert.ok(zh.includes(`${key}:`), `zh missing customApi.${key}`)
    assert.ok(en.includes(`${key}:`), `en missing customApi.${key}`)
  }
  const ops = readFileSync(join(process.cwd(), 'server/services/workshop/agents/industrial/ops-tools.ts'), 'utf8')
  assert.match(ops, /progressiveNote/)
  assert.match(ops, /既有单步联锁/)
  assert.match(ops, /不得绕过|不放宽/)
  const card = readFileSync(join(process.cwd(), 'app/components/dcw/DcwLineRunCard.vue'), 'utf8')
  assert.match(card, /confirmDriftRecovery/)
  assert.match(card, /driftRecoverConfirm/)
})
