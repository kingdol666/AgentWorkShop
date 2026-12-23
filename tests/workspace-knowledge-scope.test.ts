/**
 * R33 B5 工作区知识作用域(rag-bridge 插件 × 本地假上游):
 *   - legacy(未绑定会话):字节级既有行为(空 kb → aw-docs、跨库关键词兜底、目录全列);
 *   - inherit:既有库 + 工作区库,空 kb 解析为工作区库(惰性 adopt-or-create,描述固定);
 *   - workspace:越界库在 search/read(路径前缀)/create/catalog 全部拒绝(报错点名可用库),
 *     跨库关键词兜底停用(不泄漏);空 kb → 工作区库;
 *   - 作用域只来自平台服务(服务端会话绑定推导),服务不可用 → 带会话 fail-closed、无会话 legacy;
 *   - 上游不可达:workspace 模式 fail-closed 拒绝,legacy 保持既有失败文案;
 *   - 平台桥(status/ensure):库不存在如实 ready=false,建库后 ready=true,桥缺失/抛错诚实降级。
 * 全部走本地 node:http 假上游(127.0.0.1 随机端口),绝不接触共享服务端口。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { register } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer, type IncomingMessage, type Server } from 'node:http'

register(new URL('../scripts/_audit/ts-resolve-hook.mjs', import.meta.url))

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-ws-knowledge-'))

const { openWorkshopDb } = await import('../server/services/workshop/db/database')
const { createUserRepo } = await import('../server/services/workshop/db/user.repo')
const { createChannelSessionRepo } = await import('../server/services/workshop/db/channel-session.repo')
const { createWorkspaceSettingsRepo, workspaceKnowledgeScopeFor } = await import('../server/services/workshop/db/workspace-settings.repo')
const { seedRuntimeServices, servicesExt } = await import('../server/services/workshop/plugins/host/services.mjs')
const { workspaceKnowledgeLibraryStatus, ensureWorkspaceKnowledgeLibrary } = await import('../server/services/workshop/plugins/workspace-knowledge-bridge')
const { workspaceKnowledgeLibraryName } = await import('../shared/workspace-settings')

// @ts-expect-error 插件是纯 JS,无类型声明
const { default: plugin } = await import('../server/plugins-builtin/rag-bridge/index.mjs')

interface KbDoc { name: string, path: string, content: string }
interface KbEntry { kbId: string, name: string, docs: Map<string, KbDoc> }
interface Upstream {
  server: Server
  url: string
  kbs: Map<string, KbEntry>
  created: Array<{ name: string, description: string }>
  requests: string[]
  stop(): Promise<void>
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    req.on('data', c => chunks.push(c as Buffer))
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
  })
}

/** 本地假 rag-knowledge 上游:catalog/create/hier(GHR v2 主路径)/two-stage/关键词/documents/document/index-document。 */
function startUpstream(opts: { failTwoStage?: boolean, failHier?: boolean } = {}): Promise<Upstream> {
  const kbs = new Map<string, KbEntry>()
  const created: Array<{ name: string, description: string }> = []
  const requests: string[] = []
  const addKb = (name: string, docs: Array<[string, string]>): KbEntry => {
    const entry: KbEntry = { kbId: `kb-${name}`, name, docs: new Map() }
    for (const [docName, content] of docs) entry.docs.set(docName, { name: docName, path: `${name}/${docName}`, content })
    kbs.set(name, entry)
    return entry
  }
  addKb('aw-industrial', [['工业经验.md', 'CNC-850 主轴热漂移:受治小步探索闭环经验。']])
  addKb('aw-docs', [['公共文档.md', '公共文档正文:泵振动基线与风门经验。']])
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://local')
    requests.push(`${req.method} ${url.pathname}`)
    const send = (body: unknown, status = 200) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    const p = url.pathname
    if (req.method === 'GET' && p === '/api/kb/catalog') {
      send({ success: true, count: kbs.size, knowledgeBases: [...kbs.values()].map(k => ({ kbId: k.kbId, name: k.name, path: k.name, documentCount: k.docs.size, parentId: null })) })
    }
    else if (req.method === 'POST' && p === '/api/kb/create') {
      const b = JSON.parse(await readBody(req)) as { name: string, description: string }
      if (kbs.has(b.name)) return send({ success: false, error: 'duplicate' }, 409)
      created.push({ name: b.name, description: b.description })
      const entry = addKb(b.name, [])
      send({ success: true, knowledgeBase: { id: entry.kbId, name: b.name, path: b.name } })
    }
    else if (req.method === 'POST' && p === '/api/search/hier') {
      // GHR v2 主路径(R34-11 默认 abstain-only);故障注入时同 two-stage 一起打挂,供 fail-closed 用例
      if (opts.failHier) return send({ success: false, error: 'ghr down' }, 503)
      const b = JSON.parse(await readBody(req)) as { query: string, kb_scope: string, stage2_top_k?: number }
      const entry = [...kbs.values()].find(k => k.kbId === b.kb_scope)
      const hits = entry
        ? [...entry.docs.values()].slice(0, b.stage2_top_k ?? 5).map(d => ({ doc_path: d.path, score: 0.9, chunk_index: 0, content: d.content }))
        : []
      send({ success: true, policy: 'ghr-v2', count: hits.length, results: hits })
    }
    else if (req.method === 'POST' && p === '/api/search/two-stage') {
      if (opts.failTwoStage) return send({ success: false, error: 'vector down' }, 503)
      const b = JSON.parse(await readBody(req)) as { query: string, kb_id: string, stage2_top_k?: number }
      const entry = [...kbs.values()].find(k => k.kbId === b.kb_id)
      const hits = entry
        ? [...entry.docs.values()].slice(0, b.stage2_top_k ?? 5).map(d => ({ doc_path: d.path, score: 0.9, chunk_index: 0, content: d.content }))
        : []
      send({ success: true, query: b.query, total_results: hits.length, stage2: { results: hits } })
    }
    else if (req.method === 'GET' && p === '/api/kb/search') {
      // 跨库关键词兜底:所有库都吐(泄漏面;workspace 模式必须不落到这里)
      const hits = [...kbs.values()].flatMap(k => [...k.docs.values()].slice(0, 1).map(d => ({ path: d.path, docName: d.name, description: d.content.slice(0, 100), score: 5, kbName: k.name })))
      send({ success: true, count: hits.length, hits })
    }
    else if (req.method === 'GET' && p === '/api/kb/documents') {
      const entry = [...kbs.values()].find(k => k.kbId === url.searchParams.get('kb_id'))
      send({ success: true, kbId: url.searchParams.get('kb_id'), count: entry?.docs.size ?? 0, documents: entry ? [...entry.docs.values()].map(d => ({ id: d.path, name: d.name, path: d.path })) : [] })
    }
    else if (req.method === 'POST' && p === '/api/kb/documents/create') {
      const b = JSON.parse(await readBody(req)) as { kbId: string, name: string, content: string }
      const entry = [...kbs.values()].find(k => k.kbId === b.kbId)
      if (!entry) return send({ success: false, error: 'kb not found' }, 404)
      const path = `${entry.name}/${b.name}`
      entry.docs.set(b.name, { name: b.name, path, content: b.content ?? '' })
      send({ success: true, document: { id: path, name: b.name, path }, part_count: 1 })
    }
    else if (req.method === 'GET' && p === '/api/kb/document') {
      const entry = [...kbs.values()].find(k => k.kbId === url.searchParams.get('kb_id'))
      const docPath = url.searchParams.get('doc_path') ?? ''
      const docName = docPath.includes('/') ? docPath.slice(docPath.indexOf('/') + 1) : docPath
      const doc = entry?.docs.get(docName)
      if (!doc) return send({ success: false, error: 'doc not found' }, 404)
      send({ success: true, path: docPath, content: doc.content, totalLines: 2, truncated: false })
    }
    else if (req.method === 'POST' && p === '/api/v1/search/index-document') send({ success: true })
    else if (req.method === 'POST' && p.startsWith('/api/v1/experience/')) send({ success: true })
    else if (req.method === 'POST' && p === '/api/kb/agent/chat') send({ success: true, reply: 'fake reply' })
    else send({ success: true })
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number }
      resolve({
        server,
        url: `http://127.0.0.1:${addr.port}`,
        kbs,
        created,
        requests,
        stop: () => new Promise((res) => { server.close(() => res()) }),
      })
    })
  })
}

