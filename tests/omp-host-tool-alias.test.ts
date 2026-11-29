/**
 * PR9: OMP 宿主工具别名缩短 + 直调提示。
 *
 * 复现（2026-11-29）：旧别名 64 字符；任务历史 162 条 write(xd://aw_...)，
 * 其中参数 JSON 错误 2 条。缩短别名并在描述中明确“直接按工具名调用”。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { hostToolAlias, hostToolDescription } from '../server/services/workshop/agents/omp-agent/tool-alias'

test('别名 ≤32 字符、前缀稳定、不同工具不撞', () => {
  const nonce = 'a'.repeat(32)
  const a1 = hostToolAlias(nonce, 'dispatch_task')
  const a2 = hostToolAlias(nonce, 'recipe_versions')
  const a3 = hostToolAlias(nonce, 'dispatch_task')
  assert.ok(a1.length <= 32, a1)
  assert.match(a1, /^aw_[0-9a-f]{8}_[0-9a-f]{8}_dispatch_ta$/)
  assert.equal(a1, a3)
  assert.notEqual(a1, a2)
})

test('描述明确要求直接调用，禁止 write(xd://...)', () => {
  const d = hostToolDescription('dispatch_task', 'Dispatch a child task.')
  assert.match(d, /Canonical tool: dispatch_task/)
  assert.match(d, /directly by its exact name/)
  assert.match(d, /write\(xd:\/\/\.\.\.\)/)
})

test('运行时接线：lifecycle 使用短别名；stale 过滤兼容新旧格式', () => {
  const lifecycle = readFileSync(new URL('../server/services/workshop/agents/omp-agent/lifecycle.ts', import.meta.url), 'utf8')
  assert.match(lifecycle, /hostToolAlias\(nonce, tool\.name\)/)
  assert.match(lifecycle, /hostToolDescription\(tool\.name/)
  assert.doesNotMatch(lifecycle, /slice\(0, 16\)/)
  const steer = readFileSync(new URL('../server/services/workshop/agents/omp-agent/tools-steer.ts', import.meta.url), 'utf8')
  assert.match(steer, /aw_\(\[0-9a-f\]\{32\}_\[0-9a-f\]\{16\}\|\[0-9a-f\]\{8\}_\[0-9a-f\]\{8\}\)_/)
})
