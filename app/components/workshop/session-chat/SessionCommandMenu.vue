<script setup lang="ts">
import { nextTick, watch } from 'vue'
import { commandIcon, type CommandItem } from '@/app/utils/session-commands'

const props = defineProps<{
  id: string
  items: CommandItem[]
  selected: number
  loading: boolean
  catalogError: boolean
}>()
const emit = defineEmits<{ select: [item: CommandItem], highlight: [index: number] }>()
const active = ref<HTMLElement | null>(null)
watch(() => props.selected, async () => {
  await nextTick()
  active.value?.scrollIntoView({ block: 'nearest' })
})
</script>

<template>
  <div class="sc-command-menu">
    <div
      :id="id"
      class="sc-command-list"
      role="listbox"
      :aria-label="$t('sessionComposer.slash.commands')"
    >
      <template
        v-for="(item, index) in items"
        :key="item.id"
      >
        <div
          v-if="index === 0 || items[index - 1]?.group !== item.group"
          class="sc-command-group"
          aria-hidden="true"
        >
          {{ $t(`sessionComposer.slash.${item.group}`) }}
        </div>
        <div
          :id="`${id}-${index}`"
          :ref="el => { if (index === selected) active = el as HTMLElement }"
          class="sc-command-row"
          role="option"
          :aria-selected="index === selected"
          @mousedown.prevent
          @mouseenter="emit('highlight', index)"
          @click="emit('select', item)"
        >
          <span
            class="sc-command-icon"
            :class="[commandIcon(item), { 'is-skill': item.skill }]"
            aria-hidden="true"
          />
          <span class="sc-command-copy">
            <span class="sc-command-name">{{ item.label }}</span>
            <span
              class="sc-command-description"
              :title="item.description"
            >{{ item.description }}</span>
          </span>
          <span
            v-if="item.skill?.source"
            class="sc-command-source"
          >{{ $te(`sessionComposer.slash.source.${item.skill.source}`) ? $t(`sessionComposer.slash.source.${item.skill.source}`) : item.skill.source }}</span>
        </div>
      </template>
      <p
        v-if="!items.length && !loading"
        class="sc-command-status"
      >
        {{ $t('sessionComposer.slash.empty') }}
      </p>
    </div>
    <div
      class="sc-command-footer"
      role="status"
    >
      <span
        class="i-tabler-info-circle"
        aria-hidden="true"
      />
      <span>{{ $t(loading ? 'sessionComposer.slash.loading' : catalogError ? 'sessionComposer.slash.catalogError' : 'sessionComposer.slash.searchHint') }}</span>
      <kbd aria-hidden="true">↑ ↓ ↵</kbd>
    </div>
  </div>
</template>

<style scoped>
.sc-command-menu {
  position: absolute;
  inset-inline: 0;
  inset-block-end: calc(100% + 7px);
  z-index: 8;
  overflow: hidden;
  color: var(--chat-ink);
  background: var(--chat-material);
  border: 1px solid var(--chat-line-strong);
  border-radius: var(--radius-shell);
  box-shadow: var(--chat-shadow);
  backdrop-filter: var(--ui-material-filter);
}
.sc-command-list { max-height: min(252px, 35dvh); padding: 5px; overflow-y: auto; overscroll-behavior: contain; }
.sc-command-group { padding: 7px 9px 4px; font-size: 12px; font-weight: 600; color: var(--chat-ink-soft); }
.sc-command-row { display: flex; gap: 9px; align-items: center; min-height: 38px; padding: 6px 8px; font-size: 13px; cursor: pointer; border-radius: var(--radius-control); }
.sc-command-row[aria-selected='true'] { background: var(--hover-tint); }
.sc-command-icon { flex: none; width: 22px; height: 22px; padding: 3px; font-size: 16px; color: var(--chat-ink-soft); }
.sc-command-icon.is-skill { color: var(--chat-accent); }
.sc-command-copy { display: flex; flex: 1; flex-wrap: wrap; gap: 2px 9px; align-items: baseline; min-width: 0; }
.sc-command-name { max-width: 100%; overflow: hidden; font-weight: 600; text-overflow: ellipsis; white-space: nowrap; }
.sc-command-description { flex: 1 1 160px; min-width: 0; overflow: hidden; color: var(--chat-ink-soft); text-overflow: ellipsis; white-space: nowrap; }
.sc-command-source { flex: none; max-width: 26%; padding: 2px 6px; overflow: hidden; font-size: 12px; color: var(--chat-ink-soft); text-overflow: ellipsis; white-space: nowrap; background: var(--chat-surface-raised); border: 1px solid var(--chat-line); border-radius: 5px; }
.sc-command-status { padding: 7px 9px; margin: 0; font-size: 13px; color: var(--chat-ink-soft); }
.sc-command-footer { display: flex; gap: 7px; align-items: center; padding: 8px 13px; font-size: 12px; color: var(--chat-ink-soft); border-top: 1px solid var(--chat-line); }
.sc-command-footer kbd { flex: 0 0 auto; margin-inline-start: auto; font: inherit; }
</style>
