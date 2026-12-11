<script setup lang="ts">
/* Shared rich-text body for live output and saved transcript entries. */
import { computed } from 'vue'
import { buildStreamText, mdLiteMentions, type EventBlock, type MentionMember } from '@/app/composables/workshop/useEventBlocks'
import { useEntitiesStore } from '@/app/stores/workshop/entities'

const props = defineProps<{ block: EventBlock }>()

const entities = useEntitiesStore()

/** @提及点击 → 打开 Agent 抽屉(w/[wsId] provide;缺省安全兜底) */
const openAgent = inject<(target: { channelId: string, agentId: string }) => void>(
  'aw:open-agent',
  () => {},
)

const channelId = computed(() => props.block.events[0]?.channelId ?? '')

/** 本 channel 成员表(LLM 正文里的 @成员 高亮) */
const members = computed<MentionMember[]>(() =>
  (entities.agents[channelId.value] ?? []).map(a => ({ agentId: a.agentId, name: a.name })),
)

/** 正文内提及 pill 点击(事件委托) */
const onBodyClick = (ev: MouseEvent): void => {
  const el = (ev.target as HTMLElement).closest<HTMLElement>('.md-mention')
  if (!el) return
  const agentId = el.dataset.agentId
  if (agentId) openAgent({ channelId: channelId.value, agentId })
}

// Use the text already received. Replaying it character by character can leave
// short fragments visible after the source has finished or the view is reopened.
const full = computed(() => buildStreamText(props.block))
const rendered = computed(() => mdLiteMentions(full.value, members.value))
</script>

<template>
  <div
    v-if="block.coveredBy"
    class="stream-covered"
  >
    <span class="i-tabler-corner-right-up" />
    <span>{{ $t('clusterStream.kpk9wff001') }}</span>
  </div>
  <div
    v-else-if="full.trim()"
    class="stream-bubble"
    @click="onBodyClick"
  >
    <!-- eslint-disable vue/no-v-html -- mdLiteMentions escapes text before adding markup -->
    <div
      class="stream-text prose"
      v-html="rendered"
    />
    <!-- eslint-enable vue/no-v-html -->
  </div>
</template>

<style scoped>
/* Narrative stays on the timeline surface; only quoted/code content is framed. */
.stream-bubble { min-width: 0; }

.stream-text {
  padding-block: 3px 5px;
  margin: 0;
  font-size: 14px;
  line-height: 1.7;
  color: var(--ink);
  overflow-wrap: anywhere;
}

.prose :deep(p) { margin: 0 0 7px; }
.prose :deep(p:last-child) { margin-bottom: 0; }
.prose :deep(h3),
.prose :deep(h4),
.prose :deep(h5) {
  margin: 12px 0 5px;
  font-family: var(--font-body);
  font-weight: 600;
  font-size: 15px;
  letter-spacing: -0.015em;
  line-height: 1.35;
  color: var(--ink);
}
.prose :deep(h3):first-child,
.prose :deep(h4):first-child,
.prose :deep(h5):first-child { margin-top: 3px; }
.prose :deep(ul) {
  margin: 3px 0 8px;
  padding-left: 20px;
  list-style: disc;
}
/* ⚠️ 一个选择器里只能出现**一次** :deep()。
 * 写成 `.prose :deep(ul) :deep(ul)` 时,Vue 只把第一个转换掉(作用域属性挂到 .prose),
 * 第二个会**原样留在产物 CSS 里** → lightningcss 报
 * "'deep' is not recognized as a valid pseudo-class"(实测构建告警),
 * 浏览器也认不得这条规则,嵌套列表样式其实是失效的。
 * 正确写法是把后代关系放进 :deep() 内部。 */
.prose :deep(ul ul) {
  margin: 2px 0 4px;
  list-style: circle;
}
.prose :deep(li) {
  margin: 2px 0;
  padding-left: 1px;
}
.prose :deep(li::marker) {
  color: var(--ink-faint);
}
.prose :deep(code) {
  padding: 1px 5px;
  font-family: var(--font-mono);
  font-size: 11.5px;
  background: var(--paper-deep);
  border-radius: var(--radius-chip);
}
.prose :deep(blockquote) {
  margin: 7px 0;
  padding: 4px 4px 4px 12px;
  color: var(--ink-soft);
  border-left: 3px solid var(--line-strong);
  border-radius: 0 var(--radius-chip) var(--radius-chip) 0;
  background: color-mix(in srgb, var(--paper) 55%, transparent);
}
.prose :deep(b) { font-weight: 650; }
.prose :deep(a) {
  color: var(--tone-info-dot);
  text-decoration: underline;
  text-underline-offset: 2px;
}

/* 围栏代码块:头栏(语言 + 复制)+ 等宽正文(现代 harness 标配) */
.prose :deep(.code-block) {
  margin: 7px 0;
  overflow: hidden;
  background: var(--paper-deep);
  border: 1px solid var(--line);
  border-radius: var(--radius-chip);
}

.prose :deep(.code-head) {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 4px 6px 4px 10px;
  border-bottom: 1px solid var(--divider-hair);
}

.prose :deep(.code-lang) {
  font-family: var(--font-mono);
  font-size: var(--fs-micro);
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--ink-faint);
}

.prose :deep(.code-copy) {
  padding: 1px 8px;
  font-family: var(--font-mono);
  font-size: var(--fs-micro);
  color: var(--ink-soft);
  cursor: pointer;
  background: var(--paper-raised);
  border: 1px solid var(--line);
  border-radius: var(--radius-chip);
  transition: color var(--transition-fast), border-color var(--transition-fast);
}

.prose :deep(.code-copy:hover) {
  color: var(--ink);
  border-color: var(--line-strong);
}

.prose :deep(.code-block pre) {
  margin: 0;
  padding: 8px 10px;
  overflow-x: auto;
}

.prose :deep(.code-block code) {
  padding: 0;
  font-size: 11px;
  line-height: 1.55;
  background: transparent;
  border-radius: 0;
}

.stream-covered {
  display: flex;
  gap: 6px;
  padding: 1px 0;
  align-items: center;
  font-size: 11px;
  opacity: 0.5;
  color: var(--ink-soft);
}
</style>
