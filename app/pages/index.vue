<script setup lang="ts">
/**
 * 仪表盘(/)—— 产线运营数字大屏。
 * ECharts 可视化:实时工况趋势(量程归一化)/ 产线运行状态 / 数采管线吞吐 /
 * 写控制成功率 / 节点状态分布 + 产线清单卡。
 *
 * 页面只做编排:数据与派生在 ./composables/useDashboardData,图表 option 在
 * ./composables/useDashboardCharts,呈现与样式在 components/dashboard/*;
 * 本文件保留的只有装载时序(WS 首帧 + 5s 兜底轮询)与区块拼装。
 * 数据权威在 server:useDcwStream + useDaqStream(REST 基线 + WS 实时收敛
 * + 5s 低频兜底刷新);趋势缓冲为本页每 5s 一次的量程归一化快照。
 */
import { useDashboardCharts } from './composables/useDashboardCharts'
import { useDashboardData } from './composables/useDashboardData'
import { onBeforeUnmount } from 'vue'
import { message } from 'ant-design-vue'
import { useVisibleInterval } from '@/app/composables/workshop/useVisibleInterval'
import DashboardFleetPanel from '@/app/components/dashboard/DashboardFleetPanel.vue'
import DashboardGaugeBand from '@/app/components/dashboard/DashboardGaugeBand.vue'
import DashboardHarnessPanel from '@/app/components/dashboard/DashboardHarnessPanel.vue'
import DashboardAlarmQueue from '@/app/components/dashboard/DashboardAlarmQueue.vue'
import DashboardStatusBand from '@/app/components/dashboard/DashboardStatusBand.vue'
import DashboardLineStatePanel from '@/app/components/dashboard/DashboardLineStatePanel.vue'
import DashboardNodeStatePanel from '@/app/components/dashboard/DashboardNodeStatePanel.vue'
import DashboardPipelinePanel from '@/app/components/dashboard/DashboardPipelinePanel.vue'
import DashboardTrendPanel from '@/app/components/dashboard/DashboardTrendPanel.vue'
import DashboardWritePanel from '@/app/components/dashboard/DashboardWritePanel.vue'

const { t } = useI18n()
// 注意:useHead 的函数 title 在 prod SSR 下立即求值,必须在 useI18n 之后注册
useHead({ title: () => t('titles.dashboard') })

// 全页唯一一份数据源 + 由它展开的图表 option(都只在 setup 里创建一次)
const data = useDashboardData()
const { site, daq, dcw, pushTrend, loadHarnesses, linesActive, daqOnline, daqTotal, alarmCount, writeRate, harnesses, harnessOk, harnessError, trendHasData, lineCards, fleetShown, fleetOverflow } = data
const { trendOpt, lineStateOpt, pipelineOpt, writeOpt, nodeStateOpt } = useDashboardCharts(data)
const daqReady = computed(() => daq.loaded && !daq.error)
const dcwReady = computed(() => dcw.loaded && !dcw.error)
const samplesStored = computed(() => daqReady.value ? daq.meta.samplesStored ?? null : null)
const samplesStoredSession = computed(() => daqReady.value ? daq.meta.samplesStoredSession ?? null : null)
const hasWrites = computed(() => dcwReady.value && dcw.controller.writesTotal > 0)
const hasPipelineData = computed(() => daqReady.value && [daq.meta.produced, daq.meta.consumed, samplesStored.value].some(n => (n ?? 0) > 0))
const { locale } = useI18n()
const noWrites = computed(() => locale.value.startsWith('zh') ? '暂无写入记录' : 'No write attempts yet')

let disposed = false

// ---------- 数据装载(WS 实时 + 5s 兜底;可见性调度:后台降频 30s,回前台立即补拍) ----------
let releaseDaqFeed: (() => void) | null = null
let releaseDcwFeed: (() => void) | null = null
onMounted(() => {
  releaseDaqFeed = daq.ensureWsFeed()
  releaseDcwFeed = dcw.ensureWsFeed()
  void Promise.all([daq.load(), dcw.load()]).then(() => pushTrend())
  void daq.fetchAlarms()
  void loadHarnesses()
  useVisibleInterval(() => {
    void daq.load()
    // 告警 KPI/状态带/队列同源于 daq.alarms:必须随 5s 拍刷新,
    // 否则别的操作者 ack 或 WS 断连期间会停在旧值。
    void daq.fetchAlarms()
    void dcw.load()
    void loadHarnesses()
    pushTrend()
  }, 5000, { bgMs: 30000 })
})

onBeforeUnmount(() => {
  disposed = true
  // Dashboard owns one feed reference per stream; release both on route leave.
  releaseDaqFeed?.()
  releaseDcwFeed?.()
  releaseDaqFeed = null
  releaseDcwFeed = null
})

/** 告警行不带单位:从节点清单取同一份工程单位(只用于展示) */
const alarmUnits = computed<Record<string, string>>(() =>
  Object.fromEntries(daq.nodes.map(n => [n.id, n.unit])),
)

