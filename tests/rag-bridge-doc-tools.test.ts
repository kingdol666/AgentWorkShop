/**
 * rag-bridge v2.3 文档工具族(WS-1 / 验收 A/F 的单元面):
 *   - kb_doc_create:同名幂等(服务端重名自动改名而非 409)、reindex、漂移警告
 *   - kb_doc_search:two-stage 主路径 + 关键词兜底降级标注
 *   - kb_doc_read:doc_path 前缀归属解析、截断标记
 *   - kb_catalog:目录列举
 *   - kb_agent:有界 prompt(只读追加执行约束 / ingest 不改写)、429 退避语义(读超时下限 750s)
 *   - health:token 三态(verify)与工具计数
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
// @ts-expect-error 插件是纯 JS,无类型声明
import plugin from '../server/plugins-builtin/rag-bridge/index.mjs'

interface Tool {
  name?: string
  roles?: string[]
  riskClass?: string
  parameters?: { properties?: Record<unknown, unknown> }
  handler: (args: Record<string, unknown>, agent?: Record<string, unknown>) => Promise<{ text: string, isError?: boolean }>
}

interface HarnessOpts {
  catalog?: { status: number, body: Record<string, unknown> }
  /** 是否已有 aw-docs 库 */
  docsKb?: boolean
  /** documents/create 响应覆盖(默认成功) */
  createResult?: Record<string, unknown>
  createStatus?: number
  twoStageFail?: boolean
  /** 新 RAG GHR v2 /api/search/hier:失败(旧版无此路由)或指定命中 */
  ghrFail?: boolean
  ghrResults?: Array<Record<string, unknown>>
  verifyBody?: Record<string, unknown>
  /** /api/kb/agent/chat 的 reply 覆盖（用于权限墙降级测试） */
  agentReply?: string
}

