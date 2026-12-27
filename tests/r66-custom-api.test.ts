import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-r66-custom-api-'))
process.env.AW_DATA_DIR = join(process.env.AW_HOME, 'data')
delete process.env.DAQ_TSDB_URL

const { assertStrictUrl, resolveStrictTarget, requestStrictHttp } = await import('../server/services/workshop/net/strict-http')
const { normalizeCustomApiInput } = await import('../server/services/workshop/data-api/custom-api.types')
const { getCustomApiRepo, resetCustomApiRepoForTests } = await import('../server/services/workshop/data-api/custom-api.repo')
const { buildCustomApiRequest, executeCustomApi, parseCustomApiResponse, mapCustomApiRows, computeCustomApiStats, exportCustomApiResponse, setCustomApiTestTransport, resolveCustomApiParams } = await import('../server/services/workshop/data-api/custom-api-runner')
const { toolCustomApiQuery, customApiTargetsOf, testCustomApiNode } = await import('../server/services/workshop/agents/industrial/custom-api-tools')
const { getAgentNodeBindingRepo } = await import('../server/services/workshop/agents/node-bindings.repo')

const PUBLIC_RESOLVE = async () => ['93.184.216.26']

test('R66 API: 严格出网拒绝非 http/https、内嵌凭据、localhost、环回/私网/保留地址', () => {
  assert.throws(() => assertStrictUrl('file:///etc/passwd'), /仅允许 http\/https|非法/)
  assert.throws(() => assertStrictUrl('ftp://example.com/a'), /仅允许 http\/https/)
  assert.throws(() => assertStrictUrl('http://user:pass@example.com/a'), /内嵌凭据|内嵌凭据/)
  for (const u of ['http://localhost/a', 'http://127.0.0.1/a', 'http://10.1.2.3/a', 'http://172.16.0.1/a', 'http://192.168.1.1/a', 'http://169.254.1.1/a', 'http://[::1]/a']) {
    assert.throws(() => assertStrictUrl(u), /拒绝/, u)
  }
  assert.equal(assertStrictUrl('https://example.com/v1/data?x=1').hostname, 'example.com')
})

test('R66 API: DNS 任一非公网地址整批拒绝（防 DNS rebinding/内网探测）', async () => {
  await assert.rejects(() => resolveStrictTarget('example.com', async () => ['93.184.216.26', '127.0.0.1']), /内网|环回|保留/)
  const ok = await resolveStrictTarget('example.com', PUBLIC_RESOLVE)
  assert.equal(ok.address, '93.184.216.26')
})

test('R66 API: 重定向逐跳校验，跳到私网/非 http 即拒绝', async () => {
  await assert.rejects(
    () => requestStrictHttp('https://example.com/a', {
      resolveIps: PUBLIC_RESOLVE,
      perform: async () => ({ status: 302, headers: { location: 'http://127.0.0.1/secret' }, body: Buffer.alloc(0), contentType: '', url: 'https://example.com/a' }),
    }),
    /拒绝|私网|环回/,
  )
  const res = await requestStrictHttp('https://example.com/a', {
    resolveIps: PUBLIC_RESOLVE,
    perform: async () => ({ status: 200, headers: {}, body: Buffer.from('ok'), contentType: 'text/plain', url: 'https://example.com/a' }),
  })
  assert.equal(res.status, 200)
  assert.equal(res.body.toString(), 'ok')
})

test('R66 API: 配置校验/CRUD/重名冲突/删除', () => {
  resetCustomApiRepoForTests()
  const repo = getCustomApiRepo()
  const base = {
    name: '产量统计API', description: '外部产量接口', lineId: 'ln-test',
    baseUrl: 'https://example.com', path: '/api/production/{line}',
    params: [{ name: 'line', in: 'path', type: 'string', required: true }, { name: 'from', in: 'query', type: 'date' }],
    fields: [{ name: 'output', path: 'rows.output', type: 'number', unit: 't/h' }, { name: 'grade', path: 'rows.grade', type: 'string' }],
    dataPath: 'rows',
  }
  const created = repo.create(base)
  assert.match(created.id, /^api-/)
  assert.equal(repo.byId(created.id)?.name, '产量统计API')
  assert.throws(() => repo.create(base), /已存在/)
  const updated = repo.update(created.id, { description: '更新后的描述', timeoutMs: 5000 })
  assert.equal(updated.description, '更新后的描述')
  assert.equal(updated.timeoutMs, 5000)
  assert.equal(repo.remove(created.id), true)
  assert.equal(repo.byId(created.id), undefined)
})

