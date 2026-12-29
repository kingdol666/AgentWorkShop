import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'
import * as Vue from 'vue'
import { compileScript, parse } from 'vue/compiler-sfc'
import * as DaqProtocol from '../shared/daq-protocol'
import { alarmAge, alarmRuleView, splitAlarmNode } from '../app/utils/alarm-presentation'
import type { DaqAlarmRow, DaqNodeLive, DaqTsdbPoint, useDaqStream } from '../app/composables/workshop/useDaqStream'
import type { AgentView, ProcessView } from '../app/pages/monitor/types'
import type { useMonitorData } from '../app/pages/monitor/composables/useMonitorData'
import type { useDaqDetailHistory } from '../app/pages/daq/composables/useDaqDetailHistory'

test('alarm KPI shows a confirmed zero instead of an unknown dash', () => {
  const root = new URL('..', import.meta.url)
  const gauge = readFileSync(new URL('app/components/dashboard/DashboardGaugeBand.vue', root), 'utf8')
  const page = readFileSync(new URL('app/pages/index.vue', root), 'utf8')
  assert.match(gauge, /alarmCount \?\? "—"/)
  assert.doesNotMatch(gauge, /alarmCount \|\| "—"/)
  assert.match(page, /daq\.alarmsLoaded && !daq\.alarmsFailed \? alarmCount : null/)
})

