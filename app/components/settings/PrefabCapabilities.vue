<script setup lang="ts">
import { apiFetch } from '@/app/composables/workshop/apiClient'
import { capabilityRows, editCapability, type CapabilityRow, type CapabilitySelection, type CatalogEntry } from '@/app/utils/prefab-capabilities'

const props = defineProps<{ disabled: boolean }>()
const selection = defineModel<CapabilitySelection>({ required: true })
const { t } = useI18n()
const catalog = shallowRef<CatalogEntry[]>([])
const loading = ref(false)
const loadFailed = ref(false)
const query = ref('')
const kind = ref('all')
const status = ref('all')
const page = ref(1)
const pageSize = 10
const rows = computed(() => capabilityRows(catalog.value, selection.value))
const filters = computed(() => ({
  all: rows.value,
  selected: rows.value.filter(row => row.included),
  off: rows.value.filter(row => !row.included),
  required: rows.value.filter(row => row.pin?.required),
  unavailable: rows.value.filter(row => !row.available),
  custom: rows.value.filter(row => row.pin || row.exclusion),
}))
const filtered = computed(() => {
  const terms = query.value.toLowerCase().trim().split(/\s+/)
  return (filters.value[status.value as keyof typeof filters.value] ?? []).filter(({ entry, pin }) => {
    if (kind.value !== 'all' && kind.value !== entry.kind) return false
    const text = [entry.id, entry.label, entry.description, entry.origin, entry.version, pin?.id, pin?.version].join(' ').toLowerCase()
    return terms.every(term => text.includes(term))
  })
})
const visible = computed(() => filtered.value.slice((page.value - 1) * pageSize, page.value * pageSize))
const disabledBaseline = computed(() => rows.value.some(row => row.entry.baseline && row.exclusion))
watch([query, kind, status], () => {
  page.value = 1
})
watch(filtered, (items) => {
  page.value = Math.min(page.value, Math.max(1, Math.ceil(items.length / pageSize)))
})

async function loadCatalog() {
  loading.value = true
  try {
    const res = await apiFetch<{ entries: CatalogEntry[] }>({ base: '/api/workshop/agent-prefabs/catalog' })
    catalog.value = res.entries
    loadFailed.value = false
  }
  catch {
    loadFailed.value = true
  }
  finally {
    loading.value = false
  }
}

function edit(row: CapabilityRow, action: Parameters<typeof editCapability>[2]) {
  if (!props.disabled && !loading.value) selection.value = editCapability(selection.value, row, action)
}

function state(row: CapabilityRow) {
  if (row.missing) return 'missing'
  if (row.drifted) return 'drifted'
  if (row.entry.disableModelInvocation) return 'userOnly'
  if (row.entry.reviewStatus && row.entry.reviewStatus !== 'approved') return row.entry.reviewStatus
  return row.entry.enabled ? 'enabled' : 'disabled'
}

onMounted(loadCatalog)
</script>

