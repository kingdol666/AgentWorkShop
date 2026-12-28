import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-r70-recovery-'))
delete process.env.AW_BENCH_MODE

const { openWorkshopDb } = await import('../server/services/workshop/db/database')
const { configureAmlRuntime } = await import('../server/services/workshop/aml/runtime')
const {
  beginTuningAction, appendTuningEvent, getRecordById, listAllRecords,
  reconcilePendingTuning, rebuildTuningProjection, queryTuningHistory,
} = await import('../server/services/workshop/dcw/tuning-history/store')
const { captureDispatchStart, captureAttemptStarted } = await import('../server/services/workshop/dcw/tuning-history')
const { getDcwLineRepo } = await import('../server/services/workshop/dcw/dcw-line.repo')

const db = openWorkshopDb(join(process.env.AW_HOME!, 'r70-recovery.sqlite'))
configureAmlRuntime(db)
const line = getDcwLineRepo().create({ name: 'Recovery line', simulated: true })
const recipe = {
  id: 'rc-rec', name: 'Recovery recipe', lineId: line.id, productId: 'pd-rec', version: 3,
  description: '', daqWindows: [{ nodeId: 'dn-rec', min: 0, max: 100 }], createdAt: '', updatedAt: '',
  params: [{ nodeId: 'dw-rec', templateRef: 'dcw-temp-sp', value: 10, min: 0, max: 100, stepLimit: 2 }],
} as const

test('intent 无 attempt 判未发送；进入驱动边界后判 unknown；reconcile 不触碰设备写', async () => {
  const before = listAllRecords(db).length
  const handle = captureDispatchStart({
    recipe: recipe as never,
    baselineSnapshot: recipe.params as never,
    baselineVersion: 3,
    overrides: [{ nodeId: 'dw-rec', value: 12 }],
    trial: true,
    actor: { source: 'agent', actor: 'ag-rec', actorName: 'Agent Rec', channelId: 'ch-rec', hypothesis: '恢复测试' },
  })
  assert.ok(handle)
  const untouched = handle!.actionId
  assert.equal(getRecordById(db, untouched)!.executionStatus, 'pending')
  assert.equal(listAllRecords(db).length, before + 1)
  // 未进入驱动边界前即崩溃：可以证明未发送
  const rep1 = reconcilePendingTuning(db)
  assert.ok(rep1.notSent.includes(untouched))
  assert.equal(getRecordById(db, untouched)!.executionStatus, 'not_sent')
  assert.equal(getRecordById(db, untouched)!.dispatch, null)

  const h2 = captureDispatchStart({
    recipe: { ...recipe, params: [{ ...recipe.params[0], value: 12 }] } as never,
    baselineSnapshot: recipe.params as never,
    baselineVersion: 3,
    overrides: [{ nodeId: 'dw-rec', value: 12 }],
    trial: true,
    actor: { source: 'agent', actor: 'ag-rec', actorName: 'Agent Rec', channelId: 'ch-rec', hypothesis: '恢复测试2' },
  })!
  captureAttemptStarted(h2, { attemptId: 'att-rec-1', nodeId: 'dw-rec', requestedValue: 12 })
  const rep2 = reconcilePendingTuning(db)
  assert.ok(rep2.unknown.includes(h2.actionId))
  const rec = getRecordById(db, h2.actionId)!
  assert.equal(rec.executionStatus, 'unknown')
  assert.equal(rec.status, 'unknown')
  assert.equal(rec.completeness, 'partial')
  assert.equal(rec.dispatch, null, '未收到回执不能伪造完成批次')
})

test('事件账重建哈希一致；重复事件不覆盖首写；冲突告警保留原事件', () => {
  const h = beginTuningAction(db, {
    kind: 'update', lineId: line.id, productId: 'pd-rec', recipeId: 'rc-rec', recipeName: 'Recovery recipe',
    environment: 'sil', baselineParams: recipe.params,
    changes: [{ nodeId: 'dw-rec', fromValue: 10, toValue: 12, delta: 2 }],
    rationale: '重建测试',
  })!
  appendTuningRefsForTest(h.actionId)
  const snapshot = () => JSON.stringify(listAllRecords(db).map(r => ({ ...r, updatedAt: undefined, createdAt: undefined })).sort((a, b) => a.id.localeCompare(b.id)))
  const before = snapshot()
  const count = rebuildTuningProjection(db)
  assert.ok(count >= 2)
  assert.equal(snapshot(), before)
  // 同一 sourceId 不同内容：保留首次事件，返回 conflict
  const conflict = appendTuningEvent(db, {
    actionId: h.actionId, type: 'note', sourceId: 'fixed-note',
    payload: { lesson: { text: '第一次', by: 'user', actor: 'u', at: '2026-12-28T00:00:00.000Z', clientRequestId: 'fixed-note' } },
  })
  assert.equal(conflict.inserted, true)
  const dup = appendTuningEvent(db, {
    actionId: h.actionId, type: 'note', sourceId: 'fixed-note',
    payload: { lesson: { text: '第二次覆盖尝试', by: 'user', actor: 'u', at: '2026-12-28T00:00:00.000Z', clientRequestId: 'fixed-note' } },
  })
  assert.equal(dup.duplicate, true)
  assert.equal(dup.conflict, true)
  const rec = getRecordById(db, h.actionId)!
  assert.equal(rec.lessons.length, 1)
  assert.equal(rec.lessons[0]!.text, '第一次')
})

function appendTuningRefsForTest(actionId: string) {
  appendTuningEvent(db, {
    actionId, type: 'refs', sourceId: 'refs-test',
    payload: { claimIds: ['cl-1'], reportIds: ['ar-1'], nodeIds: ['dw-rec'] },
  })
}

test('关闭开关不创建新事件，读取旧记录仍可用；恢复后不补写缺失事件', () => {
  const h = beginTuningAction(db, { kind: 'update', lineId: line.id, productId: 'pd-rec', recipeId: 'rc-rec', environment: 'sil', baselineParams: recipe.params, rationale: '开关测试' })!
  const countBefore = db.prepare('SELECT COUNT(*) AS n FROM tuning_events').get() as { n: number }
  process.env.AW_TUNING_HISTORY_DISABLED = '1'
  try {
    assert.equal(beginTuningAction(db, { kind: 'update', lineId: line.id, productId: 'pd-rec', recipeId: 'rc-rec', environment: 'sil', baselineParams: recipe.params }), null)
    assert.equal(reconcilePendingTuning(db).notSent.length, 0)
    const countAfter = db.prepare('SELECT COUNT(*) AS n FROM tuning_events').get() as { n: number }
    assert.equal(countAfter.n, countBefore.n)
    const page = queryTuningHistory(db, { unrestricted: true }, { lineId: line.id, productId: 'pd-rec', recipeId: 'rc-rec', environment: 'sil' })
    assert.ok(page.items.some(x => x.id === h.actionId))
  }
  finally {
    delete process.env.AW_TUNING_HISTORY_DISABLED
  }
})
