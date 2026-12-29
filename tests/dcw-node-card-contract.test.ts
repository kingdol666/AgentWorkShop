/**
 * 产线节点清单契约(第二轮 E3/E4)。
 * 11 列表格在 1440 把「控制中」挤成竖排、390 下读数与写入口完全滚出屏外;
 * 契约保证清单回到“响应式节点卡”,同时所有控制动作与写输入绑定仍在。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createSSRApp, defineComponent, h } from 'vue'
import * as Vue from 'vue'
import { renderToString } from 'vue/server-renderer'
import { compileScript, parse } from 'vue/compiler-sfc'
import ts from 'typescript'
import { useDcwStream } from '../app/composables/workshop/useDcwStream'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SOURCE = readFileSync(join(ROOT, 'app/components/dcw/DcwNodesTable.vue'), 'utf-8')

/** 编译并 SSR 渲染一个 DCW 组件:只用于核对快照状态 × 运行态下的控件矩阵。 */
function loadDcwComponent(name: string): ReturnType<typeof defineComponent> {
  const path = join('app/components/dcw', `${name}.vue`)
  const source = readFileSync(join(ROOT, path), 'utf-8')
  const { descriptor } = parse(source, { filename: path })
  const compiled = compileScript(descriptor, { id: path, inlineTemplate: true })
  const { outputText } = ts.transpileModule(compiled.content, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const exports: { default?: ReturnType<typeof defineComponent> } = {}
  new Function('require', 'exports', outputText)((id: string) => id === 'vue' ? Vue : {}, exports)
  assert.ok(exports.default)
  return exports.default
}

async function renderDcw(component: ReturnType<typeof defineComponent>, props: Record<string, unknown>): Promise<string> {
  const app = createSSRApp(component, props)
  app.config.globalProperties.$t = (key: string) => key
  app.component('NuxtLink', { render: () => null })
  app.component('a-popconfirm', defineComponent({
    props: ['title'],
    setup(props, { slots }) {
      return () => h('div', { 'data-confirm': props.title }, slots.default?.())
    },
  }))
  return renderToString(app)
}

test('device-twin SET and Town prompt writes share the stale-snapshot gate', () => {
  for (const path of ['app/composables/workshop/useDeviceTwinDcwWrite.ts', 'app/composables/workshop/town/useTownNodeBindings.ts']) {
    const source = readFileSync(join(ROOT, path), 'utf-8')
    assert.match(source, /writeFromSnapshot\(/, `${path} must gate writes on snapshot freshness`)
    assert.doesNotMatch(source, /dcw\.write\(/, `${path} must not bypass the gate`)
  }
})

test('stale snapshot keeps confirmed stop/pause reachable and blocks starting', async () => {
  const fleet = loadDcwComponent('DcwLineCard')
  const detail = loadDcwComponent('DcwLineRunCard')
  const gateway = loadDcwComponent('DcwGatewayBar')
  const card = { line: { id: 'sample', name: 'Sample' }, nodes: 0, products: 0, recipes: 0 }
  for (const snapshotStatus of ['fresh', 'refreshing', 'stale'] as const) {
    for (const active of [false, true]) {
      const fresh = snapshotStatus === 'fresh'
      const fleetHtml = await renderDcw(fleet, {
        card, state: { active }, pick: 'recipe', recipes: [], quickBusy: '', pendingExp: 0, snapshotFresh: fresh, snapshotStatus,
      })
      const detailHtml = await renderDcw(detail, {
        ls: { active }, lineProducts: [], lineRecipes: [], lineBusy: false, lineMsg: '', lineErr: '',
        productId: '', recipeId: 'recipe', snapshotFresh: fresh, snapshotStatus,
      })
      const gatewayHtml = await renderDcw(gateway, {
        running: active, nodesOnline: 0, nodesTotal: 0, writesTotal: 0, writesFailed: 0, snapshotFresh: fresh,
      })
      // 未知状态(刷新中/陈旧)必须保留带确认的停线或暂停入口。
      assert.equal(fleetHtml.includes('data-confirm="dcwDetail.stopConfirmTitle"'), !fresh)
      assert.equal(detailHtml.includes('data-confirm="dcwDetail.stopConfirmTitle"'), active || !fresh)
      assert.equal(gatewayHtml.includes('data-confirm="dcwDetail.pauseAllConfirm"'), active || !fresh)
      // 开跑/恢复只在快照新鲜且确实空闲时出现。
      assert.equal(fleetHtml.includes('dcw.k149b4vg014'), fresh && !active)
      assert.equal(gatewayHtml.includes('dcwDetail.knxgni9169'), fresh && !active)
    }
  }
})

test('a missing product, missing recipe or empty parameter set explains why a line cannot start', async () => {
  const fleet = loadDcwComponent('DcwLineCard')
  for (const [products, recipes, hint] of [
    [0, [], 'dcw.setupProduct'],
    [1, [], 'dcw.setupRecipe'],
    [1, [{ id: 'r', params: [] }], 'dcw.setupParams'],
  ] as const) {
    const html = await renderDcw(fleet, {
      card: { line: { id: 'line', name: 'Line' }, products, recipes: recipes.length, nodes: 0 },
      state: { active: false }, recipes, pick: 'r', quickBusy: '', snapshotFresh: true, snapshotStatus: 'fresh',
    })
    assert.ok(html.includes(hint))
    assert.match(html, /<button class="pill-btn" disabled/)
    assert.ok(html.includes(recipes.length ? 'dcw.kutxzsz057' : 'dcw.k1elczt9060'))
  }
})

test('节点清单不再使用横向宽表', () => {
  assert.equal(/<table[\s>]/.test(SOURCE), false)
  assert.match(SOURCE, /data-testid="dcw-node-card"/)
  assert.match(SOURCE, /class="node-grid"/)
})

test('节点卡保留全部控制动作与写输入绑定', () => {
  for (const event of ['toggle', 'read', 'write', 'patch-step-limit', 'artifacts', 'remove']) {
    assert.ok(SOURCE.includes(`'${event}'`), `missing emit ${event}`)
  }
  assert.match(SOURCE, /setInputs\[n\.id\]/)
  assert.match(SOURCE, /stepDrafts\[n\.id\]/)
  assert.match(SOURCE, /removeNodeConfirm/)
})

test('390 档节点卡单列且不再依赖横向卷轴', () => {
  assert.match(SOURCE, /@media \(max-width: 900px\)[\s\S]*?\.node-grid \{ grid-template-columns: 1fr; \}/)
  assert.equal(/nodes-table \{ min-width/.test(SOURCE), false)
})

const apiBase = '/api/workshop/dcw'
const controller = { running: true, nodesOnline: 1, nodesTotal: 1, writesTotal: 0, writesFailed: 0 }
const lineState = { lineId: 'line-1', active: true, runId: 'run-1' }
const snapshot = (name: string) => ({
  controller,
  nodes: [{ id: 'node-1', name, enabled: true }],
  lines: [{ id: 'line-1', name }],
  lineStates: [lineState],
  recipes: [{ id: 'recipe-1', name }],
})
const reply = (data: unknown) => Response.json({ code: 0, data })
const failure = () => Response.json({ code: 'UNAVAILABLE', message: 'snapshot unavailable' }, { status: 403 })

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

test('DCW retains a failed-refresh snapshot, blocks actuation before fetch, and recovers', async (t) => {
  const dcw = useDcwStream()
  const pendingRefresh = deferred<Response>()
  let nextSnapshot: () => Response | Promise<Response> = () => reply(snapshot('last known'))
  const requests = t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    if (url === apiBase) return nextSnapshot()
    const path = url.slice(apiBase.length)
    if (path === '/controller') return reply({ controller: { ...controller, running: JSON.parse(String(init?.body)).action === 'resume' } })
    if (path === '/lines/line-1/start') return reply({ line: lineState })
    if (path === '/lines/line-1/stop') return reply({ line: { ...lineState, active: false } })
    if (path === '/recipes/recipe-1/apply') return reply({ run: { id: 'run-2' } })
    if (path.startsWith('/optimizations?')) return reply({ records: [{ id: 'opt-1' }] })
    if (path === '/node-1/write') return reply({ outcome: { ok: true } })
    if (path === '/node-1/read') return reply({ read: { ok: true } })
    if (['/node-1', '/journal/node/node-1/rollback', '/optimizations/opt-1/rollback'].includes(path)) return reply({})
    assert.fail(`unexpected request ${url}`)
  })

  const blocksActuation = async () => {
    const requestCount = requests.mock.callCount()
    for (const act of [
      () => dcw.startLine('line-1', 'recipe-1'),
      () => dcw.startStop('start'),
      () => dcw.startStop('resume'),
      () => dcw.patchNode('node-1', { enabled: true }),
      () => dcw.writeFromSnapshot('node-1', 10),
      () => dcw.applyRecipe('recipe-1'),
      () => dcw.rollbackNode('node-1'),
    ]) await assert.rejects(act, { code: 'DCW_SNAPSHOT_NOT_FRESH' })
    assert.equal(requests.mock.callCount(), requestCount, 'blocked actions never reach fetch')
  }

  assert.equal(dcw.snapshotStatus, 'unloaded')
  await blocksActuation()
  await dcw.loadOptimizations()
  assert.equal(dcw.optimizations[0]?.id, 'opt-1')
  await dcw.rollbackOptimization('opt-1')
  assert.equal(dcw.loaded, false, 'optimization uses its own data, not the full snapshot')

  await dcw.load()
  assert.equal(dcw.snapshotFresh, true)
  const retainedNode = dcw.nodeById('node-1')
  nextSnapshot = () => pendingRefresh.promise
  const refresh = dcw.load()
  assert.equal(dcw.snapshotStatus, 'refreshing')
  await blocksActuation()
  pendingRefresh.resolve(failure())
  await refresh
  assert.equal(dcw.snapshotStatus, 'stale')
  assert.equal(dcw.snapshotFresh, false)
  assert.equal(dcw.loaded, true)
  assert.ok(dcw.error)
  assert.equal(dcw.nodeById('node-1'), retainedNode)
  assert.equal(dcw.lines[0]?.name, 'last known')
  assert.equal(dcw.recipes[0]?.name, 'last known')
  assert.equal(dcw.lineStateOf('line-1').active, true)
  await blocksActuation()

  const beforeProtective = requests.mock.callCount()
  await dcw.stopLine('line-1')
  await dcw.startStop('pause')
  await dcw.startStop('stop')
  await dcw.patchNode('node-1', { enabled: false })
  assert.equal((await dcw.readNode('node-1')).ok, true)
  assert.deepEqual(requests.mock.calls.slice(beforeProtective).map(({ arguments: [url, init] }) => [url.slice(apiBase.length), init?.method, init?.body]), [
    ['/lines/line-1/stop', 'POST', undefined],
    ['/controller', 'POST', '{"action":"pause"}'],
    ['/controller', 'POST', '{"action":"stop"}'],
    ['/node-1', 'PATCH', '{"enabled":false}'],
    ['/node-1/read', 'POST', '{}'],
  ])
  assert.equal(dcw.lineStateOf('line-1').active, false)
  assert.equal(dcw.controller.running, false)
  assert.equal(dcw.snapshotStatus, 'stale', 'protective responses do not refresh the full snapshot')

  nextSnapshot = () => reply(snapshot('recovered'))
  await dcw.load()
  assert.equal(dcw.error, '')
  assert.equal(dcw.snapshotFresh, true)
  assert.equal(dcw.nodeById('node-1')?.name, 'recovered')
  await dcw.startLine('line-1', 'recipe-1')
  await dcw.startStop('resume')
  await dcw.patchNode('node-1', { enabled: true })
  assert.equal((await dcw.writeFromSnapshot('node-1', 10)).ok, true)
  assert.equal((await dcw.applyRecipe('recipe-1')).id, 'run-2')
})

test('only the newest DCW load settles freshness or replaces the snapshot', async (t) => {
  const dcw = useDcwStream()
  const older = deferred<Response>()
  const newer = deferred<Response>()
  const olderError = deferred<Response>()
  const newerSuccess = deferred<Response>()
  const responses = [Promise.resolve(reply(snapshot('baseline'))), older.promise, newer.promise, olderError.promise, newerSuccess.promise]
  t.mock.method(globalThis, 'fetch', (_url: string) => responses.shift()!)

  await dcw.load()
  const first = dcw.load()
  const second = dcw.load()
  newer.resolve(failure())
  await second
  const error = dcw.error
  assert.equal(dcw.snapshotStatus, 'stale')
  older.resolve(reply(snapshot('outdated')))
  await first
  assert.equal(dcw.snapshotStatus, 'stale')
  assert.equal(dcw.error, error)
  assert.equal(dcw.lines[0]?.name, 'baseline')
  assert.equal(dcw.nodeById('node-1')?.name, 'baseline')

  const third = dcw.load()
  const fourth = dcw.load()
  newerSuccess.resolve(reply(snapshot('newest')))
  await fourth
  olderError.resolve(failure())
  await third
  assert.equal(dcw.snapshotFresh, true)
  assert.equal(dcw.error, '')
  assert.equal(dcw.lines[0]?.name, 'newest')
  assert.equal(dcw.nodeById('node-1')?.name, 'newest')
})
