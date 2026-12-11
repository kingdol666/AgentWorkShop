<script setup lang="ts">
import { computed } from 'vue'
import ActivityDisclosure from './ActivityDisclosure.vue'
import type { EventBlock } from '@/app/composables/workshop/useEventBlocks'
import { statusPhaseOf } from '@/app/composables/workshop/event-blocks/text-utils'

const props = defineProps<{ block: EventBlock }>()
const lines = computed(() => props.block.events.map((event) => {
  const phase = statusPhaseOf(event)
  return {
    seq: event.seq,
    text: phase ? '' : String((event.payload as { text?: string }).text ?? '').trim(),
    phase,
  }
}).filter(line => line.phase || line.text))
const hasThinkingStarted = computed(() => lines.value.some(line => line.phase === 'thinking_started'))
</script>

<template>
  <ActivityDisclosure
    v-if="lines.length"
    class="status-cluster"
    :icon="hasThinkingStarted ? 'i-tabler-bulb' : 'i-tabler-message-dots'"
    :label="$t('workshopActivity.status')"
  >
    <template #detail>
      <template v-if="hasThinkingStarted">
        {{ $t('workshopActivity.thinkingStarted') }} ·
      </template>
      {{ $t('workshopActivity.updates', { n: lines.length }) }}
    </template>
    <ol class="status-list">
      <li
        v-for="line in lines"
        :key="line.seq"
      >
        <span
          :class="line.phase ? 'i-tabler-bulb' : 'i-tabler-point'"
          aria-hidden="true"
        />
        <span>{{ line.phase ? $t('workshopActivity.thinkingStarted') : line.text }}</span>
      </li>
    </ol>
  </ActivityDisclosure>
</template>

<style scoped>
.status-list {
  max-block-size: 240px;
  margin: 0;
  padding: 0;
  overflow: auto;
  font-size: 12px;
  line-height: 1.55;
  color: var(--ink-soft);
  list-style: none;
}
.status-list li {
  display: grid;
  grid-template-columns: 14px minmax(0, 1fr);
  gap: 6px;
  align-items: baseline;
  min-height: 24px;
  padding: 2px 6px 2px 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.status-list li > :first-child { color: var(--ink-faint); }
</style>
