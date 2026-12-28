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
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-r70-api-'))
delete process.env.AW_BENCH_MODE

const { openWorkshopDb } = await import('../server/services/workshop/db/database')
const { configureAmlRuntime } = await import('../server/services/workshop/aml/runtime')
const { getDcwLineRepo } = await import('../server/services/workshop/dcw/dcw-line.repo')
const { getDcwProductRepo } = await import('../server/services/workshop/dcw/dcw-product.repo')
const { getDcwRecipeRepo } = await import('../server/services/workshop/dcw/dcw-recipe.repo')
const { getDcwNodeRepo } = await import('../server/services/workshop/dcw/dcw-node.repo')
const { DcwNode } = await import('../server/services/workshop/dcw/dcw-node')
const { beginTuningAction } = await import('../server/services/workshop/dcw/tuning-history/store')
const { createChannelRepo } = await import('../server/services/workshop/db/channel.repo')
const { createChannelProductBindingRepo } = await import('../server/services/workshop/db/channel-product-binding.repo')
const { getAgentNodeBindingRepo } = await import('../server/services/workshop/agents/node-bindings.repo')
const { userRepository } = await import('../server/repositories/user.repository')
const { AppError } = await import('../server/utils/errors')
const { createAlarmEventRepo, createApprovalHistoryRepo, createApprovalRequestRepo, createAuditRepo } = await import('../server/services/workshop/db/ops.repo')
const { bindOpsRepos } = await import('../server/services/workshop/ops/ops')
const { default: listRoute } = await import('../server/api/workshop/dcw/tuning-history/index.get')
const { default: detailRoute } = await import('../server/api/workshop/dcw/tuning-history/[id].get')
const { default: notesRoute } = await import('../server/api/workshop/dcw/tuning-history/[id]/notes.post')

const db = openWorkshopDb(join(process.env.AW_HOME!, 'r70-api.sqlite'))
configureAmlRuntime(db)
bindOpsRepos({
  approvalHistory: createApprovalHistoryRepo(db),
  alarmEvents: createAlarmEventRepo(db),
  audit: createAuditRepo(db),
  approvalRequests: createApprovalRequestRepo(db),
})
const channelRepo = createChannelRepo(db)
const productBindingRepo = createChannelProductBindingRepo(db)
const line = getDcwLineRepo().create({ name: 'API line', simulated: false })
const product = getDcwProductRepo().create({ name: 'API product', lineId: line.id })
const otherProduct = getDcwProductRepo().create({ name: 'Other product', lineId: line.id })
const recipeNode = new DcwNode({ id: 'dw-api-1', name: 'API温度', templateRef: 'dcw-temp-sp', lineId: line.id, min: 0, max: 100, unit: '℃', decimals: 1, value: 50 })
getDcwNodeRepo().insert(recipeNode)
const recipeRepo = getDcwRecipeRepo()
const recipe = recipeRepo.create({ name: 'API recipe', productId: product.id, params: [{ nodeId: recipeNode.id, value: 50 }] })
const otherRecipe = recipeRepo.create({ name: 'Other recipe', productId: otherProduct.id, params: [{ nodeId: recipeNode.id, value: 50 }] })

const owner = userRepository.create({ name: 'api-owner', email: `api-owner-${process.pid}@test.local`, password: 'test-password-1', role: 'user', status: 'active' } as never)
const outsider = userRepository.create({ name: 'api-outsider', email: `api-outsider-${process.pid}@test.local`, password: 'test-password-1', role: 'user', status: 'active' } as never)
const ownerToken = userRepository.createToken(owner.id, 'r70-api').raw
const outsiderToken = userRepository.createToken(outsider.id, 'r70-api').raw
userRepository.setGrant(owner.id, line.id, 'readonly', null)

const channel = channelRepo.create({ name: 'API channel', ownerUserId: owner.id }) as unknown as { id: string }
db.prepare('UPDATE channels SET line_id = ? WHERE id = ?').run(line.id, channel.id)
productBindingRepo.replaceForChannel(channel.id, [product.id], 0)

const agentId = 'ag-r70-api'
const agentToken = 'agent-r70-api-token'
getAgentNodeBindingRepo().bind(agentId, recipe.id, 'recipe', 'manual')
const mockManager = {
  findByToken(token: string) {
    if (token !== agentToken) return undefined
    return { id: agentId, channelId: channel.id, name: 'API Agent', harness: 'aw-pi', role: 'worker' as const, config: {} }
  },
  deps: {
    db,
    repos: {
      channelAgents: { findById: (id: string) => id === agentId ? { id: agentId, channelId: channel.id } : undefined },
    },
  },
  getChannelForUser(id: string, userId: string) {
    const row = channelRepo.findById(id)
    if (!row || row.ownerUserId !== userId) throw new AppError(403, 'SCOPE_VIOLATION', 'channel 不属于当前用户')
    return row
  },
}
;(globalThis as typeof globalThis & { __workshopManager?: unknown }).__workshopManager = mockManager