interface HarnessOpts {
  failTwoStage?: boolean
  failHier?: boolean
  /** 'host' uses the real host service with this harness's in-memory DB. */
  serviceMode?: 'ok' | 'throw' | 'missing' | 'host'
}

async function makeHarness(opts: HarnessOpts = {}) {
  const upstream = await startUpstream({ failTwoStage: opts.failTwoStage, failHier: opts.failHier })
  const db = openWorkshopDb(':memory:')
  const NOW = new Date().toISOString()
  db.prepare(`INSERT INTO channels (id, name, description, scenario_prompt, llm_json, workspace, enabled, version, line_id, owner_user_id, memory_access_mode, created_at, updated_at)
    VALUES ('c1', 'c1', '', '', '', '{}', 1, 1, '', 'u1', 'inherit', ?, ?)`).run(NOW, NOW)
  const users = createUserRepo(db)
  const ws = users.createWorkspace('u1', 'WS-知识')
  users.mountChannel(ws.id, 'c1')
  const settings = createWorkspaceSettingsRepo(db)
  const sessions = createChannelSessionRepo(db)
  const sLegacy = sessions.create({ channelId: 'c1', title: 'legacy', memberMap: {}, createdBy: 'u1' })
  const sWs = sessions.create({ channelId: 'c1', title: 'bound', memberMap: {}, createdBy: 'u1', workspaceId: ws.id })
  const libName = workspaceKnowledgeLibraryName(ws.id)

  const kv = new Map<string, unknown>()
  const tools = new Map<string, { name?: string, handler: (args: Record<string, unknown>, agent?: Record<string, unknown>) => Promise<{ text: string, isError?: boolean }> }>()
  const routes = new Map<string, () => Promise<unknown>>()
  const disposed: Array<() => void> = []
  const fetchJson = async (method: string, url: string, body?: unknown) => {
    const res = await fetch(url, {
      method,
      headers: { 'content-type': 'application/json' },
      body: body === undefined || method === 'GET' ? undefined : JSON.stringify(body),
    })
    return res
  }
  const ctx = {
    config: {
      get: (key: string) => (key === 'plugins.rag-bridge.base_url' || key === 'plugins.rag-bridge.web_url' ? upstream.url : undefined),
      onChange: () => {},
    },
    kv: {
      get: (k: string) => kv.get(k),
      set: (k: string, v: unknown) => { kv.set(k, v) },
      all: () => Object.fromEntries(kv.entries()),
    },
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    omp: {
      registerTool: (t: { name?: string, handler: (args: Record<string, unknown>, agent?: Record<string, unknown>) => Promise<{ text: string, isError?: boolean }> }) => {
        if (t.name) tools.set(t.name, t)
      },
    },
    route: (method: string, path: string, fn: () => Promise<unknown>) => { routes.set(`${method} ${path}`, fn) },
    timer: {
      setInterval: () => 1,
      setTimeout: (fn: () => void, ms: number) => {
        const id = setTimeout(fn, ms)
        return Number(id)
      },
    },
    http: {
      get: (url: string) => fetchJson('GET', url),
      post: (url: string, body: unknown) => fetchJson('POST', url, body),
      patch: (url: string, body: unknown) => fetchJson('PATCH', url, body),
    },
    services: {
      get: async (name: string) => {
        if (name === 'ops.record') return null
        if (name === 'notify') return null
        if (name === 'workspace.knowledge') {
          if (opts.serviceMode === 'throw') throw new Error('workspace.knowledge 服务装配失败')
          if (opts.serviceMode === 'missing') throw new Error(`未知运行时服务: ${name}`)
          if (opts.serviceMode === 'host') return servicesExt.get(name)
          return { scopeFor: (channelId: string, sessionId: string | null) => workspaceKnowledgeScopeFor(db, channelId, sessionId) }
        }
        throw new Error(`未知运行时服务: ${name}`)
      },
    },
    onDispose: (fn: () => void) => {
      disposed.push(fn)
      return fn
    },
  }
  const previousManager = globalThis.__workshopManager
  if (opts.serviceMode === 'host') {
    globalThis.__workshopManager = { deps: { db } } as NonNullable<typeof globalThis.__workshopManager>
    await seedRuntimeServices()
  }
  await plugin.setup(ctx)
  return {
    ctx, tools, db, upstream, kv, libName, ws, sLegacy, sWs, disposed, settings, users,
    async close() {
      globalThis.__workshopManager = previousManager
      await upstream.stop()
      db.close()
    },
  }
}

