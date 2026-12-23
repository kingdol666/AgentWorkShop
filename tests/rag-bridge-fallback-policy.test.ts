/**
 * R34-11 L8 检索回落策略(AWS 桥侧,契约 plan §5.3 / §6.10):
 *  - 默认 abstain-only:GHR 200 零命中如实 abstain,不回落 two-stage;
 *  - abstain 元数据透出:retrievalMode / abstainReason / fallbackAvailable /
 *    abstainRecommended / confidence / scope;
 *  - opt-in 开关 RAG_GHR_FALLBACK_SAME_SCOPE(默认关,与 RAG 仓 600a253 对齐):
 *    仅在 GHR 零命中且 kb_id 非空时,在同一 kb_id 内跑一次 two-stage;
 *    禁止父库/跨库/balance_kbs;
 *  - 403 不回落:权限拒绝时 fail-closed,不再调 two-stage/关键词兜底;
 *  - legacy two-stage 调用显式 allow_scope_fallback=false / balance_kbs=false,kb_id 强制同库。
 * 注:既有 rag-bridge-doc-tools / workspace-knowledge-scope 测试文件属 R34-10 WP-TESTS 边界,
 * 本文件为 R34-11 新增独立用例,不改既有测试文件。
 */
import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
// @ts-expect-error 插件是纯 JS,无类型声明
import plugin from '../server/plugins-builtin/rag-bridge/index.mjs'

interface Tool {
  name?: string
  handler: (args: Record<string, unknown>, agent?: Record<string, unknown>) => Promise<{ text: string, isError?: boolean }>
}

interface HarnessOpts {
  ghrStatus?: number
  ghrResults?: Array<Record<string, unknown>>
  twoStageResults?: Array<Record<string, unknown>>
  twoStageFail?: boolean
}

function makeHarness(opts: HarnessOpts = {}) {
  const kv = new Map<string, unknown>()
  const tools = new Map<string, Tool>()
  const calls: Array<{ method: string, url: string, body?: unknown }> = []
  const kb = [
    { kbId: 'kb-exp', name: 'aw-industrial', path: 'aw-industrial', documentCount: 3, parentId: null },
    { kbId: 'kb-docs', name: 'aw-docs', path: 'aw-docs', documentCount: 1, parentId: null },
  ]
  const json = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body })

  const ctx = {
    config: { get: () => undefined, onChange: () => {}, defineGroup: () => {}, defineField: () => {} },
    kv: {
      get: (k: string) => kv.get(k),
      set: (k: string, v: unknown) => { kv.set(k, v) },
      all: () => Object.fromEntries(kv.entries()),
    },
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    omp: { registerTool: (t: Tool) => { if (t.name) tools.set(t.name, t) } },
    route: () => {},
    timer: { setInterval: () => 1, setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms) },
    http: {
      get: async (url: string) => {
        calls.push({ method: 'GET', url })
        if (url.includes('/api/kb/catalog')) return json({ success: true, count: kb.length, knowledgeBases: kb })
        return json({ success: true })
      },
      post: async (url: string, body: unknown) => {
        calls.push({ method: 'POST', url, body })
        if (url.includes('/api/search/hier')) {
          const status = opts.ghrStatus ?? 200
          if (status >= 400) return json({ success: false, error: `HTTP ${status}` }, status)
          return json({ success: true, policy: 'ghr-v2', count: opts.ghrResults?.length ?? 0, results: opts.ghrResults ?? [] })
        }
        if (url.includes('/api/search/two-stage')) {
          if (opts.twoStageFail) return json({ success: false, error: 'vector down' }, 503)
          return json({
            success: true,
            total_results: opts.twoStageResults?.length ?? 1,
            stage2: { results: opts.twoStageResults ?? [{ doc_path: 'aw-docs/legacy.md', score: 0.8, content: 'legacy 命中片段' }] },
          })
        }
        return json({ success: true })
      },
      patch: async () => json({ success: true }),
    },
    services: { get: async () => null },
  }
  return { ctx, tools, calls }
}

