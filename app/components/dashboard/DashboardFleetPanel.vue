<script setup lang="ts">
import type { AepHitlItem } from '#shared/workshop-protocol'
import type { DashboardFleetLine } from '@/app/pages/composables/useDashboardData'

defineProps<{ lines: DashboardFleetLine[], total: number, overflow: number }>()
const emit = defineEmits<{ review: [item: AepHitlItem] }>()
const { t, locale } = useI18n()
</script>

<template>
  <section class="fleet aw-bench">
    <header class="aw-bench-hd">
      <h2 class="aw-bench-title">
        {{ t('home.charts.lines') }}
      </h2>
      <NuxtLink to="/dcw">
        {{ t('home.ctaLine') }}
        <i class="i-tabler-arrow-right" />
      </NuxtLink>
    </header>
    <div
      v-if="total"
      class="table-wrap"
      role="region"
      :aria-label="t('home.charts.lines')"
      tabindex="0"
    >
      <table>
        <thead>
          <tr>
            <th scope="col">
              {{ t('home.overview.line') }}
            </th>
            <th scope="col">
              {{ t('home.overview.status') }}
            </th>
            <th scope="col">
              {{ t('home.batch') }}
            </th>
            <th
              scope="col"
              class="numeric"
            >
              {{ t('home.overview.count') }}
            </th>
            <th
              scope="col"
              class="numeric"
            >
              {{ t('home.overview.lastReading') }}
            </th>
            <th scope="col">
              {{ t('home.overview.attention') }}
            </th>
            <th scope="col">
              <span class="sr-only">{{ t('home.ctaLine') }}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="l in lines"
            :key="l.id"
          >
            <th scope="row">
              <NuxtLink
                :to="`/dcw/${encodeURIComponent(l.id)}`"
                :title="l.name"
              >
                {{ l.name }}
              </NuxtLink>
              <small>{{ t('home.nodesUnit') }} {{ l.dcwCount }}</small>
            </th>
            <td>
              <span
                class="state"
                :class="{ active: l.active }"
              >
                <i :class="l.active ? 'i-tabler-player-play' : 'i-tabler-player-pause'" />
                {{ l.active ? t('home.runNow') : t('home.standBy') }}
              </span>
            </td>
            <td
              class="run-info"
              :data-label="t('home.batch')"
              :class="{ vacant: !l.runId && !l.product && !l.recipe }"
            >
              <span
                v-if="l.runId"
                :title="l.runId"
              >{{ l.runId.slice(0, 8) }}</span>
              <template v-else>
                —
              </template>
              <small v-if="l.product || l.recipe">{{ [l.product, l.recipe].filter(Boolean).join(' · ') }}</small>
            </td>
            <td
              class="numeric"
              :data-label="t('home.overview.count')"
            >
              {{ l.daqCount == null ? '—' : `${l.online} / ${l.daqCount}` }}
              <small v-if="l.active">{{ t('home.tagged') }} {{ l.tagged }}</small>
            </td>
            <td
              class="numeric"
              :data-label="t('home.overview.lastReading')"
            >
              <time
                v-if="l.latest"
                :datetime="new Date(l.latest).toISOString()"
                :title="new Date(l.latest).toLocaleString(locale)"
              >{{ new Date(l.latest).toLocaleTimeString(locale, { hour12: false }) }}</time>
              <template v-else>
                —
              </template>
            </td>
            <td
              class="attention"
              :class="{ vacant: !l.attention }"
              :data-label="t('home.overview.attention')"
            >
              <NuxtLink
                v-if="l.alarm"
                class="danger"
                :to="`/daq/${encodeURIComponent(l.alarm.nodeId)}`"
              >
                {{ t('home.kpi.alarms') }}
              </NuxtLink>
              <button
                v-if="l.approval"
                type="button"
                @click="emit('review', l.approval)"
              >
                {{ t('home.overview.approval') }}
              </button>
              <NuxtLink
                v-if="l.issue"
                :class="l.issue.reason === 'failed' || l.issue.reason === 'overLimit' ? 'danger' : 'info'"
                :to="`/daq/${encodeURIComponent(l.issue.node.id)}`"
              >
                {{ t(`home.overview.${l.issue.reason}`) }}
              </NuxtLink>
              <template v-if="!l.attention">
                —
              </template>
            </td>
            <td>
              <NuxtLink
                :to="`/dcw/${encodeURIComponent(l.id)}`"
                :aria-label="`${t('home.ctaLine')} · ${l.name}`"
              >
                <i class="i-tabler-chevron-right" />
              </NuxtLink>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <NuxtLink
      v-if="overflow > 0"
      class="more"
      to="/dcw"
    >
      {{ t('home.fleetAll') }} ({{ total }})
      <i class="i-tabler-arrow-right" />
    </NuxtLink>
    <div
      v-if="!total"
      class="empty"
    >
      <i class="i-tabler-building-factory-2" />
      {{ t('home.overview.noLine') }}
    </div>
  </section>
