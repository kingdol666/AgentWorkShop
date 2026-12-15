<script setup lang="ts">
/**
 * 交付物群 —— 一般信息块，直接按 Markdown 渲染（不再原始文本 + 折叠展开）。
 * 与相邻流式回复重复的交付物（dupStream）不再重复渲染正文，避免同一回复出现两遍。
 */
import { computed } from 'vue'
import type { EventBlock } from '@/app/composables/workshop/useEventBlocks'

const props = defineProps<{ block: EventBlock }>()

const artifacts = computed(() =>
  props.block.events
    .filter(e => e.type === 'a2a.artifact')
    .map(e => (e.payload as { taskId?: string, artifact: { artifactId: string, name?: string, parts: Array<{ text?: string }> } }).artifact),
)
</script>

<template>
  <div
    v-if="!block.dupStream && artifacts.length"
    class="artifact-cluster"
  >
    <workshop-artifact-card
      v-for="(a, i) in artifacts"
      :key="i"
      :artifact="a"
    />
  </div>
</template>

<style scoped>
.artifact-cluster {
  min-width: 0;
  padding: 2px 0 6px 2px;
}
.artifact-cluster > :deep(.artifact-card) {
  margin-top: 4px;
}
</style>
