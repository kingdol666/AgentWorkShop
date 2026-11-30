<template>
  <div class="page">
    <!-- 页头(aw-page-head 规范)+ 实时轨计数 -->
    <AnalysisPageHead :live-count="feed.liveCount.value" />

    <!-- 筛选:产线 / 类别 / 时间窗 / 关键词 -->
    <AnalysisFilterCard
      v-model:line-id="feed.q.lineId"
      v-model:category="feed.q.category"
      v-model:preset="feed.q.preset"
      v-model:text="feed.q.text"
      :has-filter="feed.hasFilter.value"
      :loading="feed.loading.value"
      @query="feed.doQuery"
      @reset="feed.resetFilters"
    />

    <!-- 分析报告台账:REST 快照为底,analysis 留痕 WS 帧去抖刷新;admin 可删,canEdit 可修订 -->
    <AnalysisTable
      v-model:expanded-id="expandedId"
      :rows="feed.rows.value"
      :loading="feed.loading.value"
      :error="feed.error.value"
      :admin="userStore.isAdmin"
      @toggle="toggleRow"
      @remove="removeReport"
      @edit="openEdit"
    />

    <!-- 人工修订弹窗(v27 编辑面;canEdit 行可见) -->
    <AnalysisEditModal
      :report="editing"
      :saving="savingEdit"
      @close="editing = null"
      @save="saveEdit"
    />
  </div>
</template>

<script setup lang="ts">
/**
 * 数据分析页 —— Agent Channel 分析产出的持久留痕台账(append-only)。
 *
 * 数据权威在 server analysis_reports 表:GET /api/workshop/analysis 按维度查询;
 * 实时面是 TownBus 旁路的 ops.log 帧(kind='analysis',analysis_save 的 recordOps 广播),
 * 收到帧后去抖拉快照。留痕由 Agent 经 analysis_save 原生工具写入,页面纯只读
 * (清污数据走 admin 的 DELETE /api/workshop/analysis/:id)。
 * 数据面在 composables/useAnalysisFeed,展示在 components/analysis/*
 * (app/pages 下任何 .vue 都会成为路由,页面私有子组件不放这里)。
 */
import { onMounted, ref } from 'vue'
import { useUserStore } from '~/stores/workshop/user'
import { useWorkshopWs } from '@/app/composables/workshop/useWorkshopWs'
import { apiFetch } from '@/app/composables/workshop/apiClient'
import { apiErrorMessage } from '@/app/utils/api-error'
import { useAnalysisFeed } from './composables/useAnalysisFeed'
import type { AnalysisReportView } from './types'
import AnalysisPageHead from '~/components/analysis/AnalysisPageHead.vue'
import AnalysisFilterCard from '~/components/analysis/AnalysisFilterCard.vue'
import AnalysisTable from '~/components/analysis/AnalysisTable.vue'
import AnalysisEditModal from '~/components/analysis/AnalysisEditModal.vue'

const ws = useWorkshopWs()
const feed = useAnalysisFeed()
const userStore = useUserStore()
const expandedId = ref('')

function toggleRow(row: AnalysisReportView): void {
  expandedId.value = expandedId.value === row.id ? '' : row.id
}

/** 管理面删除(仅 admin;REST 侧 requireRole 兜底) */
const removing = ref(false)
async function removeReport(row: AnalysisReportView): Promise<void> {
  if (removing.value) return
  removing.value = true
  try {
    await apiFetch({ base: '/api/workshop/analysis', path: `/${row.id}`, init: { method: 'DELETE' } })
    if (expandedId.value === row.id) expandedId.value = ''
    await feed.doQuery()
  }
  catch (err) {
    feed.error.value = apiErrorMessage(err)
  }
  finally {
    removing.value = false
  }
}

/** 人工修订(v27 编辑面):弹窗预填 → PATCH → 刷新(服务端按 canEdit 同口径鉴权) */
const editing = ref<AnalysisReportView | null>(null)
const savingEdit = ref(false)
function openEdit(row: AnalysisReportView): void {
  editing.value = row
}
async function saveEdit(patch: Record<string, unknown>): Promise<void> {
  if (!editing.value || savingEdit.value) return
  savingEdit.value = true
  try {
    await apiFetch({
      base: '/api/workshop/analysis',
      path: `/${editing.value.id}`,
      init: { method: 'PATCH', body: JSON.stringify(patch) },
    })
    editing.value = null
    await feed.doQuery()
  }
  catch (err) {
    feed.error.value = apiErrorMessage(err)
  }
  finally {
    savingEdit.value = false
  }
}

onMounted(() => {
  ws.ensureConnected()
  void feed.doQuery()
})
</script>

<script lang="ts">
export default { name: 'AnalysisPage' }
</script>

<style scoped>
.page { display: flex; flex-direction: column; gap: var(--gap-block); min-width: 0; }
.page > .aw-page-head { gap: 10px 16px; padding-bottom: 12px; margin-bottom: 0; }
.page > .aw-page-head::after { content: none; }
.aw-page-head :deep(h1), .aw-page-head :deep(.sub) { overflow-wrap: anywhere; }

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
  .page > .filter-card :deep(.flt-grow) { grid-column: 1 / -1; }
  .page > .filter-card :deep(button) { grid-column: auto; }
  .filter-card :deep(.inp-sel) { min-height: 40px; }
}

.page > .table-card { min-width: 0; border-color: var(--line); border-radius: var(--radius-panel); }
.page > .table-card :deep(.ar-table thead th) { background: var(--paper-deep); color: var(--ink-soft); }
.table-card :deep(.card-meta), .table-card :deep(.tbl-foot) { flex-wrap: wrap; }
.table-card :deep(.title-cell), .table-card :deep(.summary),
.table-card :deep(.src), .table-card :deep(.kv > :last-child) { overflow-wrap: anywhere; }
.table-card :deep(.report-body), .table-card :deep(.json-body) {
  background: var(--paper-deep);
  border-color: var(--line);
  color: var(--ink);
}
@media (max-width: 760px) {
  .page > .table-card :deep(.ar-table tbody .report-row) {
    grid-template-columns: minmax(0, auto) minmax(0, auto) minmax(0, 1fr) auto;
    gap: 5px 8px;
    padding: 10px;
  }
  .page > .table-card :deep(.report-row .src) { display: block; }
  .table-card :deep(.scope-chip) { max-width: 100%; overflow-wrap: anywhere; }
}
</style>
