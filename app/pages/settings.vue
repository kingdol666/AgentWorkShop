<script setup lang="ts">
import AppearancePane from '~/components/settings/AppearancePane.vue'
import AgentPrefabsPane from '~/components/settings/AgentPrefabsPane.vue'
import ArchivedSessionsPane from '~/components/settings/ArchivedSessionsPane.vue'
import DesktopPane from '~/components/settings/DesktopPane.vue'
import McpServersPane from '~/components/settings/McpServersPane.vue'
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
const { isDrawer } = useResponsive()
const horizontal = ref(false)

// The sandboxed Electron preload is the only source of desktop capabilities.
const desktopAvailable = ref(false)
const desktopChecked = ref(false)
onMounted(() => {
  desktopAvailable.value = hasDesktopSettingsBridge((window as Window & { awDesktop?: unknown }).awDesktop)
  desktopChecked.value = true
  watchEffect(() => {
    horizontal.value = isDrawer.value
  })
})

const tabs = computed(() => {
  const base = [
    { key: 'appearance', icon: 'i-tabler-palette', label: 'settings.theme', pane: AppearancePane },
    { key: 'runtime', icon: 'i-tabler-settings', label: 'settings.runtimeTab', pane: RuntimePane },
    { key: 'skills', icon: 'i-tabler-puzzle', label: 'settings.skillsTab', pane: SkillsPane },
    { key: 'mcp', icon: 'i-tabler-plug', label: 'settings.mcpTab', pane: McpServersPane },
    { key: 'prefabs', icon: 'i-tabler-box', label: 'settings.prefabsTab', pane: AgentPrefabsPane },
    { key: 'archives', icon: 'i-tabler-archive', label: 'settings.archivesTab', pane: ArchivedSessionsPane },
    { key: 'system', icon: 'i-tabler-server-2', label: 'settings.systemTab', pane: SystemPane },
  ] as const
  if (!desktopAvailable.value) return base
  return [...base, { key: 'desktop', icon: 'i-tabler-device-desktop', label: 'settings.desktopTab', pane: DesktopPane }] as const
})

const returnContext = computed(() => readWorkbenchReturn(route.query))
const returnTo = computed(() => buildWorkbenchReturn(route.query))
const search = ref('')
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
const focusedTab = ref<SettingsTab | null>(null)
const tabStop = computed(() => {
  if (focusedTab.value && visibleKeys.value.includes(focusedTab.value)) return focusedTab.value
  if (activeTab.value && visibleKeys.value.includes(activeTab.value)) return activeTab.value
  return visibleKeys.value[0]
})

// Mount only on activation, then keep the pane alive across navigation and filtering.
const mountedPanes = reactive(new Set<SettingsTab>())
watch(activeTab, (key) => {
  if (key) mountedPanes.add(key)
}, { immediate: true })

function focusTab(key: SettingsTab) {
  document.getElementById(`settings-tab-${key}`)?.focus()
}

