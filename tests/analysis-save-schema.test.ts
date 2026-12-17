/**
 * R61 回归:analysis_save 的 Agent 面 schema 必须暴露 recipe_run_id。
 * 背景:analysis-tools.ts 的 handler 自 WP-D1 起已接收 recipe_run_id 并入库到
 * analysis_reports.recipe_run_id,但 host-tools.json 的 parameters 漏了该字段且
 * additionalProperties=false —— Agent 无法传入,导致配方证据链外键恒为空。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const toolsUrl = new URL('../.AgentWorkShop/prompts/host-tools.json', import.meta.url)

test('host-tools.json:analysis_save schema 暴露 recipe_run_id 且保持 additionalProperties=false', () => {
  const raw = JSON.parse(readFileSync(toolsUrl, 'utf8')) as unknown
  const list = Array.isArray(raw) ? raw : (raw as { tools?: unknown[] }).tools
  assert.ok(Array.isArray(list), 'host-tools.json 应为工具数组')
  const tool = (list as Array<{ name?: string, parameters?: { properties?: Record<string, unknown>, additionalProperties?: boolean, required?: string[] } }>)
    .find(t => t?.name === 'analysis_save')
  assert.ok(tool, '必须存在 analysis_save 工具定义')
  const props = tool!.parameters?.properties ?? {}
  assert.ok(props.recipe_run_id, 'analysis_save.parameters.properties 必须包含 recipe_run_id')
  const field = props.recipe_run_id as { type?: string, description?: string }
  assert.equal(field.type, 'string')
  assert.match(String(field.description ?? ''), /批次|run|dcw-runs|证据链/i)
  assert.equal(tool!.parameters?.additionalProperties, false, '保持严格 schema(不放开未知字段)')
  assert.deepEqual(tool!.parameters?.required, ['title', 'summary'])
})
