/**
 * PR5: 优化记录锁 —— 同频道新试验可合法接管；跨频道仍互斥；同配方绑定的 lead 可判定。
 *
 * 复现（2026-11-29）：配方试验产生 opt-* 并锁节点；lead 不是属主，dcw_judge 被拒；
 * 指南还说“配方链路不产生优化记录”。beforeWrite 先 409，afterWrite 的关闭逻辑不可达。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-opt-supersede-'))
delete process.env.AW_BENCH_MODE

const { getRecipeRollBackManager } = await import('../server/services/workshop/dcw/recipe-rollback-manager')
const { getAgentNodeBindingRepo } = await import('../server/services/workshop/agents/node-bindings.repo')
const { canJudgeByRecipeBinding, toolDcwJudge } = await import('../server/services/workshop/agents/industrial/dcw-judge-tools')

const rb = getRecipeRollBackManager()
const repo = (rb as unknown as { repo: { insertRecord: (r: Record<string, unknown>) => { id: string }, byId: (id: string) => { status?: string, judge?: { reason?: string, by?: string } } | undefined } }).repo
const node = { id: 'dw-opt-lock', name: 'S1模头温度SP', lineId: 'ln-opt', templateRef: 'temp-sp', unit: '℃' }

function openRecord(agentId: string, recipeId: string, channelId?: string) {
  const rec = repo.insertRecord({
    lineId: node.lineId, nodeId: node.id, nodeName: node.name, recipeId,
    agentId, taskId: `task-${agentId}`, hypothesis: `${agentId} 的试验`,
    params: [{ nodeId: node.id, templateRef: node.templateRef, from: 185, to: 187 }],
    setAt: new Date().toISOString(), status: 'open', judge: null, anchorId: `anc-${agentId}`,
    policy: 'observe_only', ...(channelId ? { channelId } : {}),
  })
  return rec.id
}
const meta = (actor: string, channelId?: string) => ({
  source: 'agent' as const, actor, actorName: actor, taskId: `task-${actor}`, hypothesis: 'next trial',
  ...(channelId ? { channelId } : {}),
})

test('同频道新试验 supersede 旧 open 记录，不抛 409', () => {
  const id = openRecord('agent-A', 'rc-opt', 'ch-1')
  assert.doesNotThrow(() => rb.beforeWrite(node, 189, meta('agent-B', 'ch-1')))
  assert.equal(repo.byId(id)?.status, 'open', '写前校验不能替失败的写入提前结束观察窗')
  rb.afterWrite(node, 189, 187, meta('agent-B', 'ch-1'), null)
  const rec = repo.byId(id)
  assert.equal(rec?.status, 'superseded')
  assert.match(String(rec?.judge?.reason), /同频道新试验接管/)
})

test('跨频道仍 409（互斥不被放宽）', () => {
  openRecord('agent-A', 'rc-opt', 'ch-1')
  assert.throws(
    () => rb.beforeWrite(node, 189, meta('agent-B', 'ch-2')),
    (err: unknown) => (err as { status?: number }).status === 409,
  )
})

test('旧记录无 channelId 时保持互斥（不误放行）', () => {
  openRecord('agent-A', 'rc-opt')
  assert.throws(
    () => rb.beforeWrite(node, 189, meta('agent-B', 'ch-1')),
    (err: unknown) => (err as { status?: number }).status === 409,
  )
})

test('同配方/产线配方绑定的 lead 有判定权', () => {
  const bindings = getAgentNodeBindingRepo()
  bindings.bind('lead-recipe', 'rc-bound', 'recipe', 'manual')
  bindings.bind('lead-line', 'ln-bound', 'line-recipe', 'manual')
  assert.equal(canJudgeByRecipeBinding('lead-recipe', { recipeId: 'rc-bound', lineId: 'ln-x' }), true)
  assert.equal(canJudgeByRecipeBinding('lead-line', { recipeId: 'rc-other', lineId: 'ln-bound' }), true)
  assert.equal(canJudgeByRecipeBinding('lead-none', { recipeId: 'rc-bound', lineId: 'ln-bound' }), false)
})

test('recipe 绑定的属主可判定自己创建的 open 记录(无需 dcw 节点绑定)', async () => {
  const bindings = getAgentNodeBindingRepo()
  bindings.bind('owner-recipe', 'rc-owner', 'recipe', 'manual')
  const id = openRecord('owner-recipe', 'rc-owner', 'ch-1')
  const res = await toolDcwJudge('owner-recipe', { record_id: id, verdict: 'keep', reason: '属主实测达标:膜厚在带内,固化' })
  assert.equal(res.isError, undefined, res.text)
  assert.match(res.text, /判定已入册/)
  const rec = repo.byId(id)
  assert.equal(rec?.judge?.verdict, 'keep')
  assert.equal(rec?.judge?.by, 'agent')
})

test('recipe 绑定的 lead 可实际判定他人的 open 记录', async () => {
  const bindings = getAgentNodeBindingRepo()
  bindings.bind('lead-judge', 'rc-judge', 'recipe', 'manual')
  const id = openRecord('agent-A', 'rc-judge', 'ch-1')
  const res = await toolDcwJudge('lead-judge', { record_id: id, verdict: 'uncertain', reason: '同配方 lead 复核:证据不足,先关闭阻塞' })
  assert.equal(res.isError, undefined, res.text)
  assert.match(res.text, /判定已入册/)
  const rec = repo.byId(id)
  assert.equal(rec?.judge?.by, 'agent')
  assert.match(String(rec?.judge?.reason), /同配方绑定接管/)
})
