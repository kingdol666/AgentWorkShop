import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-r67-custom-api-'))
process.env.AW_DATA_DIR = join(process.env.AW_HOME, 'data')
delete process.env.DAQ_TSDB_URL

const { buildCustomApiRequest, resolveCustomApiParams, setCustomApiTestTransport, setCustomApiTestResolver } = await import('../server/services/workshop/data-api/custom-api-runner')
const { normalizeCustomApiInput, agentParamsOf, fixedParamsOf } = await import('../server/services/workshop/data-api/custom-api.types')
const { getCustomApiRepo, resetCustomApiRepoForTests } = await import('../server/services/workshop/data-api/custom-api.repo')
const { toolCustomApiQuery, testCustomApiNode, customApiContractOf, customApiToolSchemaOf } = await import('../server/services/workshop/agents/industrial/custom-api-tools')
const { getAgentNodeBindingRepo } = await import('../server/services/workshop/agents/node-bindings.repo')

const PUBLIC_RESOLVE = async () => ['93.184.216.26']
setCustomApiTestResolver(PUBLIC_RESOLVE)

function mkNode(over: Record<string, unknown> = {}) {
  return normalizeCustomApiInput({
    name: String(over.name ?? 'R67标准化接口API'),
    baseUrl: 'https://api.example.com',
    path: '/v1/{tenant}/report',
    method: 'POST',
    bodyType: 'form',
    params: [
      { name: 'tenant', in: 'path', type: 'string', source: 'fixed', value: 'plant-3', description: '固定租户' },
      { name: 'X-Auth-Token', in: 'header', type: 'string', source: 'fixed', value: '{{SECRET:r67-token}}' },
      { name: 'line_id', in: 'form', type: 'string', source: 'agent', required: true, description: '产线编号' },
      { name: 'window', in: 'form', type: 'string', source: 'agent', required: true, enum: ['1h', '24h'], description: '统计窗口' },
      { name: 'limit', in: 'query', type: 'number', source: 'agent', default: 50 },
    ],
    fields: [{ name: 'output', path: 'output', type: 'number', unit: 't/h' }],
    ...over,
  })
}

test('R67 API: 固定参数与 Agent 参数分离，Agent 传入固定参数名被拒绝（不可覆盖认证/租户）', () => {
  const node = mkNode()
  assert.deepEqual(fixedParamsOf(node).map(p => p.name), ['tenant', 'X-Auth-Token'])
  assert.deepEqual(agentParamsOf(node).map(p => p.name), ['line_id', 'window', 'limit'])
  const ok = resolveCustomApiParams(node, { line_id: 'L1', window: '24h' })
  assert.equal(ok.values.tenant, 'plant-3')
  assert.equal(ok.values['X-Auth-Token'], '{{SECRET:r67-token}}')
  assert.equal(ok.values.limit, 50)
  assert.throws(() => resolveCustomApiParams(node, { line_id: 'L1', window: '24h', tenant: 'evil' }), /是平台固定参数.*不能传入或覆盖/)
  assert.throws(() => resolveCustomApiParams(node, { line_id: 'L1' }), /缺少必填参数 window/)
  assert.throws(() => resolveCustomApiParams(node, { line_id: 'L1', window: '7d' }), /必须属于/)
  assert.throws(() => resolveCustomApiParams(node, { line_id: 'L1', window: '24h', foo: 1 }), /参数 foo 未在该 API/)
})

test('R67 API: 固定参数必须有 value；GET 不能带体；form 参数需 form/multipart 体', () => {
  assert.throws(() => normalizeCustomApiInput({ name: 'x', baseUrl: 'https://a.example.com', params: [{ name: 't', in: 'query', source: 'fixed' }] }), /必须提供 value/)
  assert.throws(() => normalizeCustomApiInput({ name: 'x', baseUrl: 'https://a.example.com', method: 'GET', bodyType: 'form' }), /GET 请求不能带请求体/)
  assert.throws(() => normalizeCustomApiInput({ name: 'x', baseUrl: 'https://a.example.com', method: 'POST', bodyType: 'json', bodyTemplate: '{"a":1}', params: [{ name: 'f', in: 'form', type: 'string' }] }), /form 参数需要 bodyType/)
  assert.throws(() => normalizeCustomApiInput({ name: 'x', baseUrl: 'https://a.example.com', params: [{ name: 'a', in: 'query', type: 'string' }, { name: 'a', in: 'query', type: 'string' }] }), /参数重复/)
})

test('R67 API: R66 旧数据（无 source）兼容视为 agent 参数；旧 bodyTemplate 自动推导 json', () => {
  const node = normalizeCustomApiInput({ name: 'legacy', baseUrl: 'https://a.example.com', method: 'POST', params: [{ name: 'id', in: 'path', type: 'number', required: true }], bodyTemplate: '{"id":{{id}}}', path: '/p/{id}' })
  assert.equal(node.bodyType, 'json')
  assert.equal(agentParamsOf(node).length, 1)
  assert.equal(fixedParamsOf(node).length, 0)
})