function makeHarness(opts: HarnessOpts = {}) {
  const kv = new Map<string, unknown>()
  const tools = new Map<string, Tool>()
  const routes = new Map<string, (event?: unknown) => Promise<unknown>>()
  const calls: Array<{ method: string, url: string, body?: unknown, timeoutMs?: number }> = []
  const docs: Array<Record<string, unknown>> = []
  const kb = [
    { kbId: 'kb-exp', name: 'aw-industrial', path: 'aw-industrial', documentCount: 3, parentId: null },
    ...(opts.docsKb === false ? [] : [{ kbId: 'kb-docs', name: 'aw-docs', path: 'aw-docs', documentCount: docs.length, parentId: null }]),
  ]
  const json = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body })
  const created: Array<Record<string, unknown>> = []

  const ctx = {
    config: {
      get: () => undefined,
      onChange: () => {},
      defineGroup: () => {},
      defineField: () => {},
    },
    kv: {
      get: (k: string) => kv.get(k),
      set: (k: string, v: unknown) => { kv.set(k, v) },
      all: () => Object.fromEntries(kv.entries()),
    },
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    omp: { registerTool: (t: Tool) => { if (t.name) tools.set(t.name, t) } },
    route: (method: string, path: string, fn: (event?: unknown) => Promise<unknown>) => { routes.set(`${method} ${path}`, fn) },
    timer: {
      setInterval: () => 1,
      setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
    },
    http: {
      get: async (url: string, o?: { timeoutMs?: number }) => {
        calls.push({ method: 'GET', url, timeoutMs: o?.timeoutMs })
        if (url.includes('/api/kb/catalog') && opts.catalog) return json(opts.catalog.body, opts.catalog.status)
        if (url.includes('/api/kb/catalog')) return json({ success: true, count: kb.length, knowledgeBases: kb })
        if (url.includes('/api/kb/documents?')) {
          return json({ success: true, kbId: 'kb-docs', count: docs.length, documents: docs })
        }
        if (url.includes('/api/kb/document?')) {
          const u = new URL(url)
          // 真实 web 路由只认 snake_case(kb_id/doc_path);camelCase 会 400
          const docPath = String(u.searchParams.get('doc_path') ?? '')
          return json({ success: true, path: docPath, content: 'CNC-850 主轴热漂移治理:受治小步探索闭环(正文样例)', totalLines: 3, truncated: u.searchParams.has('max_chars') })
        }
        if (url.includes('/api/kb/search?')) return json({ success: true, query: 'q', count: 1, hits: [{ path: 'aw-docs/CNC-850 样例.md', docName: 'CNC-850 样例.md', description: '热漂移治理', score: 10, kbName: 'aw-docs' }] })
        if (url.includes('/api/v1/health')) return json({ status: 'healthy' })
        if (url.includes('/api/v1/auth/me')) return json({ success: true, auth_type: 'api_token' })
        return json({ success: true })
      },
      post: async (url: string, body: unknown, o?: { timeoutMs?: number }) => {
        calls.push({ method: 'POST', url, body, timeoutMs: o?.timeoutMs })
        if (url.includes('/api/search/hier')) {
          if (opts.ghrFail) return json({ success: false, error: 'not found' }, 404)
          return json({ success: true, policy: 'ghr-v2', count: opts.ghrResults?.length ?? 0, results: opts.ghrResults ?? [] })
        }
        if (url.includes('/api/search/two-stage')) {
          if (opts.twoStageFail) return json({ success: false, error: 'vector down' }, 503)
          return json({
            success: true,
            query: (body as { query?: string })?.query,
            total_results: 1,
            stage2: { results: [{ doc_path: 'aw-docs/CNC-850 样例.md', score: 0.91, chunk_index: 2, content: '主轴热漂移:SP/PV 闭环治理,四步 HITL。' }] },
          })
        }
        if (url.includes('/api/kb/documents/create')) {
          if (opts.createStatus && opts.createStatus >= 400) return json({ success: false, error: opts.createResult }, opts.createStatus)
          if (opts.createResult) return json(opts.createResult)
          const b = body as { name?: string, content?: string }
          const doc = { id: 'doc-1', name: b.name, path: `aw-docs\\${b.name}`, file_size: String(b.content ?? '').length }
          docs.push(doc)
          created.push(doc)
          return json({ success: true, source_chars: String(b.content ?? '').length, document: doc })
        }
        if (url.includes('/api/search/reindex')) return json({ success: true })
        if (url.includes('/api/kb/create')) return json({ success: true, knowledgeBase: { id: 'kb-new', name: 'aw-docs' } })
        if (url.includes('/api/auth/verify')) return json(opts.verifyBody ?? { valid: true })
        if (url.includes('/api/kb/agent/chat')) {
          return json({ success: true, reply: opts.agentReply ?? '同步答复', mode: (body as { mode?: string })?.mode })
        }
        return json({ success: true })
      },
      patch: async (url: string, body: unknown, o?: { timeoutMs?: number }) => {
        calls.push({ method: 'PATCH', url, body, timeoutMs: o?.timeoutMs })
        return json({ success: true })
      },
    },
    services: { get: async () => null },
  }
  return { ctx, tools, routes, calls, docs, created, kv }
}

for (const [name, status, body, accepted] of [
  ['服务离线', 503, {}, null],
  ['拒绝匿名访问', 401, {}, false],
  ['业务失败', 200, { success: false, knowledgeBases: [] }, null],
  ['目录格式错误', 200, { success: true }, null],
  ['含 null', 200, { success: true, knowledgeBases: [null] }, null],
  ['含空条目', 200, { success: true, knowledgeBases: [{}] }, null],
  ['含空白名称', 200, { success: true, knowledgeBases: [{ name: ' ', kbId: 'kb' }] }, null],
  ['含空白 ID', 200, { success: true, knowledgeBases: [{ name: '其他库', kbId: ' ' }] }, null],
  ['含数字 ID', 200, { success: true, knowledgeBases: [{ name: '其他库', kbId: 1 }] }, null],
  ['数量不符', 200, { success: true, count: 2, knowledgeBases: [] }, null],
] as const) {
  test(`rag-bridge 目录${name}时不盲建，恢复后自动重试`, async () => {
    const opts: HarnessOpts = { catalog: { status, body } }
    const h = makeHarness(opts)
    await plugin.setup(h.ctx)
    const probe = h.routes.get('GET /health')!
    const health = await probe() as { web: { ok: boolean }, token: { accepted: boolean | null } }
    assert.equal(health.web.ok, false)
    assert.equal(health.token.accepted, accepted)
    const create = h.tools.get('kb_doc_create')!
    const failed = await create.handler({ name: '示例', content: '目录未就绪' })
    assert.equal(failed.isError, true)
    assert.match(failed.text, /目录/)
    assert.equal(h.calls.some(c => c.method !== 'GET'), false)
    delete opts.catalog
    const recovered = await probe() as { web: { ok: boolean }, docs: { id: string } }
    assert.equal(recovered.web.ok, true)
    assert.equal(recovered.docs.id, 'kb-docs')
    assert.equal(h.calls.some(c => c.url.includes('/api/kb/create')), false)
  })
}

