/**
 * useDcwStream —— 写控制(DCW)流的前端单一消费口(与 useDaqStream 对称)。
 *
 * 数据权威在 server:REST 快照(GET /api/workshop/dcw)+ WS 实时帧增量收敛
 * (dcw.written 写 ACK / dcw.node.changed / dcw.controller,均经 townBus 旁路)。
 */
import { reactive } from 'vue'
import { apiErrorMessage } from '../../utils/api-error'
import { useTownBus } from './useTownBus'
import { apiFetch, ApiError, isPendingApproval } from './apiClient'
import type { AepEnvelope } from '#shared/workshop-protocol'
import { DCW_TEMPLATES, DCW_DRIVERS, type AepDcwControllerState, type AepDcwNodeChange, type AepDcwRead, type AepDcwWritten, type WriteAckLevel, type DcwNodeView, type DcwParamLedger, type DcwTemplateDef, type DcwTemplateInput, type LineInput, type LineQueryOpts, type LineQueryResult, type LineRunState, type LineView, type OptimizationRecord, type OptimizationVerdict, type ProductInput, type ProductView, type RecipeInput, type RecipeParam, type RecipeRunView, type RecipeView, type RecipeRunData } from '#shared/dcw-protocol'
import type { DaqDriverCatalogEntry } from '#shared/daq-protocol'

export type { DcwNodeView }

/** 统一客户端:信封解析/业务码保留/GET 幂等重试(5xx 与网络错误;400ms 起退避) */
const api = <T>(path: string, init?: RequestInit): Promise<T> =>
  apiFetch<T>({ base: '/api/workshop/dcw', path, init, retries: (init?.method ?? 'GET').toUpperCase() === 'GET' ? 2 : 0 })

/**
 * 202 复核挂起:高危写(删节点/控制网关/回滚/整批下发)开启双人复核时服务端**不执行**,
 * 只登记审批并返回 {pending:true, requestId}。必须按"已提交待批核"处理 —— 旧实现把
 * 202 当成功,会把节点从本地列表删掉(服务端还在)、或读 run.results 直接 TypeError。
 */
function rejectPending(data: unknown): void {
  if (!isPendingApproval(data)) return
  throw new ApiError(
    'APPROVAL_PENDING',
    202,
    `操作已提交复核(${data.requestId.slice(0, 8)}…),待另一管理员批准后重试`,
  )
}

export interface DcwWriteOutcomeView { ok: boolean, ack?: WriteAckLevel, message: string, raw: number | null, readback: number | null }
export interface DcwReadOutcomeView { ok: boolean, value: number | null, raw: number | null, message: string, at: string }
export interface DcwWriteHistoryEntry { id: string, ack?: WriteAckLevel, simulated?: boolean, lineId?: string | null, nodeId: string, nodeName: string, param: string, eng: number, raw: number | null, ok: boolean, message: string, recipeRunId: string | null, at: string }

