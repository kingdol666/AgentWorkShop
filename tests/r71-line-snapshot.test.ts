import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_R42_LIVE_GATE = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-r71-line-snapshot-'))
delete process.env.AW_BENCH_MODE
delete process.env.AW_LINE_HOST_BASE_URLS
process.env.AW_HOST_BASE_URL = 'http://legacy.test/'

const { getDcwLineRepo } = await import('../server/services/workshop/dcw/dcw-line.repo')
const { checkLiveGate } = await import('../server/services/workshop/dcw/recipe-write-guard')

test('单线兼容，多线按受信产线映射隔离，改配不能复用已缓存运行态', async (t) => {
  const lines = getDcwLineRepo()
  const a = lines.create({ name: 'A' }).id
  const seen: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(init.redirect, 'error')
    seen.push(url)
    return Response.json({
      ...(url.includes('outer') ? { lineId: a } : {}),
      snapshot: { ts: Date.now(), state: url.includes('stopped') ? 0 : 3, tripCode: 0, link: { state: 'ok' }, ...(url.includes('inner') ? { lineId: a } : {}) },
    })
  })
  assert.equal((await checkLiveGate(a)).ok, true)
  const b = lines.create({ name: 'B' }).id
  for (const id of [a, b, undefined]) assert.equal((await checkLiveGate(id)).ok, false)
  assert.deepEqual(seen, ['http://legacy.test/api/snapshot'])
  process.env.AW_LINE_HOST_BASE_URLS = JSON.stringify({ [a]: 'http://online.test/', [b]: 'http://stopped.test/' })
  assert.equal((await checkLiveGate(a)).ok, true)
  assert.equal((await checkLiveGate(b)).ok, false)
  assert.deepEqual(seen.slice(1), ['http://online.test/api/snapshot', 'http://stopped.test/api/snapshot'])
  for (const config of [
    '', '{', '[]', '{}', JSON.stringify({ [b]: 'http://online.test' }),
    JSON.stringify({ [a]: 'http://online.test', [b]: 'http://Online.test:80/' }),
    JSON.stringify({ [a]: 'file:///tmp' }), JSON.stringify({ [a]: 'https://user:pw@host.test' }),
  ]) {
    process.env.AW_LINE_HOST_BASE_URLS = config
    assert.equal((await checkLiveGate(a)).ok, false)
  }
  assert.equal(seen.length, 3)
  for (const host of ['inner', 'outer']) {
    process.env.AW_LINE_HOST_BASE_URLS = JSON.stringify({ [b]: `http://${host}.test` })
    assert.equal((await checkLiveGate(b)).ok, false)
  }
  assert.equal(seen.length, 5)
})
