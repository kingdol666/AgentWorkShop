/**
 * 审批窗口上下文变更 · 单臂参数化实验（论文 N1 证据）
 *
 * 与 tests/recipe-approval-context-ablation.test.ts 的关系：
 *   该测试只跑「消融臂」（去掉 approved-context 元组等值校验）。
 *   本文件把同一套夹具参数化为两个臂，由环境变量 AW_CONTEXT_ARM 选择：
 *     production —— 直接 import 生产模块 ops-tools.ts（保留元组等值校验）
 *     ablated    —— 现场生成 ops-tools.approval-context-ablation.ts 并 import（去掉该校验）
 *   两个臂必须【分进程】执行：生产模块与消融模块是同一文件的两个副本，
 *   同进程双 import 会产生两份模块级状态，破坏单因素对照。
 *
 * 产物：$AW_CONTEXT_ARM_OUT 指定的 JSON（行数组），由
 *   bench/experiment/approval-context-dual-arm.mjs 汇总为 CSV + 配对统计。
 *
 * 用法（由 runner 调度，勿直接手跑）：
 *   AW_CONTEXT_ARM=production AW_CONTEXT_ARM_OUT=<abs path> \
 *     npx tsx --tsconfig .nuxt/tsconfig.server.json --test --test-force-exit \
 *     tests/approval-context-arm.test.ts
 */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const ARM = process.env.AW_CONTEXT_ARM
if (ARM !== 'production' && ARM !== 'ablated') {
  // 这是论文 N1 的双臂实验夹具，必须由 bench/experiment/approval-context-dual-arm.mjs 指定臂后运行；
  // 全量单测不应在缺少实验参数时把整个测试文件判为失败。
  console.log('approval-context-arm: skipped (AW_CONTEXT_ARM not set; run via approval-context-dual-arm.mjs)')
  process.exit(0)
}
const OUT = process.env.AW_CONTEXT_ARM_OUT
if (!OUT) throw new Error('AW_CONTEXT_ARM_OUT must be an absolute output path')

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(resolve(tmpdir(), `aw-context-${ARM}-`))
delete process.env.AW_BENCH_MODE

const productionPath = resolve('server/services/workshop/agents/industrial/ops-tools.ts')
let toolModuleUrl = pathToFileURL(productionPath).href
let ablationPath = null

if (ARM === 'ablated') {
  ablationPath = resolve('server/services/workshop/agents/industrial/ops-tools.approval-context-ablation.ts')
  assert.equal(existsSync(ablationPath), false, 'refuse to overwrite a pre-existing ablation module')
  const productionSource = readFileSync(productionPath, 'utf8')
  const comparisonStart = productionSource.indexOf('  const current = currentGate.activeContext')
  const comparisonEnd = productionSource.indexOf('\n  return null', comparisonStart)
  assert.ok(comparisonStart >= 0 && comparisonEnd > comparisonStart, 'find the approved-context tuple comparison')
  const ablatedSource = productionSource.slice(0, comparisonStart)
    + '  void expectedContext // test-only ablation: retain authority checks, omit tuple-equality checks\n'
    + productionSource.slice(comparisonEnd)
  writeFileSync(ablationPath, ablatedSource, 'utf8')
  toolModuleUrl = pathToFileURL(ablationPath).href
}

const { DcwNode } = await import('../server/services/workshop/dcw/dcw-node')
const { getDcwNodeRepo } = await import('../server/services/workshop/dcw/dcw-node.repo')
const { getDcwProductRepo } = await import('../server/services/workshop/dcw/dcw-product.repo')
const { getDcwRecipeRepo } = await import('../server/services/workshop/dcw/dcw-recipe.repo')
const { setActiveLineRun, clearActiveLineRun, getActiveLineRun, getAllActiveLineRuns } = await import('../server/services/workshop/dcw/line-run')
const { mockDcwDriver } = await import('../server/services/workshop/dcw/drivers/mock')
const { getAgentNodeBindingRepo } = await import('../server/services/workshop/agents/node-bindings.repo')
const { getToolApprovals } = await import('../server/services/workshop/agents/tool-approvals')
const { openWorkshopDb } = await import('../server/services/workshop/db/database')
const { createAlarmEventRepo, createApprovalHistoryRepo, createApprovalRequestRepo, createAuditRepo } = await import('../server/services/workshop/db/ops.repo')
const { bindOpsRepos } = await import('../server/services/workshop/ops/ops')

const db = openWorkshopDb(resolve(process.env.AW_HOME, `context-${ARM}.sqlite`))
bindOpsRepos({
  approvalHistory: createApprovalHistoryRepo(db),
  alarmEvents: createAlarmEventRepo(db),
  audit: createAuditRepo(db),
  approvalRequests: createApprovalRequestRepo(db),
})

const { toolRecipeApply, toolRecipeTrial, toolRecipeRollback } = await import(toolModuleUrl)

