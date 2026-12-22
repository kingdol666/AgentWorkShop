/**
 * IN-02 report_context/2.0 单测:
 *  - sidecar schema 升级为 report_context/2.0,保留 1.0 的 columns/window/line_id;
 *  - spec_limits:测点对应 DCW 控制节点的规格上下限(有效限界 + 分层剖面);
 *  - setpoints:活动批次配方在各控制回路的现行设定值;
 *  - ontology:当前已发布本体引用(版本/实体与规则摘要/产线关联);取不到给 reason。
 * 数据全部来自宿主服务注入的 DCW/本体聚合面,不编造数值。
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-r21-ctx-'))
delete process.env.AW_BENCH_MODE

const { openWorkshopDb } = await import('../server/services/workshop/db/database/open')
const { configureAmlRuntime } = await import('../server/services/workshop/aml/runtime')
const db = openWorkshopDb(join(process.env.AW_HOME!, 'ctx.sqlite'))
configureAmlRuntime(db)

const { seedRuntimeServices, servicesExt } = await import('../server/services/workshop/plugins/host/services.mjs')
await seedRuntimeServices()

const { getDcwLineRepo } = await import('../server/services/workshop/dcw/dcw-line.repo')
const { getDcwProductRepo } = await import('../server/services/workshop/dcw/dcw-product.repo')
const { getDcwRecipeRepo } = await import('../server/services/workshop/dcw/dcw-recipe.repo')
const { getDcwNodeRepo } = await import('../server/services/workshop/dcw/dcw-node.repo')
const { DcwNode } = await import('../server/services/workshop/dcw/dcw-node')
const { setActiveLineRun } = await import('../server/services/workshop/dcw/line-run')
const svc = await import('../server/services/workshop/ontology/ontology.service')
const { resetOntologyRepo } = await import('../server/services/workshop/ontology/repo')
const { reportContextOf, collectReportContext } = await import('../server/plugins-builtin/diag-bridge/host/snapshot.mjs')

const LINE_ID = 'ln-r21-ctx'
const DAQ_NODE_ID = 'dn-r21-sp'

// 线 / 产品 / 控制节点(holdObserve.daqId 回指观测 DAQ 节点)
const lineRepo = getDcwLineRepo()
const productRepo = getDcwProductRepo()
const recipeRepo = getDcwRecipeRepo()
const nodeRepo = getDcwNodeRepo()

const line = lineRepo.create({ name: 'R21-CTX 测试线' })
const product = productRepo.create({ name: 'R21-CTX 产品', lineId: line.id })
const control = new DcwNode({
  id: 'dw-r21-sp',
  templateRef: 'dcw-temp-sp',
  lineId: line.id,
  name: 'TDO3·温度设定',
  unit: '℃',
  min: 0,
  max: 100,
  holdObserve: { daqId: DAQ_NODE_ID },
})
nodeRepo.insert(control)

const recipe = recipeRepo.create({
  name: 'R21-CTX 配方',
  productId: product.id,
  params: [{ nodeId: control.id, value: 42, min: 0, max: 100, unit: '℃' }],
})

// 活动批次(直接挂窗口,不走控制器开跑流程)
setActiveLineRun({
  lineId: line.id,
  runId: 'run-r21-ctx',
  recipeId: recipe.id,
  recipeName: recipe.name,
  productId: product.id,
  productName: product.name,
  startedAt: new Date().toISOString(),
  taggedSamples: 0,
})

// 已发布本体(挂同一产线)
resetOntologyRepo()
const OWNER = { userId: 'u-ctx', role: 'editor' as const }
const ADMIN = { userId: 'u-ctx-admin', role: 'admin' as const }
const draft = svc.createDraft(OWNER, { ontologyId: 'ont-r21-ctx', lineId: line.id })
svc.publishDraft(draft.id, ADMIN, { allowEmpty: true })

const fakeLineNodes = [{ id: DAQ_NODE_ID, name: 'TDO3·温度', unit: '℃', lineId: line.id }]
const fakeCtx = { services: servicesExt }

describe('IN-02 report_context/2.0', () => {
  it('三段上下文存在且带真实取值:spec_limits 有效限界 / setpoints 现行设定值 / ontology 已发布引用', async () => {
    const ctx = await collectReportContext(fakeCtx, line.id, fakeLineNodes)

    assert.equal(ctx.specLimits.status, 'ok')
    assert.ok(ctx.specLimits.items.length >= 1)
    const specItem = ctx.specLimits.items[0]
    assert.equal(specItem.node_id, DAQ_NODE_ID)
    assert.equal(specItem.control_node_id, control.id)
    assert.ok(specItem.effective.min != null && specItem.effective.max != null, '有效限界必须给出上下限')
    assert.ok(Array.isArray(specItem.layers) && specItem.layers.length >= 1, '必须带分层限界剖面')

    assert.equal(ctx.setpoints.status, 'active-recipe')
    assert.ok(ctx.setpoints.items.length >= 1)
    const spItem = ctx.setpoints.items[0]
    assert.equal(spItem.control_node_id, control.id)
    assert.equal(spItem.node_id, DAQ_NODE_ID)
    assert.equal(spItem.value, 42, '设定值应来自活动配方真实取值')
    assert.equal(spItem.source, 'active-recipe')
    assert.equal(ctx.setpoints.recipe_id, recipe.id)

    assert.equal(ctx.ontology.available, true)
    assert.equal(ctx.ontology.ontology_id, 'ont-r21-ctx')
    assert.equal(ctx.ontology.line_id, line.id)
    assert.ok(ctx.ontology.entity_count >= 0)
    assert.ok(ctx.ontology.rule_count >= 0)
    assert.ok(ctx.ontology.pack_hash)
  })

  it('sidecar 信封为 report_context/2.0,保留 1.0 的 columns/window/line_id', () => {
    const stamps = [1_700_000_000_000, 1_700_000_001_000]
    const perNode = new Map([[DAQ_NODE_ID, new Map(stamps.map(t => [t, 40]))]])
    const sidecar = reportContextOf({
      line: line.id,
      cols: ['TDO3·温度'],
      lineNodes: fakeLineNodes,
      stamps,
      perNode,
      fromMs: stamps[0],
      toMs: stamps[1],
      specLimits: { status: 'ok', reason: '', items: [] },
      setpoints: { status: 'active-recipe', reason: '', recipe_id: recipe.id, recipe_name: recipe.name, items: [] },
      ontology: { available: false, reason: '无已发布本体' },
    })
    const doc = JSON.parse(sidecar)
    assert.equal(doc.schema, 'report_context/2.0')
    assert.equal(doc.line_id, line.id)
    assert.deepEqual(doc.window, { from_ms: stamps[0], to_ms: stamps[1] })
    assert.ok(doc.columns.length === 1)
    assert.equal(doc.columns[0].node_id, DAQ_NODE_ID)
    assert.ok(doc.spec_limits && doc.setpoints && doc.ontology, '三段字段必须存在')
  })

  it('productId 为空:按活动批次产品回退到产品级已发布本体(resolved_by=active-run-product)', () => {
    const prodDraft = svc.createDraft(OWNER, { ontologyId: 'ont-r21-prod', lineId: line.id, productId: product.id })
    svc.publishDraft(prodDraft.id, ADMIN, { allowEmpty: true })
    const active = svc.resolveActiveOntology(line.id, '')
    assert.ok(active, '应回退到活动批次产品对应的已发布本体')
    assert.equal(active.version.productId, product.id)
    assert.equal(active.version.lineId, line.id)
    assert.equal(active.resolvedBy, 'active-run-product')
  })
})
