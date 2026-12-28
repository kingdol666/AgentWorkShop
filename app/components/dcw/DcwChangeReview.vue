<script setup lang="ts">
import { computed } from 'vue'
import type { DcwNodeView } from '#shared/dcw-protocol'
import { formatLocalStamp, formatLocalClock } from '~/composables/workshop/useLocalTime'

const props = defineProps<{
  from: number | string | null
  target: number | string
  unit?: string
  node?: DcwNodeView
}>()

const change = computed(() => {
  const { from, target, node } = props
  if (typeof from !== 'number' || typeof target !== 'number') return null
  const delta = target - from
  const value = node ? delta.toFixed(node.decimals) : String(Number(delta.toPrecision(12)))
  return Number(value) > 0 ? '+' + value : value
})
</script>

<template>
  <div class="change-review">
    <div class="change-values">
      <span>{{ from == null || from === '' ? $t('operations.previousUnknown') : from + ' ' + (unit || '') }}</span>
      <span
        aria-hidden="true"
        class="i-tabler-arrow-right"
      />
      <strong>{{ target }} {{ unit }}</strong>
      <span v-if="change != null">{{ $t('dcwDetail.delta') }} {{ change }} {{ unit }}</span>
    </div>
    <small v-if="node">
      {{ $t('dcwDetail.k1dexou6058') }} {{ node.min }} – {{ node.max }} {{ node.unit }}
      <template v-if="node.stepLimit != null"> · Δ ≤ {{ node.stepLimit }} {{ node.unit }}</template>
    </small>
    <small v-if="node">
      {{ $t('dcwDetail.k1deqh0d056') }} {{ node.value == null ? '—' : node.value + ' ' + node.unit }}
      <template v-if="node.lastWriteAt">
        · {{ $t('dcwDetail.lastWrite') }} {{ formatLocalStamp(node.lastWriteAt).slice(0, 10) }} {{ formatLocalClock(node.lastWriteAt) }}
      </template>
    </small>
  </div>
</template>

<style scoped>
.change-review { display: grid; gap: 4px; color: var(--ink-soft); font-size: 14px; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.change-values { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
strong { color: var(--ink); font-size: 16px; }
small { font-size: 13px; }
</style>