const agentCtx = (h: Awaited<ReturnType<typeof makeHarness>>, sessionId: string | null) => ({ agentId: 'ag-1', channelId: 'c1', role: 'lead' as const, name: 'Lead', sessionId })

test('legacy:未绑定会话字节级既有行为(空 kb → aw-docs、跨库兜底、目录全列、kb_agent 可用)', async (t) => {
  const h = await makeHarness()
  t.after(() => h.close())
  const search = h.tools.get('kb_doc_search')!
  const r = await search.handler({ query: '泵振动' }, agentCtx(h, h.sLegacy.id))
  assert.ok(!r.isError, r.text)
  assert.match(r.text.split('\n')[0]!, /^status=ok mode=ghr-v2 hits=1 kb=aw-docs total=1/, '空 kb 必须仍解析到文档库 aw-docs')
  assert.match(r.text, /doc_path=aw-docs\/公共文档\.md/)

  const read = await h.tools.get('kb_doc_read')!.handler({ doc_path: 'aw-docs/公共文档.md' }, agentCtx(h, h.sLegacy.id))
  assert.ok(!read.isError, read.text)
  assert.match(read.text.split('\n')[0]!, /^status=ok doc_path=aw-docs\/公共文档\.md kb=aw-docs/)

  const created = await h.tools.get('kb_doc_create')!.handler({ name: 'legacy 创建', content: 'legacy 正文' }, agentCtx(h, h.sLegacy.id))
  assert.ok(!created.isError, created.text)
  assert.match(created.text.split('\n')[0]!, /kb=aw-docs/, 'legacy create 空 kb 仍写文档库')

  const catalog = await h.tools.get('kb_catalog')!.handler({}, agentCtx(h, h.sLegacy.id))
  assert.match(catalog.text.split('\n')[0]!, /^status=ok kbs=2 shown=2/, 'legacy 目录仍全列')
  assert.match(catalog.text, /aw-industrial \| kb-aw-industrial/)
  assert.match(catalog.text, /aw-docs \| kb-aw-docs/)

  const agent = await h.tools.get('kb_agent')!.handler({ prompt: '查一下经验', action: 'query' }, agentCtx(h, h.sLegacy.id))
  assert.ok(!agent.isError, agent.text)
  assert.match(agent.text, /fake reply/)
})

