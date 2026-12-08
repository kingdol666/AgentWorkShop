<script setup lang="ts">
import AppearancePane from '~/components/settings/AppearancePane.vue'
import AgentPrefabsPane from '~/components/settings/AgentPrefabsPane.vue'
import ArchivedSessionsPane from '~/components/settings/ArchivedSessionsPane.vue'
import DesktopPane from '~/components/settings/DesktopPane.vue'
import McpServersPane from '~/components/settings/McpServersPane.vue'
import RuntimePane from '~/components/settings/RuntimePane.vue'
import SkillsPane from '~/components/settings/SkillsPane.vue'
import SystemPane from '~/components/settings/SystemPane.vue'

const { t } = useI18n()
const site = useSiteConfig()

const { isDrawer } = useResponsive()
const horizontal = ref(false)
/**
 * 桌面端页签只在 Electron 注入 `window.awDesktop` 时出现。
 * web 部署不加载 app-preload.cjs,页签与内容都不渲染 —— 桌面专属能力不外溢到 web。
 */
const desktopAvailable = ref(false)
onMounted(() => {
  desktopAvailable.value = Boolean((window as unknown as { awDesktop?: { available?: boolean } }).awDesktop?.available)
  watchEffect(() => {
    horizontal.value = isDrawer.value
  })
})

type SettingsTab = 'appearance' | 'runtime' | 'skills' | 'mcp' | 'prefabs' | 'archives' | 'desktop' | 'system'
const activeTab = ref<SettingsTab>('appearance')
const focusedTab = ref<SettingsTab>('appearance')

const tabs = computed(() => {
  const base = [
    { key: 'appearance', icon: 'i-tabler-palette', label: t('settings.theme'), pane: AppearancePane },
    { key: 'runtime', icon: 'i-tabler-settings', label: t('settings.runtimeTab'), pane: RuntimePane },
    { key: 'skills', icon: 'i-tabler-puzzle', label: t('settings.skillsTab'), pane: SkillsPane },
    { key: 'mcp', icon: 'i-tabler-plug', label: t('settings.mcpTab'), pane: McpServersPane },
    { key: 'prefabs', icon: 'i-tabler-box', label: t('settings.prefabsTab'), pane: AgentPrefabsPane },
    { key: 'archives', icon: 'i-tabler-archive', label: t('settings.archivesTab'), pane: ArchivedSessionsPane },
    { key: 'system', icon: 'i-tabler-server-2', label: t('settings.systemTab'), pane: SystemPane },
  ] as const
  // 桌面端(自动更新)只属于 Electron 壳,web 部署不出现。
  if (!desktopAvailable.value) return base
  return [
    ...base.slice(0, 6),
    { key: 'desktop', icon: 'i-tabler-device-desktop', label: t('settings.desktopTab'), pane: DesktopPane },
    ...base.slice(6),
  ] as const
})

/** 懒挂载:首次激活才挂载(键盘预览焦点不触发请求),挂后保留状态。 */
const mountedPanes = reactive<Record<SettingsTab, boolean>>({ appearance: true, runtime: false, skills: false, mcp: false, prefabs: false, archives: false, desktop: false, system: false })
function selectTab(key: SettingsTab) {
  focusedTab.value = key
  activeTab.value = key
  mountedPanes[key] = true
}

function moveTabFocus(event: KeyboardEvent, index: number) {
  const last = tabs.value.length - 1
  const previous = horizontal.value ? 'ArrowLeft' : 'ArrowUp'
  const next = horizontal.value ? 'ArrowRight' : 'ArrowDown'
  let target: number
  if (event.key === previous) target = index === 0 ? last : index - 1
  else if (event.key === next) target = index === last ? 0 : index + 1
  else if (event.key === 'Home') target = 0
  else if (event.key === 'End') target = last
  else return

  const tab = tabs.value[target]
  if (!tab) return
  event.preventDefault()
  document.getElementById(`settings-tab-${tab.key}`)?.focus()
}

function resetTabFocus(event: FocusEvent) {
  if (!(event.currentTarget as HTMLElement).contains(event.relatedTarget as Node | null)) {
    focusedTab.value = activeTab.value
  }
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
      <span class="aw-stamp">v{{ site.version }}</span>
    </div>

    <a-card
      :bordered="false"
      class="settings-card"
    >
      <div class="settings-layout">
        <!-- 左侧 Tab 导航 -->
        <div
          class="settings-nav"
          role="tablist"
          :aria-label="t('settings.title')"
          :aria-orientation="horizontal ? 'horizontal' : 'vertical'"
          @focusout="resetTabFocus"
        >
          <button
            v-for="(tab, index) in tabs"
            :id="`settings-tab-${tab.key}`"
            :key="tab.key"
            type="button"
            role="tab"
            :aria-selected="activeTab === tab.key"
            :aria-controls="`settings-panel-${tab.key}`"
            :tabindex="focusedTab === tab.key ? 0 : -1"
            class="nav-item"
            :class="{ active: activeTab === tab.key }"
            @focus="focusedTab = tab.key"
            @keydown="moveTabFocus($event, index)"
            @click="selectTab(tab.key)"
          >
            <span
              :class="tab.icon"
              aria-hidden="true"
            />
            <span>{{ tab.label }}</span>
          </button>
        </div>

        <!-- 右侧内容区(保留 ARIA 目标，延迟挂载内容) -->
        <div class="settings-body">
          <div
            v-for="tab in tabs"
            :id="`settings-panel-${tab.key}`"
            :key="tab.key"
            :hidden="activeTab !== tab.key"
            role="tabpanel"
            :aria-labelledby="`settings-tab-${tab.key}`"
            tabindex="0"
          >
            <component
              :is="tab.pane"
              v-if="mountedPanes[tab.key]"
              :active-tab="activeTab"
            />
          </div>
        </div>
      </div>
    </a-card>
  </div>
</template>

<style scoped>
.settings-page { max-width: 1180px; min-width: 0; margin: 0 auto; }
.settings-card { background: var(--surface-card); border: 1px solid var(--line); border-radius: var(--radius-shell); }
.settings-card :deep(.ant-card-body) { padding: 0; }
.settings-layout { display: flex; min-height: 420px; }
.settings-nav {
  display: flex;
  flex: 0 0 190px;
  flex-direction: column;
  gap: 4px;
  padding: 14px;
  background: var(--surface-sunken);
  border-inline-end: 1px solid var(--line);
  border-start-start-radius: var(--radius-shell);
  border-end-start-radius: var(--radius-shell);
}
.nav-item {
  display: flex;
  gap: 9px;
  align-items: center;
  min-height: 38px;
  padding: 8px 10px;
  font: 500 13px/1.35 var(--font-body);
  color: var(--ink-soft);
  text-align: start;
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
    flex: none;
    flex-direction: row;
    gap: 6px;
    padding: 10px;
    overflow-x: auto;
    overscroll-behavior-x: contain;
    border-inline-end: 0;
    border-block-end: 1px solid var(--line);
    border-start-end-radius: var(--radius-shell);
    border-end-start-radius: 0;
  }
  .nav-item { flex: none; min-height: 40px; padding-inline: 12px; white-space: nowrap; }
}
</style>
