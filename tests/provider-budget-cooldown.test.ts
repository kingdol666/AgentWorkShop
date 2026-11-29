/**
 * 供应商预算墙口径（2026-11-29 第二轮修正）。
 *
 * 用户明确要求：USTC $30/3h 是外部配额，平台不要做跨 Agent 长冷却/封禁；
 * 命中时只需把供应商原始报错展示到前端（任务失败原因）。
 *
 * 本文件保留两类回归：
 *  1) 422 只有同时带预算/配额特征才归 budget（参数错误不得误报预算墙）；
 *  2) 运行时不再有 provider 级冷却闸门，错误原文经 applyEvent error 进入任务 history。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { classifyHarnessFailure } from '../server/services/workshop/runtime/agent-runtime/harness-failure'

test('分类：只有 422 + 预算特征才归 budget；参数 422 归 other', () => {
  assert.equal(classifyHarnessFailure('OMP_LLM_422', '422 ExceededBudget: Key over 3h budget. Spend=$30.0038, Limit=$30.00'), 'budget')
  assert.equal(classifyHarnessFailure('OMP_LLM_ERROR', 'budget_exceeded param=422'), 'budget')
  assert.equal(classifyHarnessFailure('OMP_LLM_422', '422 Invalid parameter: temperature must be <= 2'), 'other')
  assert.equal(classifyHarnessFailure('OMP_LLM_400', 'invalid request'), 'other')
})

test('不再做 provider 级冷却/封禁（用户口径：只展示报错）', () => {
  const src = readFileSync(new URL('../server/services/workshop/runtime/agent-runtime/message.ts', import.meta.url), 'utf8')
  assert.doesNotMatch(src, /providerBudgetCooldown/)
  assert.doesNotMatch(src, /recordProviderBudgetBlock/)
  assert.doesNotMatch(src, /PROVIDER_BUDGET_BLOCKED/)
})

test('供应商原始报错进入任务 history（前端 FAILED 原因可见）', () => {
  const src = readFileSync(new URL('../server/services/workshop/runtime/task-engine/transition.ts', import.meta.url), 'utf8')
  assert.match(src, /执行失败\(\$\{event\.error\.code\}\): \$\{String\(event\.error\.message/)
})
