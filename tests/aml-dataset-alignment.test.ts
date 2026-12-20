import { test } from 'node:test'
import assert from 'node:assert/strict'

const { alignSeriesToGridNearest, planTimeBlockSplit } = await import('../server/services/workshop/aml/dataset-builder')

const G = 1_700_000_000_000
const BEAT = 1_000

test('PR166: offset node samples align to nearest grid point within maxInterpMs', () => {
  const exact = alignSeriesToGridNearest(
    [0, 1, 2, 3].map((value, i) => ({ at: G + i * BEAT, value: 10 + value })),
    G,
    4,
    BEAT,
    250,
  )
  const offset = alignSeriesToGridNearest(
    [0, 1, 2, 3].map((value, i) => ({ at: G + i * BEAT + 200, value: 20 + value })),
    G,
    4,
    BEAT,
    250,
  )
  assert.deepEqual(exact.values, [10, 11, 12, 13])
  assert.deepEqual(offset.values, [20, 21, 22, 23])
  assert.equal(exact.missing, 0)
  assert.equal(offset.missing, 0)
})

test('PR166: exact timestamps win, tolerance boundary is accepted, beyond tolerance is missing', () => {
  const exactWins = alignSeriesToGridNearest(
    [{ at: G + 1_000, value: 101 }, { at: G + 1_200, value: 201 }],
    G + 1_000,
    1,
    BEAT,
    250,
  )
  const boundary = alignSeriesToGridNearest(
    [{ at: G + 250, value: 30 }],
    G,
    1,
    BEAT,
    250,
  )
  const beyond = alignSeriesToGridNearest(
    [{ at: G + 300, value: 40 }],
    G,
    1,
    BEAT,
    250,
  )
  assert.deepEqual(exactWins.values, [101], 'an exact sample must beat a nearby offset sample')
  assert.deepEqual(boundary.values, [30], 'a sample exactly at tolerance remains valid')
  assert.equal(beyond.values[0], Number.NaN, 'a sample beyond tolerance is missing')
  assert.equal(beyond.missing, 1)
})

test('single-run time-block split keeps train/val/test non-empty with non-overlapping windows', () => {
  const H = 5
  const F = 3
  const gap = H + F - 1
  const plan = planTimeBlockSplit(100, 0.15, 0.15, gap)
  assert.ok(plan)
  assert.deepEqual([plan.train.count, plan.val.count, plan.test.count], [60, 13, 13])
  assert.equal(plan.droppedWindows, 14)
  assert.equal(plan.train.start, 0)
  assert.equal(plan.val.start, plan.train.start + plan.train.count + gap)
  assert.equal(plan.test.start, plan.val.start + plan.val.count + gap)
  assert.equal(plan.test.start + plan.test.count, 100)
  // 相邻段的窗口观测区间 [i, i+H+F-1] 不得重叠：起点差需 ≥ H+F
  const trainLast = plan.train.start + plan.train.count - 1
  const valLast = plan.val.start + plan.val.count - 1
  assert.ok(plan.val.start - trainLast >= H + F)
  assert.ok(plan.test.start - valLast >= H + F)
})

test('time-block split skips disabled splits and rejects insufficient windows', () => {
  const plan = planTimeBlockSplit(50, 0, 0.2, 4)
  assert.ok(plan)
  assert.equal(plan.val.count, 0)
  assert.ok(plan.train.count >= 1 && plan.test.count >= 1)
  assert.equal(plan.test.start + plan.test.count, 50)
  assert.equal(planTimeBlockSplit(2, 0.15, 0.15, 7), null, 'not enough windows for three disjoint splits')
  assert.equal(planTimeBlockSplit(1, 0.15, 0.15, 7), null)
})
