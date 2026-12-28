/** 总览共享现场快照和全局 HITL 待办。页面只持有自己的趋势窗口和显示状态。 */
import { computed, onBeforeUnmount, ref } from 'vue'
import type { DaqNodeView } from '#shared/daq-protocol'
import { useDaqStream, type DaqTsdbPoint } from '~/composables/workshop/useDaqStream'
import { useDcwStream } from '~/composables/workshop/useDcwStream'
import { apiFetch } from '~/composables/workshop/apiClient'
import { useHitlAnswer } from '~/composables/workshop/useHitlAnswer'
import { useWorkshopApi, type HarnessMetaDto } from '~/composables/workshop/useWorkshopApi'
import { useAppStore } from '~/stores/app'
import { useHitlStore } from '~/stores/workshop/hitl'
import { alarmCountOf } from '~/utils/alarm-presentation'

export interface DashboardIssue {
  node: DaqNodeView
  reason: 'failed' | 'stale' | 'offline' | 'overLimit'
}

export function useDashboardData() {
  const store = useAppStore()
  const daq = useDaqStream()
  const dcw = useDcwStream()
  const hitl = useHitlStore()
  const { requestTypeOf, hitlGo } = useHitlAnswer()
  const { pal } = useChartTheme()
  const isDark = computed(() => store.isDark)
  const now = ref(Date.now())

  const api = useWorkshopApi()
  const harnesses = ref<HarnessMetaDto[]>([])
  const harnessError = ref(false)
  const loadHarnesses = async (): Promise<void> => {
    try {
      const res = await api.listHarnesses()
      harnesses.value = (res as unknown as { data?: { harnesses?: HarnessMetaDto[] } })?.data?.harnesses ?? []
      harnessError.value = false
    }
    catch {
      harnessError.value = true
    }
  }
  const harnessOk = computed(() => harnesses.value.filter(h => h.available !== false).length)

  const linesActive = computed(() => dcw.lines.filter(l => dcw.lineStateOf(l.id).active))
  const activeIds = computed(() => new Set(linesActive.value.map(l => l.id)))
  const lineNames = computed(() => Object.fromEntries(dcw.lines.map(l => [l.id, l.name])))
  const alarmCount = computed(() => alarmCountOf(daq.alarms))
  const pending = computed(() => hitl.items.filter(item => requestTypeOf(item) === 'approval'
    && (!item.status || item.status === 'pending')
    && !(item.expiresAt && Date.parse(item.expiresAt) <= now.value)))
  const approvalCount = computed(() => hitl.snapshotLoaded ? pending.value.length : null)
  const writeRate = computed(() => {
    const total = dcw.controller.writesTotal
    return total > 0 ? Math.round(((total - dcw.controller.writesFailed) / total) * 1000) / 10 : null
  })

  // 与数采中心 useDaqFilters 一致，未开跑的产线和停用的点不报离线。
  function qualityIssue(n: DaqNodeView): DashboardIssue['reason'] | undefined {
    if (n.quality === 'bad' || n.quality === 'uncertain' || (n.lastError && n.quality !== 'stale')) return 'failed'
    const at = Date.parse(n.lastAt ?? '')
    const interval = n.intervalMs ?? daq.controller.defaultIntervalMs
    if (n.quality === 'stale' || now.value - at > Math.max(interval * 4, 12_000)) return 'stale'
    if (!Number.isFinite(at) || !Number.isFinite(n.value) || n.quality === 'offline' || n.state === 'offline') return 'offline'
  }
  const onlineIds = computed(() => new Set(daq.nodes.filter(n =>
    n.enabled && daq.controller.running && activeIds.value.has(n.lineId) && !qualityIssue(n),
  ).map(n => n.id)))
  const daqOnline = computed(() => onlineIds.value.size)
  const daqTotal = computed(() => daq.nodes.length)
  const issues = computed<DashboardIssue[]>(() => {
    if (!daq.controller.running) return []
    const unacked = new Set(daq.alarms.map(a => a.nodeId))
    const rows: DashboardIssue[] = []
    for (const node of daq.nodes) {
      if (!node.enabled || !activeIds.value.has(node.lineId)) continue
      const reason = qualityIssue(node) ?? (node.state === 'alarm' && !unacked.has(node.id) ? 'overLimit' : undefined)
      if (reason) rows.push({ node, reason })
    }
    return rows
  })

  // 单点模式只读取该点的工程量历史，保留服务端返回的实际聚合周期。
  const selection = ref('')
  const minutes = ref(15)
  const history = ref<DaqTsdbPoint[]>([])
  const bucketMs = ref(5000)
  const trendEnd = ref(0)
  const historyFailed = ref(false)
  const historyLoading = ref(false)
  const selectedNode = computed(() => daq.nodes.find(n => n.id === selection.value))
  let request = 0
  onBeforeUnmount(() => {
    ++request
  })

  async function loadTrend(): Promise<void> {
    const seq = ++request
    const id = selectedNode.value?.id
    if (!id) return
    const to = Date.now()
    const from = to - minutes.value * 60_000
    const bucket = minutes.value * 1000 / 3
    historyLoading.value = true
    try {
      const result = await apiFetch<{ points: DaqTsdbPoint[], bucketMs: number }>({
        base: '/api/workshop/daq',
        path: `/${encodeURIComponent(id)}/samples?from=${from}&to=${to}&bucketMs=${bucket}&limit=500`,
      })
      if (seq !== request || selectedNode.value?.id !== id) return
      history.value = result.points
      bucketMs.value = result.bucketMs
      trendEnd.value = to
      historyFailed.value = false
    }
    catch {
      if (seq === request) historyFailed.value = true
    }
    finally {
      if (seq === request) historyLoading.value = false
    }
  }

  function changeTrend(id: string, windowMinutes = minutes.value): void {
    selection.value = id
    minutes.value = windowMinutes
    history.value = []
    trendEnd.value = 0
    historyFailed.value = false
    historyLoading.value = false
    void loadTrend()
  }

  // 多通道仍使用 3 分钟的量程归一化快照。后台降频、数据过期或缺测均断线。
  const trendBuf = ref<Array<{ t: number, m: Record<string, number | null> }>>([])
  const trendNodes = computed(() => daq.nodes
    .filter(n => n.enabled && n.max > n.min && activeIds.value.has(n.lineId))
    .sort((a, b) => a.id.localeCompare(b.id))
    .slice(0, 4))

  function pushTrend(): void {
    now.value = Date.now()
    const m: Record<string, number | null> = {}
    for (const n of trendNodes.value) {
      m[n.id] = !daq.error && !dcw.error && n.value != null && onlineIds.value.has(n.id)
        ? Math.round(((n.value - n.min) / (n.max - n.min)) * 1000) / 10
        : null
    }
    trendBuf.value = trendBuf.value.filter(p => p.t > now.value - 180_000)
    const last = trendBuf.value.at(-1)
    if (last && now.value - last.t > 10_000) trendBuf.value.push({ t: last.t + 5000, m: {} })
    trendBuf.value.push({ t: now.value, m })

    if (!selectedNode.value && selection.value !== 'compare') {
      const first = daq.nodes.find(n => onlineIds.value.has(n.id)) ?? daq.nodes.find(n => n.lastAt) ?? daq.nodes[0]
      if (first) changeTrend(first.id)
    }
    else if (!historyLoading.value) void loadTrend()
  }

  const trendHasData = computed(() => selectedNode.value
    ? history.value.some(p => Number.isFinite(p.value ?? p.avg))
    : trendBuf.value.some(p => trendNodes.value.some(n => typeof p.m[n.id] === 'number')))

  const lineCards = computed(() => dcw.lines.map((l) => {
    const st = dcw.lineStateOf(l.id)
    const nodes = daq.nodes.filter(n => n.lineId === l.id)
    const ids = new Set(nodes.map(n => n.id))
    const alarm = daq.alarms.find(a => ids.has(a.nodeId))
    const approval = pending.value.find(a => a.lineId === l.id || (a.nodeId && dcw.nodeById(a.nodeId)?.lineId === l.id))
    const issue = issues.value.find(i => i.node.lineId === l.id)
    const latest = nodes.reduce((max, n) => Math.max(max, Date.parse(n.lastAt ?? '') || 0), 0)
    return {
      id: l.id,
      name: l.name,
      active: st.active,
      product: st.productName,
      recipe: st.recipeName,
      runId: st.runId,
      tagged: st.taggedSamples,
      dcwCount: dcw.nodes.filter(n => n.lineId === l.id).length,
      daqCount: daq.loaded ? nodes.length : null,
      online: daq.loaded ? nodes.filter(n => onlineIds.value.has(n.id)).length : null,
      latest,
      alarm,
      approval,
      issue,
      attention: Boolean(alarm || approval || issue),
    }
  }))
  const fleetSorted = computed(() => [...lineCards.value].sort((a, b) =>
    Number(b.attention) - Number(a.attention) || Number(b.active) - Number(a.active)
    || b.tagged - a.tagged || a.name.localeCompare(b.name)))
  const fleetShown = computed(() => fleetSorted.value.slice(0, 8))
  const fleetOverflow = computed(() => Math.max(lineCards.value.length - 8, 0))

  return {
    daq, dcw, hitl, hitlGo, pending, approvalCount, issues, lineNames,
    pal, isDark, harnesses, harnessOk, harnessError, loadHarnesses,
    linesActive, daqOnline, daqTotal, alarmCount, writeRate,
    selection, selectedNode, changeTrend, minutes, loadTrend, history, bucketMs, trendEnd, historyFailed, historyLoading,
    trendNodes, trendBuf, trendHasData, pushTrend,
    lineCards, fleetShown, fleetOverflow,
  }
}

export type DashboardData = ReturnType<typeof useDashboardData>
export type DashboardFleetLine = DashboardData['lineCards']['value'][number]