test('inherit:既有库 + 工作区库;空 kb → 工作区库(惰性 adopt-or-create,描述固定);显式既有库仍可用', async (t) => {
  const h = await makeHarness()
  t.after(() => h.close())
  h.settings.updateOwned(h.ws.id, 'u1', { ...(h.settings.byWorkspaceId(h.ws.id)!), knowledge: { enabled: true, mode: 'inherit' } })

  const search = h.tools.get('kb_doc_search')!
  const r1 = await search.handler({ query: '泵振动' }, agentCtx(h, h.sWs.id))
  assert.ok(!r1.isError, r1.text)
  assert.match(r1.text.split('\n')[0]!, new RegExp(`^status=ok mode=ghr-v2 hits=0 kb=${h.libName} total=0`), 'inherit 空 kb 解析为工作区库')
  assert.deepEqual(h.upstream.created, [{ name: h.libName, description: 'AgentWorkShop 工作区知识库' }], '工作区库必须经 /api/kb/create 以固定描述惰性创建')

  const doc = await h.tools.get('kb_doc_create')!.handler({ name: '工作区文档', content: '工作区私有知识' }, agentCtx(h, h.sWs.id))
  assert.ok(!doc.isError, doc.text)
  assert.match(doc.text.split('\n')[0]!, new RegExp(`kb=${h.libName}`), 'inherit 空 kb 的 create 也落工作区库')

  const r2 = await search.handler({ query: '工作区私有' }, agentCtx(h, h.sWs.id))
  assert.match(r2.text.split('\n')[0]!, new RegExp(`hits=1 kb=${h.libName}`), '工作区库可检索')

  const legacyLib = await search.handler({ query: '泵振动', kb: 'aw-docs' }, agentCtx(h, h.sWs.id))
  assert.ok(!legacyLib.isError, legacyLib.text)
  assert.match(legacyLib.text.split('\n')[0]!, /hits=1 kb=aw-docs/, 'inherit 显式既有库仍可用')
})

