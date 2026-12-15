<script setup lang="ts">
/**
 * 交付物群 —— 一般信息块，直接按 Markdown 渲染（不再原始文本 + 折叠展开）。
 * 与相邻流式回复重复的 output 交付物不再重复渲染正文；命名的 deliverable 保持可见。
 */
import { computed } from 'vue'
import type { EventBlock } from '@/app/composables/workshop/useEventBlocks'
import { artifactsFromEvents, isOutputArtifact } from '@/app/composables/workshop/event-blocks/artifacts'

const props = defineProps<{ block: EventBlock }>()

const artifacts = computed(() => {
  const list = artifactsFromEvents(props.block.events)
  return props.block.dupStream ? list.filter(artifact => !isOutputArtifact(artifact)) : list
})
</script>

<template>
  <div
    v-if="artifacts.length"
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
