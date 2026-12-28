import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { register } from 'node:module'
import { createApp, createRouter, toWebHandler } from 'h3'

register(new URL('../scripts/_audit/ts-resolve-hook.mjs', import.meta.url))

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-r70-prefab-'))
delete process.env.AW_BENCH_MODE

const { openWorkshopDb } = await import('../server/services/workshop/db/database')
const { listPrefabTemplates } = await import('../server/services/workshop/agent-prefabs/templates')
const { validatePrefabDraft, createAgentPrefabService } = await import('../server/services/workshop/agent-prefabs/service')
const { userRepository } = await import('../server/repositories/user.repository')
const { default: templatesRoute } = await import('../server/api/workshop/agent-prefabs/templates.get')

test('内置 RSI 模板 schema 合法、双语完整、能力仅为既有工具且不自动绑定', () => {
  for (const locale of ['zh', 'en'] as const) {
    const items = listPrefabTemplates(locale)
    assert.equal(items.length, 2)
    assert.deepEqual(items.map(i => i.templateId).sort(), ['rsi-closed-loop-lead', 'rsi-closed-loop-specialist'])
    for (const item of items) {
      const draft = validatePrefabDraft(item.draft)
      assert.ok(item.title.zh && item.title.en && item.description.zh && item.description.en)
      assert.ok(draft.prompt.role.length > 40)
      assert.ok(draft.prompt.scenario.includes('tuning_history_query'))
      assert.ok(draft.prompt.scenario.includes('history_lookup_id'))
      assert.ok(draft.capabilities.some(c => c.id === 'tuning_history_query'))
      assert.ok(draft.capabilities.every(c => c.id !== 'dcw_control' && c.id !== 'param_control'))
      assert.ok(!/(api[_-]?key|token|password|secret)/i.test(JSON.stringify(draft.profile)), '模板不得含凭据配置')
    }
  }
  const specialist = listPrefabTemplates('zh').find(i => i.templateId === 'rsi-closed-loop-specialist')!.draft
  assert.ok(!specialist.capabilities.some(c => c.id === 'dispatch_task'), 'worker 模板不得包含 lead-only 调度工具')
  const lead = listPrefabTemplates('zh').find(i => i.templateId === 'rsi-closed-loop-lead')!.draft
  assert.ok(lead.capabilities.some(c => c.id === 'dispatch_task'))
})

test('草稿经既有服务显式创建/发布/绑定（不会自动创建或触碰现有会话）', () => {
  const db = openWorkshopDb(':memory:')
  try {
    const service = createAgentPrefabService(db)
    const owner = { id: 'u-r70-template', role: 'user' }
    assert.equal(service.list(owner).length, 0, '目录查询不创建草稿')
    for (const item of listPrefabTemplates('zh')) {
      const draft = validatePrefabDraft(item.draft)
      const row = service.create(owner, draft)
      const rev = service.publish(owner, row.id, 0)
      assert.equal(rev.revision, 1)
      const binding = service.buildBinding(owner, row.id, 1, draft.prompt.slots.every(s => s.allowMemberOverride !== false && s.defaultValue)
        ? Object.fromEntries(draft.prompt.slots.filter(s => s.defaultValue).map(s => [s.key, s.defaultValue!]))
        : {})
      assert.equal(binding.prefabId, row.id)
      assert.equal(binding.revision, 1)
    }
  }
  finally {
    db.close()
  }
})

test('GET /api/workshop/agent-prefabs/templates 需要用户登录并返回目录', async () => {
  const user = userRepository.create({ name: 'prefab-tpl', email: `prefab-tpl-${process.pid}@test.local`, password: 'test-password-1', role: 'user', status: 'active' } as never)
  const token = userRepository.createToken(user.id, 'r70-tpl').raw
  const app = createApp()
  const router = createRouter()
  router.get('/api/workshop/agent-prefabs/templates', templatesRoute as never)
  app.use(router)
  const web = toWebHandler(app)
  const res = await web(new Request('http://localhost/api/workshop/agent-prefabs/templates?locale=en', { headers: { authorization: `Bearer ${token}` } }))
  assert.equal(res.status, 200)
  const body = await res.json() as { code: number, data: { items: Array<{ templateId: string, draft: { name: string } }> } }
  assert.equal(body.code, 0)
  assert.equal(body.data.items.length, 2)
  assert.ok(body.data.items.every(x => x.draft.name.length > 0))
  const unauth = await web(new Request('http://localhost/api/workshop/agent-prefabs/templates'))
  assert.equal(unauth.status, 401)
})