<template>
  <section
    class="cap-panel"
    :aria-label="t('settings.prefabs.capabilities')"
  >
    <div class="cap-head">
      <a-radio-group
        :value="selection.capabilityMode"
        :aria-label="t('settings.prefabs.capabilities')"
        :disabled="disabled"
        button-style="solid"
        @update:value="value => selection = { ...selection, capabilityMode: value }"
      >
        <a-radio-button value="all">
          {{ t('settings.prefabs.inheritAll') }}
        </a-radio-button>
        <a-radio-button value="selected">
          {{ t('settings.prefabs.allowlist') }}
        </a-radio-button>
      </a-radio-group>
      <a-button
        :loading="loading"
        @click="loadCatalog"
      >
        {{ t('settings.prefabs.refresh') }}
      </a-button>
    </div>
    <p class="cap-note">
      {{ t(selection.capabilityMode === 'all' ? 'settings.prefabs.inheritHint' : 'settings.prefabs.allowlistHint') }}
      {{ t('settings.prefabs.requiredHint') }}
    </p>
    <a-alert
      v-if="loadFailed || disabledBaseline"
      show-icon
      type="warning"
      :message="t(loadFailed ? 'settings.prefabs.catalogError' : 'settings.prefabs.coordinationWarning')"
    />
    <div class="cap-filters">
      <a-input
        v-model:value="query"
        allow-clear
        :aria-label="t('settings.prefabs.capSearch')"
        :placeholder="t('settings.prefabs.capSearch')"
      />
      <a-select
        v-model:value="kind"
        :aria-label="t('settings.prefabs.capKind')"
        :options="['all', 'skill', 'tool', 'plugin-tool', 'mcp-tool'].map(value => ({ value, label: t(`settings.prefabs.capKinds.${value}`) }))"
      />
      <a-select
        v-model:value="status"
        :aria-label="t('settings.prefabs.capStatus')"
        :options="Object.entries(filters).map(([value, items]) => ({ value, label: `${t(`settings.prefabs.capFilter.${value}`)} (${items.length})` }))"
      />
    </div>
    <p
      class="cap-note"
      role="status"
    >
      {{ t('settings.prefabs.capCount', { count: filtered.length, selected: filters.selected.length, total: rows.length }) }}
    </p>
    <ul
      class="cap-list"
      :aria-busy="loading"
    >
      <li
        v-for="row in visible"
        :key="row.key"
      >
        <div class="cap-main">
          <strong>{{ row.entry.label || row.entry.id }}</strong>
          <a-tag v-if="row.entry.baseline">
            {{ t('settings.prefabs.coordination') }}
          </a-tag>
          <a-tag
            v-if="!row.available"
            color="orange"
          >
            {{ t(`settings.prefabs.capState.${state(row)}`) }}
          </a-tag>
          <p v-if="row.entry.description && row.entry.description !== row.entry.label">
            {{ row.entry.description.length > 190 ? row.entry.description.slice(0, 190) + '…' : row.entry.description }}
          </p>
          <details>
            <summary>
              {{ [t(`settings.prefabs.capKinds.${row.entry.kind}`), row.entry.origin, row.pin?.version && t('settings.prefabs.pinned', { version: row.pin.version.slice(0, 10) })].filter(Boolean).join(' · ') }}
            </summary>
            <div>{{ t('settings.prefabs.capId') }} · <code>{{ row.entry.id }}</code></div>
            <div v-if="row.entry.description && row.entry.description.length > 190">
              {{ row.entry.description }}
            </div>
            <div v-if="row.entry.reviewStatus">
              {{ t('settings.prefabs.capStatus') }} · {{ t(`settings.prefabs.capState.${row.entry.reviewStatus}`) }}
            </div>
            <div v-if="row.entry.roles?.length">
              {{ t('settings.prefabs.capRoles') }} · {{ row.entry.roles.join(', ') }}
            </div>
            <div v-if="row.entry.version && !row.missing">
              {{ t('settings.prefabs.catalogVersion') }} · <code>{{ row.entry.version }}</code>
            </div>
            <div v-if="row.pin?.version">
              {{ t('settings.prefabs.pinned', { version: row.pin.version }) }}
            </div>
          </details>
        </div>
        <div class="cap-actions">
          <a-checkbox
            :checked="row.included"
            :disabled="disabled || row.missing || loading"
            :aria-label="`${t('settings.prefabs.capSelected')} · ${row.entry.label || row.entry.id}`"
            @update:checked="(checked: boolean) => edit(row, checked ? 'include' : 'exclude')"
          >
            {{ t('settings.prefabs.capSelected') }}
          </a-checkbox>
          <a-checkbox
            :checked="!!row.pin?.required"
            :disabled="disabled || !row.included || row.missing || loading"
            :aria-label="`${t('settings.prefabs.capRequired')} · ${row.entry.label || row.entry.id}`"
            @update:checked="(checked: boolean) => edit(row, checked ? 'require' : 'optional')"
          >
            {{ t('settings.prefabs.capRequired') }}
          </a-checkbox>
          <a-button
            v-if="!disabled && !loading && !row.missing && row.included && row.entry.version && row.entry.version !== row.pin?.version"
            size="small"
            type="link"
            @click="edit(row, 'pin')"
          >
            {{ t('settings.prefabs.pinVersion') }}
          </a-button>
          <a-button
            v-if="!disabled && !loading && !loadFailed && (row.missing || (row.inherited && row.pin))"
            size="small"
            type="link"
            @click="edit(row, 'reset')"
          >
            {{ t(row.missing ? 'settings.prefabs.removeRef' : 'settings.prefabs.restoreInheritance') }}
          </a-button>
        </div>
      </li>
    </ul>
    <a-pagination
      v-if="filtered.length > pageSize"
      v-model:current="page"
      :total="filtered.length"
      :page-size="pageSize"
      :show-size-changer="false"
      size="small"
      simple
    />
  </section>
</template>

<style scoped>
.cap-panel { container-type: inline-size; display: grid; gap: 10px; min-width: 0; }
.cap-head, .cap-actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.cap-head { justify-content: space-between; }
.cap-note, .cap-main p, details { margin: 0; font-size: 13px; line-height: 1.55; color: var(--ink-soft); }
.cap-filters { display: grid; grid-template-columns: minmax(0, 1fr) 146px 172px; gap: 8px; }
.cap-list { padding: 0; margin: 0; list-style: none; }
.cap-list li { display: grid; grid-template-columns: minmax(0, 1fr) 196px; gap: 12px; padding: 12px 0; border-top: 1px solid var(--line); }
.cap-main { min-width: 0; overflow-wrap: anywhere; }
.cap-main strong { margin-right: 8px; font-size: 14px; font-weight: 600; color: var(--ink); }
.cap-main p, details { margin-top: 4px; }
summary { width: fit-content; max-width: 100%; color: var(--accent); cursor: pointer; }
.cap-actions { align-content: start; justify-content: flex-end; }
.cap-actions :deep(.ant-checkbox-wrapper) { margin-inline-start: 0; }
@container (max-width: 580px) {
  .cap-filters { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .cap-filters > :first-child { grid-column: 1 / -1; }
  .cap-list li { grid-template-columns: minmax(0, 1fr); gap: 8px; }
  .cap-actions { justify-content: flex-start; }
}
</style>