const mk = (label: string, opts: { channelId?: string, productId?: string, recipeId?: string, created?: string } = {}) => beginTuningAction(db, {
  kind: 'update', trigger: 'agent', lineId: line.id, productId: opts.productId ?? product.id, recipeId: opts.recipeId ?? recipe.id,
  recipeName: label, environment: 'production', channelId: opts.channelId ?? channel.id,
  baseRecipeVersion: 1, resultRecipeVersion: 2,
  baselineParams: [{ nodeId: recipeNode.id, value: 50, min: 0, max: 100 }],
  windows: [{ nodeId: 'dn-api', min: 10, max: 90 }],
  changes: [{ nodeId: recipeNode.id, name: 'API温度', fromValue: 50, toValue: 52, delta: 2 }],
  rationale: label,
})!.actionId
const idA = mk('API A')
const idB = mk('API B')
const idOther = mk('Other B', { productId: otherProduct.id, recipeId: otherRecipe.id })

const app = createApp()
const router = createRouter()
router.get('/api/workshop/dcw/tuning-history', listRoute as never)
router.get('/api/workshop/dcw/tuning-history/:id', detailRoute as never)
router.post('/api/workshop/dcw/tuning-history/:id/notes', notesRoute as never)
app.use(router)
const web = toWebHandler(app)

