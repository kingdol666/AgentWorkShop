<script setup lang="ts">
/**
 * 数采节点控制台(/daq/[id])—— 单节点专业控制面。
 * 实时值 + live 趋势(WS 流);参数控制(server DaqNode 单点参数:启停/周期/
 * 驱动/量程/预警带);设备绑定;时序库历史查询(降采样桶选择);帧视图(v2 多形态)。
 *
 * 页面只做编排:身份/参数/绑定/历史/帧各一个 composable(状态各归其主),
 * 视图放在 components/daq/ 下的子组件(绝不放进 pages/** —— 那会生成路由),
 * 样式随标记进各组件自己的 scoped 样式块(scoped 的 data-v 不跨组件,共享工具类各自持有一份)。
 * 画布 ref 由 composable 持有、子组件经 defineModel 反写,绘制指令只有一个所有者。
 */
import { daqStateLabel } from '@/app/utils/daq-state'
import { useDaqDetailBinding } from './composables/useDaqDetailBinding'
import { useDaqDetailFrames } from './composables/useDaqDetailFrames'
import { useDaqDetailHistory } from './composables/useDaqDetailHistory'
import { useDaqDetailNode } from './composables/useDaqDetailNode'
import { useDaqDetailParams } from './composables/useDaqDetailParams'

definePageMeta({ layout: 'default' })

const { locale } = useI18n()
const missingNodeTitle = computed(() => locale.value.startsWith('zh') ? '找不到此采集节点' : 'Acquisition node not found')

const { daq, dcw, nodeId, node, tpl, signalKind, isFrameNode, effectiveState, driverPlanned } = useDaqDetailNode()
const { form, driverCatalog, driverCfg, driverFields, templateMetrics, testing, testResult, saving, doTest, saveParams } = useDaqDetailParams(nodeId, node)
const { bindDeviceId, boundDeviceName, onBindToggle, availableDevices } = useDaqDetailBinding(nodeId, node)
const { historyPoints, histLoading, histError, bucketMs, effectiveBucketMs, BUCKETS, loadHistory, chartCanvas, liveCanvas, refreshOverrideMs } = useDaqDetailHistory(nodeId, node)
// 子组件 v-model 的 canvas 元素类型与当前 Vue/TS DOM lib 的 Ref 展开存在结构差异；
// 仅收敛在模板双向绑定边界，内部 composable 仍保持 HTMLCanvasElement 类型。
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const liveCanvasModel = computed<any>({
  get: () => liveCanvas.value,
  set: (v) => {
    liveCanvas.value = v
  },
})
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const chartCanvasModel = computed<any>({
  get: () => chartCanvas.value,
  set: (v) => {
    chartCanvas.value = v
  },
})
const { frames, loadFrames, vecPath } = useDaqDetailFrames(nodeId, isFrameNode)
</script>

