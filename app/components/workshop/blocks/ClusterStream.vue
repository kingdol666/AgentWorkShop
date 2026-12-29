<script setup lang="ts">
/* Shared rich Markdown body for live output and saved transcript entries. */
import { computed, inject } from 'vue'
import { buildStreamText, type EventBlock, type MentionMember } from '@/app/composables/workshop/useEventBlocks'
import { useEntitiesStore } from '@/app/stores/workshop/entities'
import { useFrameText } from '@/app/composables/workshop/useFrameText'
import MarkdownContent from '../MarkdownContent.vue'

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
const full = useFrameText(() => buildStreamText(props.block), () => !props.block.settled)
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
    <MarkdownContent
      :source="full"
      :members="members"
      :streaming="!block.settled"
      :show-copy="true"
    />
  </div>
</template>

<style scoped>
.stream-bubble { min-width: 0; }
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
