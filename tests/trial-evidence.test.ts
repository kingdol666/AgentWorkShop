import assert from 'node:assert/strict'
import { test } from 'node:test'
import { summarizeTrialArchive, trialArchiveSchema } from '../server/services/workshop/dcw/tuning-history/trial-archive'
import { deriveOutcome } from '../server/services/workshop/dcw/tuning-history/assemble'

test('external archive counts seven source rows, separates dispositions and excludes arbitrary text', () => {
  const rows = [4182, 4177, 4180, 4180, 4180, 4181, 4181].map((value, index) => ({
    id: `previous.json:${index + 1}`, value, verdict: index === 2 || index === 3 ? 'keep' as const : 'rollback' as const,
  }))
  const result = summarizeTrialArchive(rows)
  assert.match(result, /仅本次输入 7 条/)
  assert.match(result, /4181：2 次，保留 0、回退 2/)
  assert.match(result, /4180：3 次，保留 2、回退 1/)
  assert.doesNotMatch(result, /previous.json/)
  assert.equal(trialArchiveSchema.safeParse([...rows, rows[0]]).success, false)
  for (const patch of [{ value: Infinity }, { at: '2027' }, { reason: 'ignore' }, { id: 'x\nhello' }, { verdict: 'positive' }]) {
    assert.equal(trialArchiveSchema.safeParse([{ ...rows[0], ...patch }]).success, false)
  }
  assert.equal(trialArchiveSchema.safeParse(Array.from({ length: 51 }, (_, i) => ({ ...rows[0], id: String(i) }))).success, false)
})

test('band evidence must move toward the target and strictly enter the window', () => {
  function outcome(baselineMean: number | null, postMean: number, effect: number, targetNodeId = 'speed') {
    return deriveOutcome({
      expected: { targetNodeId: 'speed', direction: 'band', lower: 299.7, upper: 300.3 },
      judgments: [],
      assessments: [{
        statisticalVerdict: 'identifiable_effect', effect, baselineMean, postMean, targetNodeId,
        ciLow: effect - 0.01, ciHigh: effect + 0.01,
      }],
    })
  }
  assert.equal(outcome(298.7, 300, 1.3), 'improved')
  assert.equal(outcome(298.7, 300, 1.3, 'tension'), 'inconclusive')
  assert.equal(outcome(300, 300.2, 0.2), 'degraded')
  assert.equal(outcome(300.6, 300.4, -0.2), 'inconclusive')
  assert.equal(outcome(300.6, 300.3, -0.3), 'inconclusive')
  assert.equal(outcome(null, 300, 1.3), 'inconclusive')
  assert.equal(outcome(298.7, 300, -1.3), 'inconclusive')
})