<template>
  <div class="page">
    <p class="aw-kicker">
      <NuxtLink
        to="/daq"
        class="back"
      >{{ $t('daqDetail.k1emg364001') }}</NuxtLink> / NODE {{ nodeId.slice(0, 8).toUpperCase() }}
    </p>
    <div class="aw-page-head">
      <h1>{{ node?.name ?? nodeId }}</h1>
      <span
        v-if="node && !daq.error"
        class="st-pill"
        :class="effectiveState"
      >{{ $t(daqStateLabel[effectiveState]) }}</span>
    </div>

    <AwStateBlock
      v-if="daq.error"
      state="error"
      :hint="daq.error"
      :retry="daq.load"
      compact
    />
    <AwStateBlock
      v-else-if="!daq.loaded && !node"
      state="loading"
    />
    <div
      v-else-if="!node"
      class="aw-tile missing-node"
    >
      <AwStateBlock
        state="empty"
        :title="missingNodeTitle"
        compact
      />
      <NuxtLink
        class="aw-pill outline"
        to="/daq"
      >{{ $t('daqDetail.k1emg364001') }}</NuxtLink>
    </div>

    <div
      v-if="node"
      class="grid"
    >
      <!-- 左列:实时状态卡 -->
      <DaqDetailLiveCard
        v-model:canvas-el="liveCanvasModel"
        :node="node"
        :state="effectiveState"
        :tpl="tpl"
        :bound-device-name="boundDeviceName"
        :default-interval-ms="daq.controller.defaultIntervalMs"
        :default-publish-ms="daq.controller.defaultPublishIntervalMs"
        :driver-planned="driverPlanned"
      />

      <!-- 中列:参数控制 -->
      <DaqDetailParamForm
        v-model:form="form"
        v-model:driver-cfg="driverCfg"
        v-model:bind-device-id="bindDeviceId"
        :lines="dcw.lines"
        :driver-catalog="driverCatalog"
        :driver-fields="driverFields"
        :template-metrics="templateMetrics"
        :saving="saving"
        :testing="testing"
        :test-result="testResult"
        :bound-device-name="boundDeviceName"
        :available-devices="availableDevices"
        @save="saveParams"
        @test="doTest"
        @bind-toggle="onBindToggle"
      />

      <!-- 右列:时序库历史 -->
      <DaqDetailHistoryCard
        v-model:bucket-ms="bucketMs"
        v-model:refresh-override-ms="refreshOverrideMs"
        v-model:canvas-el="chartCanvasModel"
        :tsdb="daq.meta.tsdb"
        :buckets="BUCKETS"
        :effective-bucket-ms="effectiveBucketMs"
        :history-points="historyPoints"
        :loading="histLoading"
        :error="histError"
        :decimals="node.decimals"
        :min-query-ms="daq.controller.minQueryDisplayIntervalMs ?? 500"
        :default-query-ms="daq.controller.queryDisplayIntervalMs ?? 5000"
        @reload="loadHistory"
      />
    </div>

    <!-- 帧视图(v2 多形态信号:向量轮廓 / 图像画廊;scalar 节点不渲染) -->
    <DaqDetailFramesTile
      v-if="isFrameNode"
      :signal-kind="signalKind"
      :frames="frames"
      :vec-path="vecPath"
      @reload="loadFrames"
    />
  </div>
</template>

<style scoped>
.page { display: flex; flex-direction: column; gap: var(--gap-block); min-width: 0; }
.page > .aw-page-head { gap: 10px 16px; padding-bottom: 12px; margin-bottom: 0; }
.page > .aw-page-head::after { content: none; }
.page > .aw-kicker { margin: 0; }
.aw-page-head h1 { overflow-wrap: anywhere; }
.back { color: var(--ink-soft); text-underline-offset: 3px; }
.back:hover { color: var(--ink); }
.missing-node { padding: 0 12px 14px; text-align: center; }
.grid {
  display: grid;
  gap: var(--gap-block);
  align-items: start;
  grid-template-columns: minmax(240px, 0.85fr) minmax(300px, 1.3fr) minmax(235px, 1fr);
}
.grid > * { min-width: 0; }
.grid :deep(.big-val) { font-size: clamp(32px, 3vw, 44px); line-height: 1.15; overflow-wrap: anywhere; }
.grid :deep(.live-canvas), .grid :deep(.hist-canvas) { display: block; max-width: 100%; }
.grid :deep(.raw-table th) { color: var(--ink-soft); background: var(--paper-deep); }
.grid :deep(.raw-table tbody td:nth-child(2)) { color: var(--ink); font-weight: 600; }
.st-pill {
  align-self: flex-start;
  padding: 3px 10px;
  font: 600 12px/1.5 var(--font-body);
  border: 1px solid color-mix(in srgb, currentColor 28%, transparent);
  border-radius: var(--radius-pill);
}
.st-pill.ok { color: var(--tone-success-dot); background: var(--tone-success-bg); }
.st-pill.stale, .st-pill.uncertain, .st-pill.warn { color: var(--tone-warning-dot); background: var(--tone-warning-bg); }
.st-pill.bad, .st-pill.alarm { color: var(--tone-danger-dot); background: var(--tone-danger-bg); }
.st-pill { color: var(--tone-neutral-dot); background: var(--tone-neutral-bg); }
@media (max-width: 1260px) {
  .grid { grid-template-columns: minmax(0, 1fr) minmax(0, 1.2fr); }
  .grid > .col-hist { grid-column: 1 / -1; }
}
@media (max-width: 800px) {
  .grid { grid-template-columns: minmax(0, 1fr); }
  .grid :deep(:is(.input, button, select)) { min-height: 44px; font-size: 14px; }
}
@media (max-width: 640px) {
  .page, .grid { gap: 10px; }
  .grid > .col-hist, .grid :deep(.value-card) { padding: 10px 12px; }
}
</style>
