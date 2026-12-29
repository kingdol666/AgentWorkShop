/**
 * useDaqStream —— 服务端数据采集流的前端单一消费口。
 *
 * 数据权威在 server:节点列表 REST 快照(GET /api/workshop/daq)+ WS 实时帧增量收敛
 * (daq.reading 采样 / daq.node.changed 变更 / daq.controller 总控,均经 townBus 旁路)。
 * 进入数字孪生空间 load() 建立基线后,渲染完全由 server 数据驱动:
 * 有多少 Node,界面就有多少数采节点;历史环形缓冲(hist)由读数流逐帧填充。
 */
import { reactive } from 'vue'
import { useTownBus } from './useTownBus'
import { apiFetch } from './apiClient'
import type { AepEnvelope } from '#shared/workshop-protocol'
import { DAQ_TEMPLATES, DAQ_DRIVERS, type AepDaqControllerState, type AepDaqFrame, type AepDaqReading, type AepDaqNodeChange, type AepDaqTemplateChange, type DaqDriverCatalogEntry, type DaqNodeView, type DaqTemplateDef, type DaqTemplateInput } from '#shared/daq-protocol'

/** 历史缓冲长度(1s 默认周期 ≈ 最近 5 分钟趋势) */
const HIST_CAP = 60
/** 每节点帧缓冲上限(图像/向量元数据;画廊分页走 REST) */
const FRAMES_CAP = 30

/** 帧展示态(WS daq.frame / REST frames 同构) */
export interface DaqFrameLive {
  at: number
  kind: 'vector' | 'image'
  points?: number[]
  metrics: Record<string, number>
  /** 所属产线(WS/REST provenance;未挂线 = null) */
  lineId: string | null
  /** 图像内容 URL(同源 cookie 鉴权,<img> 直用) */
  thumbUrl?: string
  contentUrl?: string
}

/** 展示态:本地追加"实时性"字段(view 同构 + 趋势缓冲) */
export interface DaqNodeLive extends DaqNodeView {
  hist: number[]
}

interface DaqControllerState {
  running: boolean
  defaultIntervalMs: number
  /** 全局缺省 WS 下发间隔(节点 null 跟随;0=随采样节拍) */
  defaultPublishIntervalMs: number
  /** WS 下发节拍下限(节点 publishIntervalMs 钳制;0=允许每帧) */
  minPublishIntervalMs?: number
  /** 全局缺省采集下限(节点 intervalMs 钳制) */
  minIntervalMs?: number
  /** 趋势图自动拉取(时序库查询+重绘)间隔默认值/下限 */
  queryDisplayIntervalMs?: number
  minQueryDisplayIntervalMs?: number
  nodesTotal: number
  nodesOnline: number
  produced?: number
  consumed?: number
  dropped?: number
  tsdbDropped?: number
  /** 时序库已持久化样本累计总量(跨进程重启累计,读自时序库真实行数) */
  samplesStored?: number
  /** 本次运行进程入库的样本数(与 produced/consumed 同口径,供管线漏斗对比) */
  samplesStoredSession?: number
}

/** 后端能力自描述(REST meta;采集管线不可见的部分在这里诚实可见) */
interface DaqBackendMeta {
  tsdb: string
  queue: string
  /** 驱动目录(REST `drivers` 权威收敛:内置 + 协议插件自描述;首帧先用内置目录) */
  drivers: DaqDriverCatalogEntry[]
  produced: number
  consumed: number
  dropped: number
  tsdbDropped?: number
  /** 时序库已持久化样本累计总量(跨进程重启累计) */
  samplesStored: number
  /** 本次运行进程入库样本数(与 produced/consumed 同口径) */
  samplesStoredSession?: number
  /** 协议栈可用性(包缺失 false) */
  driverAvailable?: Record<string, boolean>
  infra?: DaqInfraState
}

export interface DaqDriverTestResult { ok: boolean, message: string, sampleValue?: number, latencyMs?: number }