test('R66 API: 请求构造/参数校验/JSON统计/CSV解析/导出manifest', async () => {
  resetCustomApiRepoForTests()
  const repo = getCustomApiRepo()
  const node = repo.create({
    name: 'R66外部产量API', lineId: 'ln-test', baseUrl: 'https://example.com', path: '/api/production/{line}',
    method: 'POST', params: [
      { name: 'line', in: 'path', type: 'string', required: true },
      { name: 'shift', in: 'query', type: 'string', default: 'A' },
      { name: 'limit', in: 'body', type: 'number', default: 10 },
    ],
    bodyTemplate: '{"limit":{{limit}},"line":"{{line}}"}',
    dataPath: 'rows',
    fields: [
      { name: 'output', path: 'output', type: 'number', unit: 't/h' },
      { name: 'grade', path: 'grade', type: 'string' },
    ],
  })
  const { values } = resolveCustomApiParams(node, { line: 'L1' })
  assert.equal(values.shift, 'A')
  assert.equal(values.limit, 10)
  assert.throws(() => resolveCustomApiParams(node, {}), /必填参数 line/)
  const req = await buildCustomApiRequest(node, values)
  assert.equal(req.url, 'https://example.com/api/production/L1?shift=A')
  assert.equal(req.method, 'POST')
  assert.equal(req.body, '{"limit":10,"line":"L1"}')

  setCustomApiTestTransport(async () => ({
    status: 200, contentType: 'application/json', url: 'https://example.com/x', headers: {},
    body: Buffer.from(JSON.stringify({ rows: [{ output: '10.5', grade: 'A' }, { output: 12, grade: 'B' }, { output: 11.5, grade: 'A' }] })),
  }))
  const exec = await executeCustomApi(node, { line: 'L1' }, { resolveIps: PUBLIC_RESOLVE })
  const parsed = parseCustomApiResponse(node, exec.response)
  assert.equal(parsed.rows.length, 3)
  const mapped = mapCustomApiRows(node, parsed)
  const stats = computeCustomApiStats(mapped.mapped)
  assert.equal(stats.length, 1)
  assert.equal(stats[0]!.name, 'output')
  assert.equal(stats[0]!.count, 3)
  assert.ok(Math.abs((stats[0]!.mean ?? 0) - 11.333333) < 0.01)
  const exp = exportCustomApiResponse(node, exec.response, parsed, mapped.mapped, { values, fileName: 'yield.csv' })
  assert.ok(existsSync(exp.file))
  assert.equal(exp.sha256.length, 64)
  assert.equal(exp.rowCount, 3)
  assert.ok(existsSync(exp.manifestPath))
  assert.ok(readFileSync(exp.manifestPath, 'utf8').includes('yield.csv'))
  setCustomApiTestTransport(null)
})

test('R66 API: 绑定授权/list/stats/export/未绑定拒绝', async () => {
  const repo = getCustomApiRepo()
  const node = repo.all().find(n => n.name === 'R66外部产量API')!
  const bindingRepo = getAgentNodeBindingRepo()
  const unbound = await toolCustomApiQuery('ag-unbound', { api_id: node.id })
  assert.equal(unbound.isError, true)
  assert.match(unbound.text, /无权调用/)
  bindingRepo.bind('ag-api', node.id, 'api', 'auto')
  assert.equal(customApiTargetsOf('ag-api').some(n => n.id === node.id), true)
  setCustomApiTestTransport(async (_url, init) => {
    return {
      status: 200,
      contentType: 'text/csv',
      url: 'https://example.com/x',
      headers: {},
      body: Buffer.from(init.method === 'POST' ? 'output,grade\n10.5,A\n12,B\n' : 'output,grade\n1,A\n'),
    }
  })
  const list = await toolCustomApiQuery('ag-api', { action: 'list' })
  assert.match(list.text, /R66外部产量API/)
  const stats = await toolCustomApiQuery('ag-api', { api_id: node.id, action: 'stats', params: { line: 'L1' } })
  assert.equal(stats.isError, undefined)
  assert.match(stats.text, /output: n=2/)
  const exported = await toolCustomApiQuery('ag-api', { api_id: node.id, action: 'export', params: { line: 'L1' }, file_name: 'daily.csv' })
  assert.match(exported.text, /已导出原始响应/)
  assert.match(exported.text, /daily\.csv/)
  setCustomApiTestTransport(null)
})



