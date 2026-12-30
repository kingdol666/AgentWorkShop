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
  for (let i = 0; i <= 60; i++) {
    samples.push({ nodeId: targetId, lineId: 'ln-rsi', tsMs: writeAt - 60_000 + i * 1000, value: 80, state: 'ok' })
    samples.push({ nodeId: targetId, lineId: 'ln-rsi', tsMs: nowSec - 60_000 + i * 1000, value: 84, state: 'ok' })
  }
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
  const row = interventionById(intvId!)
  assert.equal(row?.verdict, 'identifiable_effect')
  assert.ok(Math.abs((row?.effect ?? 0) - 4) < 0.2)
  assert.equal(row?.targetNodeId, targetId)
  assert.deepEqual(row?.verdictDetail?.criterion, { metric: targetId, direction: 'band', targetValue: 84, tolerance: 0.5, op: 'eq' })
  assert.equal(repo.byId(recId)?.status, 'judged-keep')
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
