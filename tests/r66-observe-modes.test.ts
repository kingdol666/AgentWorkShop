import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-r66-observe-'))
process.env.AW_DATA_DIR = join(process.env.AW_HOME, 'data')
process.env.AW_PROMPTS_DIR = resolve(process.cwd(), '.AgentWorkShop/prompts')

const { promptBlockForMode, resolveEffectiveMode } = await import('../server/services/workshop/shared/execution-mode-policy')
const { OBSERVE_BLOCKED_TOOL_NAMES, HYBRID_TWIN_DIRECT_WRITE_TOOL_NAMES } = await import('../server/services/workshop/agents/tool-classes')
const { observeModeAllowedToolNames } = await import('../server/services/workshop/agents/host-tool-bridge/catalog')
const { getDcwLineRepo } = await import('../server/services/workshop/dcw/dcw-line.repo')
const { assertRecipeOperation } = await import('../server/services/workshop/agents/industrial/recipe-gate')

test('R66 模式提示词: 三模式从 prompts md 渲染，observe/manual/auto 内容可配置', () => {
  const observe = promptBlockForMode('observe', { channel: 'auto', line: 'observe', binding: 'missing', bindings: [] })
  assert.match(observe, /物理零写/)
  assert.match(observe, /MODE_POLICY_BLOCK v1/)
  assert.match(observe, /line=observe/)
  const manual = promptBlockForMode('manual')
  assert.match(manual, /人工审批/)
  const auto = promptBlockForMode('auto')
  assert.match(auto, /预授权自动执行/)
})

test('R66 模式策略: 产线 observe 与频道 observe 一样合成为 observe；manual/auto 叠加最严', () => {
  assert.equal(resolveEffectiveMode({ channelMode: 'auto', lineMode: 'observe', bindingModes: ['auto'] }).mode, 'observe')
  assert.equal(resolveEffectiveMode({ channelMode: 'auto', lineMode: 'auto', bindingModes: ['auto'] }).mode, 'auto')
  assert.equal(resolveEffectiveMode({ channelMode: 'manual', lineMode: 'auto', bindingModes: ['auto'] }).mode, 'manual')
  assert.equal(resolveEffectiveMode({ channelMode: 'auto', lineMode: 'observe', bindingModes: ['manual'] }).mode, 'observe')
})

test('R66 observe: 写工具全部被拒绝，读/分析/自定义 API 读工具保留', () => {
  for (const t of [...HYBRID_TWIN_DIRECT_WRITE_TOOL_NAMES, 'optimization_explore', 'recipe_propose', 'line_start', 'line_stop', 'team_grant_nodes']) {
    assert.equal(OBSERVE_BLOCKED_TOOL_NAMES.has(t), true, `observe 应拒绝 ${t}`)
  }
  const allowed = observeModeAllowedToolNames()
  for (const t of ['daq_query', 'daq_wait_stable', 'custom_api_query', 'mes_fetch', 'recipe_catalog', 'analysis_save', 'analysis_query']) {
    assert.equal(allowed.has(t), true, `observe 应允许 ${t}`)
  }
  for (const t of ['recipe_trial', 'recipe_apply', 'recipe_update', 'recipe_rollback', 'dcw_control', 'line_start', 'line_stop']) {
    assert.equal(allowed.has(t), false, `observe 不应注入 ${t}`)
  }
})

test('R66 observe: 产线 controlMode=observe 时配方操作在授权门前 fail-closed 拒绝；模式切换放开需 confirm', () => {
  const repo = getDcwLineRepo()
  const line = repo.create({ name: 'R66观察线', controlMode: 'observe' })
  assert.equal(repo.controlModeOf(line.id), 'observe')
  const rejected = assertRecipeOperation('ag-observe', { id: 'rc-x', name: '观察线配方', lineId: line.id, params: [] }, 'trial', [])
  assert.equal(rejected.ok, false)
  assert.match(rejected.ok ? '' : rejected.text, /观察模式/)
  assert.throws(() => repo.update(line.id, { controlMode: 'manual' }), /MODE_CONFIRM_REQUIRED|confirm|确认/)
  const manual = repo.update(line.id, { controlMode: 'manual', confirm: true })
  assert.equal(manual.controlMode, 'manual')
  const observeAgain = repo.update(line.id, { controlMode: 'observe' })
  assert.equal(observeAgain.controlMode, 'observe')
  assert.throws(() => repo.update(line.id, { controlMode: 'auto' }), /MODE_CONFIRM_REQUIRED|confirm|确认/)
})
