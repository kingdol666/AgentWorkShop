/**
 * Task 10：aw-pi 的模型目录面与 profile 支持矩阵。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { awPiCatalog } from '../server/services/workshop/agents/harness-models'
import { applyProfileToConfig, effortSettingKeyOf, profileSupportOf } from '../server/services/workshop/agent-prefabs/profile'

test('profileSupportOf("aw-pi") = provider+model+effort 全支持', () => {
  assert.deepEqual(profileSupportOf('aw-pi'), { provider: true, model: true, effort: true })
  assert.equal(effortSettingKeyOf('aw-pi'), 'thinkingLevel')
})

test('applyProfileToConfig 把 effort 写成 config.effort 与 thinkingLevel', () => {
  const next = applyProfileToConfig('aw-pi', { provider: 'ustc', model: 'deepseek-flash', effort: 'high' })
  assert.equal(next.provider, 'ustc')
  assert.equal(next.model, 'deepseek-flash')
  assert.equal(next.effort, 'high')
  assert.equal(next.thinkingLevel, 'high')
})

test('applyProfileToConfig 拒绝 aw-pi 不认识的 effort', () => {
  assert.throws(
    () => applyProfileToConfig('aw-pi', { effort: 'turbo' }),
    (err: { code?: string }) => err?.code === 'HARNESS_PROFILE_UNSUPPORTED',
  )
})

test('awPiCatalog：按 provider 分组，reasoning 模型带 effort 档位', async () => {
  const catalog = await awPiCatalog(async () => [
    { provider: 'ustc', id: 'deepseek-flash', reasoning: true },
    { provider: 'ustc', id: 'k3', reasoning: false },
    { provider: 'zhipu', id: 'glm-5.3-flash', reasoning: true },
  ])
  assert.equal(catalog.effortMode, 'levels')
  const ustc = catalog.providers.find(p => p.id === 'ustc')
  assert.ok(ustc)
  assert.deepEqual(ustc!.models.map(m => m.id), ['deepseek-flash', 'k3'])
  assert.ok(ustc!.models[0]!.efforts.includes('high'))
  assert.deepEqual(ustc!.models[1]!.efforts, [])
  assert.equal(catalog.providers.length, 2)
})

test('awPiCatalog：目录读取失败返回空目录而不是抛出', async () => {
  const failingLoader = async (): Promise<Array<{ provider: string, id: string, reasoning: boolean }>> => {
    throw new Error('no models.json')
  }
  const catalog = await awPiCatalog(failingLoader)
  assert.deepEqual(catalog.providers, [])
  assert.match(String(catalog.note), /models\.json/)
})
