<script setup lang="ts">
import AppearancePane from '~/components/settings/AppearancePane.vue'
import AgentPersonalizationPane from '~/components/settings/AgentPersonalizationPane.vue'
import AgentPrefabsPane from '~/components/settings/AgentPrefabsPane.vue'
import ArchivedSessionsPane from '~/components/settings/ArchivedSessionsPane.vue'
import DesktopPane from '~/components/settings/DesktopPane.vue'
import McpServersPane from '~/components/settings/McpServersPane.vue'
import MemoryKnowledgePane from '~/components/settings/MemoryKnowledgePane.vue'
import NotificationPrefsPane from '~/components/settings/NotificationPrefsPane.vue'
import RuntimePane from '~/components/settings/RuntimePane.vue'
import SkillsPane from '~/components/settings/SkillsPane.vue'
import SystemPane from '~/components/settings/SystemPane.vue'
import {
  buildWorkbenchReturn,
  getSettingsTabFocus,
  hasDesktopSettingsBridge,
  matchesSettingsSearch,
  readWorkbenchReturn,
  resolveSettingsTab,
  settingsGroups,
  type SettingsTab,
  workbenchReturnFromRoute,
} from '~/components/settings/settings-navigation'

definePageMeta({
  middleware(to, from) {
    const context = workbenchReturnFromRoute(to.query, from)
    if (context) return navigateTo({ path: to.path, query: { ...to.query, ...context }, hash: to.hash })
  },
})

const { t } = useI18n()
const route = useRoute()
const site = useSiteConfig()
const router = useRouter()

// The sandboxed Electron preload is the only source of desktop capabilities.
const desktopAvailable = ref(false)
const desktopChecked = ref(false)
onMounted(() => {
  desktopAvailable.value = hasDesktopSettingsBridge((window as Window & { awDesktop?: unknown }).awDesktop)
  desktopChecked.value = true
})

const tabs = computed(() => {
  const base = [
    { key: 'appearance', icon: 'i-tabler-palette', label: 'settings.theme', pane: AppearancePane },
    { key: 'notifications', icon: 'i-tabler-bell', label: 'notificationPrefs.tab', pane: NotificationPrefsPane },
    { key: 'runtime', icon: 'i-tabler-settings', label: 'settings.runtimeTab', pane: RuntimePane },
    { key: 'skills', icon: 'i-tabler-puzzle', label: 'settings.skillsTab', pane: SkillsPane },
    { key: 'mcp', icon: 'i-tabler-plug', label: 'settings.mcpTab', pane: McpServersPane },
    { key: 'prefabs', icon: 'i-tabler-box', label: 'settings.prefabsTab', pane: AgentPrefabsPane },
    { key: 'agents', icon: 'i-tabler-adjustments', label: 'agentPersonalization.tab', pane: AgentPersonalizationPane },
    { key: 'memory', icon: 'i-tabler-brain', label: 'settings.memoryTab', pane: MemoryKnowledgePane },
    { key: 'archives', icon: 'i-tabler-archive', label: 'settings.archivesTab', pane: ArchivedSessionsPane },
    { key: 'system', icon: 'i-tabler-server-2', label: 'settings.systemTab', pane: SystemPane },
  ] as const
  if (!desktopAvailable.value) return base
  return [...base, { key: 'desktop', icon: 'i-tabler-device-desktop', label: 'settings.desktopTab', pane: DesktopPane }] as const
})

const returnContext = computed(() => readWorkbenchReturn(route.query))
const returnTo = computed(() => buildWorkbenchReturn(route.query))
const search = ref('')
const searchInput = ref<HTMLInputElement | null>(null)
const narrowNav = ref<HTMLSelectElement | null>(null)
const visibleGroups = computed(() => (Object.keys(settingsGroups) as (keyof typeof settingsGroups)[]).map((group) => {
  const label = t(`settings.navigationGroups.${group}`)
  const items = settingsGroups[group].flatMap((key) => {
    const tab = tabs.value.find(tab => tab.key === key)
    return tab && matchesSettingsSearch(search.value, group, key, [label, t(tab.label)]) ? [tab] : []
  })
  return { key: group, label, items }
}).filter(group => group.items.length > 0))
const visibleKeys = computed(() => visibleGroups.value.flatMap(group => group.items.map(tab => tab.key)))

const activeTab = computed(() => {
  if (route.query.tab === 'desktop' && !desktopChecked.value) return null
  return resolveSettingsTab(route.query.tab, tabs.value.map(tab => tab.key))
})
const visibleActiveTab = computed(() => activeTab.value && visibleKeys.value.includes(activeTab.value) ? activeTab.value : '')
const sectionSelection = computed({
  get: () => visibleActiveTab.value,
  set: (value) => {
    const key = visibleKeys.value.find(key => key === value)
    if (key) void router.push(tabRoute(key))
  },
})
const focusedTab = ref<SettingsTab | null>(null)
const tabStop = computed(() => {
  if (focusedTab.value && visibleKeys.value.includes(focusedTab.value)) return focusedTab.value
  return visibleActiveTab.value || visibleKeys.value[0]
})

