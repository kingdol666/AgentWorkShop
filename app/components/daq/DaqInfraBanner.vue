<script setup lang="ts">
/**
 * 基础设施横幅。三种形态:
 *   · 降级(MQTT/Timescale 不可达):在线采集停用 + 一键重连;
 *   · 对象存储不可达(镜像拉不下来等):图像帧落本地磁盘,采集不中断 + 一键重连;
 *   · 默认端口被占用、依赖已改用空闲端口:只提示。
 * 状态与重连动作(含在飞标志)由页面下发。
 */
import type { DaqInfraState } from '@/app/composables/workshop/useDaqStream'

const props = defineProps<{
  infra: DaqInfraState | undefined
  reconnecting: boolean
}>()

const emit = defineEmits<{ reconnect: [] }>()

const { t } = useI18n()
const relocatedText = computed(() =>
  (props.infra?.relocated ?? []).map(r => t('daq.infraRelocatedItem', { p0: r.label, p1: r.to, p2: r.from ?? '' })).join(' · '),
)
</script>

<template>
  <div
    v-if="infra?.degraded || infra?.mqttOnline === false || infra?.tsdbOnline === false || infra?.objectStoreOnline === false"
    role="status"
    class="infra-banner"
  >
    <span class="i-tabler-alert-triangle" />
    <span class="txt">{{ infra.warning }}</span>
    <button
      class="pill-btn"
      :disabled="reconnecting"
      @click="emit('reconnect')"
    >
      {{ reconnecting ? $t('daq.k1ld43ur094') : $t('daq.kzg9805110') }}
    </button>
  </div>
  <div
    v-else-if="infra?.mode === 'embedded' && infra.fallbackReason"
    class="infra-banner"
    role="status"
  >
    <span
      class="i-tabler-database"
      aria-hidden="true"
    />
    <span class="txt">
      <b>{{ $t('daq.autoEmbedded') }}</b>
      <template v-if="infra.fallbackReason === 'previous-fallback'">{{ $t('daq.previousFallback') }}</template>
      <template v-else>{{ infra.fallbackReason === 'compose-missing' ? $t('daq.composeAbsent') : $t('daq.dockerAbsent') }}</template>
      {{ $t('daq.localStoreNotice') }}
    </span>
  </div>
  <div
    v-else-if="relocatedText"
    class="infra-banner good"
  >
    <span class="i-tabler-info-circle" />
    <span class="txt">{{ $t('daq.infraRelocated') }}{{ relocatedText }}</span>
  </div>
</template>
