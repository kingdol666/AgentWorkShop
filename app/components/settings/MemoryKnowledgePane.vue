<script setup lang="ts">
import { message } from 'ant-design-vue'
import { apiFetch } from '~/composables/workshop/apiClient'
import { apiErrorMessage } from '@/app/utils/api-error'
import { useUserStore } from '@/app/stores/workshop/user'

/**
 * Memory controls that the user can actually switch off. These are channel
 * policies enforced by the server (owner-only PATCH); Workspace is only a
 * navigation grouping and cannot grant or deny memory access.
 */
interface ChannelRow { id: string, name: string, lineId?: string, ownerUserId?: string | null }
const { t } = useI18n()
const userStore = useUserStore()
const channels = ref<ChannelRow[]>([])
const channelId = ref('')
const mode = ref<'inherit' | 'isolated' | 'readonly' | 'disabled'>('inherit')
/** 当前频道的已落库策略是否已知:读取失败时不亮任何单选(不得让别的频道的值冒充当前频道) */
const modeKnown = ref(false)
const loading = ref(false)
const saving = ref(false)
const error = ref('')
const modes = ['inherit', 'isolated', 'readonly', 'disabled'] as const
const owned = computed(() => channels.value.filter(channel => channel.ownerUserId === userStore.user?.id))

function call<T>(path: string, init?: RequestInit): Promise<T> {
  return apiFetch<T>({ base: '', path, retries: 1, init })
}

async function loadChannels(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    const rows = await call<ChannelRow[]>('/api/workshop/channels')
    channels.value = Array.isArray(rows) ? rows : []
    if (!channelId.value || !owned.value.some(channel => channel.id === channelId.value)) channelId.value = owned.value[0]?.id ?? ''
    await loadMode()
  }
  catch (err) {
    error.value = apiErrorMessage(err)
  }
  finally {
    loading.value = false
  }
}

const modeLoading = ref(false)
const modeError = ref('')
let modeSeq = 0

async function loadMode(): Promise<void> {
  if (!channelId.value) return
  const seq = ++modeSeq
  const channel = channelId.value
  modeLoading.value = true
  modeError.value = ''
  modeKnown.value = false
  try {
    const result = await call<{ mode: string }>(`/api/workshop/channels/${encodeURIComponent(channel)}/memory-access-mode`)
    if (seq !== modeSeq || channel !== channelId.value) return
    mode.value = (result?.mode as typeof mode.value) ?? 'inherit'
    modeKnown.value = true
  }
  catch (err) {
    // 读取失败必须可见:策略未知 → 不亮任何单选,不得让上一个频道的 mode 冒充当前频道
    if (seq === modeSeq && channel === channelId.value) modeError.value = apiErrorMessage(err)
  }
  finally {
    if (seq === modeSeq && channel === channelId.value) modeLoading.value = false
  }
}

async function save(next: typeof mode.value): Promise<void> {
  const channel = channelId.value
  if (!channel || saving.value || modeLoading.value) return
  const seq = modeSeq
  const previous = mode.value
  const wasKnown = modeKnown.value
  // 乐观点亮单选;PATCH 失败时回滚到已持久化值,单选不得停在未保存的选择上
  mode.value = next
  modeKnown.value = true
  saving.value = true
  try {
    await call(`/api/workshop/channels/${encodeURIComponent(channel)}/memory-access-mode`, {
      method: 'PATCH',
      body: JSON.stringify({ mode: next }),
    })
    // 保存期间可以切频道:结果只属于发起时的频道,不改写当前频道的显示
    if (channel !== channelId.value) return
    // 作废保存期间发出的同频道读取(它可能读到保存前的旧值)
    modeSeq++
    modeLoading.value = false
    mode.value = next
    modeKnown.value = true
    modeError.value = ''
    message.success(t('settings.memorySaved'))
  }
  catch (err) {
    const reason = apiErrorMessage(err)
    message.error(reason)
    if (channel !== channelId.value || seq !== modeSeq) return
    mode.value = previous
    modeKnown.value = wasKnown
    modeError.value = reason
  }
  finally {
    saving.value = false
  }
}

