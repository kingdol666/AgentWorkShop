<script setup lang="ts">
defineProps<{
  secondary?: boolean
  loading?: boolean
  linesActive?: number | null
  linesTotal?: number | null
  dcwOnline?: number | null
  dcwTotal?: number | null
  daqOnline?: number | null
  daqTotal?: number | null
  samplesStored?: number | null
  samplesStoredSession?: number | null
  writeRate?: number | null
  alarmCount?: number | null
  approvalCount?: number | null
}>()
const { t } = useI18n()
</script>

<template>
  <section
    v-if="!secondary"
    class="readings"
    :class="{ loading }"
    :aria-busy="loading"
    :aria-label="t('home.overview.title')"
  >
    <NuxtLink to="/dcw">
      <span><i class="i-tabler-building-factory-2" />{{ t('home.kpi.lines') }}</span>
      <strong>{{ linesActive ?? "—" }}<small v-if="linesTotal != null"> / {{ linesTotal }}</small></strong>
    </NuxtLink>
    <NuxtLink to="/daq">
      <span><i class="i-tabler-activity" />{{ t('home.overview.count') }}</span>
      <strong>{{ daqOnline ?? "—" }}<small v-if="daqTotal != null"> / {{ daqTotal }}</small></strong>
    </NuxtLink>
    <a href="#dashboard-queue">
      <span><i class="i-tabler-alert-circle" />{{ t('home.kpi.alarms') }}</span>
      <strong :class="{ danger: (alarmCount ?? 0) > 0 }">{{ alarmCount ?? "—" }}</strong>
    </a>
    <a href="#dashboard-queue">
      <span><i class="i-tabler-clipboard-check" />{{ t('home.overview.approval') }}</span>
      <strong :class="{ warning: (approvalCount ?? 0) > 0 }">{{ approvalCount ?? "—" }}</strong>
    </a>
  </section>
  <section
    v-else
    class="readings secondary"
    :aria-label="t('home.overview.diagnostics')"
  >
    <NuxtLink to="/dcw">
      <span>{{ t('home.kpi.dcwNodes') }}</span>
      <strong>{{ dcwOnline ?? "—" }}<small v-if="dcwTotal != null"> / {{ dcwTotal }}</small></strong>
    </NuxtLink>
    <NuxtLink
      to="/daq"
      :title="t('home.kpi.samplesTip')"
    >
      <span>{{ t('home.kpi.samples') }}</span>
      <strong>{{ samplesStored ?? "—" }}<small
        v-if="samplesStoredSession != null"
        :title="t('home.kpi.samplesSessionTip')"
      > +{{ samplesStoredSession }} {{ t('home.kpi.samplesSession') }}</small></strong>
    </NuxtLink>
    <NuxtLink to="/operations">
      <span>{{ t('home.kpi.writeRate') }}</span>
      <strong>{{ writeRate ?? "—" }}<small v-if="writeRate != null">%</small></strong>
    </NuxtLink>
  </section>
</template>

<style scoped>
.readings {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  padding: 18px 0;
  box-shadow: var(--aw-v6-panel-edge);
  background: var(--surface-card);
  border: 1px solid var(--line);
  border-radius: var(--radius-panel);
}
.readings > a {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 0 clamp(16px, 2vw, 32px);
  color: var(--ink);
  text-decoration: none;
}
.readings > a + a::before {
  position: absolute;
  inset: 4px auto 4px 0;
  width: 1px;
  content: '';
  background: var(--line);
}
.readings a:hover > span, .readings a:focus-visible > span { color: var(--accent-strong); }
.readings a:hover strong:not(.warning, .danger) { color: var(--accent-strong); }
.readings a:focus-visible { outline-offset: -2px; }
.readings span { display: flex; gap: 8px; align-items: center; font-size: 14px; color: var(--ink-soft); }
.readings i { flex: 0 0 auto; font-size: 18px; color: var(--accent); }
.readings a:has(.danger) i { color: var(--tone-danger-dot); }
.readings a:has(.warning) i { color: var(--tone-warning-dot); }
.readings:not(.secondary) a { align-items: start; }
.readings:not(.secondary) strong { letter-spacing: -0.025em; }
.readings:not(.secondary) small { margin-inline-start: 3px; letter-spacing: normal; }
@media (min-width: 1200px) {
  .readings:not(.secondary) a { display: grid; grid-template-columns: auto minmax(0, 1fr); column-gap: 12px; }
  .readings:not(.secondary) a > span { display: contents; }
  .readings:not(.secondary) i { grid-row: span 2; margin-block-start: 2px; font-size: 21px; }
  .readings:not(.secondary) strong { grid-column: 2; }
}
.readings strong { margin-top: auto; font-size: 32px; font-weight: 600; line-height: 1.16; overflow-wrap: anywhere; }
.readings small { font-size: 15px; font-weight: 450; color: var(--ink-soft); }
.danger { color: var(--tone-danger-dot); }
.warning { color: var(--tone-warning-dot); }
.loading strong { width: 72px; color: transparent; background: var(--paper-deep); border-radius: 6px; }
.secondary { grid-template-columns: 1fr 1.55fr 1fr; }
.secondary strong { font-size: 24px; }
.secondary small { font-size: 13px; }
@media (max-width: 767px) {
  .readings { grid-template-columns: repeat(2, minmax(0, 1fr)); row-gap: 16px; padding: 12px 0; }
  .readings > a { gap: 4px; padding: 0 12px; }
  .readings > a:nth-child(odd)::before { display: none; }
  .readings span { gap: 4px; font-size: 13px; }
  .readings strong { font-size: 25px; }
  .secondary > a:nth-child(2) { grid-column: 1 / -1; grid-row: 2; }
  .secondary > a:nth-child(2)::before { display: none; }
  .secondary > a:nth-child(3)::before { display: block; }
}
</style>
