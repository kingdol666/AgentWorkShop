import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-r70-followup-'))
delete process.env.AW_BENCH_MODE
delete process.env.AW_PROMPTS_DIR

const { isProductionTool, scopeHostToolsForRole } = await import('../server/services/workshop/agents/host-tool-bridge/catalog')

test('tuning_history_query 归为产线工具，通用频道注入面不开放', () => {
  assert.equal(isProductionTool('tuning_history_query'), true)
  const generic = scopeHostToolsForRole('worker', undefined, 'zh', 'generic')
  assert.equal(generic.tools.some(t => t.name === 'tuning_history_query'), false)
  assert.equal(generic.excluded.get('tuning_history_query')?.reason, 'PROFILE_DENIED')
  const production = scopeHostToolsForRole('worker', undefined, 'zh', 'production_line_integrated')
  assert.equal(production.tools.some(t => t.name === 'tuning_history_query'), true)
})

test('回填脚本自动解析 .nuxt tsconfig 供 tsx 别名加载', () => {
  const script = readFileSync(new URL('../scripts/backfill-tuning-history.mjs', import.meta.url), 'utf8')
  assert.match(script, /\.nuxt/)
  assert.match(script, /tsconfig\.server\.json/)
  assert.match(script, /register\(\{ tsconfig \}\)/)
})
