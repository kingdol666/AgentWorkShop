<script setup lang="ts">
import { computed } from 'vue'
import { workspaceMentionName, type WorkspaceMentionRef } from '@/app/composables/workshop/workspace-mentions'

const props = defineProps<{
  mention: WorkspaceMentionRef
  dismissible?: boolean
  clickable?: boolean
  disabled?: boolean
  compact?: boolean
  variant?: 'composer' | 'message'
}>()

const emit = defineEmits<{
  remove: []
  open: []
}>()

const { locale } = useI18n()
const name = computed(() => workspaceMentionName(props.mention.path))
const labels = computed(() => locale.value.startsWith('zh')
  ? { file: '文件', folder: '文件夹', remove: '移除路径引用', open: '在工作区打开' }
  : { file: 'File', folder: 'Folder', remove: 'Remove path reference', open: 'Open in workspace' })
const kindLabel = computed(() => props.mention.kind === 'directory' ? labels.value.folder : labels.value.file)
</script>

<template>
  <component
    :is="clickable && !dismissible ? 'button' : 'span'"
    :type="clickable && !dismissible ? 'button' : undefined"
    class="workspace-path-bubble"
    :class="[mention.kind, { 'is-message': variant === 'message', 'is-compact': compact, 'is-clickable': clickable }]"
    :title="`${labels[mention.kind === 'directory' ? 'folder' : 'file']}: ${mention.path}`"
    :aria-label="clickable ? `${labels.open}: ${mention.path}` : undefined"
    @click="clickable && emit('open')"
  >
    <span
      class="bubble-icon"
      aria-hidden="true"
    >
      <span :class="mention.kind === 'directory' ? 'i-tabler-folder' : 'i-tabler-file-text'" />
    </span>
    <span class="bubble-body">
      <span class="bubble-name">{{ name }}</span>
      <span class="bubble-path">{{ mention.path }}</span>
    </span>
    <span class="bubble-kind">{{ kindLabel }}</span>
    <button
      v-if="dismissible"
      type="button"
      class="bubble-remove"
      :disabled="disabled"
      :aria-label="`${labels.remove}: ${mention.path}`"
      :title="labels.remove"
      @click.stop="emit('remove')"
    >
      <span
        class="i-tabler-x"
        aria-hidden="true"
      />
    </button>
  </component>
</template>

<style scoped>
.workspace-path-bubble {
  position: relative;
  display: inline-flex;
  flex: 0 1 auto;
  gap: 7px;
  align-items: center;
  min-width: 0;
  max-width: min(100%, 360px);
  min-height: 40px;
  padding: 5px 8px 5px 6px;
  font: 12.5px/1.3 var(--font-body);
  color: var(--chat-ink);
  text-align: start;
  background:
    radial-gradient(120% 160% at 0% 0%, color-mix(in srgb, var(--chat-accent) 18%, transparent) 0%, transparent 62%),
    linear-gradient(135deg, color-mix(in srgb, var(--chat-accent) 9%, var(--chat-surface)), color-mix(in srgb, var(--chat-accent) 4%, var(--chat-surface-raised)));
  border: 1px solid color-mix(in srgb, var(--chat-accent) 28%, var(--chat-line));
  border-radius: 15px 15px 15px 6px;
  box-shadow: 0 2px 8px color-mix(in srgb, var(--chat-accent) 10%, transparent), inset 0 1px 0 color-mix(in srgb, var(--chat-surface) 75%, transparent);
}
.workspace-path-bubble.is-message { max-width: 100%; }
.workspace-path-bubble.is-compact { min-height: 32px; padding: 4px 7px 4px 5px; border-radius: 12px 12px 12px 5px; }
.workspace-path-bubble.is-clickable { cursor: pointer; }
.workspace-path-bubble.is-clickable:hover { border-color: color-mix(in srgb, var(--chat-accent) 48%, var(--chat-line-strong)); }
.workspace-path-bubble:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
.bubble-icon {
  display: grid;
  flex: none;
  place-items: center;
  width: 26px;
  height: 26px;
  font-size: 14px;
  color: var(--chat-accent);
  background: color-mix(in srgb, var(--chat-accent) 12%, var(--chat-surface));
  border: 1px solid color-mix(in srgb, var(--chat-accent) 22%, transparent);
  border-radius: 9px;
}
.is-compact .bubble-icon { width: 22px; height: 22px; border-radius: 8px; }
.bubble-body { display: flex; flex: 1 1 auto; flex-direction: column; gap: 1px; min-width: 0; }
.bubble-name { overflow: hidden; font-weight: 620; color: var(--chat-ink); text-overflow: ellipsis; white-space: nowrap; }
.bubble-path { overflow: hidden; font: 10.5px/1.3 var(--font-mono); color: var(--chat-ink-faint); text-overflow: ellipsis; white-space: nowrap; }
.bubble-kind { flex: none; padding: 1px 6px; font-size: 10px; font-weight: 600; line-height: 1.5; color: var(--chat-accent); background: var(--chat-accent-soft); border-radius: 999px; }
.bubble-remove {
  display: inline-grid;
  flex: none;
  place-items: center;
  width: 20px;
  height: 20px;
  padding: 0;
  font-size: 12px;
  color: var(--chat-ink-soft);
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: 50%;
  transition: color var(--transition-fast), background-color var(--transition-fast);
}
.bubble-remove:hover:not(:disabled) { color: var(--chat-ink); background: var(--hover-tint); }
.bubble-remove:disabled { cursor: default; opacity: 0.45; }
.bubble-remove:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
@media (prefers-reduced-motion: reduce) {
  .bubble-remove { transition: none; }
}
</style>