function createStore() {
  const nodes = reactive<DcwNodeView[]>([])
  // id→节点 O(1) 索引(存 reactive 代理;仅在 push/splice/load 身份变化点维护,读帧热路径免全表 find)
  const nodeIndex = new Map<string, DcwNodeView>()
  const controller = reactive<AepDcwControllerState>({ running: true, nodesTotal: 0, nodesOnline: 0, writesTotal: 0, writesFailed: 0 })
  const templates = reactive<DcwTemplateDef[]>(DCW_TEMPLATES.map(t => ({ ...t })))
  const recipes = reactive<RecipeView[]>([])
  const runs = reactive<RecipeRunView[]>([])
  const history = reactive<DcwWriteHistoryEntry[]>([])
  const products = reactive<ProductView[]>([])
  const lines = reactive<LineView[]>([])
  /** 逐产线运行状态(lineId → state) */
  const lineStates = reactive<Record<string, LineRunState>>({})
  /** Agent 优化记录(调控闭环;dcw.optimization.changed 实时收敛) */
  const optimizations = reactive<OptimizationRecord[]>([])
  /** 写驱动目录(REST `drivers` 权威:内置 + 协议插件自描述;首帧先用内置目录) */
  const driverCatalog = reactive<DaqDriverCatalogEntry[]>(DCW_DRIVERS.map(d => ({ kind: d.kind, label: d.label, status: d.status, configFields: d.configFields })))

  function upsert(node: DcwNodeView): void {
    const i = nodes.findIndex(x => x.id === node.id)
    if (i >= 0) nodes[i] = Object.assign(nodes[i]!, node)
    else {
      nodes.push(node)
      nodeIndex.set(node.id, nodes[nodes.length - 1]!)
    }
  }

  function applyChange(p: AepDcwNodeChange): void {
    if (!p.node) return
    if (p.op === 'removed') {
      const i = nodes.findIndex(x => x.id === p.node!.id)
      if (i >= 0) nodes.splice(i, 1)
      nodeIndex.delete(p.node.id)
      return
    }
    upsert(p.node)
  }

  /** 引用计数订阅(同 useDaqStream):首个调用建订阅,归零才退订 */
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

  // Keep only the most recent node changes and bounded write history during a slow snapshot.
  let pendingFrames: Map<string, AepEnvelope> | undefined
  function handler(e: AepEnvelope) {
    if (pendingFrames) {
      if (e.type === 'dcw.written') {
        const p = e.payload as AepDcwWritten
        pendingFrames.set(`write:${p.nodeId}:${p.at}:${p.recipeRunId ?? ''}:${p.value}`, e)
      }
      else if (e.type === 'dcw.node.changed') pendingFrames.set(`node:${(e.payload as AepDcwNodeChange).node?.id}`, e)
      else if (e.type === 'dcw.read') pendingFrames.set(`read:${(e.payload as AepDcwRead).nodeId}`, e)
      else if (e.type === 'dcw.controller') pendingFrames.set('controller', e)
    }
    {
      if (e.type === 'dcw.written') {
        const p = e.payload as AepDcwWritten
        const n = nodeIndex.get(p.nodeId)
        if (n && p.lineId && p.lineId !== n.lineId) return
        const prior = history.find(h => h.nodeId === p.nodeId && h.at === p.at && h.recipeRunId === p.recipeRunId && h.eng === p.value)
        if (prior) {
          prior.ack ??= p.ack
          return
        }
        if (n && (!n.lastAttemptAt || p.at > n.lastAttemptAt)) {
          if (p.ok) n.value = p.value
          n.state = p.ok ? 'ok' : 'error'
          n.lastAttemptAt = p.at
          if (p.ok) {
            n.lastWriteAt = p.at
            n.lastAckAt = p.at
          }
        }
        const template = templates.find(t => t.key === p.templateRef?.replace(/^dcw-/, ''))
        const index = history.findIndex(h => h.at < p.at)
        history.splice(index < 0 ? history.length : index, 0, {
          id: `${p.nodeId}-${p.at}-${p.recipeRunId ?? ''}-${p.value}`,
          lineId: p.lineId, simulated: p.simulated, nodeId: p.nodeId, nodeName: n?.name ?? p.nodeId,
          param: template?.ch ?? p.templateRef, eng: p.value, raw: p.raw,
          ok: p.ok, ack: p.ack, message: p.message, recipeRunId: p.recipeRunId, at: p.at,
        })
        if (history.length > 100) history.splice(100)
      }
      else if (e.type === 'dcw.read') {
        const p = e.payload as AepDcwRead
        const n = nodeIndex.get(p.nodeId)
        if (n && (!n.lastReadAt || p.at > n.lastReadAt)) {
          if (p.ok) n.readValue = p.value
          n.lastReadAt = p.at
          n.lastReadError = p.ok ? null : p.message
        }
      }
      else if (e.type === 'dcw.node.changed') applyChange(e.payload as AepDcwNodeChange)
      else if (e.type === 'dcw.line.drift') {
        const p = e.payload as { lineId?: string, drift?: LineRunState['drift'] }
        const state = p.lineId ? lineStates[p.lineId] : undefined
        if (state) state.drift = p.drift ?? null
      }
      else if (e.type === 'dcw.controller') Object.assign(controller, e.payload as AepDcwControllerState)
      else if (e.type === 'dcw.optimization.changed') {
        const p = (e.payload as { event: string, record: OptimizationRecord }).record
        const i = optimizations.findIndex(x => x.id === p.id)
        if (i >= 0) optimizations[i] = p
        else optimizations.unshift(p)
        if (optimizations.length > 200) optimizations.length = 200
      }
    }
  }

  let loadSequence = 0
  async function load(): Promise<void> {
    // 快照属于已登录的浏览器,不属于 SSR 进程(store 是 globalThis 单例,
    // SSR 期间未认证的 load 会把 error 分支污染给后续请求)
    if (import.meta.server) return
    const sequence = ++loadSequence
    pendingFrames = new Map()
    store.snapshotStatus = 'refreshing'
    try {
      const data = await api<{ controller: AepDcwControllerState, nodes: DcwNodeView[], templates?: DcwTemplateDef[], drivers?: DaqDriverCatalogEntry[], recipes?: RecipeView[], runs?: RecipeRunView[], history?: DcwWriteHistoryEntry[], products?: ProductView[], lines?: LineView[], lineStates?: LineRunState[] }>('')
      if (sequence !== loadSequence) return
      nodes.splice(0, nodes.length, ...data.nodes)
      nodeIndex.clear()
      for (const n of nodes) nodeIndex.set(n.id, n)
      Object.assign(controller, data.controller)
      if (data.templates?.length) templates.splice(0, templates.length, ...data.templates.map(t => ({ ...t })))
      // 写驱动目录 server 权威(含协议插件);server 未下发(旧版)时保留内置目录
      if (data.drivers?.length) driverCatalog.splice(0, driverCatalog.length, ...data.drivers)
      recipes.splice(0, recipes.length, ...(data.recipes ?? []))
      runs.splice(0, runs.length, ...(data.runs ?? []))
      history.splice(0, history.length, ...(data.history ?? []))
      products.splice(0, products.length, ...(data.products ?? []))
      lines.splice(0, lines.length, ...(data.lines ?? []))
      for (const k of Object.keys(lineStates)) Reflect.deleteProperty(lineStates, k)
      for (const st of data.lineStates ?? []) lineStates[st.lineId] = st
      const frames = pendingFrames
      pendingFrames = undefined
      for (const event of frames.values()) handler(event)
      store.loaded = true
      store.error = ''
      store.snapshotStatus = 'fresh'
    }
    catch (err) {
      if (sequence !== loadSequence) return
      pendingFrames = undefined
      store.error = apiErrorMessage(err)
      store.snapshotStatus = 'stale'
    }
  }

  function requireFreshSnapshot(): void {
    if (!store.snapshotFresh) throw new ApiError('DCW_SNAPSHOT_NOT_FRESH', 0, 'Refresh the DCW snapshot before retrying this action.')
  }

  async function write(id: string, value: number): Promise<DcwWriteOutcomeView> {
    return api<{ outcome: DcwWriteOutcomeView }>(`/${id}/write`, { method: 'POST', body: JSON.stringify({ value }) }).then(r => r.outcome)
  }

  const store = reactive({
    nodes,
    controller,
    templates,
    recipes,
    runs,
    history,
    products,
    lines,
    lineStates,
    optimizations,
    driverCatalog,
    loaded: false, // A retained snapshot is still available for display.
    error: '',
    snapshotStatus: 'unloaded' as 'unloaded' | 'refreshing' | 'fresh' | 'stale',
    get snapshotFresh(): boolean { return this.snapshotStatus === 'fresh' },
    ensureWsFeed,
    load,
    /** Agent 优化记录查询(调控闭环;默认倒序) */
    loadOptimizations: async (filter?: { lineId?: string, recipeId?: string, nodeId?: string, status?: string, limit?: number }): Promise<void> => {
      const qs = new URLSearchParams()
      if (filter?.lineId) qs.set('lineId', filter.lineId)
      if (filter?.recipeId) qs.set('recipeId', filter.recipeId)
      if (filter?.nodeId) qs.set('nodeId', filter.nodeId)
      if (filter?.status) qs.set('status', filter.status)
      qs.set('limit', String(filter?.limit ?? 100))
      const data = await api<{ records: OptimizationRecord[] }>(`/optimizations?${qs.toString()}`)
      optimizations.splice(0, optimizations.length, ...data.records)
    },
    /** 节点参数台账(三值对照 + 在册历史) */
    fetchLedger: async (nodeId: string): Promise<DcwParamLedger> => {
      const data = await api<{ ledger: DcwParamLedger }>(`/${nodeId}/param-ledger`)
      return data.ledger
    },
    /** 优化记录窗口内数采序列 */
    optimizationSeries: async (id: string, windowMs?: number): Promise<{ record: OptimizationRecord, from: number, to: number, channels: Array<{ nodeId: string, nodeName: string, ch: string, unit: string, points: Array<{ at: number, value?: number, avg?: number }> }> }> => {
      return api(`/optimizations/${id}/series${windowMs ? `?windowMs=${windowMs}` : ''}`)
    },
    /** 优化记录判定(用户路) */
    judgeOptimization: async (id: string, verdict: OptimizationVerdict, reason: string): Promise<void> => {
      await api(`/optimizations/${id}/judge`, { method: 'POST', body: JSON.stringify({ verdict, reason }) })
    },
    /** 执行回退(记录级/节点级) */
    rollbackOptimization: async (id: string): Promise<void> => {
      const data = await api<unknown>(`/optimizations/${id}/rollback`, { method: 'POST', body: JSON.stringify({}) })
      rejectPending(data)
    },
    rollbackNode: async (nodeId: string, to?: string): Promise<void> => {
      requireFreshSnapshot()
      await api(`/journal/node/${nodeId}/rollback`, { method: 'POST', body: JSON.stringify({ to }) })
    },
    /** 标记已知良好批次 / 基准恢复 */
    markGood: async (recipeId: string, runId: string): Promise<void> => {
      await api(`/recipes/${recipeId}/mark-good`, { method: 'POST', body: JSON.stringify({ runId }) })
    },
    rollbackRecipeGood: async (recipeId: string): Promise<void> => {
      await api(`/recipes/${recipeId}/rollback-good`, { method: 'POST', body: JSON.stringify({}) })
    },
    createFromTemplate: async (templateRef: string, opts?: Record<string, unknown>): Promise<DcwNodeView> => {
      const data = await api<{ node: DcwNodeView }>('', { method: 'POST', body: JSON.stringify({ templateRef, ...opts }) })
      upsert(data.node)
      return data.node
    },
    patchNode: async (id: string, patch: Record<string, unknown>): Promise<void> => {
      if (patch.enabled === true) requireFreshSnapshot()
      await api(`/${id}`, { method: 'PATCH', body: JSON.stringify(patch) })
    },
    removeNode: async (id: string): Promise<void> => {
      const data = await api<unknown>(`/${id}`, { method: 'DELETE' })
      rejectPending(data)
      const i = nodes.findIndex(x => x.id === id)
      if (i >= 0) nodes.splice(i, 1)
      nodeIndex.delete(id)
    },
    bindNode: async (id: string, deviceId: string | null): Promise<void> => {
      const data = await api<{ node: DcwNodeView }>(`/${id}/bind`, { method: 'POST', body: JSON.stringify({ deviceId }) })
      upsert(data.node)
    },
    /** Low-level write for consumers that source their own control data. */
    write,
    writeFromSnapshot: async (id: string, value: number): Promise<DcwWriteOutcomeView> => {
      requireFreshSnapshot()
      return write(id, value)
    },
    /** 手动读取 PLC 当前值(读写集成的读半边;与周期读同源) */
    readNode: async (id: string): Promise<DcwReadOutcomeView> => {
      return api<{ read: DcwReadOutcomeView }>(`/${id}/read`, { method: 'POST', body: JSON.stringify({}) }).then(r => r.read)
    },
    testDriver: async (driver: string, driverConfig: Record<string, unknown>): Promise<{ ok: boolean, message: string }> => {
      return api<{ test: { ok: boolean, message: string } }>('/test-driver', { method: 'POST', body: JSON.stringify({ driver, driverConfig }) }).then(r => r.test)
    },
    /** MES REST 驱动试读(边缘链路连通性;契约 {ok,eng,ts,latencyMs};404=后端端点未就绪,由调用方容错) */
    mesTestRead: async (driverConfig: Record<string, unknown>): Promise<{ ok: boolean, eng?: number, ts?: string, latencyMs?: number }> => {
      return api<{ ok: boolean, eng?: number, ts?: string, latencyMs?: number }>('/mes-test-read', { method: 'POST', body: JSON.stringify({ driverConfig }) })
    },
    /** MES 数据钩子试运行(小窗口实拉+dataHook 真实执行;契约见 mes-hook-test 端点) */
    mesHookTest: async (driverConfig: Record<string, unknown>, param?: unknown): Promise<{
      ok: boolean
      format: string
      rows: number
      message?: string
      sample?: unknown[]
      requestOverrides?: Record<string, unknown> | null
      hook?: { ok: boolean, summary?: string | null, context?: string | null, error?: string | null, artifacts?: Array<{ name: string, bytes: number, mime: string }> } | null
    }> => {
      return api('/mes-hook-test', { method: 'POST', body: JSON.stringify({ driverConfig, param }) })
    },
    testNode: async (id: string): Promise<{ ok: boolean, message: string }> => {
      return api<{ test: { ok: boolean, message: string } }>(`/${id}/test`, { method: 'POST' }).then(r => r.test)
    },
    startStop: async (action: 'start' | 'stop' | 'pause' | 'resume'): Promise<void> => {
      if (action === 'start' || action === 'resume') requireFreshSnapshot()
      const data = await api<{ controller?: AepDcwControllerState }>('/controller', { method: 'POST', body: JSON.stringify({ action }) })
      rejectPending(data)
      if (data.controller) Object.assign(controller, data.controller)
    },
    createTemplate: async (input: DcwTemplateInput): Promise<DcwTemplateDef> => {
      const data = await api<{ template: DcwTemplateDef }>('/templates', { method: 'POST', body: JSON.stringify(input) })
      templates.push(data.template)
      return data.template
    },
    createRecipe: async (input: RecipeInput): Promise<RecipeView> => {
      const data = await api<{ recipe: RecipeView }>('/recipes', { method: 'POST', body: JSON.stringify(input) })
      recipes.push(data.recipe)
      return data.recipe
    },
    updateRecipe: async (id: string, patch: Partial<RecipeInput>): Promise<RecipeView> => {
      const data = await api<{ recipe: RecipeView }>(`/recipes/${id}`, { method: 'PATCH', body: JSON.stringify(patch) })
      const i = recipes.findIndex(r => r.id === id)
      if (i >= 0) recipes[i] = data.recipe
      return data.recipe
    },
    removeRecipe: async (id: string): Promise<void> => {
      await api(`/recipes/${id}`, { method: 'DELETE' })
      const i = recipes.findIndex(r => r.id === id)
      if (i >= 0) recipes.splice(i, 1)
    },
    applyRecipe: async (id: string): Promise<RecipeRunView> => {
      requireFreshSnapshot()
      const data = await api<{ run: RecipeRunView }>(`/recipes/${id}/apply`, { method: 'POST' })
      runs.push(data.run)
      return data.run
    },
    /** 配方参数版本历史(旧→新,尾行=当前版;含来源/操作者/描述) */
    recipeVersions: async (id: string): Promise<Array<{ version: number, at: string, by?: string, actorName?: string, description?: string, params: RecipeParam[], current?: boolean }>> => {
      const data = await api<{ versions: Array<{ version: number, at: string, by?: string, actorName?: string, description?: string, params: RecipeParam[], current?: boolean }> }>(`/recipes/${id}/versions`)
      return data.versions ?? []
    },
    /** 回退配方参数到历史版本/lastGood(生成新版本) */
    revertRecipe: async (id: string, body: { version?: number, toLastGood?: boolean, reason: string }): Promise<RecipeView> => {
      const data = await api<{ recipe: RecipeView }>(`/recipes/${id}/revert`, { method: 'POST', body: JSON.stringify(body) })
      const i = recipes.findIndex(r => r.id === id)
      if (i >= 0) recipes[i] = data.recipe
      return data.recipe
    },
    closeRun: async (id: string): Promise<RecipeRunView> => {
      const data = await api<{ run: RecipeRunView }>(`/runs/${id}/close`, { method: 'POST' })
      const i = runs.findIndex(r => r.id === id)
      if (i >= 0) runs[i] = data.run
      return data.run
    },
    runData: (id: string): Promise<RecipeRunData> => api(`/runs/${id}/data`),
    nodeById: (id: string): DcwNodeView | undefined => nodeIndex.get(id) ?? nodes.find(n => n.id === id),
    // ---------- 产品 ----------
    createProduct: async (input: ProductInput): Promise<ProductView> => {
      const data = await api<{ product: ProductView }>('/products', { method: 'POST', body: JSON.stringify(input) })
      products.push(data.product)
      return data.product
    },
    updateProduct: async (id: string, patch: Partial<ProductInput>): Promise<ProductView> => {
      const data = await api<{ product: ProductView }>(`/products/${id}`, { method: 'PATCH', body: JSON.stringify(patch) })
      // A product change can also update recipes. Refresh through the same snapshot pipeline.
      await load()
      return data.product
    },
    removeProduct: async (id: string): Promise<void> => {
      await api(`/products/${id}`, { method: 'DELETE' })
      const i = products.findIndex(p => p.id === id)
      if (i >= 0) products.splice(i, 1)
    },
    // ---------- 产线(实体 + 逐线运营) ----------
    createLine: async (input: LineInput): Promise<LineView> => {
      const data = await api<{ line: LineView }>('/lines', { method: 'POST', body: JSON.stringify(input) })
      lines.push(data.line)
      return data.line
    },
    updateLine: async (id: string, patch: Partial<LineInput>): Promise<void> => {
      const data = await api<{ line: LineView }>(`/lines/${id}`, { method: 'PATCH', body: JSON.stringify(patch) })
      const i = lines.findIndex(l => l.id === id)
      if (i >= 0) lines[i] = data.line
    },
    /** 删除产线;purge=true 连同旗下节点/产品/配方一并清理,否则仅解除挂载 */
    removeLine: async (id: string, purge = false): Promise<void> => {
      await api(`/lines/${id}${purge ? '?purge=1' : ''}`, { method: 'DELETE' })
      const i = lines.findIndex(l => l.id === id)
      if (i >= 0) lines.splice(i, 1)
      Reflect.deleteProperty(lineStates, id)
      await load()
    },
    /** 产线开跑:lineStart(lineId, recipeId);状态收敛到 lineStates */
    startLine: async (lineId: string, recipeId: string): Promise<void> => {
      requireFreshSnapshot()
      const data = await api<{ line: LineRunState }>(`/lines/${lineId}/start`, { method: 'POST', body: JSON.stringify({ recipeId }) })
      lineStates[lineId] = data.line
    },
    stopLine: async (lineId: string): Promise<void> => {
      const data = await api<{ line: LineRunState }>(`/lines/${lineId}/stop`, { method: 'POST' })
      lineStates[lineId] = data.line
    },
    lineStateOf: (lineId: string): LineRunState =>
      lineStates[lineId] ?? { lineId, active: false, runId: null, recipeId: null, recipeName: null, productId: null, productName: null, startedAt: null, taggedSamples: 0 },
    queryLine: (opts: LineQueryOpts): Promise<LineQueryResult> => {
      const qs = new URLSearchParams()
      if (opts.lineId) qs.set('lineId', opts.lineId)
      if (opts.productId) qs.set('productId', opts.productId)
      if (opts.recipeId) qs.set('recipeId', opts.recipeId)
      if (opts.paramKey) qs.set('paramKey', opts.paramKey)
      if (opts.nodeId) qs.set('nodeId', opts.nodeId)
      if (opts.fromMs != null) qs.set('from', String(opts.fromMs))
      if (opts.toMs != null) qs.set('to', String(opts.toMs))
      if (opts.bucketMs != null) qs.set('bucketMs', String(opts.bucketMs))
      if (opts.limit != null) qs.set('limit', String(opts.limit))
      return api(`/line/query?${qs.toString()}`)
    },
  })
  return store
}

type DcwStreamStore = ReturnType<typeof createStore>

const GLOBAL_KEY = '__dcwStream'

export function useDcwStream(): DcwStreamStore {
  const g = globalThis as typeof globalThis & Record<string, unknown>
  if (!g[GLOBAL_KEY]) g[GLOBAL_KEY] = createStore()
  return g[GLOBAL_KEY] as DcwStreamStore
}
