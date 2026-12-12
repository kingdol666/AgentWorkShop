<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useWorkshopApi } from '@/app/composables/workshop/useWorkshopApi'
import type { AddSessionAgentInput, SessionWorkerSources } from '#shared/session-worker'

const props = defineProps<{
  open: boolean
  channelId: string
  sessionId: string
  loading?: boolean
}>()

const emit = defineEmits<{
  (e: 'update:open', open: boolean): void
  (e: 'add', input: AddSessionAgentInput): void
}>()

const modes = ['create', 'template', 'import', 'crossChannel'] as const
const api = useWorkshopApi()
const mode = ref<typeof modes[number]>('create')
const query = ref('')
const selected = ref('')
const name = ref('')
const sources = ref<SessionWorkerSources | null>(null)
const sourceState = ref<'idle' | 'loading' | 'error' | 'ready'>('idle')
let request = 0

function clearSelection(): void {
  query.value = ''
  selected.value = ''
}

watch(mode, clearSelection, { flush: 'sync' })
watch(() => [props.open, props.channelId, props.sessionId] as const, ([open]) => {
  request++
  sources.value = null
  sourceState.value = 'idle'
  if (!open) return
  mode.value = 'create'
  name.value = ''
  clearSelection()
}, { immediate: true, flush: 'sync' })

const usesSources = computed(() => mode.value !== 'create')
watch(usesSources, (needed) => {
  if (props.open && needed && sourceState.value === 'idle') void loadSources()
})

async function loadSources(): Promise<void> {
  selected.value = ''
  sources.value = null
  const current = ++request
  sourceState.value = 'loading'
  try {
    const { data } = await api.listSessionWorkerSources(props.channelId, props.sessionId)
    if (current !== request) return
    sources.value = data
    sourceState.value = 'ready'
  }
  catch {
    if (current === request) sourceState.value = 'error'
  }
}

defineExpose({ loadSources })

interface Choice {
  id: string
  name: string
  detail: string
  input: AddSessionAgentInput
}

const choices = computed<Choice[]>(() => {
  if (mode.value === 'import') {
    return (sources.value?.currentWorkers ?? []).map(candidate => ({
      id: candidate.id, name: candidate.name, detail: candidate.harness, input: { baseAgentId: candidate.id },
    }))
  }
  if (mode.value === 'template') {
    return (sources.value?.templates ?? []).map(template => ({
      id: template.id, name: template.name, detail: template.harness, input: { templateId: template.id },
    }))
  }
  if (mode.value === 'crossChannel') {
    return (sources.value?.channelWorkers ?? []).map(({ workerId, workerName, channelId, channelName, template }) => ({
      id: workerId,
      name: workerName,
      detail: `${channelName} · ${template.name} · ${template.harness}`,
      input: { templateId: template.id, source: { channelId, workerId } },
    }))
  }
  return []
})

const filtered = computed(() => {
  const q = query.value.trim().toLowerCase()
  return choices.value.filter(choice => !q || `${choice.name} ${choice.detail}`.toLowerCase().includes(q))
})
const input = computed<AddSessionAgentInput | undefined>(() => {
  if (mode.value === 'create') return name.value.trim() ? { create: { name: name.value.trim() } } : undefined
  return filtered.value.find(choice => choice.id === selected.value)?.input
})

function close(): void {
  if (!props.loading) emit('update:open', false)
}

function submit(): void {
  if (input.value && !props.loading) emit('add', input.value)
}
</script>

<template>
  <a-modal
    :open="open"
    :title="$t('sessionTeam.addTitle')"
    :width="520"
    :footer="null"
    :mask-closable="!loading"
    :closable="!loading"
    :keyboard="!loading"
    @cancel="close"
  >
    <form
      class="saa-form"
      @submit.prevent="submit"
    >
      <a-radio-group
        v-model:value="mode"
        class="saa-mode"
        :disabled="loading"
        :aria-label="$t('sessionTeam.source')"
      >
        <a-radio
          v-for="item in modes"
          :key="item"
          :value="item"
        >
          {{ $t(`sessionTeam.${item}`) }}
        </a-radio>
      </a-radio-group>
      <div
        v-if="mode === 'create'"
        class="saa-create"
      >
        <label for="session-worker-name">{{ $t('sessionTeam.name') }}</label>
        <a-input
          id="session-worker-name"
          v-model:value="name"
          :maxlength="100"
          :disabled="loading"
        />
      </div>
      <div
        v-else-if="usesSources && sourceState === 'loading'"
        class="saa-status"
        role="status"
      >
        <a-spin /> {{ $t('sessionTeam.loading') }}
      </div>
      <div
        v-else-if="usesSources && sourceState === 'error'"
        class="saa-status"
        role="alert"
      >
        {{ $t('sessionTeam.loadFailed') }}
        <a-button
          html-type="button"
          @click="loadSources"
        >
          {{ $t('sessionTeam.retry') }}
        </a-button>
      </div>
      <template v-else>
        <a-input
          v-model:value="query"
          :placeholder="$t('sessionTeam.search')"
          :aria-label="$t('sessionTeam.search')"
          :disabled="loading"
          allow-clear
        />
        <a-radio-group
          v-if="filtered.length"
          v-model:value="selected"
          class="saa-list"
          :aria-label="$t('sessionTeam.source')"
          :disabled="loading"
        >
          <a-radio
            v-for="choice in filtered"
            :key="choice.id"
            :value="choice.id"
            class="saa-choice"
          >
            <span class="saa-name">{{ choice.name }}</span>
            <span class="saa-detail">{{ choice.detail }}</span>
          </a-radio>
        </a-radio-group>
        <p
          v-else
          class="saa-empty"
          role="status"
        >
          {{ $t(choices.length ? 'sessionTeam.noMatch' : 'sessionTeam.empty') }}
        </p>
      </template>
      <div class="saa-actions">
        <a-button
          html-type="button"
          :disabled="loading"
          @click="close"
        >
          {{ $t('sessionTeam.cancel') }}
        </a-button>
        <a-button
          type="primary"
          html-type="submit"
          :disabled="!input"
          :loading="loading"
        >
          {{ $t(mode === 'create' ? 'sessionTeam.create' : 'sessionTeam.add') }}
        </a-button>
      </div>
    </form>
  </a-modal>
</template>

<style scoped>
.saa-form, .saa-create { display: grid; gap: 8px; }
.saa-form { gap: 12px; }
.saa-mode {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 170px), 1fr));
  gap: 8px;
}
.saa-list {
  display: grid;
  gap: 6px;
  max-height: 260px;
  padding: 4px;
  overflow-y: auto;
}
.saa-choice {
  align-items: flex-start;
  min-width: 0;
  margin: 0;
  padding: 4px;
}
.saa-name, .saa-detail { display: block; overflow-wrap: anywhere; }
.saa-detail { font-size: 12px; }
.saa-status, .saa-actions { display: flex; gap: 8px; align-items: center; }
.saa-empty { margin: 8px 0; text-align: center; }
.saa-actions { flex-wrap: wrap; justify-content: flex-end; margin-top: 4px; }
</style>
