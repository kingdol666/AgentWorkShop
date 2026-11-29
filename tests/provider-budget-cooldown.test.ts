/**
 * PR8: 供应商预算墙 —— 精确分类 + 跨 Agent 全局冷却。
 *
 * 复现（2026-11-29）：任意 422 都归 budget；per-agent 熔断冷却仅 5min，
 * 而供应商窗口是 3h；4 个 agent 在 55s 内打出 46 条 ExceededBudget。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  PROVIDER_BUDGET_COOLDOWN_MS,
  classifyHarnessFailure,
  clearProviderBudgetCooldown,
  providerBudgetCooldown,
  providerKeyOf,
  recordProviderBudgetBlock,
} from '../server/services/workshop/runtime/agent-runtime/harness-failure'

test('分类：只有 422 + 预算特征才归 budget；参数 422 归 other', () => {
  assert.equal(classifyHarnessFailure('OMP_LLM_422', '422 ExceededBudget: Key over 3h budget. Spend=$30.0038, Limit=$30.00'), 'budget')
  assert.equal(classifyHarnessFailure('OMP_LLM_ERROR', 'budget_exceeded param=422'), 'budget')
  assert.equal(classifyHarnessFailure('OMP_LLM_422', '422 Invalid parameter: temperature must be <= 2'), 'other')
  assert.equal(classifyHarnessFailure('OMP_LLM_400', 'invalid request'), 'other')
})

test('冷却：同 provider/model 全局生效，3h 过期，跨 key 不串', () => {
  clearProviderBudgetCooldown()
  const t0 = 1_700_000_000_000
  const key = providerKeyOf('ustc', 'deepseek-flash')
  const entry = recordProviderBudgetBlock(key, '422 ExceededBudget: Spend=$30.0038, Limit=$30.00', t0)
  assert.equal(entry.until, t0 + PROVIDER_BUDGET_COOLDOWN_MS)
  assert.equal(entry.spend, '30.0038')
  assert.equal(entry.limit, '30.00')
  assert.ok(providerBudgetCooldown(key, t0 + 1))
  assert.equal(providerBudgetCooldown(providerKeyOf('ustc', 'other-model'), t0 + 1), null)
  assert.equal(providerBudgetCooldown(key, t0 + PROVIDER_BUDGET_COOLDOWN_MS), null)
  assert.equal(providerBudgetCooldown(key, t0 + PROVIDER_BUDGET_COOLDOWN_MS + 1), null)
})

test('冷却复位：clear 单 key / 全部', () => {
  clearProviderBudgetCooldown()
  const a = providerKeyOf('ustc', 'a')
  const b = providerKeyOf('ustc', 'b')
  recordProviderBudgetBlock(a, 'budget', 1_000)
  recordProviderBudgetBlock(b, 'budget', 1_000)
  clearProviderBudgetCooldown(a)
  assert.equal(providerBudgetCooldown(a, 1_001), null)
  assert.ok(providerBudgetCooldown(b, 1_001))
  clearProviderBudgetCooldown()
  assert.equal(providerBudgetCooldown(b, 1_001), null)
})

test('运行时接线：开回合前查冷却，budget 失败时记录全局冷却', () => {
  const src = readFileSync(new URL('../server/services/workshop/runtime/agent-runtime/message.ts', import.meta.url), 'utf8')
  assert.match(src, /providerBudgetCooldown\(providerKey\)/)
  assert.match(src, /recordProviderBudgetBlock\(providerKey/)
  assert.match(src, /PROVIDER_BUDGET_BLOCKED/)
})
