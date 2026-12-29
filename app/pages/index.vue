<script setup lang="ts">
import { useAuthUiStore } from '~/stores/workshop/auth-ui'
import { useUserStore } from '~/stores/workshop/user'
import { useWsConnectionStore } from '~/stores/workshop/connection'
import type { AepHitlItem } from '#shared/workshop-protocol'
import SessionHitlDialog from '@/app/components/workshop/session-chat/SessionHitlDialog.vue'
import { useDashboardCharts } from './composables/useDashboardCharts'
import { useDashboardData } from './composables/useDashboardData'
import { nextTick, onBeforeUnmount, watch } from 'vue'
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

const mounted = useMounted()
const authUi = useAuthUiStore()
const userStore = useUserStore()
const connection = useWsConnectionStore()
const data = useDashboardData()
const {
  daq, dcw, hitl, hitlGo, pending, approvalCount, issues, lineNames,
  pushTrend, selection, selectedNode, minutes, changeTrend, loadTrend, historyFailed, historyLoading, trendEnd, bucketMs,
  loadHarnesses, linesActive, daqOnline, daqTotal, alarmCount, writeRate, harnesses, harnessOk, harnessError,
  trendHasData, lineCards, fleetShown, fleetOverflow,
} = data
const { trendOpt, lineStateOpt, pipelineOpt, writeOpt, nodeStateOpt } = useDashboardCharts(data)
const samplesStored = computed(() => daq.loaded ? daq.meta.samplesStored ?? null : null)
const samplesStoredSession = computed(() => daq.loaded ? daq.meta.samplesStoredSession ?? null : null)
const hasWrites = computed(() => dcw.loaded && dcw.controller.writesTotal > 0)
const hasPipelineData = computed(() => daq.loaded && [daq.meta.produced, daq.meta.consumed, samplesStoredSession.value].some(n => (n ?? 0) > 0))
const degraded = computed(() => Boolean(daq.error || dcw.error || daq.alarmsFailed))
const updatedAt = ref(0)
const refreshing = ref(false)
const ackPending = ref(new Set<string>())
const alarmUnits = computed(() => Object.fromEntries(daq.nodes.map(n => [n.id, n.unit])))
let disposed = false
let feedRevision = 0

// 仅获取快照。手动刷新、轮询和重连均不重发确认或审批。
async function refresh(manual = false, supersede = false): Promise<void> {
  if (disposed || !userStore.isLoggedIn) return
  const revision = feedRevision
  const alarms = daq.fetchAlarms({ supersede })
  if (manual) void hitl.loadSnapshot()
  if (refreshing.value) return
  refreshing.value = true
  void loadHarnesses()
  try {
    await Promise.all([daq.load(), dcw.load()])
    if (!disposed && revision === feedRevision && userStore.isLoggedIn) pushTrend()
    await alarms
    if (!disposed && revision === feedRevision && userStore.isLoggedIn && !degraded.value && daq.loaded && dcw.loaded) updatedAt.value = Date.now()
  }
  finally {
    if (revision === feedRevision) refreshing.value = false
  }
}

onMounted(() => {
  // Session restore may complete after the login screen has already mounted.
  useVisibleInterval(() => void refresh(), 5000, { bgMs: 30000 })
  watch(() => userStore.user?.id, (userId, _previous, onCleanup) => {
    if (!userId) return
    const releaseDaq = daq.ensureWsFeed()
    const releaseDcw = dcw.ensureWsFeed()
    onCleanup(() => {
      feedRevision++
      releaseDaq()
      releaseDcw()
      updatedAt.value = 0
      refreshing.value = false
      review.value = null
    })
    // Initial mount shares an in-flight alarm GET. A changed login needs its own snapshot.
    void refresh(false, feedRevision > 0)
  }, { immediate: true })
})
onBeforeUnmount(() => {
  disposed = true
})

async function onAckAlarm(id: string): Promise<void> {
  if (ackPending.value.has(id)) return
  ackPending.value.add(id)
  try {
    await daq.ackAlarm(id)
  }
  catch (err) {
    if (!disposed) message.error(apiErrorMessage(err))
  }
  finally {
    ackPending.value.delete(id)
  }
}

// 只打开点击的那笔待办，裁决与权限复用会话弹窗。推送移除该条时同步关闭。
const review = ref<AepHitlItem | null>(null)
const reviewing = computed(() => review.value
  ? pending.value.filter(item => item.kind === review.value?.kind && item.id === review.value.id)
  : [])
let trigger: HTMLElement | null = null
function openReview(item: AepHitlItem): void {
  trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null
  review.value = item
}
function onClosed(): void {
  review.value = null
  void nextTick(() => trigger?.focus({ preventScroll: true }))
}
</script>