// Mount only on activation, then keep the pane alive across navigation and filtering.
const mountedPanes = reactive(new Set<SettingsTab>())
watch(activeTab, (key) => {
  if (key) mountedPanes.add(key)
}, { immediate: true })

function tabRoute(key: SettingsTab) {
  return { path: route.path, query: { ...returnContext.value, tab: key } }
}

function clearSearch() {
  search.value = ''
  searchInput.value?.focus()
}

function focusTab(key: SettingsTab) {
  document.getElementById(`settings-tab-${key}`)?.focus()
}

function focusSearchResults(event: KeyboardEvent) {
  if (!tabStop.value) return
  event.preventDefault()
  // The native selector is shown only at narrow widths, so its normal keyboard
  // and touch interactions do not compete with the desktop tablist.
  if (narrowNav.value?.getClientRects().length) narrowNav.value.focus()
  else focusTab(tabStop.value)
}

function onTabKeydown(event: KeyboardEvent, current: SettingsTab) {
  if (event.key === ' ') {
    event.preventDefault()
    const link = event.currentTarget as HTMLElement
    link.click()
    return
  }
  const target = getSettingsTabFocus(visibleKeys.value, current, event.key)
  if (!target) return
  event.preventDefault()
  focusTab(target)
}

function resetTabFocus(event: FocusEvent) {
  if (!(event.currentTarget as HTMLElement).contains(event.relatedTarget as Node | null)) focusedTab.value = null
}
</script>

<template>
  <div class="settings-page">
    <div class="settings-topline">
      <NuxtLink
        :to="returnTo"
        class="settings-return"
      >
        <span
          class="i-tabler-arrow-left"
          aria-hidden="true"
        />
        {{ t('settings.navigationReturn') }}
      </NuxtLink>
      <span class="aw-stamp">v{{ site.version }}</span>
    </div>
    <header class="settings-heading">
      <h1>{{ t('settings.title') }}</h1>
      <p>{{ t('settings.subtitle') }}</p>
    </header>

    <div class="settings-layout">
      <div class="settings-nav">
        <div class="settings-search">
          <span
            class="i-tabler-search"
            aria-hidden="true"
          />
          <input
            ref="searchInput"
            v-model="search"
            type="search"
            :aria-label="t('settings.navigationSearch')"
            :placeholder="t('settings.navigationSearch')"
            @keydown.down="focusSearchResults"
            @keydown.esc="clearSearch"
          >
          <button
            v-if="search"
            type="button"
            class="settings-clear"
            :aria-label="t('settings.navigationClear')"
            @click="clearSearch"
          >
            <span
              class="i-tabler-x"
              aria-hidden="true"
            />
          </button>
        </div>

        <template v-if="visibleGroups.length">
          <div
            class="settings-tabs"
            role="tablist"
            :aria-label="t('settings.navigationSection')"
            aria-orientation="vertical"
            @focusout="resetTabFocus"
          >
            <div
              v-for="group in visibleGroups"
              :key="group.key"
              class="settings-group"
              role="presentation"
            >
              <p
                :id="`settings-group-${group.key}`"
                class="settings-group-label"
                aria-hidden="true"
              >
                {{ group.label }}
              </p>
              <NuxtLink
                v-for="tab in group.items"
                :id="`settings-tab-${tab.key}`"
                :key="tab.key"
                :to="tabRoute(tab.key)"
                :prefetch="false"
                role="tab"
                :aria-selected="activeTab === tab.key"
                :aria-controls="`settings-panel-${tab.key}`"
                :aria-describedby="`settings-group-${group.key}`"
                :tabindex="tabStop === tab.key ? 0 : -1"
                class="nav-item"
                @focus="focusedTab = tab.key"
                @keydown="onTabKeydown($event, tab.key)"
              >
                <span
                  :class="tab.icon"
                  aria-hidden="true"
                />
                <span>{{ t(tab.label) }}</span>
              </NuxtLink>
            </div>
          </div>
          <div class="settings-picker">
            <label for="settings-section">{{ t('settings.navigationSection') }}</label>
            <select
              id="settings-section"
              ref="narrowNav"
              v-model="sectionSelection"
              :aria-controls="activeTab ? `settings-panel-${activeTab}` : undefined"
            >
              <option
                v-if="!visibleActiveTab"
                disabled
                value=""
              >
                {{ t('settings.navigationChoose') }}
              </option>
              <optgroup
                v-for="group in visibleGroups"
                :key="group.key"
                :label="group.label"
              >
                <option
                  v-for="tab in group.items"
                  :key="tab.key"
                  :value="tab.key"
                >
                  {{ t(tab.label) }}
                </option>
              </optgroup>
            </select>
          </div>
        </template>
        <p
          v-else
          class="settings-no-results"
          role="status"
        >
          {{ t('settings.navigationNoResults') }}
        </p>
      </div>

      <div class="settings-body">
        <p
          v-if="!activeTab"
          role="status"
        >
          {{ t('common.stateLoading') }}
        </p>
        <div
          v-for="tab in tabs"
          :id="`settings-panel-${tab.key}`"
          :key="tab.key"
          :hidden="activeTab !== tab.key"
          role="tabpanel"
          :aria-label="t(tab.label)"
          tabindex="0"
          class="settings-panel"
        >
          <component
            :is="tab.pane"
            v-if="mountedPanes.has(tab.key)"
            :active-tab="activeTab ?? ''"
          />
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.settings-page { max-inline-size: 1120px; min-inline-size: 0; margin-inline: auto; padding-block: 6px 24px; }
.settings-topline { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 6px 12px; }
.settings-return {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-block-size: 44px;
  padding-inline: 6px;
  color: var(--ink-soft);
  font-size: 13px;
  font-weight: 550;
  text-decoration: none;
  border-radius: var(--radius-control);
}
.settings-return:hover { color: var(--ink); background: var(--hover-tint); }
.settings-heading { margin-block: 8px 22px; }
.settings-heading h1 { margin: 0; color: var(--ink); font: 650 clamp(26px, 3vw, 34px)/1.15 var(--font-body); letter-spacing: -0.035em; }
.settings-heading p { margin: 6px 0 0; color: var(--ink-soft); font-size: 14px; line-height: 1.5; }

