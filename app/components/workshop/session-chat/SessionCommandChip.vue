<script setup lang="ts">
import { commandIcon, type CommandItem } from '@/app/utils/session-commands'

defineProps<{ item: CommandItem, removable?: boolean, disabled?: boolean }>()
const emit = defineEmits<{ remove: [] }>()
</script>

<template>
  <span
    class="command-chip"
    :class="{ 'is-skill': item.skill }"
    :title="item.description || item.label"
  >
    <span
      class="command-chip-icon"
      :class="commandIcon(item)"
      aria-hidden="true"
    />
    <span class="command-chip-label">{{ item.skill?.name ?? item.label }}</span>
    <button
      v-if="removable"
      class="command-chip-remove"
      type="button"
      :disabled="disabled"
      :aria-label="$t('sessionComposer.slash.removeCommand', { name: item.label })"
      @click="emit('remove')"
    >
      <span
        class="i-tabler-x"
        aria-hidden="true"
      />
    </button>
  </span>
</template>

<style scoped>
.command-chip {
  display: inline-flex;
  gap: 5px;
  align-items: center;
  width: fit-content;
  max-width: 100%;
  min-width: 0;
  min-height: 25px;
  padding: 1px 7px;
  font-size: 13px;
  font-weight: 550;
  line-height: 1.35;
  color: var(--chat-ink-soft);
  vertical-align: middle;
  background: var(--chat-surface-raised);
  border: 1px solid var(--chat-line);
  border-radius: 6px;
}
.command-chip.is-skill {
  color: var(--chat-accent);
  background: var(--chat-accent-soft);
  border-color: color-mix(in srgb, var(--chat-accent) 23%, transparent);
}
.command-chip-icon { flex: none; font-size: 15px; }
.command-chip-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.command-chip-remove {
  display: grid;
  flex: none;
  place-items: center;
  width: 20px;
  height: 20px;
  padding: 0;
  margin-inline-end: -3px;
  color: inherit;
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: 4px;
}
.command-chip-remove:hover:not(:disabled) { background: var(--hover-tint); }
.command-chip-remove:disabled { opacity: 0.55; cursor: default; }
</style>