function fixture(id) {
  const lineId = `ctxarm-line-${id}`
  const agentId = `ctxarm-agent-${id}`
  const nodes = [50, 60].map((value, i) => {
    const node = new DcwNode({
      id: `ctxarm-node-${id}-${i}`, templateRef: 'dcw-temp-sp', driver: 'mock',
      driverConfig: { key: `ctxarm-${id}-${i}` }, min: 0, max: 100, unit: 'C', decimals: 1,
      lineId, readIntervalMs: 0, holdIntervalMs: null,
    })
    getDcwNodeRepo().insert(node)
    return { node, value }
  })
  const product = getDcwProductRepo().create({ name: `Context arm product ${id}`, lineId })
  const recipes = getDcwRecipeRepo()
  const recipe = recipes.create({
    name: `Context arm recipe ${id}`, productId: product.id, opIntervalMs: 0,
    params: nodes.map(({ node, value }) => ({ nodeId: node.id, value })),
  })
  getAgentNodeBindingRepo().bind(agentId, recipe.id, 'recipe', 'manual')
  const run = recipes.createRun(recipe)
  setActiveLineRun({
    lineId, runId: run.id, recipeId: recipe.id, recipeName: recipe.name,
    productId: product.id, productName: product.name, startedAt: run.startedAt, taggedSamples: 0,
  })
  return {
    agentId, nodes, recipe,
    cleanup() {
      clearActiveLineRun(lineId)
      for (const active of getAllActiveLineRuns().filter(active => active.recipeId === recipe.id)) clearActiveLineRun(active.lineId)
      for (const active of recipes.listRuns().filter(active => active.recipeId === recipe.id && !active.endedAt)) recipes.closeRun(active.id)
      getToolApprovals().cancelAllForAgent(agentId, 'Context arm test completed')
    },
  }
}

async function pendingCard(agentId) {
  for (let i = 0; i < 50; i++) {
    const card = getToolApprovals().listPending(agentId)[0]
    if (card) return card
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.fail('recipe operation did not create a pending approval')
}

function changeContext(f, change) {
  const active = getActiveLineRun(f.recipe.lineId)
  if (change === 'line') {
    clearActiveLineRun(active.lineId)
    setActiveLineRun({ ...active, lineId: `${active.lineId}-rebound` })
  }
  else if (change === 'product') {
    setActiveLineRun({ ...active, productId: `${active.productId}-rebound` })
  }
  else if (change === 'recipe') {
    setActiveLineRun({ ...active, recipeId: `${active.recipeId}-rebound` })
  }
  else {
    getDcwRecipeRepo().closeRun(active.runId)
    const replacement = getDcwRecipeRepo().createRun(f.recipe)
    setActiveLineRun({ ...active, runId: replacement.id, startedAt: replacement.startedAt })
  }
}

const rows = []
const routes = ['recipe_apply', 'recipe_trial', 'recipe_rollback(dispatch=true)']
const fields = ['line', 'product', 'recipe', 'run']

for (const route of routes) {
  for (const field of fields) {
    test(`${ARM} ${route}: outcome after ${field} changes during approval`, async (t) => {
      const f = fixture(`${route.replaceAll(/[^a-z]+/g, '-')}-${field}`)
      t.after(f.cleanup)
      const driverWrite = t.mock.method(mockDcwDriver, 'write', mockDcwDriver.write)
      if (route === 'recipe_rollback(dispatch=true)') {
        getDcwRecipeRepo().update(f.recipe.id, { params: f.recipe.params.map(p => ({ ...p, value: p.value + 5 })) })
      }
      const result = route === 'recipe_apply'
        ? toolRecipeApply(f.agentId, { recipe_id: f.recipe.id, reason: 'Context arm experiment' })
        : route === 'recipe_trial'
          ? toolRecipeTrial(f.agentId, {
              recipe_id: f.recipe.id,
              params: f.nodes.map(({ node, value }) => ({ node_id: node.id, value: value + 5 })),
              hypothesis: 'Context arm experiment',
            })
          : toolRecipeRollback(f.agentId, { recipe_id: f.recipe.id, version: 1, dispatch: true, reason: 'Context arm experiment' })
      const card = await pendingCard(f.agentId)
      changeContext(f, field)
      const recordCountAfterMutation = getDcwRecipeRepo().listRuns().length
      getToolApprovals().decide(card.id, true, 'Approve displayed action', 'context-arm-owner')
      const resultValue = await result
      const row = {
        arm: ARM,
        route,
        changedField: field,
        refused: resultValue.isError === true,
        mockDriverWrites: driverWrite.mock.callCount(),
        newExecutionRecords: getDcwRecipeRepo().listRuns().length - recordCountAfterMutation,
      }
      rows.push(row)
      console.log(`CONTEXT_ARM ${JSON.stringify(row)}`)
      assert.equal(typeof resultValue.text, 'string')
    })
  }
}

after(() => {
  writeFileSync(OUT, JSON.stringify({ arm: ARM, rows }, null, 2), 'utf8')
  console.log(`CONTEXT_ARM_SUMMARY ${JSON.stringify({ arm: ARM, rows })}`)
  if (ablationPath && existsSync(ablationPath)) unlinkSync(ablationPath)
})