test('workspace:越界库拒绝(search/read 前缀/create/catalog) + 跨库兜底停用;空 kb → 工作区库', async (t) => {
  const h = await makeHarness()
  t.after(() => h.close())
  h.settings.updateOwned(h.ws.id, 'u1', { ...(h.settings.byWorkspaceId(h.ws.id)!), knowledge: { enabled: true, mode: 'workspace' } })
  const search = h.tools.get('kb_doc_search')!

  // 空 kb → 工作区库(惰性创建),只检索工作区库
  const r0 = await search.handler({ query: '泵振动' }, agentCtx(h, h.sWs.id))
  assert.ok(!r0.isError, r0.text)
  assert.match(r0.text.split('\n')[0]!, new RegExp(`kb=${h.libName}`), 'workspace 空 kb 解析为工作区库')

  // 显式越界库 → 拒绝并点名可用库
  const denied = await search.handler({ query: '泵振动', kb: 'aw-docs' }, agentCtx(h, h.sWs.id))
  assert.ok(denied.isError, 'workspace 模式下显式请求其他库必须拒绝')
  assert.match(denied.text, new RegExp(`可用库: ${h.libName}`))

  // doc_path 前缀也不能绕过(读路径归属其他库)
  const read = await h.tools.get('kb_doc_read')!.handler({ doc_path: 'aw-docs/公共文档.md' }, agentCtx(h, h.sWs.id))
  assert.ok(read.isError)
  assert.match(read.text, /aw-docs/)

  // create 越界库拒绝
  const created = await h.tools.get('kb_doc_create')!.handler({ name: '越界', content: 'x', kb: 'aw-industrial' }, agentCtx(h, h.sWs.id))
  assert.ok(created.isError)
  assert.match(created.text, new RegExp(`可用库: ${h.libName}`))

  // create 空 kb 落工作区库
  const createdWs = await h.tools.get('kb_doc_create')!.handler({ name: '工作区私有', content: 'ws 知识' }, agentCtx(h, h.sWs.id))
  assert.ok(!createdWs.isError, createdWs.text)
  assert.match(createdWs.text.split('\n')[0]!, new RegExp(`kb=${h.libName}`))

  // catalog 只列工作区库
  const catalog = await h.tools.get('kb_catalog')!.handler({}, agentCtx(h, h.sWs.id))
  assert.ok(!catalog.isError, catalog.text)
  assert.match(catalog.text.split('\n')[0]!, /^status=ok kbs=1 shown=1/)
  assert.match(catalog.text, new RegExp(`${h.libName} \\| kb-${h.libName}`))
  assert.doesNotMatch(catalog.text, /^- aw-industrial/m, 'workspace 目录不得泄漏其他库')
  assert.doesNotMatch(catalog.text, /^- aw-docs \|/m)
})