/** 基础设施状态(MQTT/Timescale 在线;降级 → 横幅 + 重连) */
export interface DaqInfraState {
  mode?: 'auto' | 'embedded' | 'external'
  fallbackReason?: 'docker-unavailable' | 'compose-missing' | 'previous-fallback'
  mqttOnline: boolean
  tsdbOnline: boolean
  /** false = 图像帧降级本地磁盘(采集不中断) */
  objectStoreOnline?: boolean
  degraded: boolean
  warning: string
  startedBy: 'docker' | 'direct' | 'embedded' | 'none'
  lastCheckAt: string
  lastError?: string
  /** 对象存储这次没有拉起的原因(镜像拉取失败等) */
  objectStoreNote?: string
  /** 端口规划生效时的实际连接端点(host:port) */
  endpoints?: { mqtt: string, timescale: string, objectstore: string }
  /** 默认端口被占用后自动改用的端口 */
  relocated?: { dependency: string, label: string, from: number | null, to: number, reason: string }[]
}

export interface DaqTsdbPoint { at: number, value?: number, avg?: number, min?: number, max?: number, cnt?: number, state?: string }

interface DaqSampleQuery { fromMs?: number, toMs?: number, bucketMs?: number, limit?: number }

/** S5:报警事件(未确认/历史) */
export interface DaqAlarmRow {
  id: string
  nodeId: string
  nodeName: string
  metric: string
  value: number | null
  rule: string
  threshold: number | null
  ackedBy: string
  ackedAt: string | null
  escalation: number
  notifiedJson: string
  createdAt: string
}

/** 统一客户端:信封解析/业务码保留/GET 幂等重试(5xx 与网络错误;400ms 起退避) */
const api = <T>(path: string, init?: RequestInit): Promise<T> =>
  apiFetch<T>({ base: '/api/workshop/daq', path, init, retries: (init?.method ?? 'GET').toUpperCase() === 'GET' ? 2 : 0 })

