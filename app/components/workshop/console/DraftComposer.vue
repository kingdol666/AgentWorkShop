<script setup lang="ts">
import Composer from '../Composer.vue'
import type { IdeFileContext } from '@/app/composables/workshop/ide-types'

const props = defineProps<{ channelId: string, fileContext?: IdeFileContext | null }>()
const composer = ref<InstanceType<typeof Composer> | null>(null)
defineExpose({ canLeaveDraft: () => composer.value?.canLeaveDraft() ?? true })
const workProjectId = defineModel<string | null>('workProjectId', { default: null })
const emit = defineEmits<{
  (e: 'sessionStarted', payload: { sessionId: string, kind: 'chat' | 'message' | 'task', toAgentName?: string }): void
}>()
</script>

<template>
  <Composer
    ref="composer"
    v-model:work-project-id="workProjectId"
    class="draft-composer"
    :channel-id="props.channelId"
    :file-context="props.fileContext"
    @session-started="emit('sessionStarted', $event)"
  />
</template>

<style scoped>
.composer.draft-composer {
  flex: none;
  padding: 8px var(--ws-gutter) 12px;
  background: transparent;
  border-block-start: 0;
}
.draft-composer :deep(.composer-box) {
  max-width: var(--ws-content-width);
  background: var(--chat-surface);
  border-color: var(--ws-line);
  border-radius: 20px;
  box-shadow: 0 4px 18px rgb(0 0 0 / 6%);
}
.draft-composer :deep(.composer-box:focus-within) {
  border-color: var(--chat-line-strong);
}
.draft-composer :deep(.composer-hint) {
  max-width: var(--ws-content-width);
  gap: 4px 12px;
  padding-inline: 2px;
}
.draft-composer :deep(.composer-bar .aw-seg button.on) {
  color: var(--ws-accent);
  background: var(--ws-selected);
}
.draft-composer :deep(.composer-bar .send-btn) { border-radius: var(--radius-pill); }
.draft-composer :deep(.composer-box :is(.composer-input, .send-btn, .chip-toggle, .aw-seg button):focus-visible) {
  outline: 2px solid var(--ws-focus);
  outline-offset: 2px;
}
.draft-composer :deep(.composer-box .composer-input:focus-visible) { outline-offset: -2px; }

@media (max-width: 1023.98px) {
  .composer.draft-composer { padding-block-end: calc(8px + env(safe-area-inset-bottom)); }
  .draft-composer :deep(.composer-bar .cb-left) { flex: 1 1 12rem; min-width: 0; }
  .draft-composer :deep(.composer-bar .cb-right) { flex: 0 0 auto; margin-inline-start: auto; }
}
@media (prefers-reduced-motion: reduce) {
  .draft-composer :deep(.composer-box .send-btn) { transition: none; transform: none; }
}
</style>