test('workspace:two-stage 失败 → 跨库关键词兜底停用(fail-closed,不泄漏)', async (t) => {
  const h = await makeHarness({ failHier: true, failTwoStage: true })
  t.after(() => h.close())
  h.settings.updateOwned(h.ws.id, 'u1', { ...(h.settings.byWorkspaceId(h.ws.id)!), knowledge: { enabled: true, mode: 'workspace' } })
  const search = h.tools.get('kb_doc_search')!
  const scoped = await search.handler({ query: '泵振动' }, agentCtx(h, h.sWs.id))
  assert.ok(scoped.isError, 'workspace 模式 two-stage 失败必须 fail-closed')
  assert.match(scoped.text, /跨库关键词兜底已停用/)
  assert.doesNotMatch(scoped.text, /keyword-degraded/, '不得降级到跨库兜底')

  // 同一上游下 legacy 会话仍走既有降级路径(行为不变)
  const legacy = await search.handler({ query: '泵振动' }, agentCtx(h, h.sLegacy.id))
  assert.ok(!legacy.isError, legacy.text)
  assert.match(legacy.text.split('\n')[0]!, /^status=ok mode=keyword-degraded hits=/, 'legacy 关键词兜底保持不变')
})

test('作用域只来自服务端绑定:服务不可用 → 带会话 fail-closed;无会话 legacy;服务拒绝越界参数无效', async (t) => {
  const h = await makeHarness({ serviceMode: 'throw' })
  t.after(() => h.close())
  const search = h.tools.get('kb_doc_search')!
  const sessioned = await search.handler({ query: '泵振动', kb: 'aw-docs' }, agentCtx(h, h.sWs.id))
  assert.ok(sessioned.isError, '作用域服务不可用 + 带会话身份 → fail-closed')
  assert.match(sessioned.text, /作用域服务不可用/)
  const sessionless = await search.handler({ query: '泵振动' }, agentCtx(h, null))
  assert.ok(!sessionless.isError, sessionless.text, '无会话身份 → legacy')
  assert.match(sessionless.text.split('\n')[0]!, /kb=aw-docs/)
})

test('服务未注册(旧平台/测试脚手架)→ 带会话 fail-closed,错误点名服务', async (t) => {
  const h = await makeHarness({ serviceMode: 'missing' })
  t.after(() => h.close())
  const r = await h.tools.get('kb_doc_search')!.handler({ query: '泵振动' }, agentCtx(h, h.sWs.id))
  assert.ok(r.isError)
  assert.match(r.text, /workspace\.knowledge/)
})

test('storage failure through the host service rejects scoped tools without any upstream request', async (t) => {
  const h = await makeHarness({ serviceMode: 'host' })
  t.after(() => h.close())
  h.settings.updateOwned(h.ws.id, 'u1', { ...h.settings.byWorkspaceId(h.ws.id)!, knowledge: { enabled: true, mode: 'workspace' } })
  const search = h.tools.get('kb_doc_search')!
  const scoped = await search.handler({ query: 'pump' }, agentCtx(h, h.sWs.id))
  assert.ok(!scoped.isError, scoped.text)
  assert.match(scoped.text, new RegExp(`kb=${h.libName}`))
  const unbound = await search.handler({ query: 'pump' }, agentCtx(h, h.sLegacy.id))
  assert.ok(!unbound.isError, unbound.text)
  assert.match(unbound.text, /kb=aw-docs/)

  const prepare = h.db.prepare.bind(h.db)
  const diagnostic = 'synthetic knowledge policy storage failure'
  const fault = t.mock.method(h.db, 'prepare', (sql: string) => {
    if (sql.includes('workspace_settings')) throw new Error(diagnostic)
    return prepare(sql)
  })
  const before = h.upstream.requests.length
  const rejected = await search.handler({ query: 'pump' }, agentCtx(h, h.sWs.id))
  assert.equal(rejected.isError, true)
  assert.match(rejected.text, /作用域服务不可用/)
  assert.ok(!rejected.text.includes(diagnostic))
  assert.deepEqual(h.upstream.requests.slice(before), [])
  assert.ok(fault.mock.calls.some(call => call.error instanceof Error && call.error.message === diagnostic))
})