const createStore = () => {
  const nodes = reactive<DaqNodeLive[]>([])
  // id→节点 O(1) 索引(存 reactive 代理,消费方走索引读取仍被依赖追踪);
  // 身份仅在 push/splice/load 时变化,故仅在这些点维护,热路径(读数合批/帧入账)免全表 find
  const nodeIndex = new Map<string, DaqNodeLive>()
  const alarms = reactive<DaqAlarmRow[]>([]) // S5:未确认报警(REST 快照 + WS/ack 增量)
  let alarmRefresh: { changes: Map<string, DaqAlarmRow | null>, done: Promise<void> } | undefined
  const controller = reactive<DaqControllerState>({ running: true, defaultIntervalMs: 1000, defaultPublishIntervalMs: 0, queryDisplayIntervalMs: 5000, nodesTotal: 0, nodesOnline: 0 })
  const meta = reactive<DaqBackendMeta>({
    tsdb: '…', queue: '…', drivers: DAQ_DRIVERS.map(d => ({ kind: d.kind, label: d.label, status: d.status, configFields: d.configFields })), driverAvailable: {},
    infra: undefined,
    produced: 0, consumed: 0, dropped: 0, tsdbDropped: 0, samplesStored: 0,
  })
  // 模板目录:内置 6 种先行(SEO 首帧即有),REST 快照与 WS 帧收敛为 server 权威
  const templates = reactive<DaqTemplateDef[]>(DAQ_TEMPLATES.map(t => ({ ...t })))
  // 帧缓冲(v2 多形态信号:nodeId → 最近 FRAMES_CAP 帧,新帧头插)
  const frames = reactive<Record<string, DaqFrameLive[]>>({})
  // 仅跟踪当前快照在途期间的变更。新请求替代旧请求，避免迟到的响应回滚界面。
  let nodeChanges: Set<string> | undefined
  const frameLoads = new Map<string, DaqFrameLive[]>()

  /** 重建 O(1) 索引(load 级联重建;push/splice 单键维护) */
  function rebuildIndex(): void {
    nodeIndex.clear()
    for (const n of nodes) nodeIndex.set(n.id, n)
  }

  function clearHistory(id: string): void {
    frameLoads.delete(id)
    Reflect.deleteProperty(frames, id)
    readingBuf = readingBuf.filter(r => r.nodeId !== id)
  }

  function mergeNode(old: DaqNodeLive, raw: DaqNodeView): void {
    const sameSource = old.lineId === raw.lineId && old.templateRef === raw.templateRef
    if (!sameSource) {
      clearHistory(old.id)
      old.hist = []
    }
    const newer = sameSource && old.lastAt && (!raw.lastAt || Date.parse(old.lastAt) > Date.parse(raw.lastAt))
    const sample = newer
      ? { value: old.value, lastAt: old.lastAt, state: old.state, quality: old.quality, staleSince: old.staleSince, lastError: old.lastError }
      : {}
    Object.assign(old, raw, sample)
  }

  function upsert(node: DaqNodeView): void {
    nodeChanges?.add(node.id)
    const old = nodeIndex.get(node.id)
    if (old) mergeNode(old, node)
    else {
      nodes.push({ ...node, hist: [] })
      nodeIndex.set(node.id, nodes[nodes.length - 1]!)
    }
  }

  /** 读数帧合批缓冲:采样帧 ≥1s/节点,但逐帧直改响应式会让整表以帧率重渲染;
   *  500ms 合批把失效频率从「每帧一次」压到「每拍一次」,值延迟 ≤ 半个采样周期(不可感知) */
  let readingBuf: AepDaqReading[] = []
  let readingFlushTimer: ReturnType<typeof setTimeout> | null = null

  function flushReadings(): void {
    readingFlushTimer = null
    const batch = readingBuf
    readingBuf = []
    if (!batch.length) return
    // hist 逐帧入账(趋势连续性);value/state/lastAt 取每节点最新帧,一次响应式提交
    const latest = new Map<string, AepDaqReading>()
    for (const r of batch) {
      const n = nodeIndex.get(r.nodeId)
      if (!n || r.templateRef !== n.templateRef || (r.lineId !== undefined && r.lineId !== (n.lineId ?? null))) continue
      if (!Number.isFinite(Date.parse(r.at))) continue
      const at = latest.get(r.nodeId)?.at ?? n.lastAt
      if (at && Date.parse(r.at) < Date.parse(at)) continue
      latest.set(r.nodeId, r)
      n.hist.push(r.value)
      if (n.hist.length > HIST_CAP) n.hist.splice(0, n.hist.length - HIST_CAP)
    }
    for (const r of latest.values()) {
      const n = nodeIndex.get(r.nodeId)
      if (!n) continue
      n.value = r.value
      n.state = r.state
      n.lastAt = r.at
      if (r.quality) n.quality = r.quality
      if (r.quality === 'good' && r.state !== 'offline') {
        n.lastError = null
        n.staleSince = null
      }
    }
  }

  function applyReading(p: AepDaqReading): void {
    readingBuf.push(p)
    if (!readingFlushTimer) readingFlushTimer = setTimeout(flushReadings, 500)
  }

  function forgetNode(id: string): void {
    nodeChanges?.add(id)
    const i = nodes.findIndex(x => x.id === id)
    if (i >= 0) nodes.splice(i, 1)
    nodeIndex.delete(id)
    clearHistory(id)
  }

  function applyChange(p: AepDaqNodeChange): void {
    if (!p.node) return
    if (p.op === 'removed') forgetNode(p.node.id)
    else upsert(p.node)
  }

  function applyTemplates(list: DaqTemplateDef[]): void {
    templates.splice(0, templates.length, ...list.map(t => ({ ...t })))
  }

  function applyTemplateChange(p: AepDaqTemplateChange): void {
    if (!p.template) return
    const i = templates.findIndex(t => t.key === p.template!.key)
    if (p.op === 'removed') {
      if (i >= 0) templates.splice(i, 1)
      return
    }
    if (i >= 0) templates[i] = { ...p.template }
    else templates.push({ ...p.template })
  }

  /** 帧入账(v2:新帧头插,容量裁剪;图像只存引用 URL,像素按需经 URL 加载)。
   *  同时驱动节点 value/state/lastAt(向量=avg 展示值)——帧节点的实时链路与
   *  标量 daq.reading 同源,列表页/数字孪生面板因此零轮询可见。 */
  function applyFrame(p: AepDaqFrame): void {
    const at = Date.parse(p.at)
    const n = nodeIndex.get(p.nodeId)
    if (!n || !Number.isFinite(at) || p.templateRef !== n.templateRef) return
    if (p.lineId !== undefined && p.lineId !== (n.lineId ?? null)) return
    if (n.lastAt && at < Date.parse(n.lastAt)) return
    const list = frames[p.nodeId] ?? (frames[p.nodeId] = [])
    if (!list.some(f => f.at === at)) {
      const frame = {
        at,
        kind: p.kind,
        lineId: p.lineId ?? null,
        points: p.preview,
        metrics: p.metrics ?? {},
        thumbUrl: p.thumbUrl,
        contentUrl: p.thumbUrl ? p.thumbUrl.replace('thumb=1', 'thumb=0') : undefined,
      }
      list.unshift(frame)
      if (list.length > FRAMES_CAP) list.splice(FRAMES_CAP)
      const pending = frameLoads.get(p.nodeId)
      if (pending && pending.unshift(frame) > FRAMES_CAP) pending.pop()
    }
    n.value = p.metrics?.avg ?? n.value
    if (p.state) {
      n.state = p.state
      // 服务端 DaqNodeRuntime 在帧解析成功后恢复质量，告警状态仍由指标规则决定。
      if (p.state !== 'offline') {
        n.quality = 'good'
        n.lastError = null
        n.staleSince = null
      }
    }
    n.lastAt = p.at
  }

  /** 挂 WS 帧(townBus)。引用计数:首个调用建立真实订阅,计数归零才退订
   *  (修复一次性守卫导致首个页面卸载后实时流永久死亡的缺陷)。返回退订函数。 */
  let feedConsumers = 0
  let feedUnsub: (() => void) | null = null
  function ensureWsFeed(): () => void {
    feedConsumers++
    if (feedConsumers === 1) {
      feedUnsub = useTownBus().subscribe(handler)
    }
    let done = false
    return () => {
      if (done) return
      done = true
      if (--feedConsumers === 0) {
        feedUnsub?.()
        feedUnsub = null
      }
    }
  }

  function handler(e: AepEnvelope) {
    if (e.type === 'daq.reading') applyReading(e.payload as AepDaqReading)
    else if (e.type === 'daq.frame') applyFrame(e.payload as unknown as AepDaqFrame)
    else if (e.type === 'daq.node.changed') applyChange(e.payload as AepDaqNodeChange)
    else if (e.type === 'daq.controller') {
      const update = e.payload as AepDaqControllerState
      Object.assign(controller, update)
      for (const key of ['produced', 'consumed', 'dropped', 'tsdbDropped', 'samplesStored'] as const) {
        const count = update[key]
        if (typeof count === 'number') meta[key] = count
      }
    }
    else if (e.type === 'daq.template.changed') applyTemplateChange(e.payload as AepDaqTemplateChange)
    // S5 实时告警:server 权威事件直推(报警进入轨插入;ack 确认后移出未确认列表)
    else if (e.type === 'daq.alarm') {
      const p = e.payload as unknown as DaqAlarmRow
      const existing = alarms.find(a => a.id === p.id)
      alarmRefresh?.changes.set(p.id, existing ?? p)
      if (!existing) alarms.unshift(p)
    }
    else if (e.type === 'daq.alarm.changed') {
      const p = e.payload as { id?: string, ackedAt?: string }
      if (p.id && p.ackedAt) removeAlarm(p.id)
    }
  }

  async function load(): Promise<void> {
    // 快照属于已登录的浏览器,不属于 SSR 进程(store 是 globalThis 单例,
    // SSR 期间未认证的 load 会把 error 分支污染给后续请求)
    if (import.meta.server) return
    const changes = new Set<string>()
    nodeChanges = changes
    try {
      const data = await api<{ controller: DaqControllerState, nodes: DaqNodeView[], meta: DaqBackendMeta, driverAvailable?: Record<string, boolean>, drivers?: DaqDriverCatalogEntry[], infra?: DaqInfraState, templates?: DaqTemplateDef[] }>('')
      if (nodeChanges !== changes) return
      // 快照合并:hist 是客户端读数流资产,轮询重载不得清零;
      // 已有节点就地 assign(保留对象身份 → Vue 只补丁变化字段,不触发整表数组级失效),hist 自然保留
      const prev = new Map(nodes.map(n => [n.id, n]))
      const next: DaqNodeLive[] = []
      for (const raw of data.nodes) {
        const old = prev.get(raw.id)
        if (old) {
          if (!changes.has(raw.id)) mergeNode(old, raw)
          next.push(old)
          prev.delete(raw.id)
        }
        else if (!changes.has(raw.id)) {
          next.push({ ...raw, hist: [] })
        }
      }
      for (const [id, node] of prev) {
        if (changes.has(id)) next.push(node)
        else clearHistory(id)
      }
      nodes.splice(0, nodes.length, ...next)
      rebuildIndex()
      Object.assign(controller, data.controller)
      Object.assign(meta, data.meta ?? {})
      meta.driverAvailable = data.driverAvailable ?? {}
      // 驱动目录 server 权威(含协议插件);server 未下发(旧版)时保留内置目录
      if (data.drivers?.length) meta.drivers = data.drivers
      meta.infra = data.infra
      if (data.templates?.length) applyTemplates(data.templates)
      store.loaded = true
      store.error = ''
    }
    catch (err) {
      if (nodeChanges === changes) store.error = apiErrorMessage(err)
    }
    finally {
      if (nodeChanges === changes) nodeChanges = undefined
    }
  }

  async function createFromTemplate(templateRef: string, opts?: Record<string, unknown>): Promise<DaqNodeView> {
    const data = await api<{ node: DaqNodeView }>('', {
      method: 'POST',
      body: JSON.stringify({ templateRef, ...opts }),
    })
    upsert(data.node)
    return data.node
  }

  async function patchNode(id: string, patch: Record<string, unknown>): Promise<void> {
    await api(`/${id}`, { method: 'PATCH', body: JSON.stringify(patch) })
  }

  async function saveTransform(id: string, posX?: number, posZ?: number): Promise<void> {
    await api(`/${id}`, { method: 'PATCH', body: JSON.stringify({ posX, posZ }) })
  }

  async function removeNode(id: string): Promise<void> {
    await api(`/${id}`, { method: 'DELETE' })
    forgetNode(id)
  }

  async function bindNode(id: string, deviceId: string | null): Promise<void> {
    const data = await api<{ node: DaqNodeView }>(`/${id}/bind`, {
      method: 'POST',
      body: JSON.stringify({ deviceId }),
    })
    upsert(data.node)
  }

  /** 多对多绑定:整体设定节点的绑定设备列表(服务端去重+校验) */
  async function setNodeBindings(id: string, deviceIds: string[]): Promise<void> {
    const data = await api<{ node: DaqNodeView }>(`/${id}/bindings`, {
      method: 'PUT',
      body: JSON.stringify({ deviceIds }),
    })
    upsert(data.node)
  }

  async function testDriver(driver: string, driverConfig: Record<string, string | number | boolean>): Promise<DaqDriverTestResult> {
    const data = await api<{ test: DaqDriverTestResult }>('/test-driver', {
      method: 'POST',
      body: JSON.stringify({ driver, driverConfig }),
    })
    return data.test
  }

  async function testNode(id: string): Promise<DaqDriverTestResult> {
    const data = await api<{ test: DaqDriverTestResult }>(`/${id}/test`, { method: 'POST' })
    return data.test
  }

  // ---------- 报警(S5):REST 基线 + WS/ack 增量 ----------

  function removeAlarm(id: string): void {
    // Record the removal even if the initial snapshot has not shown this row yet.
    alarmRefresh?.changes.set(id, null)
    const i = alarms.findIndex(a => a.id === id)
    if (i >= 0) alarms.splice(i, 1)
  }

  function fetchAlarms({ supersede = false } = {}): Promise<void> {
    if (import.meta.server) return Promise.resolve()
    // Dashboard and DAQ polling share a GET. Only a post-ack refresh needs a new one.
    if (alarmRefresh && !supersede) return alarmRefresh.done
    const changes = new Map<string, DaqAlarmRow | null>()
    const done = loadAlarmSnapshot(changes)
    alarmRefresh = { changes, done }
    return done
  }

  async function loadAlarmSnapshot(changes: Map<string, DaqAlarmRow | null>): Promise<void> {
    try {
      // A hung poll must settle: otherwise every later poll reuses the same
      // promise and the queue stays in loading/last-known indefinitely.
      const data = await api<{ alarms: DaqAlarmRow[] }>('/alarms?scope=open&limit=50', { signal: AbortSignal.timeout(15000) })
      if (alarmRefresh?.changes !== changes) return
      if (!Array.isArray(data?.alarms)) throw new Error('Missing alarm snapshot')
      // Only replay changes observed since this request started. Unrelated rows
      // still come from the snapshot, as do metadata for live rows it includes.
      const snapshot = new Map(data.alarms.map(row => [row.id, row]))
      const added: DaqAlarmRow[] = []
      for (const [id, row] of changes) {
        if (row === null) snapshot.delete(id)
        else if (!snapshot.has(id)) added.push(row)
      }
      alarms.splice(0, alarms.length, ...added.reverse(), ...snapshot.values())
      store.alarmsLoaded = true
      store.alarmsFailed = false
    }
    catch {
      if (alarmRefresh?.changes === changes) store.alarmsFailed = true
    }
    finally {
      if (alarmRefresh?.changes === changes) alarmRefresh = undefined
    }
  }

  async function ackAlarm(id: string): Promise<void> {
    const data = await api<{ acked: boolean }>(`/alarms/${encodeURIComponent(id)}/ack`, { method: 'POST' })
    // The server confirms the write even if the WS frame is missed. A no-op
    // acknowledgment is not a positive confirmation; let the snapshot reconcile it.
    if (data?.acked === true) removeAlarm(id)
    await fetchAlarms({ supersede: true })
  }

  /** 手动重连基础设施(探测→Docker 拉起→重建后端→恢复采集);随后刷新基线 */
  async function reconnectInfra(): Promise<DaqInfraState | null> {
    const data = await api<{ infra: DaqInfraState }>('/infra/reconnect', { method: 'POST' })
    meta.infra = data.infra
    await load()
    return data.infra
  }

  async function controllerAction(action: 'start' | 'stop' | 'pause' | 'resume' | 'config', defaultIntervalMs?: number, defaultPublishIntervalMs?: number): Promise<void> {
    const data = await api<{ controller: DaqControllerState }>('/controller', {
      method: 'POST',
      body: JSON.stringify({ action, defaultIntervalMs, defaultPublishIntervalMs }),
    })
    Object.assign(controller, data.controller)
  }

  /** 节点历史(时序库查询;bucketMs 给出则返回桶聚合) */
  async function sampleWindowOf(id: string, opts: DaqSampleQuery = {}) {
    const qs = new URLSearchParams()
    if (opts.fromMs != null) qs.set('from', String(opts.fromMs))
    if (opts.toMs != null) qs.set('to', String(opts.toMs))
    if (opts.bucketMs != null) qs.set('bucketMs', String(opts.bucketMs))
    if (opts.limit != null) qs.set('limit', String(opts.limit))
    const data = await api<{ points: DaqTsdbPoint[], bucketMs: number }>(`/${id}/samples?${qs.toString()}`)
    // The server can clamp the requested aggregation interval.
    return { points: data.points ?? [], bucketMs: data.bucketMs ?? opts.bucketMs ?? 0 }
  }

  async function samplesOf(id: string, opts: DaqSampleQuery = {}): Promise<DaqTsdbPoint[]> {
    return (await sampleWindowOf(id, opts)).points
  }

  /** 帧历史(REST 分页;WS daq.frame 只补增量,刷新后由此重建基线) */
  async function fetchFrames(id: string, opts: { fromMs?: number, toMs?: number, kind?: 'vector' | 'image', limit?: number } = {}): Promise<DaqFrameLive[]> {
    const qs = new URLSearchParams()
    if (opts.fromMs != null) qs.set('from', String(opts.fromMs))
    if (opts.toMs != null) qs.set('to', String(opts.toMs))
    if (opts.kind) qs.set('kind', opts.kind)
    if (opts.limit != null) qs.set('limit', String(opts.limit))
    const pending: DaqFrameLive[] = []
    frameLoads.set(id, pending)
    try {
      const data = await api<{ frames: DaqFrameLive[] }>(`/${id}/frames?${qs.toString()}`)
      if (frameLoads.get(id) !== pending) return frames[id] ?? []
      const node = nodeIndex.get(id)
      const records = new Map<number, DaqFrameLive>()
      // 同一时刻以包含完整点列的 REST 帧为准，WS 只补请求期间新到的帧。
      for (const frame of [...pending, ...data.frames]) {
        if (node && (frame.lineId || null) !== (node.lineId || null)) continue
        if (opts.kind && opts.kind !== frame.kind) continue
        if (frame.at < (opts.fromMs ?? 0) || frame.at > (opts.toMs ?? Infinity)) continue
        records.set(frame.at, { ...frame, lineId: frame.lineId ?? null })
      }
      const limit = Math.min(Math.max(opts.limit ?? 100, 1), 1000)
      frames[id] = [...records.values()].sort((a, b) => b.at - a.at).slice(0, limit)
      return frames[id]!
    }
    finally {
      if (frameLoads.get(id) === pending) frameLoads.delete(id)
    }
  }

  // ---------- 自定义模板 CRUD(server 权威;WS daq.template.changed 收敛其余客户端) ----------

  async function createTemplate(input: DaqTemplateInput): Promise<DaqTemplateDef> {
    const data = await api<{ template: DaqTemplateDef }>('/templates', {
      method: 'POST',
      body: JSON.stringify(input),
    })
    applyTemplateChange({ op: 'added', template: data.template })
    return data.template
  }

  async function updateTemplate(key: string, patch: Partial<DaqTemplateInput>): Promise<DaqTemplateDef> {
    const data = await api<{ template: DaqTemplateDef }>(`/templates/${key}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    })
    applyTemplateChange({ op: 'updated', template: data.template })
    return data.template
  }

  async function removeTemplate(key: string): Promise<void> {
    await api(`/templates/${key}`, { method: 'DELETE' })
    applyTemplateChange({ op: 'removed', template: { key } as DaqTemplateDef })
  }

  const store = reactive({
    nodes,
    controller,
    meta,
    templates,
    loaded: false,
    error: '',
    ensureWsFeed,
    load,
    createFromTemplate,
    createTemplate,
    updateTemplate,
    removeTemplate,
    testDriver,
    testNode,
    reconnectInfra,
    patchNode,
    saveTransform,
    removeNode,
    bindNode,
    setNodeBindings,
    controllerAction,
    alarms,
    alarmsLoaded: false,
    alarmsFailed: false,
    fetchAlarms,
    ackAlarm,
    nodeById: (id: string): DaqNodeLive | undefined => nodeIndex.get(id) ?? nodes.find(n => n.id === id),
    samplesOf,
    sampleWindowOf,
    fetchFrames,
    frames,
    framesOf: (id: string): DaqFrameLive[] => frames[id] ?? [],
    templateOf: (templateRef: string): DaqTemplateDef | undefined =>
      templates.find(t => t.key === templateRef || `daq-${t.key}` === templateRef),
    ofDevice: (deviceId: string | null): DaqNodeLive[] =>
      deviceId ? nodes.filter(n => n.deviceBindingId === deviceId) : [],
  })
  return store
}

type DaqStreamStore = ReturnType<typeof createStore>

const GLOBAL_KEY = '__daqStream'

/** 单例(globalThis 挂载;跨组件/跨页面安全) */
export function useDaqStream(): DaqStreamStore {
  const g = globalThis as typeof globalThis & Record<string, unknown>
  if (!g[GLOBAL_KEY]) g[GLOBAL_KEY] = createStore()
  return g[GLOBAL_KEY] as DaqStreamStore
}
