/**
 * dcw_judge 的探索记录号别名(2026-12-08 验收实测):
 *  optimization_explore 回包给 Agent 的是探索记录号 opt-exploration-*,而可判定的是这次探索
 *  下发开的优化记录 opt-*。此前两者互不相认 —— 属主照回包判定必得「不存在」,记录只能等
 *  supersede/系统兜底,仓库两套闭环夹具都踩中且静默。别名只换 id、不加权。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-judge-alias-'))
delete process.env.AW_BENCH_MODE

const { openWorkshopDb } = await import('../server/services/workshop/db/database/open')
const { configureAmlRuntime } = await import('../server/services/workshop/aml/runtime')
const { getRecipeRollBackManager } = await import('../server/services/workshop/dcw/recipe-rollback-manager')
const { toolDcwJudge } = await import('../server/services/workshop/agents/industrial/dcw-judge-tools')

configureAmlRuntime(openWorkshopDb(join(process.env.AW_HOME!, 'judge-alias.sqlite')))
const { getAmlRuntime } = await import('../server/services/workshop/aml/runtime')

const rb = getRecipeRollBackManager()
const repo = (rb as unknown as { repo: { insertRecord: (r: Record<string, unknown>) => { id: string }, byId: (id: string) => { status?: string, judge?: { by?: string, verdict?: string } } | undefined } }).repo
// 时间基准取"现在"而不是写死的日期:记录是否陈旧(stale,可被他人超时接管)按当前时间算,
// 写死日期的用例只在那之后的陈旧窗口内成立 —— 2026-12-08 的这版在当天晚些时候就会假失败
const t0 = Date.now() - 1000
const at = (offsetS: number) => new Date(t0 + offsetS * 1000).toISOString()

function openRecord(nodeId: string, agentId: string, setAt: string) {
  return repo.insertRecord({
    lineId: 'ln-judge', nodeId, nodeName: nodeId, recipeId: null,
    agentId, hypothesis: `${agentId} 的探索`, taskId: `task-${agentId}`,
    params: [{ nodeId, templateRef: 'temp-sp', from: 200, to: 202.5 }],
    setAt, status: 'open', judge: null, anchorId: `anc-${nodeId}`,
    policy: 'observe_only',
  }).id
}
/** 探索记录在 settle 窗之后落库:created_at 晚于所属优化记录的 setAt */
function exploration(id: string, controlId: string, agentId: string, createdAt: string) {
  getAmlRuntime().db.prepare('INSERT INTO optimization_explorations(id,channel_id,agent_id,control_node_id,target_node_id,created_at) VALUES(?,?,?,?,?,?)')
    .run(id, 'ch-alias', agentId, controlId, 'dn-target', createdAt)
}

test('属主用探索记录号判定 → 解析为其所属的 open 优化记录(keep)', async () => {
  const recId = openRecord('dw-alias-keep', 'agent-owner', at(0))
  exploration('opt-exploration-keep', 'dw-alias-keep', 'agent-owner', at(10))
  const res = await toolDcwJudge('agent-owner', { record_id: 'opt-exploration-keep', verdict: 'keep', reason: '写后 10s 窗均值 202.6,达标' })
  assert.equal(res.isError, undefined, res.text)
  assert.match(res.text, new RegExp(`记录 ${recId}\\(探索记录 opt-exploration-keep 所属\\) → keep`))
  assert.equal(repo.byId(recId)?.status, 'judged-keep')
  assert.equal(repo.byId(recId)?.judge?.by, 'agent')
})

test('rollback / uncertain 经别名同样只入册(判定与执行分离不变)', async () => {
  openRecord('dw-alias-uncertain', 'agent-owner', at(0))
  exploration('opt-exploration-uncertain', 'dw-alias-uncertain', 'agent-owner', at(10))
  const res = await toolDcwJudge('agent-owner', { record_id: 'opt-exploration-uncertain', verdict: 'uncertain', reason: '响应窗拍数不足,继续观察' })
  assert.equal(res.isError, undefined, res.text)
  const open = rb.openRecordOfNode('dw-alias-uncertain')
  assert.ok(open, 'uncertain 不关闭记录')
  assert.equal(open.judge?.verdict, 'uncertain')
})

test('探索记录所属记录已被后续试验接管(节点 open 记录开窗更晚)→ 不解析', async () => {
  openRecord('dw-alias-taken', 'agent-owner', at(30))
  exploration('opt-exploration-taken', 'dw-alias-taken', 'agent-owner', at(20))
  const res = await toolDcwJudge('agent-owner', { record_id: 'opt-exploration-taken', verdict: 'keep', reason: '旧探索的证据' })
  assert.equal(res.isError, true)
  assert.match(res.text, /已被后续试验接管/)
  assert.equal(rb.openRecordOfNode('dw-alias-taken')?.judge, null, '新记录未被旧探索的证据误判')
})

test('他人不能借探索记录号判定别人的记录(别名不加权)', async () => {
  openRecord('dw-alias-other', 'agent-owner', at(0))
  exploration('opt-exploration-other', 'dw-alias-other', 'agent-owner', at(10))
  const res = await toolDcwJudge('agent-stranger', { record_id: 'opt-exploration-other', verdict: 'keep', reason: '试图顶替' })
  assert.equal(res.isError, true)
  assert.match(res.text, /不是你发起的优化/)
  assert.equal(rb.openRecordOfNode('dw-alias-other')?.judge, null)
})

test('不存在的探索号 / 普通未知号:报错并给出取号指引;普通 opt-* 号行为不变', async () => {
  const ghost = await toolDcwJudge('agent-owner', { record_id: 'opt-exploration-ghost', verdict: 'keep', reason: 'x' })
  assert.equal(ghost.isError, true)
  assert.match(ghost.text, /dcw_journal\(node_id\)/)
  const plain = await toolDcwJudge('agent-owner', { record_id: 'opt-00000000', verdict: 'keep', reason: 'x' })
  assert.equal(plain.isError, true)
  assert.match(plain.text, /批次号\(rr-\*\)/)
  const recId = openRecord('dw-alias-plain', 'agent-owner', at(0))
  const direct = await toolDcwJudge('agent-owner', { record_id: recId, verdict: 'keep', reason: '直接用优化记录号' })
  assert.equal(direct.isError, undefined, direct.text)
  assert.equal(repo.byId(recId)?.status, 'judged-keep')
})
