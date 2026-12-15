<script setup lang="ts">
/**
 * 过程摘要 — 中间状态文本(非思考、非工具)的聚合块。
 *
 * 展开态列出全部行;折叠态直接内联最新一行文本(ChatGPT 式过程提示),
 * 不再只显示「开始思考 · N 条更新」而没有内容。纯标点/空文本行不占行。
 */
import { computed } from 'vue'
import ActivityDisclosure from './ActivityDisclosure.vue'
import MarkdownContent from '../MarkdownContent.vue'
import { isNoiseText, type EventBlock } from '@/app/composables/workshop/useEventBlocks'

const props = defineProps<{ block: EventBlock }>()

const lines = computed(() => props.block.events
  .map(event => ({
    seq: event.seq,
    text: String((event.payload as { text?: string }).text ?? '').trim(),
  }))
  .filter(line => !isNoiseText(line.text)))
const latest = computed(() => lines.value.at(-1)?.text ?? '')
</script>

<template>
  <ActivityDisclosure
    v-if="lines.length"
    class="status-cluster"
    icon="i-tabler-message-dots"
    :label="$t('workshopActivity.status')"
  >
    <template #detail>
      <span
        class="status-latest"
        :title="latest"
      >{{ latest }}</span>
      <span class="status-count">{{ $t('workshopActivity.updates', { n: lines.length }) }}</span>
    </template>
    <ol class="status-list">
      <li
        v-for="line in lines"
        :key="line.seq"
      >
        <span
          class="i-tabler-point"
          aria-hidden="true"
        />
        <MarkdownContent
          class="status-line-md"
          :source="line.text"
          :show-copy="false"
          variant="compact"
        />
      </li>
    </ol>
  </ActivityDisclosure>
</template>

<style scoped>
.status-latest {
  max-width: min(46ch, 100%);
  overflow: hidden;
  font-size: 11.5px;
  color: var(--ink-soft);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.status-count {
  flex: none;
  font-variant-numeric: tabular-nums;
  color: var(--ink-faint);
}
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
.status-line-md :deep(.aw-md-body) {
  font-size: 12px;
  line-height: 1.55;
  color: var(--ink-soft);
}
</style>