test('R67 API: form / multipart / json 三种请求体编码与固定头装配', async () => {
  resetCustomApiRepoForTests()
  const form = mkNode()
  const fv = resolveCustomApiParams(form, { line_id: 'L1', window: '1h' }).values
  const freq = await buildCustomApiRequest(form, fv)
  assert.equal(freq.url, 'https://api.example.com/v1/plant-3/report?limit=50')
  assert.equal(freq.headers['content-type'], 'application/x-www-form-urlencoded')
  assert.equal(freq.headers['X-Auth-Token'] ?? freq.headers['x-auth-token'], undefined, '未配置 SECRET 时的固定 token 头不得明文外发')
  assert.equal(freq.body, 'line_id=L1&window=1h')
  const mp = mkNode({ bodyType: 'multipart', path: '/upload', params: [{ name: 'line_id', in: 'form', type: 'string', required: true }] })
  const mv = resolveCustomApiParams(mp, { line_id: 'L1' }).values
  const mreq = await buildCustomApiRequest(mp, mv)
  assert.match(mreq.headers['content-type']!, /^multipart\/form-data; boundary=----AWCustomApi/)
  assert.match(mreq.body!, /form-data; name="line_id"\r\n\r\nL1\r\n/)
  const js = mkNode({ bodyType: 'json', path: '/r', params: [{ name: 'q', in: 'body', type: 'string', required: true, description: '查询' }], bodyTemplate: '{"query":"{{q}}","n":3}' })
  const jv = resolveCustomApiParams(js, { q: 'x' }).values
  const jreq = await buildCustomApiRequest(js, jv)
  assert.equal(jreq.headers['content-type'], 'application/json')
  assert.equal(jreq.body, '{"query":"x","n":3}')
  const missing = mkNode({ bodyType: 'json', path: '/r', params: [{ name: 'q', in: 'body', type: 'string' }], bodyTemplate: '{"query":"{{q}}"}' })
  await assert.rejects(() => buildCustomApiRequest(missing, {}), /请求体模板占位符未填充/)
})

test('R67 API: describe 契约只含 Agent 参数；list 不泄露固定参数值；连通测试返回 Postman 式请求/响应查看', async () => {
  resetCustomApiRepoForTests()
  const repo = getCustomApiRepo()
  const node = repo.create(mkNode() as never)
  bindingInit('ag-r67', node.id)
  const describe = await toolCustomApiQuery('ag-r67', { api_id: node.id, action: 'describe' })
  assert.match(describe.text, /Agent 需传入参数\(3\)/)
  assert.match(describe.text, /line_id\(form\/string\)，必填/)
  assert.match(describe.text, /固定参数\(2，无需传入\): tenant\(path\), X-Auth-Token\(header\)/)
  assert.doesNotMatch(describe.text, /plant-3|r67-token/)
  const list = await toolCustomApiQuery('ag-r67', { action: 'list' })
  assert.doesNotMatch(list.text, /plant-3|r67-token/)
  assert.match(list.text, /固定参数\(平台装配\): tenant:path, X-Auth-Token:header/)
  const schema = customApiToolSchemaOf([node]) as { properties: Record<string, unknown> }
  assert.equal((schema.properties.action as { enum: string[] }).enum.includes('describe'), true)
  assert.equal('tenant' in schema.properties, false, '固定参数不得出现在工具 schema')
  assert.match(customApiContractOf(node), /调用: custom_api_query\(api_id="/)

  let captured: { url: string, method: string, headers: Record<string, string>, body?: string } | null = null
  setCustomApiTestTransport(async (url, init) => {
    captured = { url: url.toString(), method: init.method, headers: init.headers, body: init.body as string | undefined }
    return { status: 200, headers: { 'content-type': 'application/json', 'x-request-id': 'req-1' }, body: Buffer.from('{"output": 12.5}'), contentType: 'application/json', url: url.toString() }
  })
  const res = await testCustomApiNode(node, { line_id: 'L1', window: '24h' })
  setCustomApiTestTransport(null)
  assert.equal(res.ok, true)
  const req = res.request as Record<string, unknown>
  assert.equal(req.method, 'POST')
  assert.equal(req.url, 'https://api.example.com/v1/plant-3/report?limit=50')
  assert.match(String((req.fixedParams as Array<{ value: unknown }>)[1]!.value), /已脱敏/, '认证固定参数值必须脱敏')
  const resp = res.response as Record<string, unknown>
  assert.equal(resp.status, 200)
  assert.equal(resp.statusText, 'OK')
  assert.equal((resp.headers as Record<string, string>)['x-request-id'], 'req-1')
  assert.match(String(resp.bodyPreview), /12\.5/)
  assert.equal(captured!.method, 'POST')
  assert.equal(captured!.body, 'line_id=L1&window=24h')
})

test('R67 API: 连通测试非 2xx 如实回显错误（不抛出）', async () => {
  resetCustomApiRepoForTests()
  const node = getCustomApiRepo().create(mkNode({ name: 'err-api' }) as never)
  setCustomApiTestTransport(async () => ({ status: 403, headers: {}, body: Buffer.from('forbidden'), contentType: 'text/plain', url: 'https://api.example.com/x' }))
  const res = await testCustomApiNode(node, { line_id: 'L1', window: '1h' })
  setCustomApiTestTransport(null)
  assert.equal(res.ok, false)
  assert.match(String(res.error), /HTTP 403/)
})

function bindingInit(agentId: string, apiId: string) {
  const repo = getAgentNodeBindingRepo()
  if (!repo.byAgent(agentId).some(b => b.kind === 'api' && b.nodeId === apiId)) repo.bind(agentId, apiId, 'api', 'auto')
}
