<script setup lang="ts">
/**
 * 仪表盘状态带 —— 取代旧的大幅装饰 Hero。
 * 只回答一件事:现在全线是否正常、要去哪里处理;读数交给下方的量规带。
 * 纯呈现:数据由页面下发,组件不取数。
 */
const props = defineProps<{
  mode: string
  linesActive: number
  linesTotal: number
  alarmCount: number
  samplesStored: number | null
  ready: boolean
  degraded: boolean
}>()

const { t, locale } = useI18n()
const status = computed(() => {
  const zh = locale.value.startsWith('zh')
  if (props.alarmCount > 0) return t('home.shift.needAttention', { p0: props.alarmCount })
  if (props.degraded) return zh ? '状态数据不可用' : 'Status data unavailable'
  if (!props.ready) return zh ? '等待状态数据' : 'Waiting for status data'
  if (!props.linesTotal) return zh ? '尚未配置产线' : 'No lines configured'
  if (!props.linesActive) return t('home.standBy')
  if (!props.samplesStored) return zh ? '暂无采集样本' : 'No samples available'
  return zh ? '运行监测中' : 'Monitoring in progress'
})
</script>

<template>
  <section class="status-band aw-stagger">
    <div class="sb-main">
      <p class="sb-kicker">
        {{ t('home.kicker') }} · {{ mode }}
      </p>
      <div class="sb-title-row">
        <h1 class="sb-title">
          {{ t('home.heroTitle') }}
          <span class="aw-serif-accent-italic">{{ t('home.heroAccent') }}</span>
        </h1>
        <span
          class="sb-state"
          :class="{ warn: alarmCount > 0 || degraded }"
          role="status"
        >
          <i aria-hidden="true" />
          {{ status }}
        </span>
      </div>
    </div>

    <div class="sb-right">
      <div class="sb-acts">
        <NuxtLink
          class="aw-pill im"
          to="/dcw"
        >
          <span
            class="i-tabler-route im-pop"
            aria-hidden="true"
          />
          {{ t('home.ctaLine') }}
        </NuxtLink>
        <NuxtLink
          class="aw-pill outline im"
          to="/daq"
        >
          <span
            class="i-tabler-wave-sine im-pop"
            aria-hidden="true"
          />
          {{ t('daq.k1emg364011') }}
        </NuxtLink>
        <NuxtLink
          class="aw-pill outline im"
          to="/town"
        >
          <span
            class="i-tabler-map-2 im-pop"
            aria-hidden="true"
          />
          {{ t('home.ctaTown') }}
        </NuxtLink>
      </div>
    </div>
  </section>
</template>

<style scoped>
.status-band {
  display: flex;
  gap: 20px;
  align-items: center;
  justify-content: space-between;
  padding: 14px 18px;
  margin-bottom: var(--gap-block);
  background: var(--paper-raised);
  border: 1px solid var(--line);
  border-radius: var(--radius-panel);
}

.sb-main { min-width: 0; }

.sb-kicker {
  margin: 0 0 3px;
  font-family: var(--font-mono);
  font-size: var(--fs-micro);
  letter-spacing: 0.08em;
  color: var(--ink-faint);
}

.sb-title-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 12px;
  align-items: center;
}

.sb-title {
  margin: 0;
  font-size: 22px;
  font-weight: 650;
  line-height: 1.2;
  color: var(--ink);
}

.sb-state {
  display: inline-flex;
  gap: 6px;
  align-items: center;
  min-height: 24px;
  padding: 2px 8px;
  font-size: 11.5px;
  font-weight: 550;
  color: var(--ink-soft);
  background: var(--tone-neutral-bg);
  border: 1px solid var(--line);
  border-radius: var(--radius-pill);
}

.sb-state.warn {
  color: var(--tone-warning-dot);
  background: var(--tone-warning-bg);
  border-color: color-mix(in srgb, var(--tone-warning-dot) 30%, transparent);
}

.sb-state i {
  width: 6px;
  height: 6px;
  background: currentColor;
  border-radius: 50%;
}

.sb-right {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 8px;
  align-items: flex-end;
}

.sb-acts {
  display: flex;
  gap: 6px;
  align-items: center;
}

@media (max-width: 900px) {

  .status-band {
    flex-direction: column;
    align-items: stretch;
  }

  .sb-right {
    flex-direction: row;
    align-items: center;
    justify-content: space-between;
  }
}

@media (max-width: 640px) {
  .sb-title { font-size: 19px; }
  .sb-right { flex-wrap: wrap; gap: 10px; }
  /* 两枚入口各自半行,完整文案不再被 105px 的窄条裁掉 */
  .sb-acts {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    width: 100%;
  }
  .sb-acts .aw-pill {
    gap: 5px;
    justify-content: center;
    min-width: 0;
    padding: 8px 10px;
    font-size: 12.5px;
    white-space: nowrap;
  }
}
</style>
