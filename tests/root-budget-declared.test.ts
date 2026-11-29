/**
 * 2026-11-30 评审回归（PR A）：创建期声明预算的纯函数面。
 * 行为级验收（mode+budget 提交 → deadline 生效）在实机轮做，这里钉住换算与上限。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { declaredRootBudgetMs } from '../server/services/workshop/runtime/task-engine/root-budget'

test('declaredRootBudgetMs：5min → 300000ms', () => {
  assert.equal(declaredRootBudgetMs(5), 300_000)
})

test('declaredRootBudgetMs：上限 6h（360min 原样，361 封顶）', () => {
  assert.equal(declaredRootBudgetMs(360), 6 * 3_600_000)
  assert.equal(declaredRootBudgetMs(361), 6 * 3_600_000)
})

test('declaredRootBudgetMs：未声明/非法 → null；小数分钟按比例（lead 路径无 zod,容错）', () => {
  for (const v of [undefined, null, 0, -1, '5', Number.NaN]) {
    assert.equal(declaredRootBudgetMs(v), null, String(v))
  }
  assert.equal(declaredRootBudgetMs(1.5), 90_000)
})