// Run the real setup and templates with Nuxt auto-imports supplied locally.
function loadSource(path: string, imports: Record<string, unknown>, globals: Record<string, unknown> = {}) {
  const source = readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
  const body = path.endsWith('.vue')
    ? compileScript(parse(source, { filename: path }).descriptor, { id: path, inlineTemplate: true }).content
    : source
  const { outputText } = ts.transpileModule(body.replaceAll('import.meta.client', 'true').replaceAll('import.meta.server', 'false'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const exports = {}
  const bindings = {
    computed: Vue.computed,
    ref: Vue.ref,
    onMounted: Vue.onMounted,
    onBeforeUnmount: Vue.onBeforeUnmount,
    useI18n: () => ({ t: (key: string) => key, locale: Vue.ref('en') }),
    apiErrorMessage: (err: Error) => err.message,
    ...globals,
  }
  const getImport = (name: string) => {
    if (name === 'vue') return Vue
    if (name in imports) return imports[name]
    if (name.endsWith('.vue')) return { default: { render: () => null }, __esModule: true }
    throw new Error(`Unexpected import: ${name}`)
  }
  new Function('require', 'exports', ...Object.keys(bindings), outputText)(getImport, exports, ...Object.values(bindings))
  return exports
}

interface HostNode {
  text?: string
  parent?: HostNode
  children: HostNode[]
  props?: Record<string, unknown>
}
const renderer = Vue.createRenderer<HostNode, HostNode>({
  createElement: () => ({ children: [] }),
  createText: text => ({ text, children: [] }),
  createComment: () => ({ children: [] }),
  setText: (node, text) => { node.text = text },
  setElementText: (node, text) => { node.text = text },
  parentNode: node => node.parent ?? null,
  nextSibling: node => node.parent?.children[node.parent.children.indexOf(node) + 1] ?? null,
  patchProp(node, key, _previous, value) { (node.props ??= {})[key] = value },
  insert(node, parent, anchor) {
    const index = anchor ? parent.children.indexOf(anchor) : parent.children.length
    parent.children.splice(index, 0, node)
    node.parent = parent
  },
  remove(node) {
    const parent = node.parent
    if (parent) parent.children.splice(parent.children.indexOf(node), 1)
  },
})

function mount(component: Vue.Component, t: { after: (fn: () => void) => void }) {
  const root: HostNode = { children: [] }
  const app = renderer.createApp(component)
  app.component('NuxtLink', {
    render() {
      return Vue.h('a', this.$slots.default?.())
    },
  })
  for (const name of ['AwStateBlock', 'ClientOnly', 'workshop-plugin-slot', 'a-button']) {
    app.component(name, { render: () => null })
  }
  app.mount(root)
  let mounted = true
  const unmount = () => {
    if (!mounted) return
    mounted = false
    app.unmount()
  }
  t.after(unmount)
  return { root, unmount }
}

function textOf(node: HostNode): string {
  return (node.text ?? '') + node.children.map(textOf).join(' ')
}

function findAck(node: HostNode): HostNode | undefined {
  if (node.props?.['data-testid'] === 'alarm-ack') return node
  for (const child of node.children) {
    const ack = findAck(child)
    if (ack) return ack
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const flush = async () => {
  await new Promise<void>(resolve => setImmediate(resolve))
  await Vue.nextTick()
}

const alarm: DaqAlarmRow = {
  id: 'alarm-a', nodeId: 'a', nodeName: 'Test press', metric: 'pressure', rule: 'max', value: 12,
  threshold: 10, ackedBy: '', ackedAt: null, escalation: 0, notifiedJson: '{}', createdAt: new Date().toISOString(),
}

const backupAlarm = { ...alarm, id: 'alarm-b', nodeName: 'Backup press' }

type AlarmResponse = { alarms: DaqAlarmRow[] } | { acked: boolean, id: string }
  | { nodes: object[], controller: object } | { frames: object[] } | { points: DaqTsdbPoint[], bucketMs: number }

function setupDaqAlarms() {
  const requests: Array<ReturnType<typeof deferred<AlarmResponse>> & { path: string, method?: string }> = []
  const apiFetch = ({ path, init }: { path: string, init?: RequestInit }) => {
    const request = deferred<AlarmResponse>()
    requests.push({ ...request, path, method: init?.method })
    return request.promise
  }
  let handler: ((e: { type: string, payload: unknown }) => void) | undefined
  const { useDaqStream: useDaq } = loadSource('app/composables/workshop/useDaqStream.ts', {
    '#shared/daq-protocol': DaqProtocol,
    './apiClient': { apiFetch },
    './useTownBus': {
      useTownBus: () => ({
        subscribe(cb: NonNullable<typeof handler>) {
          handler = cb
          return () => {
            handler = undefined
          }
        },
      }),
    },
  }, { globalThis: {} }) as { useDaqStream: typeof useDaqStream }
  const daq = useDaq()
  const loadNodes = daq.load
  daq.load = async () => {}
  daq.loaded = true
  const emit = (type: string, payload: unknown) => {
    assert.ok(handler, 'DAQ must subscribe before receiving updates')
    handler({ type, payload })
  }
  return { useDaq, requests, emit, loadNodes }
}

test('DAQ snapshots preserve concurrent node additions, removals and line changes', async (t) => {
  const { useDaq, requests, emit, loadNodes } = setupDaqAlarms()
  const daq = useDaq()
  t.after(daq.ensureWsFeed())
  const original = { id: 'n', lineId: 'a', templateRef: 'test' }
  const removed = { ...original, id: 'removed' }
  const added = { ...original, id: 'added' }
  emit('daq.node.changed', { op: 'added', node: original })
  daq.nodeById('n')!.hist.push(19)
  emit('daq.frame', { ...original, nodeId: 'n', kind: 'vector', at: '2026-12-12T00:00:00Z' })
  const load = loadNodes()
  const history = daq.fetchFrames('n')
  emit('daq.node.changed', { op: 'updated', node: { ...original, lineId: 'b' } })
  emit('daq.node.changed', { op: 'added', node: added })
  emit('daq.node.changed', { op: 'removed', node: removed })
  requests[0]!.resolve({ nodes: [original, removed], controller: {} })
  requests[1]!.resolve({ frames: [{ at: 1, lineId: 'a' }] })
  await Promise.all([load, history])
  assert.equal(daq.nodeById('removed'), undefined)
  assert.equal(daq.nodeById('added')?.lineId, 'a')
  assert.equal(daq.nodeById('n')?.lineId, 'b')
  assert.deepEqual(daq.nodeById('n')?.hist, [])
  assert.deepEqual(daq.framesOf('n'), [])
})

test('DAQ frame refresh merges live frames, respects line and limit, and cannot repopulate a removed node', async (t) => {
  const { useDaq, requests, emit } = setupDaqAlarms()
  const daq = useDaq()
  t.after(daq.ensureWsFeed())
  const node = { id: 'n', lineId: 'a', templateRef: 'test', quality: 'stale', staleSince: '2026-12-11T00:00:00Z' }
  emit('daq.node.changed', { op: 'added', node })
  const history = daq.fetchFrames('n', { limit: 2 })
  const at = '2026-12-12T00:00:00Z'
  emit('daq.frame', { ...node, nodeId: 'n', kind: 'vector', at, state: 'warn', metrics: { avg: 0 } })
  requests[0]!.resolve({ frames: [{ at: 3, lineId: 'b' }, { at: 2, lineId: 'a' }, { at: 1, lineId: 'a' }] })
  assert.deepEqual((await history).map(frame => frame.at), [Date.parse(at), 2])
  assert.equal(daq.nodeById('n')?.quality, 'good')
  assert.equal(daq.nodeById('n')?.staleSince, null)
  assert.equal(daq.nodeById('n')?.state, 'warn')
  const deleted = daq.fetchFrames('n')
  emit('daq.node.changed', { op: 'removed', node })
  requests[1]!.resolve({ frames: [{ at: 1, lineId: 'a' }] })
  await deleted
  assert.deepEqual(daq.framesOf('n'), [])
})

test('DAQ ignores superseded snapshot failures and stale frame responses', async (t) => {
  const { useDaq, requests, loadNodes } = setupDaqAlarms()
  const daq = useDaq()
  t.after(daq.ensureWsFeed())
  const oldLoad = loadNodes()
  const newLoad = loadNodes()
  requests[1]!.resolve({ nodes: [{ id: 'n', lineId: '' }], controller: {} })
  await newLoad
  requests[0]!.reject(new Error('stale failure'))
  await oldLoad
  assert.equal(daq.error, '')
  const oldHistory = daq.fetchFrames('n')
  const newHistory = daq.fetchFrames('n')
  requests[3]!.resolve({ frames: [{ at: 2, lineId: null }] })
  await newHistory
  requests[2]!.resolve({ frames: [{ at: 1, lineId: null }] })
  await oldHistory
  assert.deepEqual(daq.framesOf('n').map(frame => frame.at), [2])
})

test('DAQ drops late and foreign samples and clears the previous error on recovery', async (t) => {
  const { useDaq, emit } = setupDaqAlarms()
  const daq = useDaq()
  t.after(daq.ensureWsFeed())
  const source = { nodeId: 'n1', lineId: 'l1', templateRef: 'temp-tc' }
  const at = '2026-12-12T00:00:02Z'
  emit('daq.node.changed', { op: 'added', node: { ...source, id: 'n1', lastError: 'offline', state: 'offline' } })
  emit('daq.reading', { ...source, at, value: 0, quality: 'good', state: 'ok' })
  emit('daq.reading', { ...source, at, value: 8, lineId: 'l2' })
  await new Promise(resolve => setTimeout(resolve, 550))
  assert.equal(daq.nodeById('n1')?.lastError, null)
  assert.equal(daq.nodeById('n1')?.value, 0)
  const frame = { ...source, kind: 'vector', metrics: { avg: 16 }, state: 'ok', at: '2026-12-12T00:00:03Z' }
  emit('daq.frame', { ...frame, at: '2026-12-12T00:00:01Z' })
  emit('daq.frame', { ...frame, lineId: null })
  emit('daq.frame', { ...frame, templateRef: 'other' })
  assert.equal(daq.nodeById('n1')?.value, 0)
  assert.equal(daq.frames.n1, undefined)
  emit('daq.frame', frame)
  assert.equal(daq.nodeById('n1')?.value, 16)
})

function mountDashboard(t: { after: (fn: () => void) => void }, source = setupDaqAlarms(), userId: string | null = 'user-a') {
  const user = Vue.reactive({
    user: userId ? { id: userId } : null,
    sessionReady: true,
    get isLoggedIn() { return this.user !== null },
  })
  const calls = { dcwFeeds: 0, daqFeeds: 0, timers: 0, dcwLoads: 0 }
  const queue = loadSource('app/components/dashboard/DashboardAlarmQueue.vue', {
    '@/app/utils/alarm-presentation': { alarmAge, alarmRuleView, splitAlarmNode },
  })
  const { useDaq, requests, emit } = source
  const noop = () => {}
  const daq = useDaq()
  let poll = noop
  const ensureDaq = daq.ensureWsFeed
  daq.ensureWsFeed = () => {
    const release = ensureDaq()
    calls.daqFeeds++
    return () => {
      calls.daqFeeds--
      release()
    }
  }
  const dcw = {
    lines: [],
    controller: {},
    load() { calls.dcwLoads++ },
    ensureWsFeed() {
      calls.dcwFeeds++
      return () => {
        calls.dcwFeeds--
      }
    },
  }
  const { default: page } = loadSource('app/pages/index.vue', {
    '~/stores/workshop/auth-ui': { useAuthUiStore: () => ({ openLogin: noop }) },
    '~/stores/workshop/user': { useUserStore: () => user },
    '~/stores/workshop/connection': { useWsConnectionStore: () => ({ state: 'open' }) },
    './composables/useDashboardData': { useDashboardData: () => ({ site: {}, daq, dcw, hitl: { snapshotLoaded: true }, pending: Vue.computed(() => []), approvalCount: 0, issues: [], lineNames: {}, linesActive: [], lineCards: [], pushTrend: noop, loadHarnesses: noop, harnesses: [], alarmCount: Vue.computed(() => daq.alarms.length) }) },
    './composables/useDashboardCharts': { useDashboardCharts: () => ({}) },
    '@/app/composables/workshop/useVisibleInterval': { useVisibleInterval: (cb: () => void) => {
      calls.timers++
      poll = cb
    } },
    '@/app/components/dashboard/DashboardAlarmQueue.vue': { ...queue, __esModule: true },
    'ant-design-vue': { message: { error: noop } },
  }, { useHead: noop, useMounted: () => Vue.ref(true), watch: Vue.watch }) as { default: Vue.Component }
  const { root, unmount } = mount(page, t)
  const ack = () => {
    const handler = findAck(root)?.props?.onClick
    assert.ok(typeof handler === 'function')
    handler()
  }
  return { text: () => textOf(root), requests, poll: () => poll(), emit, ack, user, calls, unmount }
}

test('dashboard subscribes when a late browser session arrives and releases feeds on logout and unmount', async (t) => {
  const { user, calls, requests, poll, unmount, text } = mountDashboard(t, setupDaqAlarms(), null)
  poll()
  assert.deepEqual(calls, { dcwFeeds: 0, daqFeeds: 0, timers: 1, dcwLoads: 0 })
  assert.equal(requests.length, 0)
  user.user = { id: 'restored' }
  await flush()
  assert.deepEqual(calls, { dcwFeeds: 1, daqFeeds: 1, timers: 1, dcwLoads: 1 })
  assert.equal(requests.length, 1)
  user.user = { id: 'restored' }
  await flush()
  assert.equal(calls.dcwLoads, 1)
  user.user = null
  await flush()
  poll()
  assert.deepEqual(calls, { dcwFeeds: 0, daqFeeds: 0, timers: 1, dcwLoads: 1 })
  assert.equal(requests.length, 1)
  user.user = { id: 'new-login' }
  await flush()
  assert.deepEqual(calls, { dcwFeeds: 1, daqFeeds: 1, timers: 1, dcwLoads: 2 })
  requests[1]!.resolve({ alarms: [backupAlarm] })
  requests[0]!.resolve({ alarms: [alarm] })
  await flush()
  assert.match(text(), /Backup press/)
  assert.doesNotMatch(text(), /Test press/)
  poll()
  assert.equal(calls.dcwLoads, 3)
  unmount()
  assert.deepEqual(calls, { dcwFeeds: 0, daqFeeds: 0, timers: 1, dcwLoads: 3 })
  requests[2]!.resolve({ alarms: [] })
  await flush()
})

test('dashboard waits for a successful alarm snapshot before confirming an empty queue', async (t) => {
  const { text, requests, poll } = mountDashboard(t)
  assert.match(text(), /Loading alarms/)
  assert.doesNotMatch(text(), /home\.shift\.empty/)

  requests[0]!.reject(new Error('Offline'))
  await flush()
  assert.match(text(), /Could not load alarms/)
  assert.doesNotMatch(text(), /home\.shift\.empty/)

  poll()
  requests[1]!.resolve({ alarms: [] })
  await flush()
  assert.match(text(), /home\.shift\.empty/)

  poll()
  requests[2]!.reject(new Error('Offline again'))
  await flush()
  assert.match(text(), /Could not refresh alarms/)
  assert.doesNotMatch(text(), /home\.shift\.empty/)
})

test('dashboard keeps snapshot and live alarms visible while a refresh fails', async (t) => {
  const { text, requests, poll, emit } = mountDashboard(t)
  assert.match(text(), /Loading alarms/)
  requests[0]!.resolve({ alarms: [alarm] })
  await flush()
  assert.match(text(), /Test press/)

  poll()
  emit('daq.alarm', backupAlarm)
  requests[1]!.reject(new Error('Offline'))
  await flush()
  assert.match(text(), /Showing last known alarms/)
  assert.match(text(), /Test press/)
  assert.match(text(), /Backup press/)
  assert.doesNotMatch(text(), /home\.shift\.empty/)

  poll()
  requests[2]!.resolve({ alarms: [] })
  await flush()
  assert.match(text(), /home\.shift\.empty/)
  assert.doesNotMatch(text(), /Test press|Backup press|Showing last known alarms/)
})

test('a successful dashboard initial snapshot merges a newer WS alarm with the REST baseline', async (t) => {
  const { text, requests, poll, emit } = mountDashboard(t)
  assert.match(text(), /Loading alarms/)
  emit('daq.alarm', backupAlarm)
  await flush()
  assert.match(text(), /Backup press/)
  assert.match(text(), /Loading alarms/)

  requests[0]!.resolve({ alarms: [alarm] })
  await flush()
  assert.match(text(), /Backup press/)
  assert.match(text(), /Test press/)
  assert.doesNotMatch(text(), /Loading alarms/)

  poll()
  requests[1]!.resolve({ alarms: [backupAlarm] })
  await flush()
  assert.match(text(), /Backup press/)
  assert.doesNotMatch(text(), /Test press/)
})

test('a successful DAQ initial snapshot does not resurrect a WS acknowledgment and is shared with the dashboard', async (t) => {
  const source = setupDaqAlarms()
  const daq = source.useDaq()
  const daqRequest = daq.fetchAlarms()
  const { text, requests, poll, emit } = mountDashboard(t, source)
  poll()
  // The acknowledgment arrives before the row has ever appeared locally.
  emit('daq.alarm.changed', { id: alarm.id, ackedAt: new Date().toISOString() })
  requests[0]!.resolve({ alarms: [alarm, backupAlarm] })
  await daqRequest
  await flush()
  assert.deepEqual(daq.alarms.map(a => a.id), [backupAlarm.id])
  assert.match(text(), /Backup press/)
  assert.doesNotMatch(text(), /Test press|Loading alarms/)
  assert.equal(requests.length, 1, 'initial loads and interval polling share the in-flight GET')
})

test('a confirmed dashboard acknowledgment supersedes a pending poll even without WS', async (t) => {
  const source = setupDaqAlarms()
  const { text, requests, ack } = mountDashboard(t, source)
  requests[0]!.resolve({ alarms: [alarm] })
  await flush()

  const daqPoll = source.useDaq().fetchAlarms()
  ack()
  assert.equal(requests[2]!.method, 'POST')
  assert.match(text(), /Test press/)
  requests[2]!.resolve({ acked: true, id: alarm.id })
  await flush()
  assert.doesNotMatch(text(), /Test press/)

  requests[3]!.resolve({ alarms: [backupAlarm] })
  await flush()
  requests[1]!.resolve({ alarms: [alarm] })
  await daqPoll
  await flush()
  assert.match(text(), /Backup press/)
  assert.doesNotMatch(text(), /Test press/)
})

test('dashboard keeps an unconfirmed acknowledgment visible when the follow-up snapshot fails', async (t) => {
  const { text, requests, poll, ack } = mountDashboard(t)
  requests[0]!.resolve({ alarms: [alarm] })
  await flush()

  poll()
  ack()
  assert.equal(requests[2]!.method, 'POST')
  assert.equal(requests[2]!.path, '/alarms/alarm-a/ack')
  assert.match(text(), /Test press/)
  requests[2]!.resolve({ acked: false, id: alarm.id })
  await flush()

  requests[3]!.reject(new Error('Could not confirm current queue'))
  await flush()
  requests[1]!.resolve({ alarms: [] })
  await flush()
  assert.match(text(), /Showing last known alarms/)
  assert.match(text(), /Test press/)
  assert.doesNotMatch(text(), /home\.shift\.empty/)
})

function mountHistory(t: { after: (fn: () => void) => void }, intervalMs = 2000, actualBucketMs?: number) {
  const requests: Array<ReturnType<typeof deferred<DaqTsdbPoint[]>> & { id: string, bucketMs?: number }> = []
  const daq = {
    controller: {},
    sampleWindowOf(id: string, options: { bucketMs?: number }) {
      const request = deferred<DaqTsdbPoint[]>()
      requests.push({ ...request, id, bucketMs: options.bucketMs })
      return request.promise.then(points => ({ points, bucketMs: actualBucketMs ?? options.bucketMs }))
    },
  }
  const { useDaqDetailHistory: useHistory } = loadSource('app/pages/daq/composables/useDaqDetailHistory.ts', {
    '@/app/composables/workshop/useDaqStream': { useDaqStream: () => daq },
  }, {
    window: { devicePixelRatio: 1 },
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    document: { addEventListener() {}, removeEventListener() {} },
  }) as { useDaqDetailHistory: typeof useDaqDetailHistory }
  const id = Vue.ref('node-a')
  let history!: ReturnType<typeof useDaqDetailHistory>
  const { unmount } = mount(Vue.defineComponent({ setup() {
    history = useHistory(Vue.computed(() => id.value), Vue.computed(() => ({ intervalMs } as DaqNodeLive)))
    return () => null
  } }), t)
  return { id, history, requests, unmount }
}

test('DAQ history exposes the effective server bucket and keeps the point-only interface', async () => {
  const { useDaq, requests } = setupDaqAlarms()
  const data = { bucketMs: 5000, points: [{ at: 1000, avg: 0 }] }
  const first = useDaq().sampleWindowOf('n1', { bucketMs: 1000 })
  requests[0]!.resolve(data)
  assert.deepEqual(await first, data)
  const second = useDaq().samplesOf('n1')
  requests[1]!.resolve(data)
  assert.deepEqual(await second, data.points)
})

test('history draws sparse samples at their native cadence, preserves gaps and marks isolated points', async (t) => {
  for (const [bucket, cadence] of [[1000, 2000], [5000, 5000]] as const) {
    const { history, requests, unmount } = mountHistory(t, 2000, bucket)
    const path: string[] = []
    const ctx = {
      strokeStyle: '',
      setTransform() {}, clearRect() {}, beginPath() {}, fillText() {}, stroke() {}, fill() {},
      moveTo() { if (this.strokeStyle === '#08776e') path.push('start') },
      lineTo() { if (this.strokeStyle === '#08776e') path.push('line') },
      arc() { path.push('dot') },
    }
    history.chartCanvas.value = { clientWidth: 240, clientHeight: 140, getContext: () => ctx } as unknown as HTMLCanvasElement
    history.bucketMs.value = 1000
    await Vue.nextTick()
    requests[1]!.resolve([
      { at: 0, avg: 0 }, { at: cadence, avg: 1 }, { at: cadence * 2, avg: 2 },
      { at: cadence * 6, avg: 3 }, { at: cadence * 7 }, { at: cadence * 8, avg: 5 },
    ])
    await flush()
    assert.equal(history.effectiveBucketMs.value, bucket)
    assert.deepEqual(path, ['start', 'line', 'line', 'dot', 'dot'])
    path.length = 0
    const reload = history.loadHistory()
    requests[2]!.resolve([{ at: cadence, avg: 0 }])
    await reload
    assert.deepEqual(path, ['dot'])
    unmount()
  }
})

test('history follows node and bucket changes and ignores superseded results and errors', async (t) => {
  const { id, history, requests } = mountHistory(t)
  id.value = 'node-b'
  await Vue.nextTick()
  history.bucketMs.value = 1000
  await Vue.nextTick()
  assert.deepEqual(requests.map(r => [r.id, r.bucketMs]), [['node-a', 15000], ['node-b', 15000], ['node-b', 1000]])

  requests[0]!.resolve([{ at: 1, value: 1 }])
  await flush()
  assert.equal(history.histLoading.value, true)
  assert.deepEqual(history.historyPoints.value, [])

  requests[2]!.resolve([{ at: 2, avg: 20 }])
  await flush()
  requests[1]!.reject(new Error('Old node time bucket failed'))
  await flush()
  assert.deepEqual(history.historyPoints.value, [{ at: 2, avg: 20 }])
  assert.equal(history.histError.value, '')
  assert.equal(history.histLoading.value, false)
})

test('overlapping history refreshes keep the latest failure, then clear it on retry', async (t) => {
  const { history, requests } = mountHistory(t)
  const latest = history.loadHistory()
  requests[1]!.reject(new Error('Latest history failed'))
  await latest
  requests[0]!.resolve([{ at: 1, avg: 10 }])
  await flush()
  assert.deepEqual(history.historyPoints.value, [])
  assert.equal(history.histError.value, 'Latest history failed')
  assert.equal(history.histLoading.value, false)

  const retry = history.loadHistory()
  assert.equal(history.histLoading.value, true)
  assert.equal(history.histError.value, '')
  requests[2]!.resolve([{ at: 3, avg: 30 }])
  await retry
  assert.deepEqual(history.historyPoints.value, [{ at: 3, avg: 30 }])
  assert.equal(history.histError.value, '')
  assert.equal(history.histLoading.value, false)
})

test('unmount invalidates history requests and prevents further loads', async (t) => {
  const { history, requests, unmount } = mountHistory(t)
  const latest = history.loadHistory()
  unmount()
  requests[1]!.reject(new Error('Too late'))
  requests[0]!.resolve([{ at: 1, avg: 10 }])
  await latest
  await flush()
  const afterUnmount = history.loadHistory()
  assert.equal(requests.length, 2)
  await afterUnmount
  assert.deepEqual(history.historyPoints.value, [])
  assert.equal(history.histError.value, '')
  assert.equal(history.histLoading.value, false)
})

test('monitor ignores superseded polls and labels the last snapshot until recovery', async (t) => {
  const requests: ReturnType<typeof deferred<{ data: { serverPid: number } }>>[] = []
  const user = Vue.reactive({ isLoggedIn: true, authHeaders: () => ({}) })
  const { useMonitorData: useData } = loadSource('app/pages/monitor/composables/useMonitorData.ts', {
    'ant-design-vue': { message: {} },
    '../../../stores/workshop/narrow-fetch': {
      narrowFetch: () => {
        const pending = deferred<{ data: { serverPid: number } }>()
        requests.push(pending)
        return pending.promise
      },
    },
    '../../../stores/workshop/user': { useUserStore: () => user },
    '@/app/composables/workshop/useLocalTime': { formatLocalClock: () => '12:34:56' },
    '@/app/utils/api-error': { apiErrorMessage: (e: Error) => e.message },
  }, { watch: Vue.watch }) as { useMonitorData: typeof useMonitorData }
  let monitor!: ReturnType<typeof useMonitorData>
  mount(Vue.defineComponent({ setup() {
    monitor = useData()
    monitor.autoRefresh.value = false
    return () => null
  } }), t)
  const refresh = monitor.poll()
  requests[1]!.resolve({ data: { serverPid: 45 } })
  await refresh
  requests[0]!.resolve({ data: { serverPid: 11 } })
  await flush()
  assert.equal(monitor.snapshot.value?.serverPid, 45)
  const failed = monitor.poll()
  requests[2]!.reject(new Error('offline'))
  await failed
  assert.equal(monitor.snapshot.value?.serverPid, 45)
  assert.equal(monitor.lastUpdated.value, '12:34:56')
  assert.equal(monitor.pollError.value, 'offline')
  const retry = monitor.poll()
  requests[3]!.resolve({ data: { serverPid: 46 } })
  await retry
  assert.equal(monitor.pollError.value, '')
  assert.equal(monitor.snapshot.value?.serverPid, 46)
  const late = monitor.poll()
  user.isLoggedIn = false
  await Vue.nextTick()
  requests[4]!.resolve({ data: { serverPid: 47 } })
  await late
  assert.equal(monitor.snapshot.value, null)
  assert.equal(monitor.lastUpdated.value, '')
})

test('monitor reports acceptance, unconfirmed termination and failures separately, then reloads status', async (t) => {
  const notices: string[] = []
  const record = (level: string) => (text: string) => notices.push(`${level} ${text}`)
  const replies: unknown[] = [
    { code: 0, data: { stopped: true } }, { code: 0, data: { killed: true } },
    { code: 0, data: { stopped: false } }, { code: 0, data: { killed: false } },
    { code: 1, data: { stopped: true }, message: 'rejected' }, { code: 0, data: null },
  ]
  let polls = 0
  const { useMonitorData: useData } = loadSource('app/pages/monitor/composables/useMonitorData.ts', {
    'ant-design-vue': { message: { info: record('info'), warning: record('warning'), error: record('error') } },
    '../../../stores/workshop/narrow-fetch': {
      narrowFetch: async (path: string) => {
        if (path === '/api/system/monitor/terminate') return replies.shift()
        assert.equal(path, '/api/system/monitor')
        polls++
        return { code: 0, data: { serverPid: 45 } }
      },
    },
    '../../../stores/workshop/user': { useUserStore: () => ({ isLoggedIn: true, authHeaders: () => ({}) }) },
    '@/app/composables/workshop/useLocalTime': { formatLocalClock: () => '12:34:56' },
    '@/app/utils/api-error': { apiErrorMessage: (e: Error) => e.message },
  }, { watch: Vue.watch }) as { useMonitorData: typeof useMonitorData }
  let monitor!: ReturnType<typeof useMonitorData>
  mount(Vue.defineComponent({ setup() {
    monitor = useData()
    monitor.autoRefresh.value = false
    return () => null
  } }), t)
  await flush()
  for (let i = 0; i < 3; i++) {
    await monitor.doTerminateAgent({ agentId: 'a', channelId: 'c', name: 'Agent' } as AgentView)
    await monitor.doTerminatePid({ pid: 42 } as ProcessView)
  }
  assert.equal(polls, 7)
  assert.deepEqual(notices, [
    'info Agent · monitor.terminateAccepted', 'info PID 42 · monitor.terminateAccepted',
    'warning Agent · monitor.terminateUnconfirmed', 'warning PID 42 · monitor.terminateUnconfirmed',
    'error rejected', 'warning PID 42 · monitor.terminateUnconfirmed',
  ])
})
