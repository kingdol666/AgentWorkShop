<script setup lang="ts">
/**
 * 仪表盘量规统计带 —— 一排 6 格仪表读数(KPI)。
 * 纯呈现:读数由页面下发,组件不取数;列数按可用宽度收敛靠 .aw-gauge-band 的 --cols。
 */
defineProps<{
  linesActive: number | null
  linesTotal: number | null
  dcwOnline: number | null
  dcwTotal: number | null
  daqOnline: number | null
  daqTotal: number | null
  samplesStored: number | null
  /** 本次运行新增入库数(累计值来自时序库、跨重启保持;并排显示免得重启后被误读成归零) */
  samplesStoredSession?: number | null
  writeRate: number | null
  /** null = 告警快照未成功加载;0 = 已确认无告警(不能把确认零显示成未知) */
  alarmCount: number | null
}>()

const { t } = useI18n()
</script>

<template>
  <!-- 量规统计带:一块仪表盘,不是一排各自为政的卡(底部量程刻度是签名) -->
  <div class="aw-gauge-band aw-stagger">
    <div class="aw-gauge">
      <span class="aw-gauge-label">{{ t('home.kpi.lines') }}</span>
      <span class="aw-gauge-value">
        <span class="aw-readout">{{ linesActive ?? "—" }}<small v-if="linesTotal !== null">/{{ linesTotal }}</small></span>
      </span>
    </div>
    <div class="aw-gauge">
      <span class="aw-gauge-label">{{ t('home.kpi.dcwNodes') }}</span>
      <span class="aw-gauge-value">
        <span class="aw-readout">{{ dcwOnline ?? "—" }}<small v-if="dcwTotal !== null">/{{ dcwTotal }}</small></span>
      </span>
    </div>
    <div class="aw-gauge">
      <span class="aw-gauge-label">{{ t('home.kpi.daqNodes') }}</span>
      <span class="aw-gauge-value">
        <span class="aw-readout">{{ daqOnline ?? "—" }}<small v-if="daqTotal !== null">/{{ daqTotal }}</small></span>
      </span>
    </div>
    <div
      class="aw-gauge"
      :title="samplesStored !== null || samplesStoredSession != null ? t('home.kpi.samplesTip') : undefined"
    >
      <span class="aw-gauge-label">{{ t('home.kpi.samples') }}</span>
      <span class="aw-gauge-value">
        <span class="aw-readout">{{ samplesStored ?? "—" }}<small
          v-if="samplesStoredSession != null"
          :title="t('home.kpi.samplesSessionTip')"
        > +{{ samplesStoredSession }} {{ t('home.kpi.samplesSession') }}</small></span>
      </span>
    </div>
    <div class="aw-gauge">
      <span class="aw-gauge-label">{{ t('home.kpi.writeRate') }}</span>
      <span class="aw-gauge-value">
        <span class="aw-readout">{{ writeRate ?? "—" }}<small v-if="writeRate !== null">%</small></span>
      </span>
    </div>
    <div
      class="aw-gauge"
      :class="{ 'is-alarm': (alarmCount ?? 0) > 0 }"
    >
      <span class="aw-gauge-label">{{ t('home.kpi.alarms') }}</span>
      <span class="aw-gauge-value">
        <span class="aw-readout">{{ alarmCount ?? "—" }}</span>
      </span>
    </div>
  </div>
</template>

<style scoped>
/* ---------- 量规统计带:列数按可用宽度收敛(6 → 3 → 2,永不挤成一条) ---------- */
.aw-gauge-band {
  --cols: 6;
  margin-bottom: var(--gap-block);
}
@media (max-width: 1240px) {
  .aw-gauge-band { --cols: 3; }
}
@media (max-width: 720px) {
  .aw-gauge-band { --cols: 2; }
}
</style>