async function onAckAlarm(id: string): Promise<void> {
  try {
    await daq.ackAlarm(id)
  }
  catch (err) {
    if (!disposed) message.error(apiErrorMessage(err))
  }
}
</script>

<template>
  <div class="home">
    <!-- 状态带:现在是否正常 + 去哪里处理;读数交给下方量规带 -->
    <DashboardStatusBand
      :mode="site.mode"
      :lines-active="linesActive.length"
      :lines-total="dcw.lines.length"
      :alarm-count="alarmCount"
      :samples-stored="samplesStored"
      :ready="daqReady && dcwReady && daq.alarmsLoaded"
      :degraded="Boolean(daq.error || dcw.error || daq.alarmsFailed)"
    />

    <DashboardAlarmQueue
      :alarms="daq.alarms"
      :loaded="daq.alarmsLoaded"
      :failed="daq.alarmsFailed"
      :units="alarmUnits"
      @ack="onAckAlarm"
    />

    <DashboardGaugeBand
      :lines-active="dcwReady ? linesActive.length : null"
      :lines-total="dcwReady ? dcw.lines.length : null"
      :dcw-online="dcwReady ? dcw.controller.nodesOnline : null"
      :dcw-total="dcwReady ? dcw.controller.nodesTotal : null"
      :daq-online="daqReady ? daqOnline : null"
      :daq-total="daqReady ? daqTotal : null"
      :samples-stored="samplesStored"
      :samples-stored-session="samplesStoredSession"
      :write-rate="hasWrites ? writeRate : null"
      :alarm-count="daq.alarmsLoaded && !daq.alarmsFailed ? alarmCount : null"
    />

    <DashboardFleetPanel
      v-if="dcwReady"
      :lines="fleetShown"
      :total="lineCards.length"
      :overflow="fleetOverflow"
    />
    <AwStateBlock
      v-else
      :state="dcw.error ? 'error' : 'loading'"
      :title="t('home.charts.lines')"
      :hint="dcw.error"
      :retry="dcw.load"
      compact
    />

    <div class="grid aw-stagger">
      <DashboardTrendPanel
        v-if="daqReady && daqTotal > 0"
        :option="trendOpt"
        :has-data="trendHasData"
      />
      <DashboardLineStatePanel
        v-if="dcwReady && dcw.lines.length > 0"
        :option="lineStateOpt"
        :lines-active="linesActive.length"
        :lines-total="dcw.lines.length"
      />
      <DashboardPipelinePanel
        v-if="hasPipelineData"
        :option="pipelineOpt"
      />
      <DashboardWritePanel
        :option="writeOpt"
        :writes-total="dcw.controller.writesTotal"
        :writes-failed="dcw.controller.writesFailed"
        :has-writes="hasWrites"
        :empty-label="dcwReady ? noWrites : t(dcw.error ? 'common.stateError' : 'common.stateLoading')"
        :error="dcw.error"
        :loading="!dcw.loaded"
      />
      <DashboardNodeStatePanel
        v-if="daqReady && dcwReady && (daqTotal + dcw.controller.nodesTotal > 0)"
        :option="nodeStateOpt"
      />
    </div>

    <section
      v-if="harnessError"
      class="home-harness-error"
    >
      <div class="aw-bench">
        <header class="aw-bench-hd">
          <h3 class="aw-bench-title">
            {{ $t('home.harness.title') }}
          </h3>
        </header>
        <AwStateBlock
          state="error"
          :retry="loadHarnesses"
        />
      </div>
    </section>
    <DashboardHarnessPanel
      v-else-if="harnesses.length > 0"
      :harnesses="harnesses"
      :ok-count="harnessOk"
    />

    <!-- 插件 UI 注入区:client 面板经 ctx.ui.registerPanel({slot:'dashboard.widgets'}) 注入 -->
    <ClientOnly>
      <workshop-plugin-slot slot-name="dashboard.widgets" />
    </ClientOnly>
  </div>
</template>

<style scoped>
.home { min-width: 0; }
.home > .status-band {
  gap: 12px 20px;
  padding: 12px 16px;
  background: var(--paper-raised);
  border-color: var(--line);
  border-radius: var(--radius-panel);
}
.aw-gauge-band { font-variant-numeric: tabular-nums; }
.status-band :deep(.sb-acts) { flex-wrap: wrap; }
.status-band :deep(.sb-acts .aw-pill) { white-space: normal; text-align: center; }

.grid {
  display: grid;
  grid-template-columns: repeat(12, minmax(0, 1fr));
  gap: var(--gap-block);
  margin-bottom: var(--gap-block);
}
.grid > .aw-bench { min-width: 0; }
.home-harness-error { margin-bottom: var(--gap-block); }

@media (max-width: 640px) {
  .home > .status-band { padding: 10px 12px; }
  .status-band :deep(.sb-right) { padding-top: 8px; border-top: 1px solid var(--line); }
  .grid { grid-template-columns: minmax(0, 1fr); gap: 10px; }
  .grid > .aw-bench { grid-column: 1 / -1; }
}
</style>