interface ApiItem { id: string, productId: string, channelId: string, lessons?: unknown[] }
interface ApiBody {
  code: unknown
  message: string
  data: { total?: number, items?: ApiItem[], item?: { id: string, productId: string, lessons?: unknown[] }, nextCursor?: string | null }
}
async function request(path: string, token = ownerToken, init: { method?: string, body?: unknown } = {}): Promise<{ status: number, body: ApiBody }> {
  const res = await web(new Request(`http://localhost${path}`, {
    method: init.method ?? 'GET',
    headers: { authorization: `Bearer ${token}`, ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  }))
  return { status: res.status, body: await res.json() as ApiBody }
}
const q = (extra = '') => `/api/workshop/dcw/tuning-history?lineId=${line.id}&productId=${product.id}&recipeId=${recipe.id}&environment=production${extra}`

test('列表与详情按产线/产品/配方/环境授权，未授权返回 403/404', async () => {
  const ok = await request(q())
  assert.equal(ok.status, 200)
  assert.equal(ok.body.code, 0)
  assert.equal(ok.body.data.total, 2)
  assert.ok(ok.body.data.items!.some(x => x.id === idB))
  assert.ok(ok.body.data.items!.every(x => x.id !== idOther && x.productId === product.id))

  const denied = await request(q(), outsiderToken)
  assert.equal(denied.status, 403)

  const detail = await request(`/api/workshop/dcw/tuning-history/${idA}`)
  assert.equal(detail.status, 200)
  assert.equal(detail.body.data.item.id, idA)
  const detailDenied = await request(`/api/workshop/dcw/tuning-history/${idA}`, outsiderToken)
  assert.equal(detailDenied.status, 404, '未授权详情不泄露存在性')
  const detailOther = await request(`/api/workshop/dcw/tuning-history/${idOther}`)
  assert.equal(detailOther.status, 200, '人类产线 readonly 可读该线其他产品/配方历史')
  assert.equal(detailOther.body.data.item.productId, otherProduct.id)
})

test('列表校验范围参数、分页游标绑定筛选，权限变更即时生效', async () => {
  const missing = await request('/api/workshop/dcw/tuning-history')
  assert.equal(missing.status, 400)
  const badEnv = await request(q('').replace('environment=production', 'environment=bad'))
  assert.equal(badEnv.status, 400)
  const badLimit = await request(q('&limit=101'))
  assert.equal(badLimit.status, 400)
  const page1 = await request(q('&limit=1'))
  assert.equal(page1.status, 200)
  assert.equal(page1.body.data.items.length, 1)
  assert.ok(page1.body.data.nextCursor)
  const page2 = await request(q(`&limit=1&cursor=${encodeURIComponent(page1.body.data.nextCursor)}`))
  assert.equal(page2.status, 200)
  assert.equal(page2.body.data.items.length, 1)
  assert.notEqual(page2.body.data.items[0].id, page1.body.data.items[0].id)
  const mismatch = await request(q(`&kind=trial&cursor=${encodeURIComponent(page1.body.data.nextCursor)}`))
  assert.equal(mismatch.status, 400)

  userRepository.setGrant(owner.id, line.id, null, null)
  const revoked = await request(q())
  assert.equal(revoked.status, 403)
  userRepository.setGrant(owner.id, line.id, 'readonly', null)
})

test('Agent 只能读本频道绑定、同线/产品/配方/节点范围内的记录', async () => {
  const ok = await request(q(), agentToken)
  assert.equal(ok.status, 200)
  assert.equal(ok.body.data.total, 2, '同频道且同绑定配方记录可见')
  assert.ok(ok.body.data.items!.every(x => x.channelId === channel.id))

  // 另一个频道记录（同线同产品同配方）不可被 Agent 读取
  const otherChannel = channelRepo.create({ name: 'Other channel', ownerUserId: owner.id })
  const foreign = mk('foreign-channel', { channelId: (otherChannel as unknown as { id: string }).id })
  const hidden = await request(q(), agentToken)
  assert.equal(hidden.status, 200)
  assert.ok(!hidden.body.data.items!.some(x => x.id === foreign))

  // 请求其他产品明确拒绝
  const cross = await request(`/api/workshop/dcw/tuning-history?lineId=${line.id}&productId=${otherProduct.id}&recipeId=${otherRecipe.id}&environment=production`, agentToken)
  assert.equal(cross.status, 403)

  // 请求其他频道明确拒绝
  const crossChannel = await request(q(`&channelId=${(otherChannel as unknown as { id: string }).id}`), agentToken)
  assert.equal(crossChannel.status, 403)

  // Agent 详情不能读其他频道 404
  const otherDetail = await request(`/api/workshop/dcw/tuning-history/${foreign}`, agentToken)
  assert.equal(otherDetail.status, 404)
})

test('人工备注需 operate grant、Agent token 拒绝、幂等追加并审计', async () => {
  const path = `/api/workshop/dcw/tuning-history/${idA}/notes`
  const readonlyDenied = await request(path, ownerToken, { method: 'POST', body: { text: '只读用户不可写备注' } })
  assert.equal(readonlyDenied.status, 403)
  userRepository.setGrant(owner.id, line.id, 'operate', null)
  const agentDenied = await request(path, agentToken, { method: 'POST', body: { text: 'Agent 不可写人工备注' } })
  assert.equal(agentDenied.status, 403)
  const outsiderDenied = await request(path, outsiderToken, { method: 'POST', body: { text: '越权备注' } })
  assert.equal(outsiderDenied.status, 404, '无产线权限与不存在同码，避免存在性探测')
  const empty = await request(path, ownerToken, { method: 'POST', body: { text: '   ' } })
  assert.equal(empty.status, 400)
  const overlong = await request(path, ownerToken, { method: 'POST', body: { text: '长'.repeat(501) } })
  assert.equal(overlong.status, 400)

  const first = await request(path, ownerToken, { method: 'POST', body: { text: '人工复核：该轮 keep 不代表改善', clientRequestId: 'note-r70-1' } })
  assert.equal(first.status, 200)
  assert.equal(first.body.data.item!.lessons!.length, 1)
  const replay = await request(path, ownerToken, { method: 'POST', body: { text: '人工复核：该轮 keep 不代表改善', clientRequestId: 'note-r70-1' } })
  assert.equal(replay.status, 200)
  assert.equal(replay.body.data.item!.lessons!.length, 1, '相同 clientRequestId 幂等')
  const conflict = await request(path, ownerToken, { method: 'POST', body: { text: '不同内容复用同一 clientRequestId', clientRequestId: 'note-r70-1' } })
  assert.equal(conflict.status, 409, '相同幂等键不同内容必须冲突而非静默重放')
  const audit = db.prepare('SELECT COUNT(*) AS n FROM audit_log WHERE action = \'tuning.record.note\'').get() as { n: number }
  assert.ok(audit.n >= 1)
})

test('维护开关下 REST 列表/详情/备注一致 503 且不写备注', async () => {
  process.env.AW_TUNING_HISTORY_DISABLED = '1'
  try {
    assert.equal((await request(q())).status, 503)
    assert.equal((await request(`/api/workshop/dcw/tuning-history/${idA}`)).status, 503)
    const note = await request(`/api/workshop/dcw/tuning-history/${idA}/notes`, ownerToken, { method: 'POST', body: { text: '维护期不应追加' } })
    assert.equal(note.status, 503)
    const item = db.prepare('SELECT record_json FROM tuning_records WHERE id = ?').get(idA) as { record_json: string }
    assert.ok(!String(JSON.parse(item.record_json).lessons).includes('维护期不应追加'))
  }
  finally {
    delete process.env.AW_TUNING_HISTORY_DISABLED
  }
})
