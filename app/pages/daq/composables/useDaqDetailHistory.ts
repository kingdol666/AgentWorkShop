import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch, type ComputedRef } from 'vue'
import { useDaqStream, type DaqNodeLive, type DaqTsdbPoint } from '@/app/composables/workshop/useDaqStream'

/**
 * 历史(时序库)与 live 趋势 —— 两张画布 + 拉取节拍 + resize/可见性补绘。
 *
 * 画布 DOM 由子组件渲染(defineModel 反写),绘制指令与定时器留在本 composable:
 * 这是「一个画布一个 ref 所有者」的唯一副本,子组件只负责把 <canvas> 挂上去。
 * 拉取间隔、后台降频与重挂定时器的语义与原页面逐字一致。
 */
export function useDaqDetailHistory(nodeId: ComputedRef<string>, node: ComputedRef<DaqNodeLive | null>) {
  const { t } = useI18n()
  const daq = useDaqStream()

  /** 历史点 = 数采时序点(直接用 DaqTsdbPoint:手写副本漏了 state/cnt,模板取值即报错) */
  type ChartRow = DaqTsdbPoint
  const historyPoints = ref<ChartRow[]>([])
  const bucketMs = ref<number>(15000)
  const effectiveBucketMs = ref(0)
  const histLoading = ref(false)
  const histError = ref('')
  const BUCKETS = computed(() => [
    { label: t('daqDetail.bucket1s'), ms: 1000 },
    { label: t('daqDetail.bucket5s'), ms: 5000 },
    { label: t('daqDetail.bucket15s'), ms: 15000 },
    { label: t('daqDetail.bucket30s'), ms: 30000 },
    { label: t('daqDetail.bucket60s'), ms: 60000 },
  ])
  let historyRequest = 0
  let disposed = false

  async function loadHistory(): Promise<void> {
    if (disposed) return
    const request = ++historyRequest
    const id = nodeId.value
    const bucket = bucketMs.value
    histError.value = ''
    histLoading.value = Boolean(id)
    if (!id) return

    const isCurrent = () => !disposed && request === historyRequest && id === nodeId.value && bucket === bucketMs.value
    try {
      const window = await daq.sampleWindowOf(id, {
        toMs: Date.now(),
        bucketMs: bucket || undefined,
        limit: 400,
      })
      // 时序库契约:时间正序(ASC,queryTagged 同款);图表直接绘制
      if (isCurrent()) {
        effectiveBucketMs.value = window.bucketMs
        historyPoints.value = window.points
      }
    }
    catch (err) {
      if (isCurrent()) histError.value = apiErrorMessage(err)
    }
    finally {
      if (isCurrent()) {
        histLoading.value = false
        // Wait for the canvas to become visible after the first non-empty result.
        await nextTick()
        if (isCurrent()) drawChart()
      }
    }
  }

  const chartCanvas = ref<HTMLCanvasElement | null>(null)
  function drawChart(): void {
    const cv = chartCanvas.value
    if (!cv) return
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const w = cv.clientWidth
    const h = cv.clientHeight
    if (cv.width !== w * dpr || cv.height !== h * dpr) {
      cv.width = w * dpr
      cv.height = h * dpr
    }
    const ctx = cv.getContext('2d')
    if (!ctx) return
    const style = getComputedStyle(cv)
    const inkColor = style.getPropertyValue('--ink-soft').trim() || '#637382'
    const trendColor = style.getPropertyValue('--accent').trim() || '#08776e'
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, w, h)
    for (let i = 1; i < 4; i++) {
      ctx.strokeStyle = style.getPropertyValue('--line').trim() || '#dae2ea'
      ctx.beginPath()
      ctx.moveTo(0, (h / 4) * i)
      ctx.lineTo(w, (h / 4) * i)
      ctx.stroke()
    }
    const rows = historyPoints.value
    if (!rows.length) return
    const values = rows.map(row => row.value ?? row.avg)
    const valid = values.filter((v): v is number => v != null && Number.isFinite(v))
    if (!valid.length) return
    const lo = Math.min(...valid)
    const hi = Math.max(...valid)
    const span = hi - lo
    ctx.font = '12px monospace'
    ctx.fillStyle = inkColor
    ctx.fillText(hi.toFixed(2), 4, 13)
    if (span) ctx.fillText(lo.toFixed(2), 4, h - 5)
    ctx.strokeStyle = trendColor
    ctx.lineWidth = 1.8
    ctx.beginPath()
    const start = rows[0]!.at
    const duration = rows[rows.length - 1]!.at - start
    const sampleMs = node.value?.intervalMs ?? daq.controller.defaultIntervalMs ?? 0
    const maxGap = 1.5 * Math.max(effectiveBucketMs.value, sampleMs)
    const isolated: Array<[number, number]> = []
    // A one-second bucket cannot make a two-second sensor sample more often.
    function connected(i: number): boolean {
      return i > 0 && i < rows.length && Number.isFinite(values[i - 1]) && Number.isFinite(values[i])
        && rows[i]!.at - rows[i - 1]!.at <= maxGap
    }
    rows.forEach((r, i) => {
      const v = values[i]
      if (v == null || !Number.isFinite(v)) return
      const x = duration > 0 ? 4 + ((r.at - start) / duration) * (w - 8) : w / 2
      const y = span ? h - ((v - lo) / span) * (h - 38) - 19 : h / 2
      if (connected(i)) ctx.lineTo(x, y)
      else if (connected(i + 1)) ctx.moveTo(x, y)
      else isolated.push([x, y])
    })
    ctx.stroke()
    ctx.fillStyle = trendColor
    for (const [x, y] of isolated) {
      ctx.beginPath()
      ctx.arc(x, y, 2.5, 0, 2 * Math.PI)
      ctx.fill()
    }
  }

  /** live 趋势(WS hist 环形缓冲;独立小画布,与历史图互补)。
   *  绘制门控:hist 未变化跳过重绘;后台标签页暂停;容器 resize 后补绘(免错位模糊)。 */
  const liveCanvas = ref<HTMLCanvasElement | null>(null)
  let uiTimer: ReturnType<typeof setInterval> | null = null
  let liveSig = ''
  function drawLive(): void {
    const cv = liveCanvas.value
    const n = node.value
    if (!cv || !n || n.hist.length < 2) {
      liveSig = ''
      return
    }
    const sig = `${n.id}:${n.lastAt}:${n.hist.length}:${n.hist[n.hist.length - 1]}:${n.hist[0]}`
    if (sig === liveSig) return
    liveSig = sig
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const w = cv.clientWidth
    const h = cv.clientHeight
    if (cv.width !== w * dpr || cv.height !== h * dpr) {
      cv.width = w * dpr
      cv.height = h * dpr
    }
    const ctx = cv.getContext('2d')
    if (!ctx) return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, w, h)
    const hi = Math.max(...n.hist)
    const lo = Math.min(...n.hist)
    const span = hi - lo
    ctx.strokeStyle = getComputedStyle(cv).getPropertyValue('--accent').trim() || '#08776e'
    ctx.lineWidth = 1.5
    ctx.beginPath()
    n.hist.forEach((v, i) => {
      const x = (i / (n.hist.length - 1)) * w
      const y = span ? h - ((v - lo) / span) * (h - 6) - 3 : h / 2
      if (i === 0) ctx.moveTo(x, y)
      else ctx.lineTo(x, y)
    })
    ctx.stroke()
  }
  /** resize 后历史图与 live 图都需补绘(尺寸变化不触发数据变化,原实现会错位) */
  let resizeObs: ResizeObserver | null = null
  function observeCharts() {
    resizeObs?.disconnect()
    if (liveCanvas.value) resizeObs?.observe(liveCanvas.value as unknown as Element)
    if (chartCanvas.value) resizeObs?.observe(chartCanvas.value as unknown as Element)
  }
  // The detail grid may mount after the first REST snapshot.
  watch([liveCanvas, chartCanvas], observeCharts, { flush: 'post' })
  let liveHidden = false
  function onVisChange(): void {
    liveHidden = document.hidden
    if (!liveHidden) {
      drawLive()
      // 后台期间暂停的自动刷新在回到前台时立即补一次拉取(免等待下一个节拍)
      if (effectiveRefreshMs.value) void loadHistory()
    }
  }

  // ---------- 趋势图自动刷新(时序库拉取展示间隔;与采集/WS 下发三个节拍互相独立) ----------
  /** 用户覆盖值(ms;0 = 跟随服务端 daq.query.displayIntervalMs) */
  const refreshOverrideMs = ref<number>(0)
  /** 实际生效的拉取间隔:用户覆盖优先,否则取服务端缺省;统一下钳到服务端下限 */
  const effectiveRefreshMs = computed(() => {
    const min = daq.controller.minQueryDisplayIntervalMs ?? 500
    const base = refreshOverrideMs.value > 0 ? refreshOverrideMs.value : (daq.controller.queryDisplayIntervalMs ?? 0)
    return base > 0 ? Math.max(min, base) : 0
  })
  let histTimer: ReturnType<typeof setInterval> | null = null
  /** 重挂拉取定时器:间隔变化(用户改值/服务端配置热更)即刻生效 */
  function armHistTimer(): void {
    if (histTimer) {
      clearInterval(histTimer)
      histTimer = null
    }
    const ms = effectiveRefreshMs.value
    if (!import.meta.client || !ms) return
    histTimer = setInterval(() => {
      // 后台标签页不查库(省时序库连接);上一拍未结束则跳过(防堆积)
      if (document.hidden || histLoading.value) return
      void loadHistory()
    }, ms)
  }
  onMounted(() => {
    void loadHistory()
    // live 趋势重绘循环(仅浏览器;SSR 安全;绘制由 liveSig 门控,数据未变零开销)
    uiTimer = setInterval(() => {
      if (!liveHidden) drawLive()
    }, 800)
    document.addEventListener('visibilitychange', onVisChange)
    if (typeof ResizeObserver !== 'undefined') {
      resizeObs = new ResizeObserver(() => {
        liveSig = ''
        drawLive()
        drawChart()
      })
      observeCharts()
    }
    armHistTimer()
  })
  onBeforeUnmount(() => {
    disposed = true
    histLoading.value = false
    if (uiTimer) clearInterval(uiTimer)
    if (histTimer) clearInterval(histTimer)
    document.removeEventListener('visibilitychange', onVisChange)
    resizeObs?.disconnect()
    resizeObs = null
  })

  watch([nodeId, bucketMs], () => {
    historyPoints.value = []
    effectiveBucketMs.value = 0
    void loadHistory()
  })
  watch(effectiveRefreshMs, () => armHistTimer())

  return { historyPoints, bucketMs, effectiveBucketMs, histLoading, histError, BUCKETS, loadHistory, chartCanvas, liveCanvas, refreshOverrideMs }
}
