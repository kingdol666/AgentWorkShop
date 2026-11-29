/**
 * PR11: 根任务默认执行预算 60 分钟（可被 per-task budget_minutes 覆盖）。
 *
 * 复现（2026-11-29）：默认 900s；首轮任务 15:43 创建、15:58 到期、16:03 收口，
 * 一条带 HITL 的产线调优链在 20 分钟处被判死。60 分钟是这类链路的现实下限。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DEFAULT_ROOT_TIMEOUT_MS } from '../shared/config/workshop-defaults'

test('常量 = 60 分钟', () => {
  assert.equal(DEFAULT_ROOT_TIMEOUT_MS, 3_600_000)
})

test('config.yml / schema.json / app schema 的 root_timeout 默认值同步为 60 分钟', () => {
  const config = readFileSync(new URL('../config.yml', import.meta.url), 'utf8')
  assert.match(config, /root_timeout_ms: 3600000/)
  const schema = JSON.parse(readFileSync(new URL('../shared/config/schema.json', import.meta.url), 'utf8')) as { items?: Array<{ key?: string, default?: unknown }>, properties?: Record<string, { default?: unknown }> }
  const flat = JSON.stringify(schema)
  assert.match(flat, /"key":"workshop\.root_timeout_ms"[^}]*"default":3600000/)
  const appSchema = readFileSync(new URL('../app/config/schema.ts', import.meta.url), 'utf8')
  assert.match(appSchema, /root_timeout_ms: z\.number\(\).*default\(DEFAULT_ROOT_TIMEOUT_MS\)/)
})

test('7 处 root_timeout 兜底统一为 DEFAULT_ROOT_TIMEOUT_MS（P3-13 剩余）', () => {
  const files = [
    '../server/services/workshop/runtime/agent-runtime/message.ts',
    '../server/services/workshop/runtime/manager/tasks.ts',
    '../server/services/workshop/runtime/manager/workspace.ts',
    '../server/services/workshop/runtime/scheduler-loop/execute.ts',
    '../server/services/workshop/runtime/manager/runtime-wiring.ts',
    '../server/services/workshop/runtime/scheduler-loop/tick.ts',
    '../server/services/workshop/runtime/task-engine/lifecycle.ts',
  ]
  for (const file of files) {
    const src = readFileSync(new URL(file, import.meta.url), 'utf8')
    assert.doesNotMatch(src, /root_timeout_ms\s*(?:\?\?|\|\|)\s*900_000/, `${file} 仍有 900_000 兜底`)
    assert.match(src, /DEFAULT_ROOT_TIMEOUT_MS/, `${file} 未使用统一默认值`)
  }
})

test('per-task budget_minutes 仍可覆盖默认值（PR1 契约不回退）', () => {
  const manager = readFileSync(new URL('../server/services/workshop/runtime/manager/tasks.ts', import.meta.url), 'utf8')
  assert.match(manager, /declaredRootBudgetMs/)
  assert.match(manager, /budgetMinutes/)
})
