/**
 * PR7: onboarding 产品绑定。
 *
 * 复现（2026-11-29）：forge 建了集成频道但从不 PUT /products；
 * provision-line 建了产品但摘要不输出 productId；建会话直接 400
 * SESSION_PRODUCT_REQUIRED / 403 SESSION_PRODUCT_NOT_BOUND。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { bindChannelProduct } from '../scripts/onboarding/lib.mjs'

test('bindChannelProduct: 未绑定 → GET revision 后 PUT 追加产品', async () => {
  const calls = []
  const fake = async (method, url, body) => {
    calls.push({ method, url, body })
    if (method === 'GET') return { code: 0, data: { productIds: [], revision: 3 } }
    return { code: 0, data: { productIds: ['pd-1'], revision: 4 } }
  }
  const res = await bindChannelProduct(fake, 'tok', 'ch-1', 'pd-1')
  assert.deepEqual(res, { ok: true, changed: true, revision: 4, productIds: ['pd-1'], message: undefined })
  assert.equal(calls.length, 2)
  assert.equal(calls[0].method, 'GET')
  assert.equal(calls[1].method, 'PUT')
  assert.deepEqual(calls[1].body, { expectedRevision: 3, productIds: ['pd-1'] })
})

test('bindChannelProduct: 已绑定 → 幂等，不再 PUT', async () => {
  const calls = []
  const fake = async (method, url, body) => {
    calls.push({ method, url, body })
    return { code: 0, data: { productIds: ['pd-1', 'pd-2'], revision: 7 } }
  }
  const res = await bindChannelProduct(fake, 'tok', 'ch-1', 'pd-1')
  assert.equal(res.changed, false)
  assert.equal(res.ok, true)
  assert.equal(res.revision, 7)
  assert.deepEqual(res.productIds, ['pd-1', 'pd-2'])
  assert.equal(calls.length, 1)
})

test('bindChannelProduct: PUT 失败 → ok=false 并保留 message', async () => {
  const fake = async method => method === 'GET'
    ? { code: 0, data: { productIds: [], revision: 0 } }
    : { code: 'CONFLICT', message: 'revision mismatch' }
  const res = await bindChannelProduct(fake, 'tok', 'ch-1', 'pd-1')
  assert.equal(res.ok, false)
  assert.equal(res.message, 'revision mismatch')
})

test('onboarding 脚本接线：provision 输出 productId，forge 调用产品绑定', () => {
  const provision = readFileSync(new URL('../scripts/onboarding/provision-line.mjs', import.meta.url), 'utf8')
  assert.match(provision, /JSON\.stringify\(\{ lineId, dcw: dcwMap, daq: daqMap, recipeId, productId, reused \}\)/)
  assert.match(provision, /productId = found\.productId/)
  const forge = readFileSync(new URL('../scripts/onboarding/forge-channel.mjs', import.meta.url), 'utf8')
  assert.match(forge, /bindChannelProduct/)
  assert.match(forge, /频道产品绑定/)
  assert.match(forge, /production_line_integrated/)
})
