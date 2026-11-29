/**
 * PR4: 配方版本账本归因。
 *
 * 复现（2026-11-29）：v1 行=185 但描述“185→187”；v2 行=187 但描述“187→189”；
 * v3 行=189 无 by/actorName/description。根因：update() 把旧参数和新变更描述一起入史，
 * versions() 再合成无归因的“当前版本”。
 *
 * 修复后：每行是该版本创建时的参数+归因+时间；当前版就是最后一行账本。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { RecipeParam } from '../shared/dcw-protocol'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-recipe-ledger-'))
delete process.env.AW_BENCH_MODE

const { DcwNode } = await import('../server/services/workshop/dcw/dcw-node')
const { getDcwNodeRepo } = await import('../server/services/workshop/dcw/dcw-node.repo')
const { getDcwProductRepo } = await import('../server/services/workshop/dcw/dcw-product.repo')
const { getDcwRecipeRepo } = await import('../server/services/workshop/dcw/dcw-recipe.repo')

const lineId = 'ln-ledger'
const product = getDcwProductRepo().create({ name: 'Ledger product', lineId })
const node = new DcwNode({
  id: 'dw-ledger-s1', name: 'S1模头温度SP', templateRef: 'dcw-temp-sp', lineId,
  min: 180, max: 210, stepLimit: 2, unit: '℃', decimals: 1, value: 185,
})
getDcwNodeRepo().insert(node)
const repo = getDcwRecipeRepo()

function makeRecipe(name: string) {
  return repo.create({
    name, productId: product.id, lineId,
    params: [{ nodeId: node.id, templateRef: node.templateRef, value: 185, min: 180, max: 210, stepLimit: 2 }],
  })
}
function param(value: number): RecipeParam[] {
  return [{ nodeId: node.id, templateRef: node.templateRef, value, min: 180, max: 210, stepLimit: 2 }]
}
const meta = (description: string) => ({ by: 'agent' as const, actorName: '工艺工程师', actor: 'agent-1', description })

test('新建 v1 → 更新 v2/v3：每版参数/描述/作者一一对应，当前版有归因', () => {
  const recipe = makeRecipe('Ledger A')
  repo.update(recipe.id, { params: param(187) }, meta('步1：185→187'))
  repo.update(recipe.id, { params: param(189) }, meta('步2：187→189'))
  const rows = repo.versions(recipe.id)
  assert.equal(rows.length, 3)
  assert.deepEqual(rows.map(r => r.version), [1, 2, 3])
  assert.equal(rows[0]!.params[0]!.value, 185)
  assert.equal(rows[0]!.description, '初始版本')
  assert.equal(rows[1]!.params[0]!.value, 187)
  assert.equal(rows[1]!.description, '步1：185→187')
  assert.equal(rows[1]!.actorName, '工艺工程师')
  assert.equal(rows[2]!.params[0]!.value, 189)
  assert.equal(rows[2]!.description, '步2：187→189')
  assert.equal(rows[2]!.actorName, '工艺工程师')
  assert.equal(rows[2]!.current, true)
  // 不再合成无归因“当前版本”
  assert.equal(rows.some(r => r.description === '当前版本'), false)
  assert.equal(rows.filter(r => r.current).length, 1)
})

test('旧口径数据：读取标 legacy，不伪造归因；当前版单独合成', () => {
  const recipe = makeRecipe('Ledger legacy')
  recipe.paramsHistory = [{
    version: 1,
    params: param(185),
    at: new Date(Date.now() - 60_000).toISOString(),
    by: 'agent',
    actorName: '旧操作者',
    actor: 'old-agent',
    description: '旧口径：185→187（其实属于下一版）',
  }]
  recipe.version = 2
  recipe.params = param(187)
  const rows = repo.versions(recipe.id)
  const v1 = rows.find(r => r.version === 1)!
  const v2 = rows.find(r => r.version === 2)!
  assert.equal(v1.legacy, true)
  assert.equal(v1.ledger, undefined)
  assert.equal(v2.current, true)
  assert.equal(v2.by, undefined)
  assert.equal(v2.description, '当前版本')
})

test('回退生成新版本 v3，描述与参数一致', () => {
  const recipe = makeRecipe('Ledger revert')
  repo.update(recipe.id, { params: param(187) }, meta('升到 187'))
  repo.revertToVersion(recipe.id, { version: 1 }, meta('回退到 v1 稳定基线'))
  const rows = repo.versions(recipe.id)
  const v3 = rows.find(r => r.version === 3)!
  assert.equal(v3.params[0]!.value, 185)
  assert.match(String(v3.description), /回退到 v1/)
  assert.equal(v3.current, true)
  assert.equal(v3.by, 'agent')
})

test('账本 cap 20：连续更新只保留最近 20 条', () => {
  const recipe = makeRecipe('Ledger cap')
  for (let i = 0; i < 25; i++) {
    repo.update(recipe.id, { params: param(180 + (i % 10) * 2) }, meta(`步${i + 1}`))
  }
  const rows = repo.versions(recipe.id)
  assert.equal(rows.length, 20)
  assert.equal(rows[rows.length - 1]!.current, true)
})
