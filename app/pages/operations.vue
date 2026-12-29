<template>
  <div class="page">
    <OperationsPageHead
      :count="feed.rows.value.length"
      :status="status"
    />

    <!-- 筛选:产线 / 分类 / 来源 / 关键词 -->
    <OperationsFilterCard
      v-model:line-id="feed.q.lineId"
      v-model:kind="feed.q.kind"
      v-model:actor-kind="feed.q.actorKind"
      v-model:text="feed.q.text"
      :has-filter="feed.hasFilter.value || feed.dirty.value"
      :loading="opsLog.loading.list"
      @query="feed.doQuery"
      @reset="feed.resetFilters"
    />

    <span
      v-if="feed.dirty.value && !opsLog.loading.list"
      class="query-hint"
      role="status"
    >{{ $t('operations.unapplied') }}</span>

    <span v-if="feed.applied.value.from || feed.applied.value.to">
      {{ formatLocalStamp(feed.applied.value.from) || '—' }} – {{ formatLocalStamp(feed.applied.value.to) || '—' }}
    </span>

    <!-- 统一操作流水:REST 快照为底 + WS 实时帧合并(全产线操作一屏) -->
    <OperationsTimeline
      :rows="feed.rows.value"
      :query-version="feed.queryVersion.value"
      :loading="opsLog.loading.list"
      :error="opsLog.error.list"
      :active-kind="feed.applied.value.kind"
      @filter="onStatFilter"
      @expand="feed.loadWriteDetail"
    />
  </div>
</template>

<script setup lang="ts">
/**
 * 产线操作页 —— 单页集中渲染所有对产线的操作(写控下发/配方批次/数采告警/建模/回退/Agent 动作)。
 *
 * 与 /logs(审计表格)的分工:本页是"操作流水"视角 —— 统一时间线 + 分类统计 +
 * 写控结构化变更(prev→next diff),WS 实时帧直接前插;权威查询仍走同一张 audit_log。
 * 数据面在 composables/useOperationsFeed,展示在 components/operations/*
 * (app/pages 下任何 .vue 都会成为路由,页面私有子组件不放这里)。
 */
import { computed, onMounted, onUnmounted, watch } from 'vue'
import { useDcwStream } from '@/app/composables/workshop/useDcwStream'
import { formatLocalStamp } from '@/app/composables/workshop/useLocalTime'
import { useOpsLog } from '@/app/composables/workshop/useOpsLog'
import { useWorkshopWs } from '@/app/composables/workshop/useWorkshopWs'
import { useOperationsFeed } from './operations/composables/useOperationsFeed'
import OperationsPageHead from '~/components/operations/OperationsPageHead.vue'
import OperationsFilterCard from '~/components/operations/OperationsFilterCard.vue'
import OperationsTimeline from '~/components/operations/OperationsTimeline.vue'

const opsLog = useOpsLog()
const ws = useWorkshopWs()
const feed = useOperationsFeed()
const status = computed(() => {
  if (opsLog.error.list) return 'failed'
  if (ws.conn.state !== 'open' || ws.conn.pendingReplay) return 'reconnecting'
  if (opsLog.loading.list || !feed.queryVersion.value) return 'loading'
  return 'live'
})
const dcw = useDcwStream()
const route = useRoute()
let release: (() => void) | undefined

function applyQuery() {
  const { lineId, from, to } = route.query
  feed.q.lineId = typeof lineId === 'string' ? lineId : ''
  feed.q.from = typeof from === 'string' && Number.isFinite(Date.parse(from)) ? new Date(from).toISOString() : ''
  feed.q.to = typeof to === 'string' && Number.isFinite(Date.parse(to)) ? new Date(to).toISOString() : ''
  void feed.doQuery()
}

onMounted(() => {
  ws.ensureConnected()
  release = opsLog.ensureLive()
  if (!dcw.loaded) void dcw.load()
  applyQuery()
})
onUnmounted(() => release?.())
watch(() => route.query, applyQuery)
watch(() => ws.conn.state, (state) => {
  if (state === 'open' && (feed.queryVersion.value || opsLog.error.list)) void feed.resync()
})

/** 统计 chip 点击筛选:同 key 再点 = 取消(与快捷级别筛选交互一致) */
function onStatFilter(key: string): void {
  feed.q.kind = feed.applied.value.kind === key ? '' : key
  void feed.doQuery()
}
</script>

<script lang="ts">
export default { name: 'OperationsPage' }
</script>

<style scoped>
.page { display: flex; flex-direction: column; gap: var(--gap-block); min-width: 0; }
.page > .aw-page-head { gap: 10px 16px; padding-bottom: 12px; margin-bottom: 0; }
.page > .aw-page-head::after { content: none; }
.aw-page-head :deep(h1), .aw-page-head :deep(.sub) { overflow-wrap: anywhere; }

.query-hint { font-size: 13px; color: var(--ink-soft); }
.page > .filter-card {
  padding: 10px 12px;
  background: var(--paper-raised);
  border-color: var(--line);
  border-radius: var(--radius-panel);
  backdrop-filter: none;
}
.filter-card :deep(.inp-sel) {
  min-height: 34px;
  max-width: 100%;
  background: var(--paper);
  border-color: var(--line-strong);
}
.filter-card :deep(.inp-sel:focus-visible) { outline: 2px solid var(--focus-ring); outline-offset: 1px; }

@media (max-width: 640px) {
  .page { gap: 10px; }
  .page > .filter-card {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
    padding: 10px;
  }
  .page > .filter-card :deep(.flt-grow) { grid-column: auto; }
  .page > .filter-card :deep(button) { grid-column: auto; min-height: 44px; }
  .page > .filter-card :deep(button:only-of-type) { grid-column: 1 / -1; }
  .filter-card :deep(.inp-sel) { min-height: 44px; }
}

.page > .ops-stream { min-width: 0; border-color: var(--line); border-radius: var(--radius-panel); }
.ops-stream :deep(.op-top) { flex-wrap: wrap; gap: 3px 8px; }
.ops-stream :deep(.op-summary) { flex-basis: 100%; white-space: normal; overflow-wrap: anywhere; }
.ops-stream :deep(.op-time) { font-variant-numeric: tabular-nums; }
.ops-stream :deep(.op-detail) { color: var(--ink); }
@media (max-width: 640px) {
  .ops-stream :deep(.op-main) { column-gap: 6px; }
  .ops-stream :deep(.op-detail) { margin-inline-start: 10px; }
}
</style>
