<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { AddSessionAgentInput } from '@/app/composables/workshop/useWorkshopApi'

const props = defineProps<{
  open: boolean
  candidates: Array<{ id: string, name: string, harness: string, role: 'lead' | 'worker' }>
  loading?: boolean
}>()

const emit = defineEmits<{
  (e: 'update:open', open: boolean): void
  (e: 'add', input: AddSessionAgentInput): void
}>()

const query = ref('')
const selected = ref('')
const name = ref('')
const mode = ref<'create' | 'import'>('create')
const valid = computed(() => mode.value === 'create'
  ? !!name.value.trim()
  : props.candidates.some(candidate => candidate.id === selected.value))

watch(() => props.open, (open) => {
  if (open) {
    query.value = ''
    selected.value = ''
    name.value = ''
    mode.value = 'create'
  }
})

const filtered = computed(() => {
  const q = query.value.trim().toLowerCase()
  return q
    ? props.candidates.filter(c => c.name.toLowerCase().includes(q) || c.harness.toLowerCase().includes(q))
    : props.candidates
})

function submit(): void {
  if (!valid.value || props.loading) return
  emit('add', mode.value === 'create'
    ? { create: { name: name.value.trim() } }
    : { baseAgentId: selected.value })
}
</script>

<template>
  <a-modal
    :open="open"
    :title="$t('sessionTeam.addTitle')"
    :width="460"
    :footer="null"
    :mask-closable="!loading"
    @cancel="emit('update:open', false)"
  >
    <a-radio-group
      v-model:value="mode"
      class="saa-mode"
      :disabled="loading"
      :aria-label="$t('sessionTeam.addTitle')"
    >
      <a-radio-button value="create">
        {{ $t('sessionTeam.create') }}
      </a-radio-button>
      <a-radio-button value="import">
        {{ $t('sessionTeam.import') }}
      </a-radio-button>
    </a-radio-group>
    <form
      v-if="mode === 'create'"
      class="saa-create"
      @submit.prevent="submit"
    >
      <label for="session-worker-name">{{ $t('sessionTeam.name') }}</label>
      <a-input
        id="session-worker-name"
        v-model:value="name"
        :maxlength="80"
        :disabled="loading"
      />
    </form>
    <template v-else>
      <div class="saa-search">
        <span class="i-tabler-search" />
        <input
          v-model="query"
          type="text"
          placeholder="搜索基础 Agent / harness"
          aria-label="搜索基础 Agent"
        >
      </div>
      <div class="saa-list">
        <button
          v-for="candidate in filtered"
          :key="candidate.id"
          type="button"
          class="saa-row"
          :class="{ on: selected === candidate.id }"
          @click="selected = candidate.id"
        >
          <span class="saa-radio"><span v-if="selected === candidate.id" /></span>
          <span class="saa-avatar">{{ candidate.name.charAt(0) }}</span>
          <span class="saa-main">
            <span class="saa-name">{{ candidate.name }}</span>
            <span class="saa-meta">{{ candidate.harness }} · {{ candidate.role }}</span>
          </span>
        </button>
        <div
          v-if="!filtered.length"
          class="saa-empty"
        >
          {{ candidates.length ? '没有匹配的基础 Agent' : '频道没有可追加的基础 Agent' }}
        </div>
      </div>
    </template>
    <div class="saa-actions">
      <button
        type="button"
        class="saa-btn"
        :disabled="loading"
        @click="emit('update:open', false)"
      >
        取消
      </button>
      <button
        type="button"
        class="saa-btn is-primary"
        :disabled="!valid || loading"
        @click="submit"
      >
        <span
          v-if="loading"
          class="i-tabler-loader-2 spin"
        />
        {{ $t(mode === 'create' ? 'sessionTeam.create' : 'sessionTeam.import') }}
      </button>
    </div>
  </a-modal>
</template>

<style scoped>
.saa-mode { margin-block: 4px 16px; }
.saa-create { display: grid; gap: 7px; color: var(--chat-ink); }
.saa-search {
  display: flex;
  gap: 7px;
  align-items: center;
  padding: 6px 9px;
  background: var(--chat-canvas);
  border: 1px solid var(--chat-line);
  border-radius: 8px;
}
.saa-search input {
  flex: 1 1 auto;
  font-size: 12.5px;
  color: var(--chat-ink);
  background: transparent;
  border: 0;
  outline: none;
}
.saa-list {
  max-height: 300px;
  margin-top: 10px;
  overflow-y: auto;
  border: 1px solid var(--chat-line);
  border-radius: 9px;
}
.saa-row {
  display: flex;
  gap: 9px;
  align-items: center;
  width: 100%;
  padding: 8px 10px;
  text-align: left;
  cursor: pointer;
  background: transparent;
  border: 0;
  border-bottom: 1px solid var(--chat-line);
}
.saa-row:last-child { border-bottom: 0; }
.saa-row:hover { background: var(--hover-tint); }
.saa-row.on { background: color-mix(in srgb, var(--ws-accent) 6%, transparent); }
.saa-radio {
  display: grid;
  flex: 0 0 auto;
  place-items: center;
  width: 16px;
  height: 16px;
  border: 1px solid var(--chat-line-strong);
  border-radius: 50%;
}
.saa-radio span {
  width: 8px;
  height: 8px;
  background: var(--ws-accent);
  border-radius: 50%;
}
.saa-avatar {
  display: grid;
  flex: 0 0 auto;
  place-items: center;
  width: 25px;
  height: 25px;
  font-size: 10px;
  font-weight: 700;
  color: var(--chat-ink-soft);
  background: color-mix(in srgb, var(--chat-ink) 12%, var(--chat-surface));
  border-radius: 50%;
}
.saa-main { display: flex; flex: 1 1 auto; flex-direction: column; min-width: 0; }
.saa-name { overflow: hidden; font-size: 12.5px; color: var(--chat-ink); text-overflow: ellipsis; white-space: nowrap; }
.saa-meta { font-family: var(--font-mono); font-size: 9px; color: var(--chat-ink-faint); }
.saa-empty { padding: 28px 12px; font-size: 12px; color: var(--chat-ink-faint); text-align: center; }
.saa-actions { display: flex; gap: 8px; justify-content: flex-end; margin-top: 14px; }
.saa-btn {
  display: inline-flex;
  gap: 6px;
  align-items: center;
  padding: 5px 13px;
  font-size: 12px;
  color: var(--chat-ink-soft);
  cursor: pointer;
  background: var(--chat-surface);
  border: 1px solid var(--chat-line);
  border-radius: 7px;
}
.saa-btn.is-primary { color: var(--chat-canvas); background: var(--ws-accent); border-color: var(--ws-accent); }
.saa-btn:disabled { opacity: 0.5; cursor: default; }
.spin { animation: spin 1s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
</style>