test('inconsistent session bindings and invalid persisted knowledge policy reject before upstream', async (t) => {
  const h = await makeHarness()
  t.after(() => h.close())
  const search = h.tools.get('kb_doc_search')!
  const bound = agentCtx(h, h.sWs.id)
  const before = h.upstream.requests.length
  const assertUnavailable = async (agent: typeof bound, label: string) => {
    const result = await search.handler({ query: 'pump' }, agent)
    assert.equal(result.isError, true, label)
    assert.match(result.text, /作用域服务不可用/, label)
    assert.deepEqual(h.upstream.requests.slice(before), [], label)
  }
  await assertUnavailable({ ...bound, channelId: '' }, 'missing channel identity')
  await assertUnavailable({ ...bound, channelId: 'other' }, 'mismatched channel')
  await assertUnavailable({ ...bound, sessionId: 'missing' }, 'missing session row')

  const persist = h.db.prepare('INSERT OR REPLACE INTO workspace_settings (workspace_id, settings_json, updated_at) VALUES (?, ?, ?)')
  for (const json of [
    '{invalid', 'null', '{}', '{"knowledge":null}', '{"knowledge":{"enabled":"false","mode":"workspace"}}',
    '{"knowledge":{"enabled":true}}', '{"knowledge":{"enabled":true,"mode":"unknown"}}',
    '{"knowledge":{"enabled":false,"mode":"unknown"}}',
  ]) {
    persist.run(h.ws.id, json, new Date().toISOString())
    await assertUnavailable(bound, json)
  }
  h.users.deleteWorkspace(h.ws.id)
  await assertUnavailable(bound, 'dangling workspace binding')
})

test('existing workspace with default or explicitly disabled knowledge uses legacy', async (t) => {
  const h = await makeHarness()
  t.after(() => h.close())
  const search = h.tools.get('kb_doc_search')!
  const bound = agentCtx(h, h.sWs.id)
  const defaults = h.settings.byWorkspaceId(h.ws.id)!
  const assertLegacy = async () => {
    const result = await search.handler({ query: 'pump' }, bound)
    assert.ok(!result.isError, result.text)
    assert.match(result.text, /kb=aw-docs/)
  }
  await assertLegacy()
  h.settings.updateOwned(h.ws.id, 'u1', { ...defaults, knowledge: { enabled: false, mode: 'workspace' } })
  await assertLegacy()
})

test('dangling workspace binding: deleted workspace fails closed without widening knowledge access', async (t) => {
  const h = await makeHarness()
  t.after(() => h.close())
  h.settings.updateOwned(h.ws.id, 'u1', { ...h.settings.byWorkspaceId(h.ws.id)!, knowledge: { enabled: true, mode: 'workspace' } })
  const search = h.tools.get('kb_doc_search')!
  assert.equal(h.users.deleteWorkspace(h.ws.id), true)
  const before = h.upstream.requests.length

  const result = await search.handler({ query: 'pump' }, agentCtx(h, h.sWs.id))
  assert.equal(result.isError, true, 'dangling bound session must fail closed')
  assert.match(result.text, /作用域服务不可用/)
  assert.deepEqual(h.upstream.requests.slice(before), [], 'dangling binding must not fall back to legacy upstream access')
  assert.throws(() => workspaceKnowledgeScopeFor(h.db, 'c1', h.sWs.id), /Bound workspace not found/)
})

test('上游不可达:workspace 模式 fail-closed(目录不可达);legacy 保持既有失败文案', async (t) => {
  const h = await makeHarness()
  h.settings.updateOwned(h.ws.id, 'u1', { ...(h.settings.byWorkspaceId(h.ws.id)!), knowledge: { enabled: true, mode: 'workspace' } })
  await h.upstream.stop()
  t.after(() => h.close())
  const search = h.tools.get('kb_doc_search')!
  const scoped = await search.handler({ query: '泵振动' }, agentCtx(h, h.sWs.id))
  assert.ok(scoped.isError)
  assert.match(scoped.text, /目录不可达/)
  const legacy = await search.handler({ query: '泵振动' }, agentCtx(h, h.sLegacy.id))
  assert.ok(legacy.isError, '上游不可达 legacy 也失败(既有文案)')
  assert.doesNotMatch(legacy.text, /目录不可达/, 'legacy 必须保持既有失败文案,而非工作区拒绝文案')
})

