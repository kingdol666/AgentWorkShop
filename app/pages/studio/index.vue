<template>
  <div class="studio-page">
    <header class="aw-page-head studio-head">
      <div>
        <h1>{{ $t('menu.studio') }}</h1>
      </div>
      <NuxtLink
        to="/studio/board"
        class="pill-btn boardLink"
        data-test="studio-board-link"
      >
        {{ $t('studio.boardLink') }}
      </NuxtLink>
    </header>

    <div class="studio">
      <!-- 左栏:数据源 + 我的图表 -->
      <aside class="col left">
        <div class="card grow">
          <h3 class="sec">
            {{ $t('studio.sources') }}
          </h3>
          <select
            v-model="lineId"
            class="input w"
            :aria-label="$t('studio.sources')"
            data-test="studio-line"
            @change="loadNodes"
          >
            <option value="">
              {{ $t('data.line.any') }}
            </option>
            <option
              v-for="l in lines"
              :key="l.id"
              :value="l.id"
            >
              {{ l.name }}
            </option>
          </select>
          <div
            class="nodeList"
            data-test="studio-nodes"
          >
            <div
              v-for="n in nodes"
              :key="n.id"
              class="nodeRow"
              :title="$t('studio.dblClickAdd')"
              @dblclick="addY(n)"
            >
              <span class="nName">{{ n.name }}</span>
              <span
                v-if="n.unit"
                class="unit"
              >{{ n.unit }}</span>
              <button
                v-if="!isY(n.id)"
                type="button"
                class="miniAdd"
                @click.stop="addY(n)"
              >
                +Y
              </button>
            </div>
            <p
              v-if="!nodes.length"
              class="empty"
            >
              {{ $t('studio.pickLine') }}
            </p>
          </div>
        </div>
        <div class="card">
          <h3 class="sec">
            {{ $t('studio.myCharts') }}
          </h3>
          <div
            v-for="ch in charts"
            :key="ch.id"
            class="chartRow"
          >
            <button
              type="button"
              class="chartOpen"
              data-test="studio-chart-row"
              @click="loadChart(ch)"
            >
              <span class="nName">{{ ch.title }}</span>
              <span class="unit">{{ ch.vizType }} v{{ ch.version }}</span>
            </button>
            <!-- 删除已保存图表不可逆:二次确认(交互宪法 §2-1) -->
            <a-popconfirm
              :title="$t('studio.deleteChartConfirm', { name: ch.title })"
              :ok-text="$t('common.delete')"
              :cancel-text="$t('common.cancel')"
              :ok-button-props="{ danger: true }"
              placement="left"
              @confirm.stop="removeChart(ch.id)"
            >
              <button
                type="button"
                class="miniAdd danger"
                :aria-label="`${$t('common.delete')}: ${ch.title}`"
                @click.stop
              >
                ✕
              </button>
            </a-popconfirm>
          </div>
          <p
            v-if="!charts.length"
            class="empty"
          >
            {{ $t('studio.noCharts') }}
          </p>
        </div>
      </aside>

      <!-- 中栏:画廊 + 画布 -->
      <main class="col mid">
        <div class="card">
          <div class="row">
            <div
              class="gallery"
              data-test="studio-gallery"
            >
              <button
                v-for="vt in VIZ_TYPES"
                :key="vt"
                type="button"
                class="vizBtn"
                :class="{ on: vizType === vt, dim: !typeAvailable(vt) }"
                :aria-pressed="vizType === vt"
                :disabled="Boolean(pipelineOption)"
                :title="pipelineOption ? $t('studio.pipelineSnapshot') : vizLabels[vt]"
                @click="vizType = vt"
              >
                {{ vizLabels[vt] }}
              </button>
            </div>
          </div>
          <div class="queryFilters">
            <div class="queryField">
              <label
                class="lbl"
                for="studio-window"
              >{{ $t('data.mirror.window') }}</label>
              <select
                id="studio-window"
                v-model="preset"
                class="input"
              >
                <option value="15">
                  {{ $t('data.mirror.last15') }}
                </option>
                <option value="60">
                  {{ $t('data.mirror.last60') }}
                </option>
                <option value="240">
                  {{ $t('data.mirror.last240') }}
                </option>
              </select>
            </div>
            <div class="queryField">
              <label
                class="lbl"
                for="studio-run"
              >{{ $t('studio.runFilter') }}</label>
              <select
                id="studio-run"
                v-model="runId"
                class="input"
                data-test="studio-run"
              >
                <option value="">
                  {{ $t('studio.noRun') }}
                </option>
                <option
                  v-for="r in runs"
                  :key="r.id"
                  :value="r.id"
                >
                  {{ r.id }} · {{ r.outcome }}
                </option>
              </select>
            </div>
            <div class="queryField">
              <label
                class="lbl"
                for="studio-aggregation"
              >{{ $t('data.mirror.agg') }}</label>
              <select
                id="studio-aggregation"
                v-model="agg"
                class="input"
              >
                <option value="avg">
                  {{ $t('data.mirror.aggAvg') }}
                </option>
                <option value="min">
                  {{ $t('data.mirror.aggMin') }}
                </option>
                <option value="max">
                  {{ $t('data.mirror.aggMax') }}
                </option>
              </select>
            </div>
          </div>
          <div class="row queryActions">
            <button
              class="pill-btn primary"
              data-test="studio-query"
              :disabled="!yNodes.length || querying"
              @click="doQuery"
            >
              {{ querying ? $t('data.mirror.querying') : $t('data.mirror.query') }}
            </button>
            <button
              class="pill-btn"
              data-test="studio-agent-prompt"
              :disabled="!series.length"
              @click="agentPromptOpen = true"
            >
              {{ $t('studio.agentPrompt') }}
            </button>
          </div>
          <p
            v-if="error"
            class="err"
          >
            {{ error }}
          </p>
        </div>

        <section
          class="card canvasCard"
          :aria-label="$t('menu.studio')"
          :aria-busy="querying"
        >
          <ClientOnly>
            <AwChart
              v-if="pipelineOption"
              :key="'pipeline-' + pipelineKey"
              :option="pipelineOption"
              height="var(--studio-chart-height)"
            />
            <AwChart
              v-else-if="chartOption && vizType !== 'table' && vizType !== 'kpi'"
              :option="chartOption"
              height="var(--studio-chart-height)"
            />
          </ClientOnly>
          <div
            v-if="pipelineOption"
            class="snapBadge"
          >
            {{ $t('studio.pipelineSnapshot') }}
          </div>
          <div
            v-if="vizType === 'kpi' && series.length"
            class="kpiRow"
          >
            <div
              v-for="s in series"
              :key="s.nodeId"
              class="kpi"
            >
              <span class="kName">{{ s.name }}</span>
              <span class="kVal">{{ kpiOf(s) }}<i class="unit">{{ s.unit }}</i></span>
            </div>
          </div>
          <div
            v-if="vizType === 'table' && series.length"
            class="tblWrap"
          >
            <table class="tbl">
              <thead>
                <tr>
                  <th>{{ $t('data.mirror.time') }}</th><th
                    v-for="s in series"
                    :key="s.nodeId"
                  >
                    {{ s.name }}
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="r in tableRows"
                  :key="r.at"
                >
                  <td class="mono">
                    {{ r.time }}
                  </td>
                  <td
                    v-for="s in series"
                    :key="s.nodeId"
                    class="mono"
                  >
                    {{ r.cells[s.nodeId] ?? '' }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <p
            v-if="!series.length && !querying && !pipelineOption"
            class="empty big"
          >
            {{ $t('studio.canvasEmpty') }}
          </p>
        </section>
      </main>

      <!-- 右栏:字段井 + golden + 保存 -->
      <aside class="col right">
        <div class="card">
          <h3 class="sec">
            {{ $t('studio.yWell') }}
          </h3>
          <div
            class="well"
            data-test="studio-y-well"
          >
            <span
              v-for="y in yNodes"
              :key="y.nodeId"
              class="chip"
            >
              <b class="axis">{{ y.axis }}</b>
              {{ y.name }}
              <button
                class="axisBtn"
                :title="$t('studio.toggleAxis')"
                @click="toggleAxis(y.nodeId)"
              >⇄</button>
              <button
                class="axisBtn"
                @click="removeY(y.nodeId)"
              >✕</button>
            </span>
            <span
              v-if="!yNodes.length"
              class="empty"
            >{{ $t('studio.yEmpty') }}</span>
          </div>
          <h3 class="sec">
            {{ $t('studio.refWell') }}
          </h3>
          <div class="well">
            <span
              v-for="(r, i) in refLines"
              :key="i"
              class="chip"
            >
              {{ r.label }} {{ r.value }}
              <button
                class="axisBtn"
                @click="refLines.splice(i, 1)"
              >✕</button>
            </span>
            <span
              v-if="!refLines.length"
              class="empty"
            >{{ $t('studio.refEmpty') }}</span>
          </div>
          <div class="row">
            <input
              v-model="refValue"
              type="number"
              class="input numIn"
              :placeholder="$t('studio.refValue')"
            >
            <button
              class="pill-btn"
              @click="addRefFromNodeRange"
            >
              {{ $t('studio.refFromTemplate') }}
            </button>
          </div>
        </div>

        <div class="card">
          <h3 class="sec">
            {{ $t('studio.golden') }}
          </h3>
          <p class="hint">
            {{ $t('studio.goldenHint') }}
          </p>
          <div
            v-for="y in yNodes"
            :key="y.nodeId"
            class="row goldenRow"
          >
            <span class="nName">{{ y.name }}</span>
            <button
              class="pill-btn"
              :disabled="!runId"
              @click="makeGolden(y.nodeId)"
            >
              {{ $t('studio.goldenMake') }}
            </button>
            <button
              class="pill-btn"
              @click="toggleGolden(y.nodeId)"
            >
              {{ goldenOn.has(y.nodeId) ? $t('studio.goldenHide') : $t('studio.goldenShow') }}
            </button>
            <button
              class="pill-btn"
              :disabled="!runId"
              @click="scoreDeviation(y.nodeId)"
            >
              {{ $t('studio.goldenScore') }}
            </button>
          </div>
          <p
            v-if="deviation"
            class="hint"
            data-test="studio-deviation"
          >
            {{ $t('studio.deviationScore', { score: deviation.score }) }}
          </p>
        </div>

        <div class="card">
          <h3 class="sec">
            {{ $t('studio.saveSection') }}
          </h3>
          <input
            v-model="title"
            class="input w"
            :placeholder="$t('studio.chartTitle')"
            data-test="studio-title"
          >
          <div class="row">
            <select
              v-model="visibility"
              class="input sel"
            >
              <option value="private">
                {{ $t('studio.visPrivate') }}
              </option>
              <option value="line">
                {{ $t('studio.visLine') }}
              </option>
            </select>
            <button
              class="pill-btn primary"
              data-test="studio-save"
              :disabled="!title.trim() || !series.length || Boolean(pipelineOption)"
              @click="saveChart"
            >
              {{ editingId ? $t('studio.update') : $t('studio.save') }}
            </button>
          </div>
          <p
            v-if="saveMsg"
            class="hint"
          >
            {{ saveMsg }}
          </p>
        </div>

        <!-- Agent 深度分析提示词(M3 差异化):当前查询组装成 daq_query 简报,可粘贴进 Channel -->
        <div
          v-if="agentPromptOpen"
          class="modalMask"
          @click.self="agentPromptOpen = false"
        >
          <div class="modal">
            <h3 class="sec">
              {{ $t('studio.promptTitle') }}
            </h3>
            <textarea
              readonly
              :value="agentPrompt"
              class="promptBox"
              data-test="studio-prompt-text"
            />
            <div class="row end">
              <button
                class="pill-btn"
                data-test="studio-prompt-copy"
                @click="copyPrompt"
              >
                {{ $t('studio.copy') }}
              </button>
              <button
                class="pill-btn"
                @click="agentPromptOpen = false"
              >
                {{ $t('data.mirror.cancel') }}
              </button>
            </div>
            <p
              v-if="copyMsg"
              class="hint"
            >
              {{ copyMsg }}
            </p>
          </div>
        </div>
      </aside>
    </div>
  </div>
</template>

<script setup lang="ts">
/**
 * EDA 工坊(plan1 M2 + E2 Trace Viewer):
 * 主交互 = inline 字段井(Y 轴井 L/R + 参考线井)+ 双击测点入图 + 图型画廊(Show Me:
 * kpi/table 单序列约束点亮);E2 = run 过滤 + golden 相位画像生成/叠加(0-100% 轴)/偏差分。
 * 取数永远走 /daq/query 按请求鉴权(图表只存查询参数快照,不代理数据 —— B4 铁律)。
 */
import { computed, onMounted, ref, shallowRef, watch } from 'vue'
import type { EChartsOption } from 'echarts'
import { apiFetch } from '@/app/composables/workshop/apiClient'
import { apiErrorMessage } from '@/app/utils/api-error'
import { buildTrendOption, type TrendGoldenBin as GoldenBin, type TrendSeries as Series, type TrendYEntry as YEntry, type TrendRefLine as RefLine } from '@/app/utils/chart-trend'
import { buildPipelineOption, type PipelineConfig, type PipelineRow } from '@/app/utils/chart-pipeline'

const VIZ_TYPES = ['trend', 'bar', 'scatter', 'kpi', 'table', 'histogram'] as const
type VizType = typeof VIZ_TYPES[number]

interface LineLite { id: string, name: string }
interface DaqNodeLite { id: string, name: string, unit: string, lineId: string, min?: number, max?: number }
interface ChartRow { id: string, title: string, vizType: VizType | 'pipeline', datasource: Record<string, unknown>, encoding: Record<string, unknown>, options: Record<string, unknown>, lineId: string | null, visibility: string, version: number }
interface RunRow { id: string, outcome: string, startedAt: string, endedAt: string | null }

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const agentPromptOpen = ref(false)
const copyMsg = ref('')
const agentPrompt = computed(() => {
  const nodes = yNodes.value.map(y => `${y.name}(${y.nodeId})`).join('、')
  const run = runId.value ? `、批次 ${runId.value}` : ''
  const last = series.value.at(-1)
  const tail = last ? `。最新读数 ${last.points.at(-1)?.v ?? '-'}${last.unit}(时间窗 ${new Date((last.points[0]?.at ?? 0)).toISOString().slice(0, 16)} 起)` : ''
  return `请用 daq_query 分析:产线 ${lineId.value || '(未选)'} 的 ${nodes}${run},窗口 ${preset.value} 分钟、聚合 ${agg.value}。请结合历史窗口给出趋势判读与建议${tail}`
})
function copyPrompt(): void {
  navigator.clipboard?.writeText(agentPrompt.value).then(() => {
    copyMsg.value = t('studio.copied')
  }).catch(() => {
    copyMsg.value = ''
  })
}
const vizLabels = computed(() => ({
  trend: t('studio.viz.trend'),
  bar: t('studio.viz.bar'),
  scatter: t('studio.viz.scatter'),
  kpi: t('studio.viz.kpi'),
  table: t('studio.viz.table'),
  histogram: t('studio.viz.histogram'),
}))
const lines = ref<LineLite[]>([])
const nodes = ref<DaqNodeLite[]>([])
const lineId = ref('')
const charts = ref<ChartRow[]>([])
const runs = ref<RunRow[]>([])
const yNodes = ref<YEntry[]>([])
const refLines = ref<RefLine[]>([])
const refValue = ref<number | string>('')
const vizType = ref<VizType>('trend')
const preset = ref('60')
const runId = ref('')
const agg = ref<'avg' | 'min' | 'max'>('avg')
const querying = ref(false)
const error = ref('')
const series = ref<Series[]>([])
const pipelineOption = shallowRef<EChartsOption | null>(null)
const pipelineKey = ref(0)
const goldenOn = ref(new Set<string>())
const goldenCache = ref(new Map<string, GoldenBin[]>())
const deviation = ref<{ score: number } | null>(null)
const title = ref('')
const visibility = ref<'private' | 'line'>('private')
const editingId = ref('')
const saveMsg = ref('')

const isY = (id: string) => yNodes.value.some(y => y.nodeId === id)
const typeAvailable = (vt: VizType) => (vt === 'kpi' || vt === 'table' ? series.value.length > 0 : yNodes.value.length > 0)

function addY(n: DaqNodeLite): void {
  if (isY(n.id)) return
  if (yNodes.value.length >= 8) {
    error.value = t('studio.yMax')
    return
  }
  yNodes.value.push({ nodeId: n.id, name: n.name, unit: n.unit, axis: yNodes.value.length === 0 ? 'L' : 'R' })
  goldenOn.value.delete(n.id)
}
function removeY(id: string): void {
  yNodes.value = yNodes.value.filter(y => y.nodeId !== id)
}
function toggleAxis(id: string): void {
  const y = yNodes.value.find(x => x.nodeId === id)
  if (y) y.axis = y.axis === 'L' ? 'R' : 'L'
}
function addRefFromNodeRange(): void {
  const v = Number(refValue.value)
  if (Number.isFinite(v) && v !== 0) {
    refLines.value.push({ value: v, label: 'ref' })
    refValue.value = ''
    return
  }
  const n = nodes.value.find(x => isY(x.id))
  if (n?.max != null) refLines.value.push({ value: Number(n.max), label: t('studio.maxRef') })
}
function kpiOf(s: Series): string {
  const last = s.points.at(-1)?.v
  return last == null ? '-' : String(Number(last.toFixed(3)))
}

const tableRows = computed(() => {
  const ats = new Set<number>()
  for (const s of series.value) for (const p of s.points) ats.add(p.at)
  return [...ats].sort((a, b) => b - a).slice(0, 200).map((at) => {
    const cells: Record<string, string> = {}
    for (const s of series.value) {
      const p = s.points.find(x => x.at === at)
      cells[s.nodeId] = p ? String(p.v) : ''
    }
    return { at, time: new Date(at).toISOString().slice(5, 19).replace('T', ' '), cells }
  })
})

const chartOption = computed(() => {
  if (!series.value.length) return null
  // 趋势线走共享构建器(F2:与看板卡单一实现 —— 双轴/golden/参考线/防重叠语义只此一份)
  if (vizType.value === 'trend') {
    return buildTrendOption({ series: series.value, refLines: refLines.value, golden: { cache: goldenCache.value, on: goldenOn.value } })
  }
  const units: string[] = []
  for (const s of series.value) if (s.unit && !units.includes(s.unit)) units.push(s.unit)
  const axisOf = (u: string) => Math.min(units.indexOf(u), 1)
  const yAxes = [0, 1].slice(0, Math.max(1, Math.min(units.length, 2))).map(i => ({ type: 'value' as const, name: units[i] ?? '', scale: true }))
  const seriesOut: Record<string, unknown>[] = []
  if (vizType.value === 'bar') {
    seriesOut.push(...series.value.map(s => ({
      name: s.name, type: 'bar', yAxisIndex: axisOf(s.unit),
      data: s.points.map(p => [p.at, p.v]), barMaxWidth: 24,
    })))
  }
  else if (vizType.value === 'scatter') {
    seriesOut.push(...series.value.map(s => ({
      name: s.name, type: 'scatter', yAxisIndex: axisOf(s.unit),
      symbolSize: 5, data: s.points.map(p => [p.at, p.v]),
    })))
  }
  else if (vizType.value === 'histogram') {
    for (const s of series.value) {
      const vals = s.points.map(p => p.v)
      if (!vals.length) continue
      const min = Math.min(...vals)
      const max = Math.max(...vals)
      const k = 20
      const w = (max - min) / k || 1
      const bins = Array.from({ length: k }, () => 0)
      for (const v of vals) bins[Math.min(k - 1, Math.floor((v - min) / w))]! += 1
      seriesOut.push({
        name: s.name, type: 'bar', yAxisIndex: 0, barCategoryGap: '0%',
        data: bins.map((c, i) => [Number((min + i * w).toFixed(3)), c]),
        tooltip: { formatter: (p: { dataIndex: number }) => `[${(min + p.dataIndex * w).toFixed(2)}, ${(min + (p.dataIndex + 1) * w).toFixed(2)}) : ${bins[p.dataIndex]}` },
      })
    }
  }
  return {
    tooltip: { trigger: 'axis' },
    legend: { type: 'scroll' },
    grid: { left: 56, right: units.length > 1 ? 56 : 24, top: 32, bottom: 64 },
    xAxis: [{ type: 'time', axisLabel: { hideOverlap: true } }],
    yAxis: yAxes,
    dataZoom: [{ type: 'inside' }, { type: 'slider', height: 16, bottom: 10 }],
    toolbox: { right: 8, top: 0, feature: { saveAsImage: { title: 'PNG' } } },
    series: seriesOut,
  } as EChartsOption
})

async function doQuery(): Promise<void> {
  pipelineOption.value = null
  querying.value = true
  error.value = ''
  try {
    const run = runs.value.find(r => r.id === runId.value)
    const to = run?.endedAt ? Date.parse(run.endedAt) : Date.now()
    const from = run ? Date.parse(run.startedAt) : to - (Number(preset.value) || 60) * 60_000
    const p = new URLSearchParams()
    if (lineId.value) p.set('line_id', lineId.value)
    p.set('node_ids', yNodes.value.map(y => y.nodeId).join(','))
    p.set('from', String(from))
    p.set('to', String(to))
    p.set('agg', agg.value)
    if (runId.value) p.set('run_id', runId.value)
    const r = await apiFetch<{ series: Series[] }>({ base: `/api/workshop/daq/query?${p.toString()}`, retries: 0 })
    series.value = r.series ?? []
    goldenOn.value = new Set([...goldenOn.value].filter(id => yNodes.value.some(y => y.nodeId === id)))
  }
  catch (e) {
    error.value = apiErrorMessage(e)
  }
  finally {
    querying.value = false
  }
}

async function makeGolden(nodeId: string): Promise<void> {
  if (!runId.value) return
  try {
    await apiFetch({ base: '/api/workshop/eda/golden', init: { method: 'POST', body: JSON.stringify({ run_id: runId.value, node_id: nodeId }) } })
    saveMsg.value = t('studio.goldenMade', { node: yNodes.value.find(y => y.nodeId === nodeId)?.name ?? nodeId })
  }
  catch (e) {
    error.value = apiErrorMessage(e)
  }
}

async function toggleGolden(nodeId: string): Promise<void> {
  if (goldenOn.value.has(nodeId)) {
    goldenOn.value.delete(nodeId)
    goldenOn.value = new Set(goldenOn.value)
    return
  }
  try {
    // golden 按 recipe+node 键:run 台账行携带 recipeId,先取 run 的配方再取画像
    const runsR = await apiFetch<{ runs: Array<{ id: string, recipeId: string }> }>({ base: `/api/workshop/eda/runs?limit=50` })
    const recipeId = (runsR.runs ?? []).find(r => r.id === runId.value)?.recipeId
    if (!recipeId) {
      error.value = t('studio.noRecipe')
      return
    }
    const g = await apiFetch<{ golden: { profile: GoldenBin[] } }>({ base: `/api/workshop/eda/golden/single?recipe_id=${encodeURIComponent(recipeId)}&node_id=${encodeURIComponent(nodeId)}` })
    goldenCache.value.set(nodeId, g.golden.profile)
    goldenOn.value.add(nodeId)
    goldenOn.value = new Set(goldenOn.value)
  }
  catch (e) {
    error.value = apiErrorMessage(e)
  }
}

async function scoreDeviation(nodeId: string): Promise<void> {
  if (!runId.value) return
  try {
    deviation.value = await apiFetch<{ score: number }>({ base: `/api/workshop/eda/golden/deviation?run_id=${encodeURIComponent(runId.value)}&node_id=${encodeURIComponent(nodeId)}` })
  }
  catch (e) {
    error.value = apiErrorMessage(e)
  }
}

function currentChartPayload(): Record<string, unknown> {
  return {
    title: title.value.trim(),
    viz_type: vizType.value,
    datasource: { lineId: lineId.value || null, nodeIds: yNodes.value.map(y => y.nodeId), runId: runId.value || null, preset: preset.value, agg: agg.value },
    encoding: { y: yNodes.value, refLines: refLines.value, golden: [...goldenOn.value] },
    options: {},
    line_id: lineId.value || null,
    visibility: visibility.value,
  }
}

async function saveChart(): Promise<void> {
  saveMsg.value = ''
  try {
    const payload = currentChartPayload()
    if (editingId.value) {
      const r = await apiFetch<{ chart: ChartRow }>({ base: `/api/workshop/eda/charts/${editingId.value}`, init: { method: 'PATCH', body: JSON.stringify(payload) } })
      saveMsg.value = t('studio.savedV', { v: r.chart.version })
    }
    else {
      const r = await apiFetch<{ chart: ChartRow }>({ base: '/api/workshop/eda/charts', init: { method: 'POST', body: JSON.stringify(payload) } })
      editingId.value = r.chart.id
      saveMsg.value = t('studio.savedV', { v: r.chart.version })
    }
    await loadCharts()
  }
  catch (e) {
    error.value = apiErrorMessage(e)
  }
}

function loadChart(ch: ChartRow): void {
  title.value = ch.title
  const ds = ch.datasource as { lineId?: string, nodeIds?: string[], runId?: string | null, preset?: string, agg?: 'avg' | 'min' | 'max' }
  const snap = (ch.options as { pipeline?: { chartType?: string, cfg?: PipelineConfig, rows?: PipelineRow[] } } | undefined)?.pipeline
  if (ch.vizType === 'pipeline' && snap?.rows?.length) {
    // 管道快照只读:不进入 Studio 的可编辑图表状态,避免误 PATCH 覆盖快照。
    editingId.value = ''
    lineId.value = String((ch.datasource as { line_id?: string }).line_id ?? ds.lineId ?? '')
    visibility.value = (ch.visibility as 'private' | 'line') ?? 'private'
    pipelineOption.value = buildPipelineOption((snap.chartType ?? 'line') as never, (snap.cfg ?? {}) as PipelineConfig, snap.rows)
    pipelineKey.value += 1
    yNodes.value = []
    series.value = []
    return
  }
  editingId.value = ch.id
  pipelineOption.value = null
  vizType.value = ch.vizType as VizType
  lineId.value = ds.lineId ?? ''
  runId.value = ds.runId ?? ''
  preset.value = ds.preset ?? '60'
  agg.value = ds.agg ?? 'avg'
  visibility.value = (ch.visibility as 'private' | 'line') ?? 'private'
  const enc = ch.encoding as { y?: YEntry[], refLines?: RefLine[], golden?: string[] }
  yNodes.value = enc.y ?? []
  refLines.value = enc.refLines ?? []
  goldenOn.value = new Set(enc.golden ?? [])
  void loadNodes().then(doQuery)
}

async function removeChart(id: string): Promise<void> {
  try {
    await apiFetch({ base: `/api/workshop/eda/charts/${id}`, init: { method: 'DELETE' } })
    if (editingId.value === id) editingId.value = ''
    await loadCharts()
  }
  catch (e) {
    error.value = apiErrorMessage(e)
  }
}

async function loadNodes(): Promise<void> {
  const r = await apiFetch<{ nodes: DaqNodeLite[] }>({ base: '/api/workshop/daq', retries: 1 })
  nodes.value = (r.nodes ?? []).filter(n => !lineId.value || n.lineId === lineId.value)
}

async function loadCharts(): Promise<void> {
  const r = await apiFetch<{ charts: ChartRow[] }>({ base: '/api/workshop/eda/charts?mine=1', retries: 1 })
  charts.value = r.charts ?? []
}

onMounted(async () => {
  try {
    // M4 URL 状态:产线写进 ?line=,刷新/分享不丢上下文
    const qLine = typeof route.query.line === 'string' ? route.query.line : ''
    const [l, runsR] = await Promise.all([
      apiFetch<{ lines: LineLite[] }>({ base: '/api/workshop/dcw/lines', retries: 1 }),
      apiFetch<{ runs: RunRow[] }>({ base: '/api/workshop/eda/runs?limit=20', retries: 1 }),
    ])
    lines.value = l.lines ?? []
    runs.value = runsR.runs ?? []
    if (qLine && lines.value.some(x => x.id === qLine)) lineId.value = qLine
    else if (lines.value.length) lineId.value = lines.value[0]!.id
    await loadNodes()
    await loadCharts()
  }
  catch (e) {
    error.value = apiErrorMessage(e)
  }
})

watch(lineId, (v) => {
  router.replace({ query: { ...route.query, line: v || undefined } })
})
</script>

<style scoped>
.studio-page { min-width: 0; container: eda / inline-size; }
.studio-head { align-items: center; padding-bottom: 10px; margin-bottom: 12px; }
.studio-head::after { content: none; }
.studio {
  --studio-chart-height: clamp(340px, 55dvh, 540px);
  display: grid;
  grid-template-areas: 'sources chart inspector';
  grid-template-columns: minmax(175px, 0.75fr) minmax(0, 2.6fr) minmax(205px, 0.95fr);
  gap: var(--gap-block);
  align-items: start;
}
.col { display: flex; flex-direction: column; gap: 10px; min-width: 0; min-height: 0; }
.left { grid-area: sources; }
.mid { grid-area: chart; }
.right { grid-area: inspector; }
.queryFilters { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.4fr) minmax(0, 1fr); gap: 6px 8px; margin-top: 10px; }
.queryField { display: grid; gap: 4px; align-content: end; min-width: 0; }
.queryField .input { width: 100%; }
.queryActions { margin-top: 8px; }
.card { background: var(--surface-card); border: 1px solid var(--line); border-radius: var(--radius-panel); padding: 10px 12px; }
.card.grow { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.sec { font-size: 13px; font-weight: 600; margin: 0 0 8px; }
.row { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin-top: 6px; }
.lbl { font-size: 12px; color: var(--ink-soft); }
.input { min-height: 34px; max-width: 100%; border: 1px solid var(--line-strong); border-radius: var(--radius-control); padding: 4px 8px; background: var(--paper); color: var(--ink); font-size: 12px; }
.input.w { width: 100%; margin-bottom: 6px; }
.sel { max-width: 140px; }
.numIn { width: 90px; }
.nodeList { overflow: auto; flex: 1; min-height: 0; max-height: 48dvh; }
.nodeRow, .chartRow, .chartOpen { display: flex; gap: 6px; align-items: center; }
.nodeRow, .chartRow { width: 100%; border-radius: var(--radius-chip); }
.nodeRow { padding: 4px; cursor: grab; }
.chartRow { padding-inline-end: 4px; }
.chartOpen { flex: 1; min-width: 0; align-self: stretch; border: 0; border-radius: inherit; background: transparent; padding: 4px 0 4px 4px; cursor: pointer; text-align: left; }
.nodeRow:hover, .chartRow:hover { background: var(--hover-tint); }
.nName { font-size: 12px; color: var(--ink); flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.unit { font: 12px var(--font-mono); color: var(--ink-soft); }
.nodeRow .unit { max-width: 40%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.chartOpen .unit { flex-shrink: 0; }
.miniAdd { flex: 0 0 auto; border: 1px solid var(--line-strong); background: transparent; border-radius: var(--radius-chip); font-size: 11px; padding: 0 6px; cursor: pointer; }
.miniAdd.danger { color: var(--tone-danger-dot); border-color: color-mix(in srgb, var(--tone-danger-dot) 45%, transparent); }
.gallery { display: flex; gap: 4px; flex-wrap: wrap; }
.vizBtn { border: 1px solid var(--line-strong); background: transparent; border-radius: var(--radius-control); min-height: 30px; padding: 3px 10px; font-size: 12px; cursor: pointer; color: var(--ink-soft); touch-action: manipulation; }
.vizBtn.dim:not(.on) { color: var(--ink-faint); }
.vizBtn.on { border-color: var(--ink); background: var(--paper-tint); color: var(--ink); font-weight: 600; }
.vizBtn:disabled { cursor: not-allowed; }
@media (hover: hover) {
  .vizBtn:not(.on):not(:disabled):hover { background: var(--hover-tint); }
}
@media (max-width: 900px) {
  .gallery { gap: 8px; }
  .vizBtn { min-width: 44px; min-height: 44px; }
}
.canvasCard { position: relative; min-height: var(--studio-chart-height); }
.snapBadge { position: absolute; top: 10px; right: 14px; z-index: 2; font-size: 11px; color: var(--ink-soft); border: 1px solid var(--line); border-radius: 999px; padding: 2px 9px; background: var(--paper-raised); }
.well { display: flex; flex-wrap: wrap; gap: 4px; margin-bottom: 8px; min-height: 26px; }
.chip { display: inline-flex; gap: 4px; align-items: center; border: 1px solid var(--line-strong); border-radius: 999px; padding: 2px 8px; font-size: 12px; }
.axis { color: var(--ink); font: 600 12px var(--font-mono); }
.axisBtn { border: none; background: transparent; cursor: pointer; font-size: 11px; color: var(--ink-faint, #777); }
.empty { color: var(--ink-faint, #999); font-size: 12px; }
.empty.big { display: grid; min-height: calc(var(--studio-chart-height) - 24px); margin: 0; padding: 16px; place-items: center; text-align: center; }
.err { font-size: 12px; color: var(--tone-danger-dot); white-space: pre-wrap; overflow-wrap: anywhere; }
.hint { font-size: 11px; color: var(--ink-faint, #888); margin: 2px 0; }
.goldenRow { gap: 4px; }
.kpiRow { display: flex; gap: 12px; flex-wrap: wrap; padding: 8px 0; }
.kpi { display: flex; flex-direction: column; flex: 1 1 135px; gap: 4px; min-width: 0; padding: 10px; border: 1px solid var(--line); border-radius: var(--radius-control); }
.kName { font-size: 12px; color: var(--ink-soft); }
.kVal { font: 600 clamp(24px, 2.8vw, 34px) var(--font-mono); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.kName { overflow-wrap: anywhere; }
.kVal .unit { margin-inline-start: 0.4em; }
.tblWrap { max-height: 55dvh; overflow: auto; overscroll-behavior-x: contain; }
.tbl { width: 100%; border-collapse: collapse; font-size: 12px; }
.tbl th, .tbl td { border-bottom: 1px solid var(--line); padding: 6px 8px; text-align: left; }
.tbl th { position: sticky; top: 0; background: var(--paper-deep); color: var(--ink-soft); }
.tbl td { white-space: nowrap; }
.mono { font-family: var(--font-mono); font-variant-numeric: tabular-nums; }
@container eda (max-width: 920px) {
  .studio {
    grid-template-areas: 'chart chart' 'sources inspector';
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@container eda (max-width: 560px) {
  .studio {
    --studio-chart-height: clamp(280px, 48dvh, 400px);
    grid-template-areas: 'chart' 'sources' 'inspector';
    grid-template-columns: minmax(0, 1fr);
  }
  .queryFilters { grid-template-columns: repeat(auto-fit, minmax(min(100%, 125px), 1fr)); }
}
.boardLink { text-decoration: none; display: inline-flex; align-items: center; }
.modalMask { position: fixed; inset: 0; background: rgba(0,0,0,.35); display: flex; align-items: center; justify-content: center; z-index: 60; }
.modal { background: var(--surface-card); color: var(--ink); border-radius: 12px; padding: 16px 18px; width: min(640px, 92vw); }
.promptBox { width: 100%; height: 160px; font-size: 12px; font-family: monospace; border: 1px solid var(--line-strong); border-radius: 6px; padding: 8px; background: transparent; color: var(--ink); }

:is(.input, .vizBtn, .miniAdd, .axisBtn, .chartOpen, .promptBox):focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 1px;
}
@media (max-width: 640px) {
  .studio { gap: 10px; }
  .card { padding: 10px; }
  .input, .miniAdd { min-height: 40px; }
  .nodeList { max-height: 32dvh; }
  .snapBadge { position: static; align-self: flex-start; margin-top: 6px; }
}
</style>
