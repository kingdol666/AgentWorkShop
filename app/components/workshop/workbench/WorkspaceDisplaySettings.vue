<script setup lang="ts">
import { apiFetch } from '@/app/composables/workshop/apiClient'
import { useUserStore } from '@/app/stores/workshop/user'
import {
  DEFAULT_WORKSPACE_OVERVIEW_CHANNEL_ORDER,
  type WorkspaceDisplaySettings,
  type WorkspaceOverviewChannelOrder,
} from '@/shared/workspace-display-settings'

const props = defineProps<{ workspaceId: string, workspaceName: string }>()
const order = defineModel<WorkspaceOverviewChannelOrder>('overviewChannelOrder', { required: true })
const userStore = useUserStore()
const mounted = ref(false)
const open = ref(false)
const draft = ref<WorkspaceOverviewChannelOrder>(DEFAULT_WORKSPACE_OVERVIEW_CHANNEL_ORDER)
const status = ref<'loading' | 'loadError' | 'ready' | 'saving' | 'saveError'>('loading')
const saving = computed(() => status.value === 'saving')
const canSave = computed(() => (status.value === 'ready' || status.value === 'saveError') && draft.value !== order.value)
let generation = 0

function request(method: 'GET' | 'PATCH', settings?: WorkspaceDisplaySettings) {
  return apiFetch<WorkspaceDisplaySettings>({
    base: `/api/workshop/workspaces/${encodeURIComponent(props.workspaceId)}/settings`,
    init: { method, ...(settings && { body: JSON.stringify(settings) }) },
  })
}

async function load() {
  const current = ++generation
  status.value = 'loading'
  try {
    const { overviewChannelOrder } = await request('GET')
    if (current !== generation) return
    order.value = draft.value = overviewChannelOrder
    status.value = 'ready'
  }
  catch {
    if (current === generation) status.value = 'loadError'
  }
}

async function save() {
  if (!canSave.value) return
  const current = ++generation
  status.value = 'saving'
  try {
    const { overviewChannelOrder } = await request('PATCH', { overviewChannelOrder: draft.value })
    if (current !== generation) return
    order.value = draft.value = overviewChannelOrder
    status.value = 'ready'
    open.value = false
  }
  catch {
    if (current === generation) status.value = 'saveError'
  }
}

function showSettings() {
  draft.value = order.value
  if (status.value === 'saveError') status.value = 'ready'
  open.value = true
}

// Only fetch on the client and discard responses from an earlier identity/card.
onMounted(() => mounted.value = true)
onBeforeUnmount(() => generation++)
watch([mounted, () => userStore.user?.id, () => props.workspaceId], ([ready, userId]) => {
  if (!ready) return
  generation++
  open.value = false
  order.value = draft.value = DEFAULT_WORKSPACE_OVERVIEW_CHANNEL_ORDER
  status.value = 'loading'
  if (userId) void load()
}, { flush: 'sync' })
</script>

<template>
  <button
    class="aw-ghost display-settings-trigger"
    type="button"
    :title="$t('wsHome.displaySettings')"
    :aria-label="$t('wsHome.displaySettingsTitle', { name: workspaceName })"
    @click="showSettings"
  >
    <span
      class="i-tabler-settings"
      aria-hidden="true"
    />
  </button>

  <a-modal
    v-model:open="open"
    :title="$t('wsHome.displaySettingsTitle', { name: workspaceName })"
    :ok-text="$t('common.save')"
    :cancel-text="$t('common.cancel')"
    :ok-button-props="{ disabled: !canSave }"
    :cancel-button-props="{ disabled: saving }"
    :confirm-loading="saving"
    :closable="!saving"
    :keyboard="!saving"
    :mask-closable="!saving"
    @ok="save"
  >
    <p>{{ $t('wsHome.displayScope') }}</p>
    <p
      v-if="status === 'loading'"
      role="status"
    >
      {{ $t('common.stateLoading') }}
    </p>
    <template v-else-if="status === 'loadError'">
      <a-alert
        :message="$t('wsHome.displayLoadError')"
        type="error"
        show-icon
      />
      <a-button
        class="display-retry"
        @click="load"
      >
        {{ $t('common.stateRetry') }}
      </a-button>
    </template>
    <fieldset
      v-else
      class="display-order"
    >
      <legend>{{ $t('wsHome.overviewChannelOrder') }}</legend>
      <a-radio-group
        v-model:value="draft"
        :disabled="saving"
      >
        <a-radio value="mount">
          {{ $t('wsHome.overviewOrderMount') }}
        </a-radio>
        <a-radio value="name">
          {{ $t('wsHome.overviewOrderName') }}
        </a-radio>
      </a-radio-group>
      <a-alert
        v-if="status === 'saveError'"
        :message="$t('wsHome.displaySaveError')"
        type="error"
        show-icon
      />
    </fieldset>
  </a-modal>
</template>

<style scoped>
.display-settings-trigger { flex: none; margin-inline-start: auto; }
.display-order { min-width: 0; padding: 0; margin: 0; border: 0; }
.display-order .ant-alert, .display-retry { margin-block-start: 12px; }
@media (pointer: coarse) {
  .display-settings-trigger { min-width: 44px; min-height: 44px; }
}
</style>
