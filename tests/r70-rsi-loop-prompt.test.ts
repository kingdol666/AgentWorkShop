import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-r70-prompt-'))
delete process.env.AW_BENCH_MODE
delete process.env.AW_PROMPTS_DIR

const { renderPrompt, loadHostToolDefs } = await import('../server/services/workshop/prompts/loader')
const { openWorkshopDb } = await import('../server/services/workshop/db/database')
const { configureAmlRuntime } = await import('../server/services/workshop/aml/runtime')
const { getDcwLineRepo } = await import('../server/services/workshop/dcw/dcw-line.repo')
const { getDcwProductRepo } = await import('../server/services/workshop/dcw/dcw-product.repo')
const { getDcwRecipeRepo } = await import('../server/services/workshop/dcw/dcw-recipe.repo')
const { getDcwNodeRepo } = await import('../server/services/workshop/dcw/dcw-node.repo')
const { DcwNode } = await import('../server/services/workshop/dcw/dcw-node')
const { getAgentNodeBindingRepo } = await import('../server/services/workshop/agents/node-bindings.repo')
const { industrialLoopGuide } = await import('../server/services/workshop/agents/industrial-context')

const db = openWorkshopDb(join(process.env.AW_HOME!, 'r70-prompt.sqlite'))
configureAmlRuntime(db)

test('rsi-loop 双语提示词可渲染，包含先查史/引用/不可信数据/判定口径', () => {
  const zh = renderPrompt('rsi-loop')
  const en = renderPrompt('rsi-loop.en')
  assert.match(zh, /tuning_history_query/)
  assert.match(zh, /history_lookup_id/)
  assert.match(zh, /history_record_ids/)
  assert.match(zh, /不可信参考数据/)
  assert.match(zh, /keep.*不等于改善|不等于改善/)
  assert.match(zh, /recipe_rollback\(dispatch=true\)/)
  assert.match(zh, /dcw_judge/)
  assert.match(en, /tuning_history_query/)
  assert.match(en, /untrusted reference data/i)
  assert.match(en, /history_lookup_id/)
  assert.match(en, /recipe_rollback\(dispatch=true\)/)
  assert.ok(!/[\u4e00-\u9fff]/.test(en), '英文提示词不应混入 CJK')
})

test('工业作业环优先加载 rsi-loop，缺失时回退内置 v2 文案，不破坏既有绑定', async () => {
  const line = getDcwLineRepo().create({ name: 'Prompt line', simulated: true })
  const product = getDcwProductRepo().create({ name: 'Prompt product', lineId: line.id })
  const node = new DcwNode({ id: 'dw-prompt-1', name: 'Prompt温度', templateRef: 'dcw-temp-sp', lineId: line.id, min: 0, max: 100, unit: '℃', decimals: 1 })
  getDcwNodeRepo().insert(node)
  const recipe = getDcwRecipeRepo().create({ name: 'Prompt recipe', productId: product.id, params: [{ nodeId: node.id, value: 50 }] })
  const agentId = 'ag-r70-prompt'
  getAgentNodeBindingRepo().bind(agentId, recipe.id, 'recipe', 'manual')

  const guide = industrialLoopGuide(agentId, 'zh')
  assert.match(guide, /RSI 闭环 v3/)
  assert.match(guide, /tuning_history_query/)
  assert.match(guide, /recipe_/)
  const guideEn = industrialLoopGuide(agentId, 'en')
  assert.match(guideEn, /RSI closed loop v3/)
  assert.ok(!/[\u4e00-\u9fff]/.test(guideEn), '英文作业环不应混入 CJK')

  const emptyPrompts = mkdtempSync(join(tmpdir(), 'aw-r70-empty-prompts-'))
  writeFileSync(join(emptyPrompts, 'README.txt'), 'no prompts here')
  const oldDir = process.env.AW_PROMPTS_DIR
  process.env.AW_PROMPTS_DIR = emptyPrompts
  try {
    const fallback = industrialLoopGuide(agentId, 'zh')
    assert.match(fallback, /工业调控作业环/)
    assert.match(fallback, /七步|steps|recipe_/)
  }
  finally {
    if (oldDir === undefined) delete process.env.AW_PROMPTS_DIR
    else process.env.AW_PROMPTS_DIR = oldDir
  }
})

test('PromptEditor 白名单与保存接口支持 rsi-loop(.en)，工具目录含新查询与统一判定口径', () => {
  const panel = readFileSync(join(process.cwd(), 'app/components/settings/PromptEditorPanel.vue'), 'utf8')
  assert.match(panel, /'rsi-loop'/)
  assert.match(panel, /'rsi-loop\.en'/)
  const putRoute = readFileSync(join(process.cwd(), 'server/api/system/prompts/[name].put.ts'), 'utf8')
  assert.match(putRoute, /rsi-loop/)
  const defs = loadHostToolDefs('zh')
  const query = defs.find(d => d.name === 'tuning_history_query')
  assert.ok(query, '工具目录应声明 tuning_history_query')
  assert.match(query!.description, /不可信参考数据/)
  assert.match(query!.description, /lookupId/)
  const judge = defs.find(d => d.name === 'dcw_judge')
  assert.ok(judge)
  assert.match(judge!.description, /no_resolvable_effect|统计效果/)
  assert.ok(!/必须再调 dcw_rollback 执行/.test(judge!.description), '不能引导调用已停用的 dcw_rollback')
  const enDefs = loadHostToolDefs('en')
  const enJudge = enDefs.find(d => d.name === 'dcw_judge')
  assert.match(enJudge!.description, /recipe_rollback\(dispatch=true\)/)
  for (const name of ['recipe_update', 'recipe_rollback', 'recipe_trial', 'recipe_apply', 'recipe_propose']) {
    const tool = defs.find(d => d.name === name)
    assert.ok(tool)
    assert.ok(JSON.stringify(tool!.parameters).includes('history_lookup_id'), `${name} 应声明 history_lookup_id`)
    assert.ok(JSON.stringify(tool!.parameters).includes('history_record_ids'), `${name} 应声明 history_record_ids`)
  }
})
