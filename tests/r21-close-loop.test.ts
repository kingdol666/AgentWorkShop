/**
 * R21 收口修复单测(AW-01/02/03/04/08):
 *  - AW-01 产线启停:lineStop 经 DCW 咽喉向「运行命令」节点写 0(审计/限界同口径);
 *  - AW-02 RSI 到期自动判定:到窗 pending 回填;无 DAQ 保持 unassessed 留原因;
 *    同节点后续干预取代旧记录(superseded);调度器默认关闭;
 *  - AW-03 AML 数据集:清洗 MAD=0 稳健兜底(恒常序列不误杀;全 0 序列不抛);
 *  - AW-04 本体:空草稿(实体+规则皆空)发布被 EMPTY_ONTOLOGY 门拦截;
 *  - AW-08 rag-bridge:关键词兜底检索 URL 携带 kb_id。
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const testDir = fileURLToPath(new URL('.', import.meta.url))

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-r21-'))
delete process.env.AW_BENCH_MODE

const { openWorkshopDb } = await import('../server/services/workshop/db/database/open')
const { configureAmlRuntime } = await import('../server/services/workshop/aml/runtime')
const db = openWorkshopDb(join(process.env.AW_HOME!, 'r21.sqlite'))
configureAmlRuntime(db)

// ===== AW-02:干预台账 + 到期自动判定调度器 =====

const ledger = await import('../server/services/workshop/aml/intervention-ledger')
const scheduler = await import('../server/services/workshop/aml/intervention-scheduler')

describe('AW-02 RSI 到期自动判定', () => {
  it('到窗 pending 干预:无 DAQ 数据时保持 unassessed 并记录原因(不造假数据)', async () => {
    const id = ledger.recordIntervention({
      nodeId: 'dw-r21-a',
      nodeName: '吹压SP',
      lineId: 'ln-r21',
      fromValue: 2.6,
      toValue: 2.4,
      actualValue: 2.4,
      ack: 'readback-verified',
      path: 'agent',
      actor: 'ag-1',
      channelId: 'ch-1',
      targetNodeId: 'daq-r21-a',
      settleMs: 1, // 1ms 即到窗
    })
    assert.ok(id)
    // 立刻判定:DAQ 控制器无该节点序列 → 样本不足,保持 unassessed
    // 注入未来时间戳,避免落账与扫描同毫秒导致判读窗未到而漏选
    const res = await scheduler.runDueInterventionAssessments(Date.now() + 1000)
    assert.equal(res.unassessed >= 1, true)
    const row = ledger.interventionById(id!)!
    assert.equal(row.verdict, 'unassessed')
    assert.ok(row.verdictDetail?.reason, '必须记录未判定原因')
    assert.ok((row.verdictDetail?.preSamples as number) >= 0)
  })

  it('同节点后续干预取代旧记录:旧 pending 标记 superseded(幂等)', async () => {
    const older = ledger.recordIntervention({
      nodeId: 'dw-r21-b',
      lineId: 'ln-r21',
      fromValue: 10,
      toValue: 9,
      actualValue: 9,
      ack: 'readback-verified',
      path: 'agent',
      targetNodeId: 'daq-r21-b',
      settleMs: 1,
    })
    // 稍后再落一条同节点干预(留足时间让两条都过判读窗)
    await new Promise(r => setTimeout(r, 20))
    const newer = ledger.recordIntervention({
      nodeId: 'dw-r21-b',
      lineId: 'ln-r21',
      fromValue: 9,
      toValue: 8.5,
      actualValue: 8.5,
      ack: 'readback-verified',
      path: 'agent',
      targetNodeId: 'daq-r21-b',
      settleMs: 1,
    })
    assert.ok(older && newer)
    await scheduler.runDueInterventionAssessments(Date.now() + 1000)
    const olderRow = ledger.interventionById(older!)!
    const newerRow = ledger.interventionById(newer!)!
    assert.equal(olderRow.verdict, 'superseded')
    assert.equal(olderRow.verdictDetail?.supersededBy, newer)
    // 新一轮扫描幂等:旧记录已是 superseded,不会被再次选中
    const again = await scheduler.runDueInterventionAssessments(Date.now() + 1000)
    assert.equal(again.superseded, 0)
    assert.equal(newerRow.verdict !== 'superseded', true)
  })

  it('同节点连续两次写:首行未收口即在落账点被新写取代,第二条保留(superseded 在台账入口闭环)', async () => {
    const first = ledger.recordIntervention({
      nodeId: 'dw-r21-c',
      lineId: 'ln-r21',
      fromValue: 10,
      toValue: 11,
      actualValue: 11,
      ack: 'readback-verified',
      path: 'agent',
      targetNodeId: 'daq-r21-c',
      settleMs: 1,
    })
    // 首行经调度器回填:无 DAQ 样本 → unassessed(不造假结论)
    await scheduler.runDueInterventionAssessments(Date.now() + 1000)
    const firstBefore = ledger.interventionById(first!)!
    assert.equal(firstBefore.verdict, 'unassessed')

    const second = ledger.recordIntervention({
      nodeId: 'dw-r21-c',
      lineId: 'ln-r21',
      fromValue: 11,
      toValue: 12,
      actualValue: 12,
      ack: 'readback-verified',
      path: 'agent',
      targetNodeId: 'daq-r21-c',
      settleMs: 1,
    })

    const firstRow = ledger.interventionById(first!)!
    const secondRow = ledger.interventionById(second!)!
    assert.equal(firstRow.verdict, 'superseded')
    assert.equal(firstRow.verdictDetail?.supersededBy, second)
    assert.notEqual(secondRow.verdict, 'superseded')
  })

  it('调度器默认关闭:AML_SCHEDULER_INTERVAL_MS 未设/0 时不挂定时器', () => {
    delete process.env.AML_SCHEDULER_INTERVAL_MS
    scheduler.stopInterventionAssessmentScheduler()
    const started = scheduler.startInterventionAssessmentScheduler()
    assert.equal(started, undefined)
  })
})

// ===== AW-03:清洗稳健兜底 =====

const { cleanPoints } = await import('../server/services/workshop/aml/clean')

describe('AW-03 AML 清洗 MAD 兜底', () => {
  it('恒常序列不被误杀;单点离群仍被剔除;全 0 序列不抛错', () => {
    const constant: Array<{ at: number, value: number }> = Array.from({ length: 21 }, (_, i) => ({ at: i * 1000, value: 10 }))
    const keptConst = cleanPoints(constant, { hampelK: 5 })
    assert.equal(keptConst.values.length, 21, '恒常序列的正常值不应被 Hampel 误判尖峰')

    const withOutlier = constant.map(p => ({ ...p }))
    withOutlier[10]!.value = 50
    const keptOut = cleanPoints(withOutlier, { hampelK: 5 })
    assert.equal(keptOut.values.length, 20, '离群点仍应被剔除')
    assert.ok(keptOut.values.every(v => v.value !== 50))

    const zeros: Array<{ at: number, value: number }> = Array.from({ length: 21 }, (_, i) => ({ at: i * 1000, value: 0 }))
    assert.doesNotThrow(() => cleanPoints(zeros, { hampelK: 5 }))
  })
})

// ===== AW-04:本体空草稿发布门 =====

const svc = await import('../server/services/workshop/ontology/ontology.service')
const { resetOntologyRepo, parseDraftRow } = await import('../server/services/workshop/ontology/repo')
resetOntologyRepo()

describe('AW-04 本体空草稿发布门', () => {
  it('实体与规则皆空 → 发布被 EMPTY_ONTOLOGY 拒绝;显式 allowEmpty 放行', () => {
    const OWNER = { userId: 'u-r21', role: 'editor' as const }
    const ADMIN = { userId: 'u-r21-admin', role: 'admin' as const }
    const draft = svc.createDraft(OWNER, { ontologyId: 'ont-r21', lineId: 'ln-r21-ont' })
    const emptyDoc = parseDraftRow(draft)
    emptyDoc.entities = []
    emptyDoc.rules = []
    emptyDoc.relations = []
    emptyDoc.bindings = []
    svc.updateDraft(draft.id, OWNER, { doc: emptyDoc, expectedRev: draft.rev })

    let rejected = false
    try {
      svc.publishDraft(draft.id, ADMIN)
    }
    catch (err) {
      rejected = true
      assert.equal((err as { code?: string }).code, 'EMPTY_ONTOLOGY')
    }
    assert.equal(rejected, true, '空草稿必须被发布门拦截')

    // 显式允许空本体(空重建场景):不再抛 EMPTY_ONTOLOGY
    const ok = svc.publishDraft(draft.id, ADMIN, { allowEmpty: true })
    assert.ok(ok.version.id === 'ont-r21')
  })
})

// ===== AW-01:产线启停控制语义(控制器层) =====

const { getDcwController } = await import('../server/services/workshop/dcw/dcw-controller')
const { getDcwLineRepo } = await import('../server/services/workshop/dcw/dcw-line.repo')
const { getDcwProductRepo } = await import('../server/services/workshop/dcw/dcw-product.repo')
const { getDcwRecipeRepo } = await import('../server/services/workshop/dcw/dcw-recipe.repo')
const { getDcwNodeRepo } = await import('../server/services/workshop/dcw/dcw-node.repo')
const { DcwNode } = await import('../server/services/workshop/dcw/dcw-node')

describe('AW-01 产线启停', () => {
  it('lineStop 经 DCW 咽喉向运行命令节点写 0(离线收窗后命令落地)', async () => {
    const lineRepo = getDcwLineRepo()
    const productRepo = getDcwProductRepo()
    const recipeRepo = getDcwRecipeRepo()
    const line = lineRepo.create({ name: 'R21 测试线' })
    const product = productRepo.create({ name: 'R21 产品', lineId: line.id })

    // 运行命令节点(MW0):1=运行 / 0=停机;按名称/语义解析,不硬编码 id
    const cmdNode = new DcwNode({
      id: 'dw-r21-cmd',
      templateRef: 'dcw-temp-sp',
      lineId: line.id,
      name: 'R21 OpenPLC·运行命令',
      min: 0,
      max: 1,
      semantics: 'PLC运行命令 cmd_run MW0: 1=运行 / 0=停机',
    })
    // 配方参数节点(开跑必需)
    const spNode = new DcwNode({
      id: 'dw-r21-sp',
      templateRef: 'dcw-temp-sp',
      lineId: line.id,
      name: 'R21 吹压SP',
      min: 0,
      max: 100,
    })
    getDcwNodeRepo().insert(cmdNode)
    getDcwNodeRepo().insert(spNode)
    const recipe = recipeRepo.create({
      name: 'R21 配方',
      productId: product.id,
      params: [{ nodeId: spNode.id, value: 50, min: 0, max: 100, unit: 'bar' }],
    })

    const ctrl = getDcwController()
    // 先开跑(命令节点初值 0 → 未在线,走配方下发)
    await ctrl.lineStart(line.id, recipe.id, { source: 'recipe', actor: 'system', actorName: 'r21-test' })
    assert.equal(ctrl.lineState(line.id).active, true)

    // 停线:运行命令节点应被写 0
    ctrl.lineStop(line.id)
    // stopRunCommand 是 detached 异步驱动事务(治理审计/台账/防抖落盘分属不同异步段),
    // 给足落盘时间后再断言命令字
    await new Promise(r => setTimeout(r, 500))
    const after = ctrl.byId(cmdNode.id)
    assert.ok(after, '运行命令节点仍在库中')
    const cmdValue = typeof after!.value === 'number' ? after!.value : after!.readValue
    assert.equal(cmdValue, 0, '停线后运行命令(MW0)必须为 0')
    assert.equal(ctrl.lineState(line.id).active, false)
  })

  it('lineStart 源码:命令字已在线时跳过整批配方重写(幂等)', () => {
    const src = readFileSync(join(testDir, '../server/services/workshop/dcw/dcw-controller/lines.ts'), 'utf8')
    assert.match(src, /resolveRunCommandNode/)
    assert.match(src, /alreadyOnline/)
    assert.match(src, /if \(!alreadyOnline\)/, '已在线分支不得重复写配方参数')
  })
})

// ===== AW-08:rag-bridge 关键词兜底补 kb_id =====

describe('AW-08 rag-bridge keyword fallback', () => {
  it('关键词兜底检索 URL 携带 kb_id(不再跨库扫描)', () => {
    const src = readFileSync(join(testDir, '../server/plugins-builtin/rag-bridge/index.mjs'), 'utf8')
    const kwBlock = src.slice(src.indexOf('/api/kb/search'))
    assert.match(kwBlock, /kb_id=\$\{encodeURIComponent\(kbSel\.kbId\)\}/, '兜底 URL 必须带 kb_id=kbSel.kbId')
  })
})