.settings-layout {
  display: grid;
  grid-template-columns: clamp(196px, 21vw, 228px) minmax(0, 1fr);
  min-block-size: 440px;
  background: var(--surface-card);
  border: 1px solid var(--line);
  border-radius: var(--radius-shell);
}
.settings-nav {
  min-inline-size: 0;
  padding: 16px 12px;
  background: var(--surface-sunken);
  border-inline-end: 1px solid var(--line);
  border-start-start-radius: var(--radius-shell);
  border-end-start-radius: var(--radius-shell);
}
.settings-search {
  display: flex;
  gap: 7px;
  align-items: center;
  min-block-size: 44px;
  padding-inline: 10px 5px;
  color: var(--ink-soft);
  background: var(--surface-card);
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-control);
}
.settings-search > span, .nav-item > span:first-child { flex: none; }
.settings-search:focus-within { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
.settings-search input { flex: 1; inline-size: 100%; min-inline-size: 0; padding: 0; font: inherit; color: var(--ink); background: transparent; border: 0; outline: 0; }
.settings-search input::placeholder { color: var(--ink-faint); }
.settings-search input::-webkit-search-cancel-button { display: none; }
.settings-clear {
  display: grid;
  flex: none;
  place-items: center;
  inline-size: 32px;
  block-size: 32px;
  padding: 0;
  border: 0;
  border-radius: var(--radius-control);
  background: transparent;
  color: var(--ink-soft);
  cursor: pointer;
}
.settings-clear:hover { color: var(--ink); background: var(--hover-tint); }
.settings-tabs, .settings-group { display: flex; flex-direction: column; }
.settings-tabs { gap: 16px; margin-block-start: 18px; }
.settings-group { gap: 3px; }
.settings-group-label, .settings-no-results { margin: 0; font: 550 12px/1.4 var(--font-body); color: var(--ink-soft); }
.settings-group-label { margin-block-end: 2px; padding-inline: 10px; }
.settings-no-results { padding: 12px 4px 2px; }
.nav-item {
  display: flex;
  gap: 9px;
  align-items: center;
  min-block-size: 42px;
  padding: 7px 10px;
  color: var(--ink-soft);
  font: 500 14px/1.35 var(--font-body);
  text-decoration: none;
  border: 1px solid transparent;
  border-radius: var(--radius-control);
}
.nav-item:hover { color: var(--ink); background: var(--hover-tint); }
.nav-item[aria-selected='true'] { color: var(--ink); background: var(--surface-card); border-color: var(--line-strong); font-weight: 650; }
.settings-return:focus-visible, .settings-clear:focus-visible, .nav-item:focus-visible, .settings-picker select:focus-visible, .settings-panel:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}
.settings-picker { display: none; }
.settings-body { min-inline-size: 0; padding: clamp(18px, 3vw, 34px); }
.settings-body :deep(.ant-form-item-label > label) { font-weight: 550; color: var(--ink); }
.settings-body :deep(.ant-form-item-extra) { margin-top: 4px; color: var(--ink-faint); }

@media (max-width: 899px) {
  .settings-layout { grid-template-columns: minmax(0, 1fr); min-block-size: 0; }
  .settings-nav { padding: 12px; border-inline-end: 0; border-block-end: 1px solid var(--line); border-start-end-radius: var(--radius-shell); border-end-start-radius: 0; }
  .settings-tabs { display: none; }
  .settings-picker { display: grid; gap: 4px; margin-block-start: 10px; color: var(--ink-soft); font-size: 13px; font-weight: 550; }
  .settings-picker select {
    inline-size: 100%;
    min-block-size: 44px;
    padding-inline: 8px;
    color: var(--ink);
    font: 500 14px/1.3 var(--font-body);
    background: var(--surface-card);
    border: 1px solid var(--line-strong);
    border-radius: var(--radius-control);
  }
}
</style>