test('rag-bridge 目录确认空库时允许创建文档库', async () => {
  const h = makeHarness({ catalog: { status: 200, body: { success: true, count: 0, knowledgeBases: [] } } })
  await plugin.setup(h.ctx)
  const result = await h.tools.get('kb_doc_create')!.handler({ name: '示例', content: '正文' })
  assert.ok(!result.isError, result.text)
  assert.equal(h.kv.get('docs.kb.id'), 'kb-new')
  assert.equal(h.calls.filter(c => c.url.includes('/api/kb/create') && (c.body as { name: string }).name === 'aw-docs').length, 1)
})

test('WS-0 工具声明:文档工具 roles/riskClass/schema 完整', async () => {
  const h = makeHarness()
  await plugin.setup(h.ctx)
  const expect: Record<string, { role: string, risk: string }> = {
    kb_doc_create: { role: 'write', risk: 'write' },
    kb_doc_search: { role: 'read', risk: 'read' },
    kb_doc_read: { role: 'read', risk: 'read' },
    kb_catalog: { role: 'read', risk: 'read' },
  }
  for (const [name, meta] of Object.entries(expect)) {
    const t = h.tools.get(name)
    assert.ok(t, `${name} 应注册`)
    assert.deepEqual(t!.roles, ['lead', 'worker'], `${name} 必须显式声明 roles`)
    assert.equal(t!.riskClass, meta.risk, `${name} riskClass 应为 ${meta.risk}`)
    assert.ok(t!.parameters?.properties, `${name} 必须有参数 schema`)
  }
})

test('kb_doc_create:创建 → reindex → 首行 doc_path;二次调用同名幂等不重复创建', async () => {
  const h = makeHarness()
  await plugin.setup(h.ctx)
  const create = h.tools.get('kb_doc_create')!
  const r1 = await create.handler({ name: 'CNC-850 样例', content: 'CNC-850 主轴热漂移治理正文', description: '样例', tags: ['diag', 'cnc850'] }, { agentId: 'ag-1', role: 'lead' })
  assert.ok(!r1.isError, r1.text)
  assert.match(r1.text.split('\n')[0]!, /^status=created doc_path=aw-docs\/CNC-850 样例\.md kb=aw-docs chars=\d+ index=ok tags=ok/)
  assert.equal(h.created.length, 1)
  assert.ok(h.calls.some(c => c.method === 'POST' && c.url.includes('/api/v1/search/index-document')), '必须单文档建索引(含 BM25 增量)')
  assert.ok(h.calls.some(c => c.method === 'PATCH' && c.url.includes('/api/kb/documents/tags')), 'tags 应写回')

  const r2 = await create.handler({ name: 'CNC-850 样例', content: '内容变了也不重复建' }, { agentId: 'ag-1', role: 'lead' })
  assert.match(r2.text.split('\n')[0]!, /^status=exists doc_path=aw-docs\/CNC-850 样例\.md/)
  assert.match(r2.text, /idempotent=yes/)
  assert.equal(h.created.length, 1, '同名文档必须幂等,不得产生副本')
})

test('kb_doc_create:显式写经验库 aw-industrial → 输出漂移警告但不硬拦', async () => {
  const h = makeHarness()
  await plugin.setup(h.ctx)
  const r = await h.tools.get('kb_doc_create')!.handler({ name: '漂移样例', content: '正文', kb: 'aw-industrial' })
  assert.ok(!r.isError)
  assert.match(r.text, /目标库是经验库 aw-industrial/)
  assert.match(r.text.split('\n')[0]!, /kb=aw-industrial/)
})

