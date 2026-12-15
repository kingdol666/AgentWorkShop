<script setup lang="ts">
import { computed } from 'vue'
import { lineLabelOf, type IdeWorkspaceContext } from '@/app/composables/workshop/ide-types'

const props = defineProps<{
  context: IdeWorkspaceContext & { fileName?: string, dirty?: boolean }
  dismissible?: boolean
  clickable?: boolean
  compact?: boolean
}>()

const emit = defineEmits<{
  dismiss: []
  click: []
}>()

const { locale } = useI18n()
const labels = computed(() => locale.value.startsWith('zh')
  ? { label: '当前文件', dismiss: '移除文件上下文', open: '打开当前文件' }
  : { label: 'Current file', dismiss: 'Remove file context', open: 'Open current file' })
const name = computed(() => props.context.fileName || props.context.path.split('/').at(-1) || props.context.path)
const lines = computed(() => lineLabelOf(props.context))
</script>

<template>
  <component
    :is="clickable && !dismissible ? 'button' : 'div'"
    :type="clickable && !dismissible ? 'button' : undefined"
    class="file-context-chip"
    :class="{ 'is-clickable': clickable, 'is-compact': compact }"
    :title="`${labels.label}: ${context.path}${lines ? ` (${lines})` : ''}`"
    :aria-label="clickable ? `${labels.open}: ${context.path}` : undefined"
    :role="clickable && dismissible ? 'button' : undefined"
    :tabindex="clickable && dismissible ? 0 : undefined"
    @click="clickable && emit('click')"
    @keydown.enter.self="clickable && emit('click')"
  >
    <span
      class="i-tabler-file-code file-context-icon"
      aria-hidden="true"
    />
    <span class="file-context-name">{{ name }}</span>
    <span
      v-if="context.path.includes('/')"
      class="file-context-path"
    >{{ context.path }}</span>
    <span
      v-if="lines"
      class="file-context-lines"
    >{{ lines }}</span>
    <span
      v-if="context.dirty"
      class="file-context-dirty"
      :title="locale.startsWith('zh') ? '未保存' : 'Unsaved'"
      aria-hidden="true"
    />
    <button
      v-if="dismissible"
      type="button"
      class="file-context-remove"
      :aria-label="labels.dismiss"
      :title="labels.dismiss"
      @click.stop="emit('dismiss')"
    >
      <span
        class="i-tabler-x"
        aria-hidden="true"
      />
    </button>
  </component>
</template>

<style scoped>
.file-context-chip {
  display: inline-flex;
  gap: 5px;
  align-items: center;
  min-width: 0;
  max-width: 100%;
  min-height: 24px;
  padding: 2px 6px;
  font: 12px/1.4 var(--font-body);
  color: var(--chat-ink-soft);
  text-align: start;
  background: var(--chat-surface-raised);
  border: 1px solid var(--chat-line);
  border-radius: 6px;
}
.file-context-chip.is-clickable { cursor: pointer; }
.file-context-chip.is-clickable:hover {
  color: var(--chat-ink);
  border-color: var(--chat-line-strong);
  background: var(--chat-surface);
}
.file-context-chip:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
.file-context-chip.is-compact { min-height: 22px; padding-inline: 5px; }
.file-context-icon { flex: none; font-size: 14px; color: var(--chat-accent); }
.file-context-name {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  font-weight: 550;
  color: var(--chat-ink);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.file-context-path {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  font: 11px/1.4 var(--font-mono);
  color: var(--chat-ink-faint);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.file-context-lines {
  flex: none;
  font: 11px/1.4 var(--font-mono);
  color: var(--chat-ink-faint);
}
.file-context-dirty {
  flex: none;
  width: 6px;
  height: 6px;
  background: var(--chat-accent);
  border-radius: 50%;
}
.file-context-remove {
  display: inline-grid;
  flex: none;
  place-items: center;
  width: 18px;
  height: 18px;
  padding: 0;
  margin-inline-start: 1px;
  font-size: 12px;
  color: var(--chat-ink-faint);
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: 4px;
}
.file-context-remove:hover { color: var(--chat-ink); background: var(--ws-hover); }
.file-context-remove:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
</style>
