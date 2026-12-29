<script setup lang="ts">
defineProps<{
  updatedAt: number
  degraded: boolean
  refreshing: boolean
  minutes: number
  comparing: boolean
}>()
const emit = defineEmits<{ refresh: [], window: [minutes: number] }>()
const { t, locale } = useI18n()
</script>

<template>
  <header class="status-band">
    <h1>{{ t('home.overview.title') }}</h1>
    <span
      v-if="updatedAt"
      class="updated"
    >{{ t('home.overview.refreshed') }} {{ new Date(updatedAt).toLocaleTimeString(locale, { hour12: false }) }}</span>
    <div class="controls">
      <label class="range">
        <span
          class="i-tabler-clock"
          aria-hidden="true"
        />
        <select
          :value="comparing ? 3 : minutes"
          :disabled="comparing"
          :aria-label="t('home.overview.trendRange')"
          @change="emit('window', Number(($event.target as HTMLSelectElement).value))"
        >
          <option
            v-for="n in [3, 15, 60]"
            :key="n"
            :value="n"
          >
            {{ t('home.overview.minutes', { p0: n }) }}
          </option>
        </select>
      </label>
      <button
        type="button"
        :disabled="refreshing"
        :aria-busy="refreshing"
        @click="emit('refresh')"
      >
        <span
          class="i-tabler-refresh"
          aria-hidden="true"
        />
        {{ t('home.overview.refresh') }}
      </button>
    </div>
    <span
      v-if="degraded"
      class="warning"
      role="status"
    >
      <span class="i-tabler-alert-triangle" />
      {{ t('home.overview.partial') }}
    </span>
  </header>
</template>

<style scoped>
.status-band, .controls, .range, button, .warning {
  display: flex;
  gap: 8px;
  align-items: center;
}
.status-band { flex-wrap: wrap; gap: 8px 20px; }
h1 { margin: 0; font-size: 26px; font-weight: 650; line-height: 1.35; color: var(--ink); }
.updated { font-size: 13px; color: var(--ink-faint); font-variant-numeric: tabular-nums; }
.controls { flex-wrap: wrap; gap: 12px; margin-left: auto; }
.range { position: relative; }
.range span { position: absolute; left: 12px; font-size: 17px; color: var(--ink-soft); pointer-events: none; }
button, select {
  min-height: 38px;
  padding: 0 12px;
  font: inherit;
  font-size: 14px;
  font-weight: 550;
  color: var(--ink);
  cursor: pointer;
  background: var(--surface-card);
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-control);
}
select { padding-left: 36px; }
button:enabled:hover, select:enabled:hover { color: var(--accent-strong); border-color: var(--accent); }
button:disabled, select:disabled { cursor: default; }
button:disabled { opacity: 0.7; }
.warning { flex-basis: 100%; font-size: 14px; color: var(--tone-warning-dot); }
@media (max-width: 767px), (pointer: coarse) {
  button, select { min-height: 44px; }
}
@media (max-width: 640px) {
  h1 { font-size: 24px; }
  .status-band { gap: 8px 12px; }
  .controls { flex-basis: 100%; justify-content: space-between; }
  .updated { font-size: 13px; }
}
</style>
