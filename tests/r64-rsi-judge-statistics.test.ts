import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-r64-rsi-judge-'))
delete process.env.AW_BENCH_MODE
delete process.env.DAQ_TSDB_URL

const { assessJudgeWindows } = await import('../server/services/workshop/agents/industrial/judge-statistics')
const { openWorkshopDb } = await import('../server/services/workshop/db/database/open')
const { configureAmlRuntime, getAmlRuntime } = await import('../server/services/workshop/aml/runtime')
const { recordIntervention, attachAssessment, interventionById } = await import('../server/services/workshop/aml/intervention-ledger')
const { getRecipeRollBackManager } = await import('../server/services/workshop/dcw/recipe-rollback-manager')
const { recordWriteIntent, markWriteDispatched, settleWriteAttempt, linkWriteAttemptIntervention } = await import('../server/services/workshop/dcw/write-attempt-ledger')
const { beginTuningAction, appendTuningRefs } = await import('../server/services/workshop/dcw/tuning-history/store')
const { toolDcwJudge } = await import('../server/services/workshop/agents/industrial/dcw-judge-tools')
const { DaqNode } = await import('../server/services/workshop/daq/daq-node')
const { getDaqNodeRepo } = await import('../server/services/workshop/daq/daq-node.repo')
const { getAgentNodeBindingRepo } = await import('../server/services/workshop/agents/node-bindings.repo')
const { getTsdb } = await import('../server/services/workshop/daq/storage')

configureAmlRuntime(openWorkshopDb(join(process.env.AW_HOME!, 'rsi-judge.sqlite')))

test('R64-4: 统计判读引擎:显著效应/样本不足 fail-closed', () => {
  const pre = Array.from({ length: 60 }, () => 80)
  const post = Array.from({ length: 60 }, () => 84)
  const ok = assessJudgeWindows(pre, post)
  assert.equal(ok.ok, true, ok.reason)
  assert.equal(ok.code, 'identifiable_effect')
  assert.ok(Math.abs((ok.verdict?.effect ?? 0) - 4) < 1e-9)
  assert.ok((ok.verdict?.ciLow ?? 0) > 0)
  const short = assessJudgeWindows([80, 80], [84])
  assert.equal(short.ok, false)
  assert.match(short.reason, /样本不足/)
})