test('kb_doc_create:同名竞态 409 → 回查既有文档按幂等成功', async () => {
  const h = makeHarness({ createStatus: 409, createResult: 'duplicate' })
  await plugin.setup(h.ctx)
  // 预查时列表为空(模拟 TOCTOU),但 409 后回查能看到文档
  let listed = 0
  const origGet = h.ctx.http.get
  h.ctx.http.get = async (url: string, o?: { timeoutMs?: number }) => {
    if (url.includes('/api/kb/documents?')) {
      listed++
      if (listed > 1) return { ok: true, status: 200, json: async () => ({ success: true, documents: [{ id: 'd', name: 'race.md', path: 'aw-docs\\race.md' }] }) }
    }
    return origGet(url, o)
  }
  h.ctx.kv.all = () => Object.fromEntries(new Map())
  const r = await h.tools.get('kb_doc_create')!.handler({ name: 'race', content: '正文' })
  assert.match(r.text.split('\n')[0]!, /^status=exists doc_path=aw-docs\/race\.md/)
  assert.match(r.text, /幂等/)
})

test('kb_doc_search:GHR v2 主路径解析 results(新 RAG 2.3 /api/search/hier)', async () => {
  const h = makeHarness({
    ghrResults: [
      { doc_path: 'aw-docs/R60 报告.md', score: 0.5435, chunk_index: 1, content: '五协议产线快速筛查结论片段' },
      { doc_path: 'aw-docs/其他.md', score: 0.2237, chunk_index: 0, content: '次要命中' },
    ],
  })
  await plugin.setup(h.ctx)
  const r = await h.tools.get('kb_doc_search')!.handler({ query: '五协议产线快速筛查', kb: 'aw-docs', top_k: 5 })
  assert.ok(!r.isError, r.text)
  const first = r.text.split('\n')[0]!
  assert.match(first, /^status=ok mode=ghr-v2 hits=2 kb=aw-docs total=2/)
  assert.match(r.text, /doc_path=aw-docs\/R60 报告\.md score=0\.5435 chunk=1/)
  assert.match(r.text, /五协议产线快速筛查结论片段/)
  const hierCall = h.calls.find(c => c.url.includes('/api/search/hier'))!
  assert.ok(hierCall, '新 RAG 必须优先调用 /api/search/hier')
  const hb = hierCall.body as { kb_scope?: string, top_k?: number }
  assert.equal(hb.kb_scope, 'kb-docs', 'GHR 必须带 kb_scope 定向到解析后的 kbId')
  assert.equal(hb.top_k, 5)
  assert.ok(!h.calls.some(c => c.url.includes('/api/search/two-stage')), 'GHR 命中后不再走 legacy two-stage')
})

test('kb_doc_search:GHR 不可用(旧 RAG 404) → 回落 legacy two-stage 主路径', async () => {
  const h = makeHarness({ ghrFail: true })
  await plugin.setup(h.ctx)
  const r = await h.tools.get('kb_doc_search')!.handler({ query: '主轴 热漂移 冷却', kb: 'aw-docs' })
  assert.ok(!r.isError, r.text)
  const first = r.text.split('\n')[0]!
  assert.match(first, /^status=ok mode=two-stage hits=1 kb=aw-docs total=1/)
  assert.match(r.text, /doc_path=aw-docs\/CNC-850 样例\.md score=0\.9100 chunk=2/)
  assert.ok(h.calls.some(c => c.url.includes('/api/search/hier')), '先探测 GHR')
  assert.ok(h.calls.some(c => c.url.includes('/api/search/two-stage')), 'GHR 不可用时回落 two-stage')
})

test('kb_doc_search:GHR 与 two-stage 均不可用 → 关键词兜底并如实标注 degraded', async () => {
  const h = makeHarness({ ghrFail: true, twoStageFail: true })
  await plugin.setup(h.ctx)
  const r = await h.tools.get('kb_doc_search')!.handler({ query: '热漂移' })
  assert.ok(!r.isError, r.text)
  assert.match(r.text.split('\n')[0]!, /^status=ok mode=keyword-degraded hits=1/)
  assert.match(r.text, /仅名称\/描述匹配/)
})

test('kb_doc_read:doc_path 前缀库名自动归属 + 截断标记', async () => {
  const h = makeHarness()
  await plugin.setup(h.ctx)
  const r = await h.tools.get('kb_doc_read')!.handler({ doc_path: 'aw-docs/CNC-850 样例.md', max_chars: 10 })
  assert.ok(!r.isError, r.text)
  assert.match(r.text.split('\n')[0]!, /^status=ok doc_path=aw-docs\/CNC-850 样例\.md kb=aw-docs chars=\d+ total_lines=3 truncated=yes/)
  assert.match(r.text, /CNC-850 主轴热漂移治理/)
  const readCall = h.calls.find(c => c.url.includes('/api/kb/document?'))!
  assert.match(readCall.url, /kb_id=kb-docs/, '应解析到 aw-docs 的 kbId 而非经验库')
  assert.match(readCall.url, /doc_path=/, 'web 路由只认 snake_case 的 doc_path')
  assert.doesNotMatch(readCall.url, /kbId=|docPath=/, '不得再发送 camelCase 查询参数(真实路由会 400)')
})