</template>

<style scoped>
.fleet { --pad: clamp(12px, 1.4vw, 20px); --name-width: 18%; }
.fleet .aw-bench-hd { gap: 8px; align-items: center; justify-content: space-between; }
.fleet a, .fleet button { display: inline-flex; gap: 4px; align-items: center; min-height: 36px; font-size: 14px; color: var(--accent); }
.fleet button { padding: 0; text-align: left; cursor: pointer; background: none; border: 0; }
.fleet a:hover, .fleet button:hover { text-decoration: underline; text-underline-offset: 3px; }
.fleet header a { font-weight: 600; }
.table-wrap { margin-inline: calc(-1 * var(--pad)); overflow-x: auto; }
table { width: 100%; min-width: 800px; font-size: 14px; text-align: left; border-spacing: 0; border-collapse: separate; table-layout: fixed; }
th, td { padding: 8px 12px; font-weight: 400; vertical-align: middle; background: var(--surface-card); overflow-wrap: anywhere; }
thead th { padding-block: 7px; color: var(--ink-soft); background: var(--paper); }
thead th:first-child { width: var(--name-width); padding-left: var(--pad); }
th:nth-child(2) { width: 15%; }
th:nth-child(3) { width: 20%; }
thead th:last-child, td:last-child { width: 48px; padding: 0; }
th:nth-child(6), td:nth-child(6) { width: 16%; }
tbody tr + tr > * { border-top: 1px solid var(--line); }
tbody tr:hover > *, tbody tr:focus-within > * { background: var(--paper); }
.fleet tbody th a { min-height: 24px; font-weight: 650; color: var(--ink); }
.fleet tbody td a, .fleet tbody td button { display: flex; }
tbody td:last-child a { justify-content: center; color: var(--ink-soft); }
tbody small { display: block; margin-top: 2px; font-size: 13px; color: var(--ink-soft); }
.state { display: inline-flex; gap: 6px; align-items: center; color: var(--ink-soft); }
.state i { flex: none; }
.state.active { color: var(--accent); }
.numeric { text-align: right; }
.fleet a.danger { color: var(--tone-danger-dot); }
.fleet a.info { color: var(--tone-info-dot); }
.fleet td button { color: var(--tone-warning-dot); }
.more { justify-content: center; width: 100%; padding-top: 8px; }
.empty { display: flex; gap: 8px; align-items: center; justify-content: center; padding: 24px 0; font-size: 14px; color: var(--ink-soft); }
.empty i { flex: none; font-size: 22px; }
@media (max-width: 1023px) {
  .table-wrap { margin: 0; overflow: visible; }
  table, tbody { display: block; min-width: 0; }
  thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  tbody tr {
    display: grid;
    grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr);
    gap: 10px 12px;
    padding-block: 10px;
    border-top: 1px solid var(--line);
  }
  tbody tr + tr > * { border: none; }
  tbody tr > * { padding: 0; background: transparent; }
  tbody tr > td:nth-child(2) { align-self: center; justify-self: end; }
  tbody small { margin: 0; }
  tbody td[data-label]::before { content: attr(data-label); display: block; margin-bottom: 4px; color: var(--ink-soft); font-size: 12px; }
  tbody .run-info, tbody td.attention { grid-column: 1 / -1; width: auto; }
  tbody td.attention { display: flex; flex-wrap: wrap; gap: 0 14px; align-items: center; }
  tbody td.vacant, tbody td:last-child { display: none; }
  tbody td.numeric { font-family: var(--font-mono); text-align: left; }
  tbody td.numeric:nth-child(5) { text-align: right; }
  .fleet tbody th a { font-size: 16px; }
}
@media (max-width: 767px), (pointer: coarse) {
  .fleet a, .fleet button { min-height: 44px; }
  .fleet tbody th a { min-height: 44px; }
}
</style>
