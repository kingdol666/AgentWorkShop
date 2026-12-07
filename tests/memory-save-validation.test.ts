/**
 * save_memory 参数契约回归:
 *   历史缺陷:缺 title 时 handler 把 undefined 传给 AgentMemory.save,
 *   再进入 FTS/摘要路径抛 TypeError(HTTP 500),或更糟地以 200 + 空标题落库。
 *   修复:HTTP 桥与工具层复用 validateSaveMemoryArgs → 缺 title/content 一律 400/isError。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

const { validateSaveMemoryArgs } = await import('../server/services/workshop/agents/host-tool-bridge/tools/memory-args')

test('缺 title → 拒绝', () => {
  assert.match(String(validateSaveMemoryArgs({ content: '有效内容' })), /title 必填/)
})
test('title 空白 → 拒绝', () => {
  assert.match(String(validateSaveMemoryArgs({ title: '   ', content: '有效内容' })), /title 必填/)
})
test('缺 content → 拒绝', () => {
  assert.match(String(validateSaveMemoryArgs({ title: '标题' })), /content 必填/)
})
test('title/content 合法 → 通过', () => {
  assert.equal(validateSaveMemoryArgs({ title: '产线结论', content: '厚度 25.0μm 达标' }), null)
})
