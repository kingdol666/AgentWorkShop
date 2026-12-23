/**
 * P2 干预台账单测(科学探索计划,docs/plans/2026-11-02-scientific-exploration-plan.md):
 *  - 台账往返:record → attach verdict → 读回(verdict/effect/CI/MDE/verdictDetail)
 *  - 前置门数据源:pendingUnclosedEvent(判读窗未满)/ recentBlockedVerdictEvent(欠功效建议窗未过)
 *  - 无判读上下文路径(manual/recipe)→ unassessed,不参与前置门拦截
 *  - 写咽喉挂钩:recordDcwWriteOps 成功路径落台账一行(ack/readback/path/channel 归因)+ 10s 去重不重复落行
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-intv-ledger-'))

const ledger = await import('../server/services/workshop/aml/intervention-ledger')
const { recordDcwWriteOps, opsWriteMemo } = await import('../server/services/workshop/dcw/dcw-controller/write-audit')

// AML runtime 引导(与 aml-job-success.test.ts 同范式):打开库(含 SCHEMA_SQL 幂等建表)后注入 runtime
const { openWorkshopDb } = await import('../server/services/workshop/db/database/open')
const { configureAmlRuntime } = await import('../server/services/workshop/aml/runtime')
configureAmlRuntime(openWorkshopDb(join(process.env.AW_HOME!, 'intervention-ledger.sqlite')))

const engineVerdict = (verdict: string, significant = false) => ({ verdict, significant, reasons: [] }) as Parameters<typeof ledger.verdictCodeOf>[0]

describe('intervention-ledger 台账往返', () => {
  it('record → attach → 读回:verdict/effect/CI/MDE/verdictDetail 全落', () => {
    const id = ledger.recordIntervention({
      nodeId: 'dw-t1',
      nodeName: '吹压SP',
      lineId: 'ln-t',
      fromValue: 2.6,
      toValue: 2.4,
      actualValue: 2.4,
      ack: 'readback-verified',
      path: 'agent',
      actor: 'ag-1',
      channelId: 'ch-1',
      hypothesis: '测试假设',
      targetNodeId: 'daq-t',
      criterion: { metric: 'wall_thickness', op: '>', threshold: 0.003, mde: 0.003 },
      settleMs: 45_000,
    })
    assert.ok(id, '台账写入应返回 id')
    const row = ledger.latestIntervention('dw-t1')
    assert.ok(row)
    assert.equal(row!.verdict, 'pending')
    assert.equal(row!.fromValue, 2.6)
    assert.equal(row!.toValue, 2.4)
    assert.equal(row!.ack, 'readback-verified')
    assert.equal(row!.criterion?.mde, 0.003)
    assert.equal(row!.targetNodeId, 'daq-t')

    assert.ok(ledger.attachAssessment(id!, {
      verdict: 'underpowered',
      effect: 0.0012,
      ciLow: -0.002,
      ciHigh: 0.004,
      mde: 0.0042,
      detail: { suggestedWindowMs: 100, postCoveragePeriods: 0.17 },
    }))
    const after = ledger.latestIntervention('dw-t1')!
    assert.equal(after.verdict, 'underpowered')
    assert.equal(after.effect, 0.0012)
    assert.equal(after.mde, 0.0042)
    assert.equal((after.verdictDetail?.suggestedWindowMs as number), 100)
    const line = ledger.interventionLines([after])[0] ?? ''
    assert.match(line, /欠功效/)
    assert.match(line, /MDE/)
  })

  it('无判读上下文路径 → unassessed,不参与前置门拦截', () => {
    ledger.recordIntervention({ nodeId: 'dw-t2', lineId: 'ln-t', fromValue: 1, toValue: 2, actualValue: null, path: 'manual', actor: 'u1' })
    const row = ledger.latestIntervention('dw-t2')!
    assert.equal(row.verdict, 'unassessed')
    assert.equal(ledger.pendingUnclosedEvent('dw-t2'), null)
  })

  it('verdictCodeOf:引擎五态映射(负结果≠欠功效)', () => {
    assert.equal(ledger.verdictCodeOf(engineVerdict('IDENTIFIABLE', true)), 'identifiable_effect')
    assert.equal(ledger.verdictCodeOf(engineVerdict('IDENTIFIABLE', false)), 'no_resolvable_effect')
    assert.equal(ledger.verdictCodeOf(engineVerdict('UNDERPOWERED')), 'underpowered')
    assert.equal(ledger.verdictCodeOf(engineVerdict('CONFOUNDED')), 'confounded')
    assert.equal(ledger.verdictCodeOf(engineVerdict('INSUFFICIENT_DATA')), 'unassessed')
  })
})

describe('前置门数据源(时间窗语义,短窗实测)', () => {
  it('pendingUnclosedEvent:判读窗内非空,窗满/收口后为 null', async () => {
    const id = ledger.recordIntervention({ nodeId: 'dw-gate', lineId: 'ln-t', fromValue: 1, toValue: 1.1, actualValue: null, path: 'agent', actor: 'a', targetNodeId: 'daq-t', settleMs: 120 })
    assert.ok(ledger.pendingUnclosedEvent('dw-gate'), '判读窗内必须拦截')
    ledger.attachAssessment(id!, { verdict: 'no_resolvable_effect' })
    assert.equal(ledger.pendingUnclosedEvent('dw-gate'), null, '已收口不再拦截')
    await sleep(140)
    assert.equal(ledger.pendingUnclosedEvent('dw-gate'), null)
  })

  it('recentBlockedVerdictEvent:欠功效建议窗内拦截,窗满放行', async () => {
    const id = ledger.recordIntervention({ nodeId: 'dw-gate2', lineId: 'ln-t', fromValue: 1, toValue: 1.1, actualValue: null, path: 'agent', actor: 'a', targetNodeId: 'daq-t', settleMs: 50 })
    ledger.attachAssessment(id!, { verdict: 'underpowered', detail: { suggestedWindowMs: 120 } })
    const blocked = ledger.recentBlockedVerdictEvent('dw-gate2')
    assert.ok(blocked, '建议窗内必须拦截')
    assert.equal(blocked!.suggestedWindowMs, 120)
    await sleep(140)
    assert.equal(ledger.recentBlockedVerdictEvent('dw-gate2'), null, '建议窗满放行')
  })
})

describe('R34-02 criterion 契约(§5.1 schema)', () => {
  it('explore 判据落库:新键 basis/direction/targetValue 透传,缺省阈值/MDE 保持 null', () => {
    const id = ledger.recordIntervention({
      nodeId: 'dw-crit-1', lineId: 'ln-crit', fromValue: 1, toValue: 1.2, actualValue: 1.2,
      path: 'agent', actor: 'ag-c', targetNodeId: 'daq-c',
      criterion: { metric: 'weight', op: 'gt', threshold: null, mde: 0.02, basis: 'explore', direction: 'max', targetValue: 32.5 },
    })
    assert.ok(id)
    const row = ledger.latestIntervention('dw-crit-1')!
    assert.equal(row.criterion?.metric, 'weight')
    assert.equal(row.criterion?.op, 'gt')
    assert.equal(row.criterion?.basis, 'explore')
    assert.equal(row.criterion?.direction, 'max')
    assert.equal(row.criterion?.targetValue, 32.5)
    assert.equal(row.criterion?.threshold, null)
    assert.equal(row.criterion?.mde, 0.02)
  })

  it('meta.criterion 经写咽喉透传到台账行', () => {
    opsWriteMemo.clear()
    recordDcwWriteOps({
      id: 'dw-crit-2',
      node: { name: '吹压', lineId: 'ln-crit' },
      eng: 1.2, prevValue: 1,
      outcome: { ok: true, message: 'ok', ack: 'readback-verified', readback: 1.2 },
      src: 'agent',
      meta: { source: 'agent', actor: 'ag-c', criterion: { metric: 'weight', op: 'lt', threshold: null, mde: null, basis: 'recipe' } },
      recipeRunId: null,
    })
    const row = ledger.latestIntervention('dw-crit-2')!
    assert.equal(row.criterion?.metric, 'weight')
    assert.equal(row.criterion?.basis, 'recipe')
    assert.equal(row.criterion?.threshold, null)
    assert.equal(row.criterion?.mde, null)
    opsWriteMemo.clear()
  })

  it('非法 op / 缺 metric 归一为 null,不臆造阈值', () => {
    ledger.recordIntervention({
      nodeId: 'dw-crit-3', lineId: 'ln-crit', fromValue: 1, toValue: 1.1, actualValue: null,
      path: 'agent', actor: 'ag-c', targetNodeId: 'daq-c',
      criterion: { metric: '', op: '~~', threshold: 0.1, mde: 0.01 },
    })
    const row = ledger.latestIntervention('dw-crit-3')!
    assert.equal(row.criterion, null)
  })

  it('旧 op 符号(>=、<=)兼容映射到新枚举', () => {
    ledger.recordIntervention({
      nodeId: 'dw-crit-4', lineId: 'ln-crit', fromValue: 1, toValue: 1.1, actualValue: null,
      path: 'agent', actor: 'ag-c', targetNodeId: 'daq-c',
      criterion: { metric: 'x', op: '>=', threshold: 2, mde: null },
    })
    const row = ledger.latestIntervention('dw-crit-4')!
    assert.equal(row.criterion?.op, 'ge')
  })
})

describe('写咽喉挂钩(recordDcwWriteOps → 台账)', () => {
  it('成功路径落一行:ack/readback/path/channel 归因;同值 10s 去重不重复落行', () => {
    opsWriteMemo.clear()
    const args = {
      id: 'dw-hook-1',
      node: { name: '温度SP', unit: '℃', lineId: 'ln-hook' },
      eng: 63.5,
      prevValue: 61 as number | null,
      outcome: { ok: true, message: 'ok', ack: 'readback-verified', readback: 63.5 },
      src: 'agent' as const,
      meta: { source: 'agent' as const, actor: 'ag-9', channelId: 'ch-hook' },
      recipeRunId: null as string | null,
    }
    recordDcwWriteOps(args)
    const row = ledger.latestIntervention('dw-hook-1')
    assert.ok(row, '写咽喉成功路径必须落台账')
    assert.equal(row!.path, 'agent')
    assert.equal(row!.ack, 'readback-verified')
    assert.equal(row!.actualValue, 63.5)
    assert.equal(row!.fromValue, 61)
    assert.equal(row!.channelId, 'ch-hook')
    const before = ledger.listInterventions({ nodeId: 'dw-hook-1', limit: 50 }).length
    recordDcwWriteOps(args)
    const after = ledger.listInterventions({ nodeId: 'dw-hook-1', limit: 50 }).length
    assert.equal(after, before, '同值 10s 去重内不重复落行')
    opsWriteMemo.clear()
  })
})

describe('R34-13 superseded / unassessed 覆盖(§6.12,TEST-FIX 不造样本)', () => {
  it('同节点新干预落账 → 旧未收口行标 superseded,detail 带 supersededBy;新行仍 pending', () => {
    const older = ledger.recordIntervention({
      nodeId: 'dw-sup-old', lineId: 'ln-sup', fromValue: 1, toValue: 1.1, actualValue: 1.1,
      path: 'agent', actor: 'ag-sup', targetNodeId: 'daq-sup',
    })
    assert.ok(older)
    const newer = ledger.recordIntervention({
      nodeId: 'dw-sup-new', lineId: 'ln-sup', fromValue: 1.1, toValue: 1.2, actualValue: 1.2,
      path: 'agent', actor: 'ag-sup', targetNodeId: 'daq-sup',
    })
    assert.ok(newer)
    const oldRow = ledger.listInterventions({ lineId: 'ln-sup', limit: 20 })
      .find(r => r.id === older)!
    assert.equal(oldRow.verdict, 'superseded')
    assert.equal(oldRow.verdictDetail?.supersededBy, newer, 'superseded 详情必须记录取代方 id')
    assert.match(String(oldRow.verdictDetail?.reason ?? ''), /同节点更新的受控写/)
    const newRow = oldRow ? ledger.listInterventions({ lineId: 'ln-sup', limit: 20 }).find(r => r.id === newer)! : null!
    assert.equal(newRow.verdict, 'pending')
    // superseded 旧行不再进入待判定队列
    assert.equal(ledger.duePendingInterventions(Number(new Date()) + 60_000).find(r => r.id === older), undefined)
    // 标签可读
    assert.equal(ledger.verdictLabel('superseded'), '已被后续干预取代')
  })

  it('已判定行不被新干预覆盖为 superseded(幂等选择范围只含 pending/unassessed)', () => {
    const judged = ledger.recordIntervention({
      nodeId: 'dw-sup-judged', lineId: 'ln-sup-j', fromValue: 1, toValue: 1.05, actualValue: 1.05,
      path: 'agent', actor: 'ag-j', targetNodeId: 'daq-j',
    })
    assert.ok(ledger.attachAssessment(judged!, { verdict: 'underpowered', effect: 0.001, ciLow: -0.002, ciHigh: 0.004, mde: 0.0042 }))
    ledger.recordIntervention({
      nodeId: 'dw-sup-j-new', lineId: 'ln-sup-j', fromValue: 1.05, toValue: 1.1, actualValue: 1.1,
      path: 'agent', actor: 'ag-j', targetNodeId: 'daq-j',
    })
    const row = ledger.listInterventions({ lineId: 'ln-sup-j', limit: 20 }).find(r => r.id === judged)!
    assert.equal(row.verdict, 'underpowered', '已判定行不得被取代逻辑回写')
  })

  it('无判读上下文行标 unassessed,标签可识别,不臆造效应/CI/MDE 样本', () => {
    const id = ledger.recordIntervention({
      nodeId: 'dw-una', lineId: 'ln-una', fromValue: 1, toValue: 1.2, actualValue: null,
      path: 'manual', actor: 'u-una',
    })
    const row = ledger.listInterventions({ lineId: 'ln-una', limit: 20 }).find(r => r.id === id)!
    assert.equal(row.verdict, 'unassessed')
    assert.equal(row.effect, null)
    assert.equal(row.ciLow, null)
    assert.equal(row.ciHigh, null)
    assert.equal(row.mde, null)
    assert.equal(ledger.verdictLabel('unassessed'), '未判定(无判读上下文)')
    const line = ledger.interventionLines([row])[0]!
    assert.match(line, /未判定/)
    assert.doesNotMatch(line, /效应=/, '无估计量行不得出现效应样本')
    // 无判读上下文行不参与前置门拦截
    assert.equal(ledger.pendingUnclosedEvent('dw-una'), null)
  })
})
