<script setup lang="ts">
import type { PropType } from 'vue'
import type { EChartsOption } from 'echarts'
import type { DaqNodeView } from '#shared/daq-protocol'
import AwChart from '@/app/components/AwChart.vue'

defineProps({
  option: { type: Object as PropType<EChartsOption>, required: true },
  nodes: { type: Array as PropType<DaqNodeView[]>, required: true },
  lineNames: { type: Object as PropType<Record<string, string>>, required: true },
  node: { type: Object as PropType<DaqNodeView>, default: undefined },
  selection: { type: String, required: true },
  hasData: Boolean,
  loading: Boolean,
  failed: Boolean,
  end: { type: Number, required: true },
  bucketMs: { type: Number, required: true },
})
const emit = defineEmits<{ select: [id: string], retry: [] }>()
const { t, locale } = useI18n()
</script>

<template>
  <section
    class="trend aw-bench"
    :class="{ compact: !hasData && !loading }"
  >
    <header class="aw-bench-hd">
      <h2 class="aw-bench-title">
        <NuxtLink
          v-if="node"
          :to="`/daq/${encodeURIComponent(node.id)}`"
          :title="node.name"
        >
          {{ node.name }}
        </NuxtLink>
        <template v-else>
          {{ t('home.charts.trend') }}
        </template>
      </h2>
      <span
        v-if="node?.unit"
        class="unit"
      >{{ node.unit }}</span>
      <select
        v-if="nodes.length"
        :aria-label="t('home.overview.trendNode')"
        :value="selection"
        @change="emit('select', ($event.target as HTMLSelectElement).value)"
      >
        <option
          v-for="n in nodes"
          :key="n.id"
          :value="n.id"
        >
          {{ [lineNames[n.lineId], n.name].filter(Boolean).join(' · ') }}
        </option>
        <option value="compare">
          {{ t('home.overview.compare') }}
        </option>
      </select>
    </header>
    <div
      v-if="hasData"
      class="legend"
    >
      <template v-if="node">
        <i aria-hidden="true" />
        {{ t('home.overview.summary', { p0: bucketMs / 1000 }) }}
      </template>
      <template v-else>
        {{ t('home.charts.trendSub') }} · {{ t('home.trendY') }}
      </template>
    </div>
    <div
      v-if="failed"
      class="failure"
      role="status"
    >
      <span class="i-tabler-alert-triangle" />
      {{ t('common.stateError') }}
      <span v-if="end">{{ t('home.overview.refreshed') }} {{ new Date(end).toLocaleTimeString(locale, { hour12: false }) }}</span>
      <button
        type="button"
        :disabled="loading"
        @click="emit('retry')"
      >
        {{ t('common.stateRetry') }}
      </button>
    </div>
    <ClientOnly v-if="hasData">
      <AwChart
        :option="option"
        class="plot"
      />
    </ClientOnly>
    <div
      v-else-if="loading && !end"
      class="plot placeholder"
      aria-busy="true"
      :aria-label="t('common.stateLoading')"
    />
    <div
      v-else
      class="empty"
    >
      <span
        class="i-tabler-chart-line"
        aria-hidden="true"
      />
      <span v-if="!failed">{{ t('home.overview.emptyTrend') }}</span>
      <NuxtLink :to="node ? `/daq/${encodeURIComponent(node.id)}` : '/daq'">
        {{ t('home.overview.checkDaq') }}
      </NuxtLink>
    </div>
  </section>
</template>

<style scoped>
.trend { display: flex; flex-direction: column; min-height: 312px; }
.trend.compact { min-height: 194px; }
.trend.compact .empty { min-height: 104px; gap: 4px; }
.trend .aw-bench-hd { flex-wrap: wrap; gap: 8px; align-items: center; }
h2 { min-width: 0; max-width: 100%; }
h2 a { display: block; overflow: hidden; color: inherit; text-overflow: ellipsis; white-space: nowrap; }
h2 a:hover { color: var(--accent); }
select {
  min-width: 0;
  max-width: min(48%, 240px);
  min-height: 36px;
  padding: 0 8px;
  margin-left: auto;
  font-size: 14px;
  font-weight: 550;
  color: var(--ink);
  background: var(--surface-card);
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-control);
}
.unit, .legend, .failure, .empty { font-size: 14px; color: var(--ink-soft); overflow-wrap: anywhere; }
.legend, .failure, .empty { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.legend i { width: 22px; height: 3px; background: var(--accent); }
.failure { color: var(--tone-warning-dot); }
.failure button, .empty a { display: inline-flex; align-items: center; min-height: 36px; color: var(--accent); }
.failure button { padding: 0 8px; font: inherit; cursor: pointer; background: none; border: 0; }
.plot, .empty { flex: 1 1 auto; width: 100%; min-height: 208px; }
.placeholder { background: var(--paper-deep); border-radius: var(--radius-control); }
.empty { flex-direction: column; justify-content: center; text-align: center; }
.empty > span:first-child { font-size: 34px; color: var(--ink-faint); }
@media (max-width: 767px), (pointer: coarse) {
  select, .failure button, .empty a { min-height: 44px; }
}
@media (max-width: 640px) {
  select { width: 100%; max-width: none; }
  .trend { min-height: 280px; }
  .empty { min-height: 152px; }
  .trend.compact .empty { flex-direction: row; flex-wrap: wrap; gap: 4px 8px; min-height: 78px; }
  .trend.compact .empty > span:first-child { font-size: 24px; }
}
</style>
