import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import ts from 'typescript'
import * as Vue from 'vue'
import { compileScript, parse } from 'vue/compiler-sfc'

// Execute the production setup and route with in-memory transport only.
function load<T>(path: string, imports: Record<string, unknown>): T {
  const source = readFileSync(new URL('../' + path, import.meta.url), 'utf8')
  const script = path.endsWith('.vue')
    ? compileScript(parse(source, { filename: path }).descriptor, { id: path }).content
    : source
  const { outputText } = ts.transpileModule(script, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const mod = {} as { default: T }
  new Function('require', 'exports', 'useI18n', outputText)((id: string) => imports[id], mod, () => ({ t: String }))
  return mod.default
}

test('channel operations scope is mandatory, including when no line filter is supplied', async () => {
  const channel = { lineId: 'line-a' }
  const handler = load<(query: Record<string, string>) => Promise<string>>('server/api/workshop/channels/[id]/operations/index.get.ts', {
    'h3': { getRouterParam: () => 'channel', getQuery: (q: unknown) => q },
    '../../../../../utils/response': { defineApiHandler: (fn: unknown) => fn },
    '../../../../../utils/errors': { AppError: class extends Error {} },
    '../../../../../plugins/workshop': { getWorkshopManager: () => ({
      deps: {}, getChannelForUser: () => channel, requireOwned: () => {},
    }) },
    '../../../caller': { resolveUser: () => ({ id: 'owner' }) },
    '../../../../../services/workshop/aml/provenance-query': { queryOperationProvenance: (_: unknown, q: { lineId: string }) => q.lineId },
  })
  assert.equal(await handler({}), 'line-a')
  await assert.rejects(handler({ lineId: 'line-b' }), /403/)
  await assert.rejects(handler({ line_id: 'line-a', lineId: 'line-b' }), /403/)
  channel.lineId = ''
  await assert.rejects(handler({}), /422/)
})

interface Controls {
  industryChannels: Vue.Ref<{ id: string, lineId: string }[]>
  industryChannelId: Vue.Ref<string>
  openFile: Vue.Ref<unknown>
  newFileContent: Vue.Ref<string>
  newBlockValue: Vue.Ref<string>
  viewFile: (file: { path: string }) => Promise<void>
  accessMode: Vue.Ref<string>
  operationRows: Vue.Ref<{ nodeId: string, toValue: number }[]>
  industrySessions: Vue.Ref<{ id: string }[]>
  accessSessionId: Vue.Ref<string>
  onAccessScopeChange: (scope: string) => Promise<void>
  updateAccessMode: (mode: string) => Promise<void>
  generateProposals: () => Promise<void>
}

async function page(file?: Promise<unknown>) {
  const actions: Array<{ path: string, body: unknown }> = []
  const messages: string[] = []
  const now = Date.now()
  const time = (age: number) => new Date(now - age).toISOString()
  const run = { lineId: 'a', runId: 'batch', active: true, startedAt: time(90_000), recipeId: 'r', productId: 'p' }
  const node = { lineId: 'a', id: 'width', enabled: true, readValue: 4180, lastReadAt: time(1000), lastWriteAt: time(3000) }
  const nodes = [node,
    { ...node, id: 'uncertain', lastAttemptAt: time(300) },
    { ...node, id: 'failed-write', state: 'error' }, { ...node, id: 'stale', lastReadAt: time(70_000) }, { ...node, id: 'other', lineId: 'b' },
    { ...node, id: 'before-write', lastReadAt: time(5000) }, { ...node, id: 'failed', lastReadError: 'timeout' }]
  const dcw = { nodes, lineStates: [run], recipes: [{ id: 'r', productId: 'p', lineId: 'a', version: 2, params: nodes.map(n => ({ nodeId: n.id })) }] }
  const apiFetch = async ({ path, init }: { path: string, init?: RequestInit }) => {
    if (path === '/api/workshop/dcw') return dcw
    if (path.includes('memory-files?')) return file
    if (init?.body) {
      actions.push({ path, body: JSON.parse(String(init.body)) })
      return { mode: 'cold_start', suggestions: [] }
    }
    return { items: [], mode: 'inherit' }
  }
  const message = { info: (m: string) => messages.push(m), warning: (m: string) => messages.push(m), success: (m: string) => messages.push(m), error: assert.fail }
  const component = load<{ setup: (props: object, ctx: object) => Controls }>('app/pages/memory/index.vue', {
    'vue': { ...Vue, onMounted: () => {} },
    'ant-design-vue': { message },
    '@/app/utils/api-error': { apiErrorMessage: String },
    '~/composables/workshop/apiClient': { apiFetch },
  })
  const ui = component.setup({}, { expose: () => {} })
  ui.industryChannels.value = [{ id: 'channel', lineId: 'a' }]
  ui.industryChannelId.value = 'channel'
  await Vue.nextTick()
  return { ui, actions, messages, node, run }
}

test('proposals use only fresh current-run readbacks and do not claim cold-start success', async () => {
  const { ui, actions, messages } = await page()
  ui.operationRows.value = [{ nodeId: 'width', toValue: 4177 }, { nodeId: 'width', toValue: 4200 }]
  await ui.generateProposals()
  assert.deepEqual(actions, [{ path: '/api/workshop/channels/channel/parameter-proposals', body: {
    lineId: 'a', productId: 'p', recipeId: 'r', recipeRevision: '2', nodeIds: ['width'], currentValues: { width: 4180 },
  } }])
  assert.deepEqual(messages, ['memoryCenter.industry.proposalEmpty'])
})

test('no proposal request without a fresh readback or active run', async () => {
  const { ui, actions, messages, node, run } = await page()
  node.lastReadAt = ''
  await ui.generateProposals()
  run.active = false
  await ui.generateProposals()
  assert.deepEqual(messages, ['memoryCenter.industry.proposalNeedsRead', 'memoryCenter.industry.proposalNeedsRun'])
  assert.deepEqual(actions, [])
})

test('an absent or mismatched session never updates the whole channel', async () => {
  const { ui, actions } = await page()
  await ui.onAccessScopeChange('session')
  await ui.updateAccessMode('disabled')
  ui.accessSessionId.value = 'orphan'
  await ui.updateAccessMode('disabled')
  assert.deepEqual(actions, [])
  ui.industrySessions.value = [{ id: 'own' }]
  ui.accessSessionId.value = 'own'
  await ui.onAccessScopeChange('session')
  await ui.updateAccessMode('readonly')
  assert.deepEqual(actions, [{ path: '/api/workshop/channels/channel/memory-access-mode', body: { mode: 'readonly', sessionId: 'own' } }])
})

test('a delayed document and drafts do not follow the user to another channel', async () => {
  const pending = Promise.withResolvers<unknown>()
  const { ui } = await page(pending.promise)
  ui.newFileContent.value = 'old document'
  ui.newBlockValue.value = 'old block'
  const late = ui.viewFile({ path: 'old' })
  ui.industryChannelId.value = 'other'
  await Vue.nextTick()
  pending.resolve({ document: { path: 'old' } })
  await late
  assert.equal(ui.openFile.value, null)
  assert.equal(ui.newFileContent.value, '')
  assert.equal(ui.newBlockValue.value, '')
})

test('access mode writes serialize and the server readback wins', async () => {
  const { ui, actions } = await page()
  await ui.onAccessScopeChange('channel')
  await Promise.all([ui.updateAccessMode('readonly'), ui.updateAccessMode('disabled')])
  assert.equal(actions.length, 1)
  assert.deepEqual(actions[0]?.body, { mode: 'readonly' })
  assert.equal(ui.accessMode.value, 'inherit')
})
