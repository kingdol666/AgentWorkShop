/**
 * R12 语义本体链路回归:
 *  - 节点物理语义(node.semantics)优先于模板字段(即使 templateRef 错配为 pressure-sp);
 *  - 存量参数映射错误模板 desc 在 listViews 时幂等迁移为节点语义,不覆盖自定义 desc;
 *  - line-recipe(产线配方管理权) 授予整线配方操作面/语义卡/line_context/资源清单;
 *  - 参数经验查询回填 operation_daq_evidence.id,修复 claim.daq_evidence_id 为空。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-r12-semantic-'))
delete process.env.AW_BENCH_MODE

const { DcwNode } = await import('../server/services/workshop/dcw/dcw-node')
const { getDcwNodeRepo } = await import('../server/services/workshop/dcw/dcw-node.repo')
const { getDcwProductRepo } = await import('../server/services/workshop/dcw/dcw-product.repo')
const { getDcwRecipeRepo } = await import('../server/services/workshop/dcw/dcw-recipe.repo')
const { getDcwLineRepo } = await import('../server/services/workshop/dcw/dcw-line.repo')
const { setActiveLineRun } = await import('../server/services/workshop/dcw/line-run')
const { getDcwParamRepo } = await import('../server/services/workshop/dcw/param-map.repo')
const { getAgentNodeBindingRepo } = await import('../server/services/workshop/agents/node-bindings.repo')
const { nodeSemanticCards, recipeOperationFace, buildIndustrialContext, industrialLoopGuide } = await import('../server/services/workshop/agents/industrial-context')
const { toolLineContext } = await import('../server/services/workshop/agents/industrial/ops-tools')
const { toolMyIndustrialNodes } = await import('../server/services/workshop/agents/industrial/dcw-tools')
const { toolIndustrialResources } = await import('../server/services/workshop/agents/industrial/resources-tools')
const { agentToolResources } = await import('../server/services/workshop/agents/host-tool-bridge/per-agent')
const { openWorkshopDb } = await import('../server/services/workshop/db/database')
const { configureAmlRuntime } = await import('../server/services/workshop/aml/runtime')
const { createMemoryRepo } = await import('../server/services/workshop/db/memory.repo')
const { recordParameterClaim, queryParameterExperience } = await import('../server/services/workshop/experience/claims')

const line = getDcwLineRepo().create({ name: 'R12 语义测试线', controlMode: 'auto' })
const product = getDcwProductRepo().create({ name: 'R12 产品', lineId: line.id })

const tmpNode = new DcwNode({
  id: 'dw-r12-temp',
  name: '机筒温度区1SP',
  templateRef: 'pressure-sp',
  driver: 'mock',
  driverConfig: { key: 'r12-temp' },
  min: 160,
  max: 300,
  unit: '℃',
  decimals: 1,
  stepLimit: 2.8,
  lineId: line.id,
  readIntervalMs: 0,
  holdIntervalMs: null,
})
getDcwNodeRepo().insert(tmpNode)
// 先触发旧模板派生 desc(节点此刻无语义)
const before = getDcwParamRepo().listViews().find(v => v.nodeId === tmpNode.id)
assert.ok(before)
assert.match(before!.desc, /熔体压力设定/)
// 节点语义补齐后,下一次视图入口应幂等迁移旧模板 desc
tmpNode.semantics = '进料段机筒温度(水冷进料口防架桥),四区最低'
const after = getDcwParamRepo().listViews().find(v => v.nodeId === tmpNode.id)
assert.ok(after)
assert.match(after!.desc, /^进料段机筒温度/)
assert.doesNotMatch(after!.desc, /熔体压力设定/)
// 自定义 desc 不被覆盖
getDcwParamRepo().update(before!.id, { desc: '人工自定义描述' })
getDcwParamRepo().listViews()
assert.equal(getDcwParamRepo().listViews().find(v => v.nodeId === tmpNode.id)!.desc, '人工自定义描述')

const holdNode = new DcwNode({
  id: 'dw-r12-hold',
  name: 'HoldPressSP',
  templateRef: 'pressure-sp',
  driver: 'mock',
  driverConfig: { key: 'r12-hold' },
  min: 20,
  max: 90,
  unit: 'bar',
  decimals: 1,
  stepLimit: 3,
  lineId: line.id,
  readIntervalMs: 0,
  holdIntervalMs: null,
  semantics: '保压压力(bar)——克重/缩痕/飞边的第一控制量;低了缩痕重、高了飞边出',
})
getDcwNodeRepo().insert(holdNode)
const recipe = getDcwRecipeRepo().create({
  name: 'R12 标准配方',
  productId: product.id,
  opIntervalMs: 0,
  params: [
    { nodeId: tmpNode.id, value: 220 },
    { nodeId: holdNode.id, value: 55 },
  ],
})
const agentId = 'ag-r12-line-recipe'
getAgentNodeBindingRepo().bind(agentId, line.id, 'line-recipe', 'manual')
const run = getDcwRecipeRepo().createRun(recipe)
setActiveLineRun({
  lineId: line.id,
  runId: run.id,
  recipeId: recipe.id,
  recipeName: recipe.name,
  productId: product.id,
  productName: product.name,
  startedAt: run.startedAt,
  taggedSamples: 0,
})

test('节点语义优先:语义卡物理量/操作面/line_context 不再误用 pressure-sp 模板', async () => {
  const cards = nodeSemanticCards(agentId)
  assert.equal(cards.stale, 0)
  assert.match(cards.text, /机筒温度区1SP/)
  assert.match(cards.text, /HoldPressSP/)
  assert.match(cards.text, /进料段机筒温度/)
  assert.match(cards.text, /保压压力/)
  assert.doesNotMatch(cards.text, /熔体压力设定/)
  assert.match(cards.text, /line-recipe|产线配方管理权/)

  const face = recipeOperationFace(agentId)
  assert.match(face, /R12 标准配方/)
  assert.match(face, /产线配方管理权/)
  assert.match(face, /进料段机筒温度/)
  assert.match(face, /保压压力/)
  assert.doesNotMatch(face, /熔体压力设定/)

  const ctx = buildIndustrialContext(agentId)
  assert.match(ctx, /R12 语义测试线/)
  assert.match(ctx, /停线|运行中|待机|工况/)
  const guide = industrialLoopGuide(agentId)
  assert.match(guide, /recipe_/)

  const lc = await toolLineContext(agentId)
  assert.equal(lc.isError, undefined, lc.text)
  assert.match(lc.text, /产线配方管理权: 已授予\(mode=manual\)/)
  assert.match(lc.text, /\[产线配方管理权\]/)
  assert.match(lc.text, /进料段机筒温度/)
  assert.match(lc.text, /保压压力/)
  assert.doesNotMatch(lc.text, /熔体压力设定/)

  const nodes = await toolMyIndustrialNodes(agentId)
  assert.match(nodes.text, /产线配方管理权|R12 标准配方/)
  assert.match(nodes.text, /进料段机筒温度/)
  assert.doesNotMatch(nodes.text, /熔体压力设定/)
  assert.doesNotMatch(nodes.text, /失效绑定已自动清理/)
})

test('资源视图:line-recipe 管理权与整线配方可枚举,不丢失', async () => {
  const res = agentToolResources(agentId)
  assert.equal(res.managedLines.length, 1)
  assert.equal(res.managedLines[0]!.id, line.id)
  assert.equal(res.managedRecipes.length, 1)
  assert.equal(res.managedRecipes[0]!.id, recipe.id)
  assert.equal(res.managedRecipes[0]!.params.length, 2)

  const lr = await toolIndustrialResources(agentId, { kind: 'line-recipe' })
  assert.match(lr.text, /产线配方管理权/)
  assert.match(lr.text, /R12 语义测试线/)

  const rr = await toolIndustrialResources(agentId, { kind: 'recipe' })
  assert.match(rr.text, /R12 标准配方/)
  assert.match(rr.text, /产线配方管理权/)
  assert.match(rr.text, /HoldPressSP/)
})

test('参数经验查询回填 operation_daq_evidence.id(claim 自身字段为空时仍可解析)', () => {
  const db = openWorkshopDb(join(process.env.AW_HOME!, 'r12-claims.sqlite'))
  configureAmlRuntime(db)
  const now = new Date().toISOString()
  db.prepare(`INSERT INTO channels (id, name, description, scenario_prompt, llm_json, workspace, enabled, version, line_id, created_at, updated_at)
    VALUES ('c-r12','R12','','','','{}',1,1,'L1',?,?)`).run(now, now)
  const memRepo = createMemoryRepo(db)
  const memoryId = memRepo.upsertExperience({
    channelId: 'c-r12', agentId: 'a1', kind: 'experience', title: '保压压力经验',
    titleFts: '保 压', content: '保压压力上调后克重变化', importance: 0.7,
    taskId: 't1', sessionId: 's1', dedupKey: 'exp:r12:intv-r12',
    outcome: 'positive', evidence: { taskIds: ['t1'], interventionEventId: 'intv-r12' },
    scopeKind: 'line', scopeKey: 'L1', status: 'candidate',
  }).id
  const fact = {
    source: 'intervention' as const, channelId: 'c-r12', agentId: 'system:ledger', eventId: 'intv-r12',
    verdict: 'identifiable_effect' as const, nodeName: 'HoldPressSP', nodeId: 'dw-r12-hold', targetNodeId: 'dn-weight',
    fromValue: 50, toValue: 55, actualValue: 55, recipeRunId: 'run-r12', recipeId: recipe.id, recipeRevision: '1',
    productId: product.id, lineId: 'L1', taskId: 't1', sessionId: 's1', attemptId: 'wat-r12',
    effect: 0.3, ciLow: 0.1, ciHigh: 0.5, mde: 0.1,
    criterion: { metric: 'weight', op: '>', threshold: 1, mde: 0.1 },
  }
  const out = recordParameterClaim(db, { memoryId, fact })
  assert.ok(out?.claimId)
  db.prepare(`INSERT INTO operation_daq_evidence
    (id, intervention_id, attempt_id, written_node_id, target_node_id, line_id, product_id, recipe_id, recipe_revision, run_id,
     event_ts, pre_from_ms, pre_to_ms, post_from_ms, post_to_ms, pre_stats_json, post_stats_json, series_json, sample_count,
     quality_json, query_json, join_quality, raw_available, missing_reason, captured_at, updated_at)
    VALUES ('daqev-r12', 'intv-r12', 'wat-r12', 'dw-r12-hold', 'dn-weight', 'L1', ?, ?, '1', 'run-r12', ?, 0, 1, 2, 3, '{"mean":10}', '{"mean":11}', '[]', 12,
     '{}', '{}', 'good', 1, '', ?, ?)`).run(product.id, recipe.id, now, now, now)
  const claimRow = db.prepare('SELECT daq_evidence_id FROM experience_claims WHERE claim_id = ?').get(out!.claimId) as Record<string, unknown>
  assert.equal(String(claimRow.daq_evidence_id ?? ''), '')
  const items = queryParameterExperience(db, { lineId: 'L1', productId: product.id, nodeId: 'dw-r12-hold', scopeChannelIds: ['c-r12'], scopeLineIds: ['L1'] })
  assert.equal(items.length, 1)
  assert.equal(items[0]!.daqEvidenceId, 'daqev-r12')
  assert.equal(items[0]!.daq?.sampleCount, 12)
  assert.equal(items[0]!.daq?.preMean, 10)
  assert.equal(items[0]!.daq?.postMean, 11)
})
