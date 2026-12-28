<script setup lang="ts">
import type { WriteReceipt } from '../../pages/dcw/composables/writeReceipt'

defineProps<{ receipt: WriteReceipt, simulated?: boolean }>()

const icons = {
  'readback-verified': 'i-tabler-circle-check',
  'transport-ack': 'i-tabler-route',
  'echo-ack': 'i-tabler-arrow-back-up',
  'unverified': 'i-tabler-alert-triangle',
  'pending': 'i-tabler-help-circle',
  'failed': 'i-tabler-circle-x',
}
</script>

<template>
  <span
    class="receipt"
    :class="receipt"
    :title="$t('operations.ackTitle')"
  >
    <span
      :class="icons[receipt]"
      aria-hidden="true"
    />
    <span v-if="simulated">{{ $t('dcwDetail.simulated') }}</span>
    <slot>{{ $t(`operations.ack.${receipt}`) }}</slot>
  </span>
</template>

<style scoped>
.receipt {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 8px;
  color: var(--tone-warning-dot);
  background: var(--tone-warning-bg);
  font-size: 13px;
  font-weight: 600;
  line-height: 1.4;
  border-radius: 6px;
}
.receipt > span:first-child { flex: none; font-size: 16px; }
.readback-verified { color: var(--tone-success-dot); background: var(--tone-success-bg); }
.transport-ack, .echo-ack { color: var(--tone-info-dot); background: var(--tone-info-bg); }
.failed { color: var(--tone-danger-dot); background: var(--tone-danger-bg); }
</style>