watch(channelId, () => void loadMode())
onMounted(() => void loadChannels())
</script>

<template>
  <section class="mk-pane">
    <h2>{{ t('settings.memoryTab') }}</h2>
    <p class="mk-lead">
      {{ t('settings.memoryLead') }}
    </p>

    <label
      class="mk-label"
      for="settings-memory-channel"
    >{{ t('settings.memoryChannel') }}</label>
    <select
      id="settings-memory-channel"
      v-model="channelId"
      class="mk-select"
      :disabled="loading || !owned.length"
    >
      <option
        v-for="channel in owned"
        :key="channel.id"
        :value="channel.id"
      >
        {{ channel.name }}
      </option>
    </select>
    <p
      v-if="!loading && !owned.length"
      class="mk-hint"
    >
      {{ t('settings.memoryNoOwned') }}
    </p>

    <fieldset
      class="mk-modes"
      :disabled="loading || saving || modeLoading || !channelId"
    >
      <legend>{{ t('settings.memoryMode') }}</legend>
      <p
        v-if="modeLoading && !modeError"
        class="mk-hint"
        role="status"
      >
        {{ t('common.stateLoading') }}
      </p>
      <label
        v-for="option in modes"
        :key="option"
        class="mk-mode"
      >
        <input
          type="radio"
          name="memory-mode"
          :value="option"
          :checked="modeKnown && !modeLoading && mode === option"
          @change="save(option)"
        >
        <span>
          <strong>{{ t(`settings.memoryModes.${option}`) }}</strong>
          <small>{{ t(`settings.memoryModes.${option}Desc`) }}</small>
        </span>
      </label>
    </fieldset>

    <p
      v-if="modeError"
      class="mk-error"
      role="alert"
    >
      {{ modeError }}
    </p>
    <p
      v-if="error"
      class="mk-error"
      role="alert"
    >
      {{ error }}
    </p>
    <p class="mk-hint">
      {{ t('settings.memoryScopeNote') }}
      <NuxtLink to="/memory">{{ t('settings.memoryOpenCenter') }}</NuxtLink>
    </p>
  </section>
</template>

<style scoped>
.mk-pane { display: grid; gap: 10px; max-width: 640px; padding: 18px 20px 28px; }
.mk-pane h2 { margin: 0; font-size: 17px; font-weight: 650; color: var(--ink); }
.mk-lead, .mk-hint { margin: 0; font-size: 13px; line-height: 1.6; color: var(--ink-soft); }
.mk-label { margin-top: 8px; font-size: 12px; font-weight: 600; color: var(--ink); }
.mk-select { max-width: 360px; min-height: 34px; padding: 4px 8px; font-size: 13px; color: var(--ink); background: var(--surface-sunken); border: 1px solid var(--line); border-radius: 8px; }
.mk-modes { display: grid; gap: 6px; padding: 0; margin: 6px 0 0; border: 0; }
.mk-modes legend { padding: 0; margin-bottom: 4px; font-size: 12px; font-weight: 600; color: var(--ink); }
.mk-mode { display: flex; gap: 9px; align-items: flex-start; padding: 8px 10px; cursor: pointer; border: 1px solid var(--line); border-radius: 9px; }
.mk-mode:has(input:checked) { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 6%, transparent); }
.mk-mode span { display: grid; gap: 2px; }
.mk-mode strong { font-size: 13px; font-weight: 600; color: var(--ink); }
.mk-mode small { font-size: 12px; line-height: 1.5; color: var(--ink-soft); }
.mk-mode input { margin-top: 2px; accent-color: var(--accent); }
.mk-error { margin: 0; font-size: 12.5px; color: var(--tone-danger-dot); }
.mk-hint a { color: var(--accent); text-underline-offset: 2px; }
.mk-mode:has(input:focus-visible) { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
</style>