afterEach(() => {
  delete process.env.RAG_GHR_FALLBACK_SAME_SCOPE
})

test('R34-11 默认关:GHR 200 零命中 abstain,不回落 two-stage,元数据透出', async () => {
  delete process.env.RAG_GHR_FALLBACK_SAME_SCOPE
  const h = makeHarness({ ghrResults: [] })
  await plugin.setup(h.ctx)
  const r = await h.tools.get('kb_doc_search')!.handler({ query: '零命中查询', kb: 'aw-docs' })
  assert.ok(!r.isError, r.text)
  assert.match(r.text, /retrievalMode=ghr-v2/)
  assert.match(r.text, /abstainReason=no_hits/)
  assert.match(r.text, /fallbackAvailable=false/)
  assert.match(r.text, /scope=kb-docs/)
  assert.ok(!h.calls.some(c => c.url.includes('/api/search/two-stage')), '默认关不得回落 two-stage')
  assert.ok(!h.calls.some(c => c.url.includes('/api/kb/search?')), '默认关不得跨库关键词兜底')
})

test('R34-11 403 fail-closed:权限拒绝不回落 two-stage/关键词兜底', async () => {
  delete process.env.RAG_GHR_FALLBACK_SAME_SCOPE
  const h = makeHarness({ ghrStatus: 403 })
  await plugin.setup(h.ctx)
  const r = await h.tools.get('kb_doc_search')!.handler({ query: '被拒查询', kb: 'aw-docs' })
  assert.equal(r.isError, true, '403 必须 fail-closed 返回 isError')
  assert.ok(!h.calls.some(c => c.url.includes('/api/search/two-stage')), '403 不得回落 two-stage')
  assert.ok(!h.calls.some(c => c.url.includes('/api/kb/search?')), '403 不得跨库关键词兜底')
})

test('R34-11 开关开:仅同库同 scope 回落 two-stage,body 带隔离约束', async () => {
  process.env.RAG_GHR_FALLBACK_SAME_SCOPE = '1'
  const h = makeHarness({ ghrResults: [] })
  await plugin.setup(h.ctx)
  const r = await h.tools.get('kb_doc_search')!.handler({ query: '零命中', kb: 'aw-docs' })
  assert.ok(!r.isError, r.text)
  const ts = h.calls.find(c => c.url.includes('/api/search/two-stage'))
  assert.ok(ts, '开关开且零命中时应在同库内跑一次 two-stage')
  const body = ts.body as { kb_id?: string, allow_scope_fallback?: boolean, balance_kbs?: boolean }
  assert.equal(body.kb_id, 'kb-docs', '回落必须强制同库 kb_id')
  assert.equal(body.allow_scope_fallback, false, '回落必须显式 allow_scope_fallback=false')
  assert.equal(body.balance_kbs, false, 'kb_id 非空必须 balance_kbs=false')
  assert.match(r.text, /fallback=two_stage_same_scope/)
})

test('R34-11 legacy 回落(404 旧版)body 显式隔离约束', async () => {
  delete process.env.RAG_GHR_FALLBACK_SAME_SCOPE
  const h = makeHarness({ ghrStatus: 404 })
  await plugin.setup(h.ctx)
  const r = await h.tools.get('kb_doc_search')!.handler({ query: '旧版无 hier', kb: 'aw-docs' })
  assert.ok(!r.isError, r.text)
  const ts = h.calls.find(c => c.url.includes('/api/search/two-stage'))
  assert.ok(ts, '旧版 404 允许 legacy two-stage 回落')
  const body = ts.body as { kb_id?: string, allow_scope_fallback?: boolean, balance_kbs?: boolean }
  assert.equal(body.kb_id, 'kb-docs')
  assert.equal(body.allow_scope_fallback, false)
  assert.equal(body.balance_kbs, false)
})