test('kb_catalog:列库与文档数', async () => {
  const h = makeHarness()
  await plugin.setup(h.ctx)
  const r = await h.tools.get('kb_catalog')!.handler({})
  assert.ok(!r.isError, r.text)
  assert.match(r.text.split('\n')[0]!, /^status=ok kbs=2 shown=2 docs_kb=aw-docs/)
  assert.match(r.text, /aw-industrial \| kb-exp \| docs=3/)
  assert.match(r.text, /aw-docs \| kb-docs \| docs=0/)
})

test('kb_agent:只读 prompt 追加有界执行约束;ingest 不改写正文;sync 读超时 ≥750s', async () => {
  const h = makeHarness()
  await plugin.setup(h.ctx)
  const agent = h.tools.get('kb_agent')!
  const q = await agent.handler({ prompt: '查一下 CNC-850 热漂移治理经验', action: 'query' })
  assert.ok(!q.isError, q.text)
  const chatCall = h.calls.filter(c => c.method === 'POST' && c.url.includes('/api/kb/agent/chat')).at(-1)!
  const qbody = chatCall.body as { prompt: string }
  assert.match(qbody.prompt, /执行约束\(平台侧追加\)/)
  assert.match(qbody.prompt, /doc_path 出处/)
  assert.ok((chatCall.timeoutMs ?? 0) >= 750_000, `sync 读超时须≥750s,实际 ${chatCall.timeoutMs}`)

  const ing = await agent.handler({ prompt: '把《测试》正文入库:hello', action: 'ingest' })
  assert.ok(!ing.isError, ing.text)
  const ibody = h.calls.filter(c => c.method === 'POST' && c.url.includes('/api/kb/agent/chat')).at(-1)!.body as { prompt: string }
  assert.equal(ibody.prompt, '把《测试》正文入库:hello', 'ingest 不得改写业务正文')
})

test('kb_agent:内部 kb-mcp 权限墙 → 自动降级平台直连 GHR v2 检索', async () => {
  const h = makeHarness({
    agentReply: '本会话 kb-mcp 只读工具全部被权限墙拦截（haven\'t granted it yet），改按直读文件兜底。',
    ghrResults: [{ doc_path: 'aw-docs/CNC-850 样例.md', score: 0.91, chunk_index: 2, content: '主轴热漂移:SP/PV 闭环治理,四步 HITL。' }],
  })
  await plugin.setup(h.ctx)
  const r = await h.tools.get('kb_agent')!.handler({ prompt: '查一下 CNC-850 热漂移治理经验', action: 'query' })
  assert.ok(!r.isError, r.text)
  assert.match(r.text, /已自动降级为平台直连检索/)
  assert.match(r.text, /status=ok mode=ghr-v2 hits=1/)
  assert.match(r.text, /doc_path=aw-docs\/CNC-850/)
  const ghr = h.calls.filter(c => c.method === 'POST' && c.url.includes('/api/search/hier')).at(-1)
  assert.ok(ghr, '必须发起平台 GHR v2 检索')
  assert.ok(!h.calls.some(c => c.url.includes('/api/search/two-stage')), 'GHR v2 命中后不应再调 legacy two-stage')
})

test('health:token verify 三态(有效)与工具计数暴露', async () => {
  const h = makeHarness({ verifyBody: { valid: true } })
  await plugin.setup(h.ctx)
  await h.tools.get('kb_catalog')!.handler({})
  const health = await h.routes.get('GET /health')!()
  const hh = health as { token: { configured: boolean, accepted: boolean | null, verify: string }, toolCounters: Record<string, { ok: number, err: number }>, docs: { name: string } }
  assert.equal(hh.token.verify, 'anonymous', '未配 token 时按匿名(configured=false)')
  assert.ok(hh.toolCounters.kb_catalog.ok >= 1, '工具调用计数应可见')
  assert.equal(hh.docs.name, 'aw-docs')
})
