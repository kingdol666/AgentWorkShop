<script setup lang="ts">
/**
 * 思考块 — reasoning 快照的 ChatGPT 式渲染。
 *
 *  - 流式中自动展开、落定后自动收起(ActivityDisclosure 的受控 open);
 *  - 正文按 mdLite 渲染(段落/列表/行内代码/围栏代码),整体低对比、可滚动;
 *  - 空/纯标点快照不占行(调用方已用 isNoiseText 过滤,这里再兜一层)。
 */
import { computed, ref, watch } from 'vue'
import ActivityDisclosure from './ActivityDisclosure.vue'
import { isNoiseText, mdLite, type EventBlock } from '@/app/composables/workshop/useEventBlocks'
import { useFrameText } from '@/app/composables/workshop/useFrameText'

const props = defineProps<{ block: EventBlock }>()

const running = computed(() => !props.block.settled)
const text = useFrameText(() => props.block.overrideText ?? '', () => running.value)
const visible = computed(() => !isNoiseText(text.value))
const rendered = computed(() => mdLite(text.value))
const chars = computed(() => text.value.trim().length)
const viewport = ref<HTMLElement>()
let follow = true
function trackScroll(): void {
  const el = viewport.value
  if (el?.clientHeight) follow = el.scrollHeight - el.clientHeight - el.scrollTop < 24
}
watch([viewport, text], ([el]) => {
  if (el && running.value && follow) el.scrollTop = el.scrollHeight
}, { flush: 'post' })
</script>

<template>
  <ActivityDisclosure
    v-if="visible"
    class="thinking-cluster"
    icon="i-tabler-brain"
    :label="$t(running ? 'workshopActivity.thinkingRunning' : 'workshopActivity.thinking')"
    :open="running"
  >
    <template #detail>
      <span
        v-if="running"
        class="thinking-live"
      >
        <span
          class="thinking-pulse"
          aria-hidden="true"
        />
      </span>
      <span>{{ $t('workshopActivity.thinkingChars', { n: chars }) }}</span>
    </template>
    <!-- eslint-disable vue/no-v-html -- mdLite escapes text before adding markup -->
    <div
      ref="viewport"
      class="thinking-text"
      tabindex="0"
      @scroll.passive="trackScroll"
      v-html="rendered"
    />
    <!-- eslint-enable vue/no-v-html -->
  </ActivityDisclosure>
</template>

<style scoped>
.thinking-cluster :deep(.activity-label) {
  color: var(--ink-soft);
}

.thinking-live {
  display: inline-flex;
  margin-inline-end: 6px;
  align-items: center;
  vertical-align: middle;
}

.thinking-pulse {
  width: 5px;
  height: 5px;
  background: var(--tone-info-dot);
  border-radius: 50%;
  animation: thinking-breathe 1.4s ease-in-out infinite;
}

.thinking-text {
  max-block-size: min(280px, 34dvh);
  padding-block: 2px 6px;
  overflow: auto;
  scrollbar-width: thin;
  font-size: 14px;
  line-height: 1.7;
  color: var(--chat-ink-soft);
  overflow-wrap: anywhere;
}
.thinking-text:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }

.thinking-text :deep(p) { margin: 0 0 6px; }
.thinking-text :deep(p:last-child) { margin-bottom: 0; }
.thinking-text :deep(h3),
.thinking-text :deep(h4),
.thinking-text :deep(h5) {
  margin: 10px 0 4px;
  font-size: 13px;
  font-weight: 600;
  color: var(--ink);
}
.thinking-text :deep(ul),
.thinking-text :deep(ol) {
  margin: 3px 0 7px;
  padding-left: 18px;
}
.thinking-text :deep(li) { margin: 1px 0; }
.thinking-text :deep(li::marker) { color: var(--ink-faint); }
.thinking-text :deep(code) {
  padding: 1px 4px;
  font-family: var(--font-mono);
  font-size: 11.5px;
  background: var(--paper-deep);
  border-radius: var(--radius-chip);
}
.thinking-text :deep(.code-block) {
  margin: 6px 0;
  overflow: hidden;
  background: var(--paper-deep);
  border: 1px solid var(--line);
  border-radius: var(--radius-chip);
}
.thinking-text :deep(.code-head) {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 4px 8px;
  font-family: var(--font-mono);
  font-size: var(--fs-micro);
  color: var(--ink-faint);
  border-bottom: 1px solid var(--divider-hair);
}
.thinking-text :deep(.code-block pre) {
  padding: 8px 10px;
  margin: 0;
  overflow-x: auto;
}
.thinking-text :deep(.code-block code) { padding: 0; background: transparent; }
.thinking-text :deep(blockquote) {
  padding: 2px 0 2px 10px;
  margin: 6px 0;
  color: var(--ink-faint);
  border-left: 2px solid var(--line-strong);
}

@keyframes thinking-breathe {
  0%, 100% { opacity: 0.45; transform: scale(0.9); }
  50% { opacity: 1; transform: scale(1.15); }
}

@media (prefers-reduced-motion: reduce) {
  .thinking-pulse { animation: none; }
}
</style>