<template>
  <AwStateBlock
    v-if="!mounted || !userStore.sessionReady"
    state="loading"
  />
  <section
    v-else-if="!userStore.isLoggedIn"
    class="guest-overview"
  >
    <span
      class="i-tabler-building-factory-2"
      aria-hidden="true"
    />
    <h1>{{ t('home.overview.title') }}</h1>
    <p>{{ t('header.guestBanner') }}</p>
    <a-button
      size="large"
      type="primary"
      @click="authUi.openLogin('anonymous')"
    >
      {{ t('header.login') }}
    </a-button>
  </section>
  <div
    v-else
    class="home"
  >
    <DashboardStatusBand
      :updated-at="updatedAt"
      :degraded="degraded"
      :refreshing="refreshing"
      :minutes="minutes"
      :comparing="selection === 'compare'"
      @window="changeTrend(selection, $event)"
      @refresh="refresh(true)"
    />
    <DashboardGaugeBand
      :loading="!daq.loaded && !dcw.loaded && !degraded"
      :lines-active="dcw.loaded ? linesActive.length : null"
      :lines-total="dcw.loaded ? dcw.lines.length : null"
      :daq-online="daq.loaded && dcw.loaded ? daqOnline : null"
      :daq-total="daq.loaded ? daqTotal : null"
      :alarm-count="daq.alarmsLoaded && !daq.alarmsFailed ? alarmCount : null"
      :approval-count="approvalCount"
    />
    <div class="primary">
      <DashboardTrendPanel
        :option="trendOpt"
        :selection="selection"
        :node="selectedNode"
        :line-names="lineNames"
        :nodes="daq.nodes"
        :has-data="trendHasData"
        :loading="(!daq.loaded && !daq.error) || historyLoading"
        :failed="Boolean(daq.error || historyFailed)"
        :end="trendEnd"
        :bucket-ms="bucketMs"
        @select="changeTrend"
        @retry="daq.error ? refresh() : loadTrend()"
      />
      <DashboardAlarmQueue
        :alarms="daq.alarms"
        :loaded="daq.alarmsLoaded"
        :failed="daq.alarmsFailed"
        :units="alarmUnits"
        :ack-pending="ackPending"
        :approvals="pending"
        :approval-count="approvalCount"
        :issues="issues"
        :line-names="lineNames"
        :stopped="Boolean(daq.loaded && daqTotal && !daq.controller.running)"
        @ack="onAckAlarm"
        @review="openReview"
        @retry="refresh()"
      />
    </div>
    <DashboardFleetPanel
      v-if="dcw.loaded"
      :lines="fleetShown"
      :total="lineCards.length"
      :overflow="fleetOverflow"
      @review="openReview"
    />
    <AwStateBlock
      v-else
      :state="dcw.error ? 'error' : 'loading'"
      :title="t('home.charts.lines')"
      :hint="dcw.error"
      :retry="dcw.load"
      compact
    />
    <SessionHitlDialog
      :items="reviewing"
      :paused="connection.state !== 'open' || !hitl.snapshotLoaded"
      @closed="onClosed"
      @open-runtime="hitlGo"
    />
    <header class="diagnostics">
      <h2>{{ t('home.overview.diagnostics') }}</h2>
      <NuxtLink to="/town">
        {{ t('home.ctaTown') }}
        <i class="i-tabler-arrow-right" />
      </NuxtLink>
    </header>
    <DashboardGaugeBand
      secondary
      :dcw-online="dcw.loaded ? dcw.controller.nodesOnline : null"
      :dcw-total="dcw.loaded ? dcw.controller.nodesTotal : null"
      :samples-stored="samplesStored"
      :samples-stored-session="samplesStoredSession"
      :write-rate="hasWrites ? writeRate : null"
    />
    <div class="metrics">
      <DashboardLineStatePanel
        v-if="dcw.loaded && dcw.lines.length > 0"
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
        :empty-label="dcw.loaded ? t('home.overview.noWrites') : t(dcw.error ? 'common.stateError' : 'common.stateLoading')"
        :error="dcw.error"
        :loading="!dcw.loaded"
      />
      <DashboardNodeStatePanel
        v-if="daq.loaded && dcw.loaded && (daqTotal + dcw.controller.nodesTotal > 0)"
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
            {{ t('home.harness.title') }}
          </h3>
        </header>
        <AwStateBlock
          state="error"
          :retry="loadHarnesses"
        />
      </div>
    </section>
    <DashboardHarnessPanel
      v-if="harnesses.length > 0"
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
.guest-overview {
  display: grid;
  min-height: 64dvh;
  padding: 24px;
  place-content: center;
  justify-items: center;
  text-align: center;
  color: var(--ink-soft);
}
.guest-overview > span { font-size: 36px; color: var(--accent); }
.guest-overview h1 { margin: 16px 0 6px; color: var(--ink); font-size: 26px; }
.guest-overview p { margin: 0 0 24px; }
.home {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
  color: var(--ink);
  font-variant-numeric: tabular-nums;
}
.primary, .metrics { display: grid; gap: 16px; min-width: 0; }
.primary { grid-template-columns: minmax(0, 1.56fr) minmax(320px, 1fr); }
.metrics { grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 1fr)); }
.home :deep(.aw-bench) { min-width: 0; padding: 16px 20px; margin-bottom: 0; }
.home :deep(.aw-bench::before) { content: none; }
.home :deep(.aw-bench-title), .diagnostics h2 { margin: 0; font-size: 18px; font-weight: 650; line-height: 1.4; }
.home :deep(.aw-bench-meta) { font-size: 13px; letter-spacing: normal; color: var(--ink-soft); white-space: normal; }
.home :deep(.aw-bench-hd) { flex-wrap: wrap; }
.metrics > .aw-bench { grid-column: auto; }
.diagnostics { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; justify-content: space-between; margin: 8px 0 -8px; }
.diagnostics a { display: inline-flex; gap: 4px; align-items: center; min-height: 36px; font-size: 14px; font-weight: 600; color: var(--accent); }
@media (max-width: 1200px) {
  .home, .primary, .metrics { gap: 16px; }
  .home :deep(.aw-bench) { padding: 16px; }
}
@media (max-width: 1023px) {
  .primary { grid-template-columns: minmax(0, 1fr); }
  .primary .aq { order: -1; }
}
@media (max-width: 767px) {
  .home, .primary, .metrics { gap: 12px; }
  .home :deep(.aw-bench) { padding: 12px; }
  .metrics { grid-template-columns: minmax(0, 1fr); }
  .diagnostics a { min-height: 44px; }
}
</style>