function onTabKeydown(event: KeyboardEvent, current: SettingsTab) {
  if (event.key === ' ') {
    event.preventDefault()
    const link = event.currentTarget as HTMLElement
    link.click()
    return
  }
  const target = getSettingsTabFocus(visibleKeys.value, current, event.key, horizontal.value)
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
    <div class="aw-page-head">
      <div>
        <p class="aw-kicker">
          {{ t('menu.system') }} / settings
        </p>
        <h1>{{ t('settings.title') }}</h1>
      </div>
      <div class="settings-head-actions">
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
    </div>

    <a-card
      :bordered="false"
      class="settings-card"
    >
      <div class="settings-layout">
        <div class="settings-nav">
          <label class="settings-search">
            <span
              class="i-tabler-search"
              aria-hidden="true"
            />
            <input
              v-model="search"
              type="search"
              :aria-label="t('settings.navigationSearch')"
              :placeholder="t('settings.navigationSearch')"
              @keydown.down.prevent="tabStop && focusTab(tabStop)"
            >
          </label>
          <div
            v-if="visibleGroups.length"
            class="settings-tabs"
            role="tablist"
            :aria-label="t('settings.title')"
            :aria-orientation="horizontal ? 'horizontal' : 'vertical'"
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
                :to="{ path: route.path, query: { ...returnContext, tab: tab.key } }"
                :prefetch="false"
                role="tab"
                :aria-selected="activeTab === tab.key"
                :aria-controls="`settings-panel-${tab.key}`"
                :aria-describedby="`settings-group-${group.key}`"
                :tabindex="tabStop === tab.key ? 0 : -1"
                class="nav-item"
                :class="{ active: activeTab === tab.key }"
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
          <p
            v-else
            class="settings-no-results"
            role="status"
          >
            {{ t('settings.navigationNoResults') }}
          </p>
        </div>

        <div class="settings-body">
          <div
            v-for="tab in tabs"
            :id="`settings-panel-${tab.key}`"
            :key="tab.key"
            :hidden="activeTab !== tab.key"
            role="tabpanel"
            :aria-labelledby="visibleKeys.includes(tab.key) ? `settings-tab-${tab.key}` : undefined"
            :aria-label="visibleKeys.includes(tab.key) ? undefined : t(tab.label)"
            tabindex="0"
          >
            <component
              :is="tab.pane"
              v-if="mountedPanes.has(tab.key)"
              :active-tab="activeTab ?? ''"
            />
          </div>
        </div>
      </div>
    </a-card>
  </div>
</template>

<style scoped>
.settings-page { max-width: 1180px; min-width: 0; margin: 0 auto; }
.settings-head-actions { display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: center; }
.settings-return { display: inline-flex; gap: 6px; align-items: center; color: var(--ink-soft); }
.settings-return:hover { color: var(--ink); }
.settings-card { background: var(--surface-card); border: 1px solid var(--line); border-radius: var(--radius-shell); }
.settings-card :deep(.ant-card-body) { padding: 0; }
.settings-layout { display: flex; min-height: 420px; }
.settings-nav {
  flex: 0 0 208px;
  min-width: 0;
  padding: 14px;
  background: var(--surface-sunken);
  border-inline-end: 1px solid var(--line);
  border-start-start-radius: var(--radius-shell);
  border-end-start-radius: var(--radius-shell);
}
.settings-search {
  display: flex;
  gap: 7px;
  align-items: center;
  min-height: 36px;
  padding-inline: 9px;
  color: var(--ink-soft);
  background: var(--surface-card);
  border: 1px solid var(--line);
  border-radius: var(--radius-control);
}
.settings-search:focus-within { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
.settings-search input { width: 100%; min-width: 0; padding: 0; font: inherit; color: var(--ink); background: transparent; border: 0; outline: 0; }
.settings-tabs, .settings-group { display: flex; flex-direction: column; }
.settings-tabs { gap: 12px; margin-block-start: 12px; }
.settings-group { gap: 4px; }
.settings-group-label, .settings-no-results { margin: 0; font: 500 12px/1.35 var(--font-body); color: var(--ink-soft); }
.settings-group-label { padding-inline: 10px; }
.settings-no-results { padding: 12px 2px 2px; }
.nav-item {
  display: flex;
  gap: 9px;
  align-items: center;
  min-height: 38px;
  padding: 8px 10px;
  font: 500 13px/1.35 var(--font-body);
  color: var(--ink-soft);
  text-align: start;
  text-decoration: none;
  cursor: pointer;
  background: transparent;
  border: 1px solid transparent;
  border-radius: var(--radius-control);
}
.nav-item:hover { color: var(--ink); background: var(--hover-tint); }
.nav-item.active { font-weight: 650; color: var(--ink); background: var(--paper-raised); border-color: var(--line-strong); }
.nav-item:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
.settings-body { flex: 1; min-width: 0; padding: clamp(16px, 2.5vw, 28px); }
.settings-body :deep(.ant-form-item-label > label) { font-weight: 550; color: var(--ink); }
.settings-body :deep(.ant-form-item-extra) { margin-top: 4px; color: var(--ink-faint); }

/* Matches the orientation breakpoint used by the tab keyboard handler. */
@media (max-width: 899px) {
  .settings-layout { flex-direction: column; min-height: 0; }
  .settings-nav {
    padding: 10px;
    border-inline-end: 0;
    border-block-end: 1px solid var(--line);
    border-start-end-radius: var(--radius-shell);
    border-end-start-radius: 0;
  }
  .settings-tabs {
    flex-direction: row;
    gap: 8px;
    padding: 3px;
    overflow-x: auto;
    overscroll-behavior-x: contain;
  }
  .settings-group { flex: none; flex-flow: row wrap; }
  .settings-group-label { flex-basis: 100%; }
  .nav-item { flex: none; min-height: 40px; padding-inline: 12px; white-space: nowrap; }
}
</style>
