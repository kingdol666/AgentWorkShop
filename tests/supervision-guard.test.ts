/**
 * 调度决策形状守卫（R21 实机回归）：模型输出 [12,14] 曾被当作决策，
 * execute 的 `'taskId' in 12` 抛 TypeError。非对象/无 kind 元素必须丢弃。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

const { isDecisionObject, filterDecisionObjects } = await import(
  '../server/services/workshop/agents/supervision-guard'
)

test('isDecisionObject accepts only non-array objects with a non-empty kind', () => {
  assert.equal(isDecisionObject({ kind: 'wait' }), true)
  assert.equal(isDecisionObject({ kind: 'dispatch', assigneeId: 'a' }), true)
  assert.equal(isDecisionObject(12), false)
  assert.equal(isDecisionObject('dispatch'), false)
  assert.equal(isDecisionObject(null), false)
  assert.equal(isDecisionObject(undefined), false)
  assert.equal(isDecisionObject([]), false)
  assert.equal(isDecisionObject([{ kind: 'wait' }]), false)
  assert.equal(isDecisionObject({ kind: '' }), false)
  assert.equal(isDecisionObject({ kind: '   ' }), false)
  assert.equal(isDecisionObject({}), false)
})

test('filterDecisionObjects keeps valid decisions and drops numeric noise', () => {
  const decisions = filterDecisionObjects<{ kind: string }>([
    12,
    14,
    null,
    { kind: 'wait', reason: 'budget' },
    { kind: 'cancel', taskId: 't-1' },
  ])
  assert.deepEqual(decisions.map(d => d.kind), ['wait', 'cancel'])
})