test('R64-4: 台账回填 effect/CI/target 后 interventionById 可读', () => {
  const db = getAmlRuntime().db
  const now = new Date().toISOString()
  db.prepare('INSERT OR IGNORE INTO channels (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run('ch-rsi', 'RSI', now, now)
  const id = recordIntervention({
    nodeId: 'dw-ledger', nodeName: '控制', lineId: 'ln-rsi', fromValue: 100, toValue: 102, actualValue: 102,
    ack: 'readback-verified', path: 'agent', actor: 'ag-rsi', channelId: 'ch-rsi',
  })
  assert.ok(id)
  const ok = attachAssessment(id!, {
    verdict: 'identifiable_effect', effect: 4, ciLow: 3.5, ciHigh: 4.5, mde: 0.2, targetNodeId: 'dn-metric',
    detail: { via: 'test' },
  })
  assert.equal(ok, true)
  const row = interventionById(id!)
  assert.equal(row?.verdict, 'identifiable_effect')
  assert.equal(row?.effect, 4)
  assert.equal(row?.ciLow, 3.5)
  assert.equal(row?.ciHigh, 4.5)
  assert.equal(row?.targetNodeId, 'dn-metric')
})

test('R64-4: dcw_judge 带 target_node_id 做统计判读并回填台账（integrated）', async () => {
  const agentId = 'ag-rsi-judge'
  const targetId = 'dn-rsi-target'
  const nowSec = Math.floor(Date.now() / 1000) * 1000
  const writeAt = nowSec - 130_000
  const repoNode = getDaqNodeRepo()
  repoNode.insert(new DaqNode({ id: targetId, templateRef: 'daq-temp-tc', name: '综合指数', lineId: 'ln-rsi', driver: 'mock' }))
  getAgentNodeBindingRepo().bind(agentId, targetId, 'daq', 'auto')
  const tsdb = getTsdb()
  await tsdb.query('warmup', { fromMs: 0, toMs: nowSec, limit: 1 })
  const samples = []
  for (let i = 0; i < 60; i++) {
    samples.push({ nodeId: targetId, lineId: 'ln-rsi', tsMs: writeAt - 60_000 + i * 1000, value: 80, state: 'ok' })
    samples.push({ nodeId: targetId, lineId: 'ln-rsi', tsMs: writeAt + i * 1000, value: 84, state: 'ok' })
    samples.push({ nodeId: targetId, lineId: 'ln-rsi', tsMs: nowSec - 60_000 + i * 1000, value: 90, state: 'ok' })
  }
  samples.push({ nodeId: targetId, lineId: 'ln-rsi', tsMs: writeAt + 60_000, value: 1000, state: 'ok' })
  await tsdb.writeSamples(samples)
  const intvId = recordIntervention({
    nodeId: 'dw-rsi-control', nodeName: '主线速度', lineId: 'ln-rsi',
    fromValue: 320, toValue: 325, actualValue: 325, ack: 'readback-verified', path: 'agent', actor: agentId,
    channelId: 'ch-rsi', recipeRunId: 'rr-rsi-test',
  })
  assert.ok(intvId)
  getAmlRuntime().db.prepare('UPDATE intervention_events SET ts = ? WHERE id = ?').run(new Date(writeAt).toISOString(), intvId!)
  const rb = getRecipeRollBackManager()
  const repo = (rb as unknown as { repo: { insertRecord: (r: Record<string, unknown>) => { id: string }, byId: (id: string) => { status?: string } | undefined } }).repo
  const recId = repo.insertRecord({
    lineId: 'ln-rsi', nodeId: 'dw-rsi-control', nodeName: '主线速度', recipeId: null,
    agentId, hypothesis: 'R64 统计判读', taskId: 'task-rsi', recipeRunId: 'rr-rsi-test',
    params: [{ nodeId: 'dw-rsi-control', templateRef: 'temp-sp', from: 320, to: 325 }],
    setAt: new Date(writeAt).toISOString(), status: 'open', judge: null, anchorId: 'anc-rsi', policy: 'observe_only',
  }).id
  rb.linkRecordIntervention(recId, intvId!)
  const otherId = 'dn-other-line'
  repoNode.insert(new DaqNode({ id: otherId, templateRef: 'daq-temp-tc', name: '异线', lineId: 'ln-other', driver: 'mock' }))
  getAgentNodeBindingRepo().bind(agentId, otherId, 'daq', 'auto')
  for (const args of [
    { target_node_id: otherId },
    { target_node_id: targetId, target_value: 84 },
    { target_node_id: targetId, target_value: 84, target_tolerance: 0 },
    { target_node_id: targetId, target_value: 83, target_tolerance: 1 },
    { target_node_id: targetId, target_value: 80, target_tolerance: 5 },
  ]) {
    const denied = await toolDcwJudge(agentId, { record_id: recId, verdict: 'keep', reason: '不可用目标', ...args })
    assert.equal(denied.isError, true, denied.text)
    assert.equal(repo.byId(recId)?.status, 'open')
  }
  const res = await toolDcwJudge(agentId, {
    target_value: 84, target_tolerance: 0.5,
    record_id: recId, verdict: 'keep', reason: '稳定窗指数 84 高于写前 80', target_node_id: targetId, window_seconds: 60,
  })
  assert.equal(res.isError, undefined, res.text)
  assert.match(res.text, /统计判读已回填台账/)
  assert.match(res.text, /effect=4/)
  assert.ok(res.text.includes(new Date(writeAt - 60_000).toISOString()))
  assert.ok(res.text.includes(new Date(writeAt + 60_000).toISOString()))
  assert.match(res.text, /上升/)
  assert.match(res.text, /未固化/)
  const row = interventionById(intvId!)
  assert.equal(row?.verdict, 'identifiable_effect')
  assert.ok(Math.abs((row?.effect ?? 0) - 4) < 0.2)
  assert.equal(row?.targetNodeId, targetId)
  assert.equal(row?.verdictDetail?.windowStartMs, writeAt)
  assert.equal(row?.verdictDetail?.timeSource, 'event_ts')
  assert.equal(row?.verdictDetail?.windowEndMs, writeAt + 60_000)
  assert.equal(row?.verdictDetail?.preStartMs, writeAt - 60_000)
  assert.equal(row?.verdictDetail?.preEndMs, writeAt)
  assert.equal(row?.verdictDetail?.postSampleCount, 60)
  assert.equal(row?.verdictDetail?.preMae, 4)
  assert.equal(row?.verdictDetail?.postMae, 0)
  assert.deepEqual(row?.verdictDetail?.criterion, { metric: targetId, direction: 'band', targetValue: 84, tolerance: 0.5, op: 'eq' })
  assert.equal(repo.byId(recId)?.status, 'judged-keep')
})

async function bandTrial(key: string, post: (i: number) => number, opts: { badSeconds?: number, pre?: number, pairValue?: number, decrease?: boolean } = {}) {
  const db = getAmlRuntime().db
  const agentId = 'ag-rsi-band'
  const lineId = `ln-${key}`
  const nodeId = `dw-${key}`
  const targetId = `dn-${key}`
  const recipeRunId = `rr-${key}`
  const tags = { lineId, productId: 'pd-test', recipeId: 'rc-test', runId: `lr-${key}` }
  const writeAt = Math.floor(Date.now() / 1000) * 1000 - 120_000 + 345
  const trial = beginTuningAction(db, {
    kind: 'trial', lineId, productId: tags.productId, recipeId: tags.recipeId, lineRunId: tags.runId,
    expected: opts.decrease
      ? { targetNodeId: targetId, direction: 'decrease' }
      : { targetNodeId: targetId, lower: 299.7, upper: 300.3, direction: 'band' },
  })!
  appendTuningRefs(db, trial.actionId, { runIds: [recipeRunId] })
  getDaqNodeRepo().insert(new DaqNode({ id: targetId, templateRef: 'daq-temp-tc', name: '实测速度', lineId, driver: 'mock' }))
  getAgentNodeBindingRepo().bind(agentId, targetId, 'daq', 'auto')
  const points = []
  for (let i = 0; i < 20; i++) {
    const tsMs = writeAt + 1000 * i
    const base = { nodeId: targetId, state: 'ok', ...tags }
    points.push({ ...base, tsMs: tsMs - 20_000, value: opts.pre ?? 298 })
    points.push({ ...base, tsMs, value: post(i), quality: i < (opts.badSeconds ?? 0) ? 'stale' : 'good' })
    if (opts.pairValue != null) points.push({ ...base, tsMs: tsMs + 500, value: opts.pairValue })
    points.push({ ...base, tsMs: tsMs + 100, value: 300, runId: 'lr-other' })
    points.push({ ...base, tsMs: tsMs + 100_000, value: 300 })
  }
  await getTsdb().writeSamples(points)
  const intvId = recordIntervention({
    nodeId, lineId, fromValue: 298, toValue: 300, actualValue: 300,
    ack: 'readback-verified', path: 'recipe', actor: agentId, recipeRunId,
  })!
  db.prepare('UPDATE intervention_events SET ts = ? WHERE id = ?').run(new Date(writeAt).toISOString(), intvId)
  const rb = getRecipeRollBackManager()
  const repo = (rb as unknown as { repo: { insertRecord: (r: Record<string, unknown>) => { id: string } } }).repo
  const recId = repo.insertRecord({
    lineId, nodeId, nodeName: nodeId, recipeId: tags.recipeId, recipeRunId, agentId,
    hypothesis: '目标 300±0.3', params: [{ nodeId, templateRef: 'temp-sp', from: 298, to: 300 }],
    setAt: new Date(writeAt + 100).toISOString(), status: 'open', judge: null, anchorId: `anc-${key}`, policy: 'observe_only',
  }).id
  rb.linkRecordIntervention(recId, intvId)
  return {
    judge: (verdict = 'keep') => toolDcwJudge(agentId, { record_id: recId, verdict, reason: '按实测判读', target_node_id: targetId, window_seconds: 20 }),
    recId, intvId, lineId, nodeId, writeAt,
  }
}

test('慢驱动以关联写尝试划窗和计算已等待时间，不把回读前的样本算作基线', async () => {
  const db = getAmlRuntime().db
  for (const legacy of [false, true]) {
    const t = await bandTrial(legacy ? 'old-attempt' : 'slow', () => 300)
    const id = recordWriteIntent(db, { nodeId: t.nodeId, lineId: t.lineId, payloadHash: 'fixture' })
    markWriteDispatched(db, id)
    const dispatched = db.prepare('SELECT dispatched_at FROM dcw_write_attempts WHERE id = ?').get(id)
    assert.ok(dispatched?.dispatched_at)
    db.prepare('UPDATE dcw_write_attempts SET created_at = ?, dispatched_at = ? WHERE id = ?')
      .run(new Date(t.writeAt - (legacy ? 0 : 500)).toISOString(), legacy ? null : new Date(t.writeAt).toISOString(), id)
    settleWriteAttempt(db, id, 'verified')
    linkWriteAttemptIntervention(db, id, t.intvId)
    db.prepare('UPDATE intervention_events SET ts = ?, attempt_id = ? WHERE id = ?').run(new Date().toISOString(), id, t.intvId)
    const result = await t.judge()
    assert.equal(result.isError, undefined, result.text)
    const detail = interventionById(t.intvId)?.verdictDetail
    assert.equal(detail?.timeSource, legacy ? 'created_at' : 'dispatched_at')
    assert.equal(detail?.windowStartMs, t.writeAt)
    assert.equal(detail?.preMean, 298)
    assert.equal(detail?.postMean, 300)
  }
})

test('同线停车进入驱动即中断归因，未派发、异线及后窗右端点不干扰', async () => {
  const db = getAmlRuntime().db
  const t = await bandTrial('command', () => 300)
  const command = (lineId: string, at: number, sent = true) => {
    const id = recordWriteIntent(db, { nodeId: 'dw-run', lineId, payloadHash: 'fixture', payload: { controlCommand: true, eng: 0 } })
    if (sent) markWriteDispatched(db, id)
    db.prepare('UPDATE dcw_write_attempts SET created_at = ?, dispatched_at = ? WHERE id = ?')
      .run(new Date(at - 10).toISOString(), sent ? new Date(at).toISOString() : null, id)
    return id
  }
  command(t.lineId, t.writeAt, false)
  settleWriteAttempt(db, command(t.lineId, t.writeAt), 'not_sent')
  command('ln-elsewhere', t.writeAt)
  command(t.lineId, t.writeAt + 20_000)
  const clean = await t.judge()
  assert.equal(clean.isError, undefined, clean.text)
  const mixed = await bandTrial('interrupted', () => 300)
  const id = command(mixed.lineId, mixed.writeAt + 5000)
  for (const state of ['dispatched', 'unknown', 'verified'] as const) {
    if (state !== 'dispatched') settleWriteAttempt(db, id, state)
    const denied = await mixed.judge()
    assert.equal(denied.isError, true, denied.text)
    assert.match(denied.text, /其他干预/)
    assert.equal(getRecipeRollBackManager().recordById(mixed.recId)?.status, 'open')
  }
  const rollback = await mixed.judge('rollback')
  assert.equal(rollback.isError, undefined, rollback.text)
  assert.match(rollback.text, /不生成改善证据/)
  assert.equal(interventionById(mixed.intvId)?.verdict, 'unassessed')
})

test('同线其他调参的回读在窗外，派发在窗内仍需排除，断开的尝试关联不降级', async () => {
  const db = getAmlRuntime().db
  const t = await bandTrial('delayed-other', () => 300)
  const nodeId = 'dw-late'
  const id = recordWriteIntent(db, { nodeId, lineId: t.lineId, payloadHash: 'fixture' })
  markWriteDispatched(db, id)
  settleWriteAttempt(db, id, 'verified')
  const event = recordIntervention({
    nodeId, lineId: t.lineId, fromValue: 1, toValue: 2, actualValue: 2, path: 'recipe', recipeRunId: 'rr-other', attemptId: id,
  })!
  linkWriteAttemptIntervention(db, id, event)
  db.prepare('UPDATE dcw_write_attempts SET dispatched_at = ? WHERE id = ?').run(new Date(t.writeAt - 20_000).toISOString(), id)
  assert.match((await t.judge()).text, /其他干预/)
  db.prepare('UPDATE intervention_events SET attempt_id = ? WHERE id = ?').run(id, t.intvId)
  const inconsistent = await t.judge()
  assert.equal(inconsistent.isError, true)
  assert.match(inconsistent.text, /写尝试/)
  assert.equal(getRecipeRollBackManager().recordById(t.recId)?.status, 'open')
})

test('晚判保留写后固定窗。298.8 低于 300±0.3，之后达标和其他批次均不参与统计', async () => {
  const trial = await bandTrial('below', () => 298.8)
  const denied = await trial.judge()
  assert.equal(denied.isError, true, denied.text)
  assert.match(denied.text, /298\.8.*带外/)
  assert.match(denied.text, /299\.7.*300\.3/)
  assert.match(denied.text, /MAE.*1\.2/)
  assert.equal(getRecipeRollBackManager().recordById(trial.recId)?.status, 'open')
  const rollback = await trial.judge('rollback')
  assert.equal(rollback.isError, undefined, rollback.text)
  assert.match(rollback.text, /带外/)
  assert.match(rollback.text, /未固化/)
  const detail = interventionById(trial.intvId)?.verdictDetail
  assert.equal(detail?.judgeVerdict, 'rollback')
  assert.equal(detail?.windowStartMs, trial.writeAt)
  assert.equal(detail?.postMean, 298.8)
  assert.equal(detail?.postMeanInBand, false)
  assert.ok(Math.abs(Number(detail?.postMae) - 1.2) < 1e-10)
})

test('不可用的质量读数不能补足覆盖，不能跨另一轮调参生成改善证据', async () => {
  const invalid = await bandTrial('invalid', () => 300, { badSeconds: 6 })
  const denied = await invalid.judge()
  assert.equal(denied.isError, true, denied.text)
  assert.match(denied.text, /覆盖/)
  assert.equal(getRecipeRollBackManager().recordById(invalid.recId)?.status, 'open')
  const overlap = await bandTrial('overlap', () => 300)
  const nextId = recordIntervention({
    nodeId: 'dw-other', lineId: overlap.lineId, fromValue: 1, toValue: 2, actualValue: 2, path: 'recipe', recipeRunId: 'rr-other',
  })!
  getAmlRuntime().db.prepare('UPDATE intervention_events SET ts = ? WHERE id = ?').run(new Date(overlap.writeAt + 10_000).toISOString(), nextId)
  const mixed = await overlap.judge()
  assert.equal(mixed.isError, true, mixed.text)
  assert.match(mixed.text, /其他干预/)
  assert.equal(interventionById(overlap.intvId)?.verdict, 'unassessed')
})

test('同秒正负误差抵消后均值在带内，MAE 超限、恰等于容差或劣化仍不能 keep', async () => {
  for (const [key, error, pre] of [['outside', 1, 298], ['boundary', 0.3, 298], ['worse', 0.2, 299.9]] as const) {
    const trial = await bandTrial(key, () => 300 - error, { pairValue: 300 + error, pre })
    const denied = await trial.judge()
    assert.equal(denied.isError, true, denied.text)
    assert.match(denied.text, /后窗均值 300.*MAE.*不能 keep/)
    assert.equal(getRecipeRollBackManager().recordById(trial.recId)?.status, 'open')
    assert.equal(interventionById(trial.intvId)?.verdict, 'unassessed')
  }
})

test('目标误差缩小且 MAE 达标允许保留，保留不会自动固化配方', async () => {
  const trial = await bandTrial('within', () => 299.9, { pairValue: 300.1 })
  const kept = await trial.judge()
  assert.equal(kept.isError, undefined, kept.text)
  assert.match(kept.text, /后窗原始点带内 40\/40/)
  assert.match(kept.text, /MAE 2 → 0\.1/)
  assert.match(kept.text, /无法核实本批次的 lastGood/)
  assert.match(kept.text, /未固化/)
  const detail = interventionById(trial.intvId)?.verdictDetail
  assert.equal(detail?.postMeanInBand, true)
  assert.equal(detail?.criterionSource, 'registered')
  assert.equal(detail?.postRawCount, 40)
})

test('方向和处置分列，已有统计证据不被后续判读覆盖', async () => {
  const trial = await bandTrial('direction', () => 301, { decrease: true })
  assert.ok(attachAssessment(trial.intvId, { verdict: 'underpowered', detail: { via: 'original-window', windowSeconds: 15 } }))
  const before = interventionById(trial.intvId)
  const result = await trial.judge('rollback')
  assert.equal(result.isError, undefined, result.text)
  assert.match(result.text, /上升.*登记方向下降.*不一致/)
  assert.match(result.text, /保留原有台账/)
  assert.deepEqual(interventionById(trial.intvId), before)
})

test('R64-4: 越权 target 节点 / 判读窗未满 / 不带 target 的粗粒度判定', async () => {
  const agentId = 'ag-rsi-judge'
  const rb = getRecipeRollBackManager()
  const repo = (rb as unknown as { repo: { insertRecord: (r: Record<string, unknown>) => { id: string }, byId: (id: string) => { status?: string } | undefined } }).repo
  const nowSec = Math.floor(Date.now() / 1000) * 1000
  const oldAt = nowSec - 30_000
  const mk = (suffix: string, setAtMs: number) => {
    const intvId = recordIntervention({
      nodeId: `dw-${suffix}`, nodeName: suffix, lineId: 'ln-rsi', fromValue: 1, toValue: 2, actualValue: 2,
      ack: 'readback-verified', path: 'agent', actor: agentId, channelId: 'ch-rsi',
    })!
    getAmlRuntime().db.prepare('UPDATE intervention_events SET ts = ? WHERE id = ?').run(new Date(setAtMs).toISOString(), intvId)
    const recId = repo.insertRecord({
      lineId: 'ln-rsi', nodeId: `dw-${suffix}`, nodeName: suffix, recipeId: null, agentId, hypothesis: 'x',
      params: [{ nodeId: `dw-${suffix}`, templateRef: 'temp-sp', from: 1, to: 2 }],
      setAt: new Date(setAtMs).toISOString(), status: 'open', judge: null, anchorId: `anc-${suffix}`, policy: 'observe_only',
    }).id
    rb.linkRecordIntervention(recId, intvId)
    return { recId, intvId }
  }
  const unauthorized = mk('unauth', oldAt)
  const denied = await toolDcwJudge(agentId, { record_id: unauthorized.recId, verdict: 'keep', reason: 'x', target_node_id: 'dn-other', window_seconds: 10 })
  assert.equal(denied.isError, true)
  assert.match(denied.text, /无权读取目标指标节点/)
  assert.equal(repo.byId(unauthorized.recId)?.status, 'open')

  const early = mk('early', nowSec)
  const tooEarly = await toolDcwJudge(agentId, { record_id: early.recId, verdict: 'keep', reason: 'x', target_node_id: 'dn-rsi-target', window_seconds: 10 })
  assert.equal(tooEarly.isError, true)
  assert.match(tooEarly.text, /判读窗未满/)
  assert.equal(repo.byId(early.recId)?.status, 'open')

  const coarse = mk('coarse', oldAt)
  const plain = await toolDcwJudge(agentId, { record_id: coarse.recId, verdict: 'keep', reason: '粗粒度' })
  assert.equal(plain.isError, undefined, plain.text)
  assert.match(plain.text, /不生成结构化参数经验/)
  assert.equal(repo.byId(coarse.recId)?.status, 'judged-keep')
  assert.equal(interventionById(coarse.intvId)?.verdict, 'unassessed')
})