test('kb_agent:workspace 模式拒绝(指向 kb_doc_search);inherit/legacy 不变', async (t) => {
  const h = await makeHarness()
  t.after(() => h.close())
  h.settings.updateOwned(h.ws.id, 'u1', { ...(h.settings.byWorkspaceId(h.ws.id)!), knowledge: { enabled: true, mode: 'workspace' } })
  const agent = h.tools.get('kb_agent')!
  const scoped = await agent.handler({ prompt: '查经验', action: 'query' }, agentCtx(h, h.sWs.id))
  assert.ok(scoped.isError, 'workspace 模式 kb_agent 必须拒绝(上游无法定向库)')
  assert.match(scoped.text, /kb_doc_search/)
  assert.doesNotMatch(scoped.text, /fake reply/, '不得静默检索全局经验库')

  const legacy = await agent.handler({ prompt: '查经验', action: 'query' }, agentCtx(h, h.sLegacy.id))
  assert.ok(!legacy.isError, legacy.text)
  assert.match(legacy.text, /fake reply/, 'legacy kb_agent 保持不变')
})

test('平台桥:status/ensure 真实结果;库缺失 ready=false;建库后 ready=true;桥缺失/抛错诚实降级', async (t) => {
  const h = await makeHarness()
  t.after(() => h.close())
  const bridge = (globalThis as { __workspaceKnowledgeBridge?: { status(i: { workspaceId: string, name: string }): Promise<{ ready: boolean, documentCount: number | null, error: string | null }>, ensure(i: { workspaceId: string, name: string }): Promise<{ ready: boolean, documentCount: number | null, error: string | null }> } }).__workspaceKnowledgeBridge
  assert.ok(bridge, 'setup 必须登记平台桥')

  const missing = await workspaceKnowledgeLibraryStatus({ workspaceId: h.ws.id, name: h.libName })
  assert.equal(missing.ready, false, '库不存在必须如实 ready=false')
  assert.equal(missing.documentCount, null)
  assert.match(missing.error!, /尚未创建/)

  const ensured = await ensureWorkspaceKnowledgeLibrary({ workspaceId: h.ws.id, name: h.libName })
  assert.equal(ensured.ready, true, 'ensure 后必须 ready=true')
  assert.equal(ensured.error, null)
  assert.equal(ensured.documentCount, 0)
  assert.ok(h.upstream.created.some(c => c.name === h.libName && c.description === 'AgentWorkShop 工作区知识库'))

  // 平台封装的归属校验由路由层做;桥抛错 → 平台侧如实降级
  const throwing = {
    owner: 'x',
    status: async () => {
      throw new Error('upstream boom')
    },
    ensure: async () => {
      throw new Error('upstream boom')
    },
  } as never
  const prev = (globalThis as { __workspaceKnowledgeBridge?: unknown }).__workspaceKnowledgeBridge
  ;(globalThis as { __workspaceKnowledgeBridge?: unknown }).__workspaceKnowledgeBridge = throwing
  const failed = await workspaceKnowledgeLibraryStatus({ workspaceId: h.ws.id, name: h.libName })
  assert.equal(failed.ready, false)
  assert.match(failed.error!, /upstream boom/)
  ;(globalThis as { __workspaceKnowledgeBridge?: unknown }).__workspaceKnowledgeBridge = prev
  delete (globalThis as { __workspaceKnowledgeBridge?: unknown }).__workspaceKnowledgeBridge
  const noBridge = await workspaceKnowledgeLibraryStatus({ workspaceId: h.ws.id, name: h.libName })
  assert.equal(noBridge.ready, false)
  assert.match(noBridge.error!, /rag-bridge/)
})
