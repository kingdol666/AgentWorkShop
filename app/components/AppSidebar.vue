<script setup lang="ts">
import { useUserStore } from '~/stores/workshop/user'

const userStore = useUserStore()
const { t } = useI18n()
const route = useRoute()
const site = useSiteConfig()
const store = useAppStore()

const { metaFor } = useRouteMeta()
const trail = useRouteTrailStore()
const navHydrated = ref(false)
const selected = ref<string>()

// The same route labels and icons are used in the header trail and in both sidebar modes.
const sections = [
  { id: 'runtime', icon: 'i-tabler-layout-dashboard', paths: ['/', '/operations', '/monitor'] },
  { id: 'collaboration', icon: 'i-tabler-messages', paths: ['/workshop', '/projects', '/workshop/agents', '/workshop/teams', '/workshop/channel-templates', '/workshop/schedules'] },
  { id: 'production', icon: 'i-tabler-building-factory-2', paths: ['/daq', '/dcw', '/town'] },
  { id: 'analytics', icon: 'i-tabler-chart-dots', paths: ['/data', '/analysis', '/studio', '/studio/board', '/studio/pipeline', '/aml', '/optimizer', '/ontology'] },
  { id: 'knowledge', icon: 'i-tabler-book', paths: ['/memory', '/spaces'] },
  { id: 'management', icon: 'i-tabler-settings', paths: ['/logs', '/tokens', '/users', '/permissions', '/plugins', '/tools', '/settings'] },
]
const adminPaths = new Set(['/users', '/permissions', '/tools'])
const menuGroups = computed(() => sections.map(section => ({
  ...section,
  label: t(`menu.groups.${section.id}`),
  paths: section.paths.filter(path => !adminPaths.has(path) || (navHydrated.value && userStore.isAdmin)),
})))
// Only mark the closest parent of a detail page. A parent link must still navigate back to its list.
const activePath = computed(() => menuGroups.value.flatMap(group => group.paths)
  .filter(path => route.path === path || route.path.startsWith(`${path}/`))
  .sort((a, b) => b.length - a.length)[0])
const currentGroup = computed(() => menuGroups.value.find(group => group.paths.includes(activePath.value ?? '')))
const panel = computed(() => menuGroups.value.find(group => group.id === selected.value) ?? currentGroup.value ?? menuGroups.value[0]!)
const visibleGroups = computed(() => {
  if (!showLabels.value) return menuGroups.value
  const main = panel.value
  const shortcuts = main.id === 'runtime'
    ? ['/daq', '/dcw', '/town']
    : ['/', '/workshop', '/daq', '/dcw'].filter(path => !main.paths.includes(path))
  const available = new Set(menuGroups.value.flatMap(group => group.paths))
  const recent = navHydrated.value
    ? [...trail.waypoints].reverse().map(w => w.path)
        .filter(path => available.has(path) && !main.paths.includes(path) && !shortcuts.includes(path)).slice(0, 3)
    : []
  return [
    main,
    { id: 'shortcuts', label: t('menu.groups.shortcuts'), paths: shortcuts },
    { id: 'recent', label: t('menu.groups.recent'), paths: recent },
  ].filter(section => section.paths.length)
})
const groupsWithItems = computed(() => visibleGroups.value.map(group => ({
  ...group,
  items: group.paths.map(path => ({ path, ...metaFor(path) })),
})))

function go(path: string) {
  if (isDrawer.value) store.closeMobileNav()
  selected.value = undefined
  if (route.path !== path) navigateTo(path)
}

/* ── 响应式形态 ──────────────────────────────────────────────────────────
 * 同一份导航有三种形态,由视口决定,不新增组件(避免三份 IA 各自漂移):
 *   ≥1024      三栏仪表台:跟随用户的折叠偏好
 *   900–1023   双栏:强制图标轨 —— 258px 文字轨会把画布压到不可用
 *   <900       抽屉:强制展开(抽屉关着时展开与否无意义),汉堡开合 */
const { isDrawer, isTablet } = useResponsive()

/* 形态属性只在挂载后渲染:SSR 没有视口、一律按桌面档出 HTML,
 * 若首帧就把 data-nav-mode="drawer" 打上去,水合时属性对不上会报 mismatch。
 * 布局本身由 body 类 + CSS 媒体查询兜住,不依赖这个属性。 */
onMounted(() => {
  navHydrated.value = true
})
const navMode = computed(() =>
  navHydrated.value ? (isDrawer.value ? 'drawer' : (isTablet.value ? 'rail' : 'full')) : undefined)

const effectiveCollapsed = computed(() =>
  navHydrated.value && !isDrawer.value && (isTablet.value || store.sidebarCollapsed))

const showLabels = computed(() => !effectiveCollapsed.value)

const links = ref<HTMLElement | null>(null)

function selectGroup(id: string) {
  selected.value = id
  links.value?.scrollTo({ top: 0 })
}

const drawerOpen = computed(() => isDrawer.value && store.mobileNavOpen)

/** 路由变化即收抽屉:抽屉是"去别处"的中转,不是常驻面板 */
watch(() => route.path, () => {
  selected.value = undefined
  if (store.mobileNavOpen) store.closeMobileNav()
})

/**
 * 形态镜像到 <body>(nav-drawer / nav-drawer-open)。
 *
 * 为什么不用 :class 直接打在 a-layout-sider 上:实测 antd 的 Sider 不会把
 * 动态 class 落到它渲染的 <aside> 上(静态 class 可以,DOM 里查不到 is-drawer)。
 * 依赖第三方组件的 attr 透传行为来做**结构性**布局是脆的 ——
 * 改为把形态写在 body 上,CSS 由 main.css 的响应式层接管,只依赖自己的状态。
 */
watchEffect(() => {
  if (typeof document === 'undefined') return
  document.body.classList.toggle('nav-drawer', isDrawer.value)
  document.body.classList.toggle('nav-drawer-open', drawerOpen.value)
})

onBeforeUnmount(() => {
  if (typeof document === 'undefined') return
  document.body.classList.remove('nav-drawer', 'nav-drawer-open')
})

/** 抽屉关闭时只还原自己的滚动锁，保留原有的轴向值和优先级。 */
const nav = ref<HTMLElement | null>(null)
let releaseScrollLock: (() => void) | undefined
let returnFocus: HTMLElement | null = null
let navToggle: HTMLButtonElement | null = null
let addedControls = false

function lockBodyScroll() {
  const { style } = document.body
  const overflow = ['overflow-x', 'overflow-y'].map(name => ({
    name,
    value: style.getPropertyValue(name),
    priority: style.getPropertyPriority(name),
  }))
  style.setProperty('overflow', 'hidden')
  return () => {
    for (const { name, value, priority } of overflow) {
      if (style.getPropertyValue(name) !== 'hidden' || style.getPropertyPriority(name)) continue
      if (value) style.setProperty(name, value, priority)
      else style.removeProperty(name)
    }
  }
}

watch([navHydrated, drawerOpen], async ([hydrated, open]) => {
  if (!hydrated) return
  if (open) {
    selected.value = undefined
    const active = document.activeElement
    returnFocus = active instanceof HTMLElement && active !== document.body && !nav.value?.contains(active)
      ? active
      : navToggle
    releaseScrollLock = lockBodyScroll()
    await nextTick()
    if (drawerOpen.value) nav.value?.querySelector<HTMLElement>('.menu-item')?.focus()
  }
  else {
    releaseScrollLock?.()
    releaseScrollLock = undefined
    if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true })
    returnFocus = null
  }
})

function onKeydown(e: KeyboardEvent) {
  if (!drawerOpen.value || e.defaultPrevented) return
  if (e.key === 'Escape') {
    e.preventDefault()
    store.closeMobileNav()
  }
  else if (e.key === 'Tab') {
    const buttons = nav.value?.querySelectorAll<HTMLElement>('button')
    const first = buttons?.[0]
    const last = buttons?.[buttons.length - 1]
    const active = document.activeElement
    if (!nav.value?.contains(active) || active === (e.shiftKey ? first : last)) {
      e.preventDefault()
      ;(e.shiftKey ? last : first)?.focus()
    }
  }
}

onMounted(() => {
  // The existing header trigger lives outside this component.
  navToggle = nav.value?.closest('.app-layout')?.querySelector<HTMLButtonElement>('.app-header .collapse-btn') ?? null
  if (navToggle && !navToggle.hasAttribute('aria-controls')) {
    navToggle.setAttribute('aria-controls', 'app-sidebar')
    addedControls = true
  }
  window.addEventListener('keydown', onKeydown)
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  releaseScrollLock?.()
  if (addedControls) navToggle?.removeAttribute('aria-controls')
})
</script>

<template>
  <a-layout-sider
    id="app-sidebar"
    :collapsed="effectiveCollapsed"
    :trigger="null"
    collapsible
    :width="258"
    :collapsed-width="64"
    class="app-sider"
    :data-nav-mode="navMode"
    :inert="navHydrated && isDrawer && !drawerOpen"
    :aria-hidden="navHydrated && isDrawer && !drawerOpen ? 'true' : undefined"
  >
    <nav
      ref="nav"
      class="sidebar-nav"
      :class="{ compact: effectiveCollapsed }"
      :aria-label="t('header.openNav')"
    >
      <div class="section-rail">
        <div
          class="logo-mark"
          data-aw-shell-brand
          aria-hidden="true"
        >
          <AwLogo :size="30" />
        </div>
        <template v-if="showLabels">
          <button
            v-for="group in menuGroups"
            :key="group.id"
            type="button"
            class="section-tab"
            :aria-pressed="panel.id === group.id"
            aria-controls="sidebar-links"
            :title="group.label"
            @click="selectGroup(group.id)"
          >
            <span
              :class="group.icon"
              aria-hidden="true"
            />
            <span>{{ group.label }}</span>
          </button>
        </template>
      </div>
      <div class="sidebar-content">
        <div
          v-if="showLabels"
          class="logo"
        >
          <span class="logo-title">{{ site.name }}</span>
          <button
            v-if="navHydrated && isDrawer"
            class="drawer-close"
            type="button"
            :aria-label="t('header.closeNav')"
            @click="store.closeMobileNav()"
          >
            <span class="i-tabler-x" />
          </button>
        </div>
        <div
          id="sidebar-links"
          ref="links"
          class="app-menu"
        >
          <div
            v-for="group in groupsWithItems"
            :key="group.id"
            class="menu-group"
            role="group"
            :aria-label="group.label"
          >
            <div
              v-if="showLabels"
              class="menu-group-text"
            >
              {{ group.label }}
            </div>
            <button
              v-for="item in group.items"
              :key="item.path"
              type="button"
              class="menu-item"
              :class="{ active: activePath === item.path }"
              :aria-current="activePath === item.path ? 'page' : undefined"
              :aria-label="item.title"
              :title="item.title"
              @click="go(item.path)"
            >
              <span
                class="menu-icon"
                :class="item.icon"
                aria-hidden="true"
              />
              <span
                v-if="showLabels"
                class="menu-label"
              >{{ item.title }}</span>
            </button>
          </div>
        </div>
        <div
          v-if="showLabels"
          class="sider-footer"
        >
          <span>v{{ site.version }}</span>
        </div>
      </div>
    </nav>
  </a-layout-sider>

  <!-- 抽屉遮罩:点空白处关闭(与 esc-close 的 @click.self 契约一致) -->
  <div
    v-if="drawerOpen"
    class="nav-scrim"
    aria-hidden="true"
    @click="store.closeMobileNav()"
  />
</template>

<style scoped>
.app-sider {
  position: sticky;
  top: 0;
  z-index: 20;
  height: 100dvh;
  background: var(--paper-raised);
  border-inline-end: 1px solid var(--line);
}

.app-sider :deep(.ant-layout-sider-children),
.sidebar-nav {
  height: 100%;
  min-height: 0;
}

.sidebar-nav {
  display: flex;
  overflow: hidden;
  background: var(--paper-raised);
}

.sidebar-nav button {
  font-family: var(--font-body);
  cursor: pointer;
  border: none;
  transition: background-color var(--transition-fast), color var(--transition-fast);
}

.sidebar-nav button:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: -2px;
}

.section-rail {
  display: flex;
  flex: 0 0 64px;
  flex-direction: column;
  gap: 8px;
  align-items: center;
  padding-bottom: 12px;
  overflow: hidden auto;
  color: #d3e3eb;
  background: #142e39;
  scrollbar-width: thin;
}

:global(html.dark .section-rail) {
  background: #101921;
}

.logo-mark,
.logo {
  display: flex;
  flex: 0 0 56px;
  align-items: center;
}

.logo-mark {
  justify-content: center;
  width: 44px;
  margin-bottom: 6px;
  color: #86e4d4;
  border-bottom: 1px solid #3a505e;
}

.section-tab {
  display: grid;
  flex: none;
  justify-items: center;
  align-content: center;
  gap: 3px;
  width: 54px;
  min-height: 55px;
  padding: 0;
  font-size: 12px;
  font-weight: 500;
  line-height: 1.35;
  color: inherit;
  background: transparent;
  border-radius: 10px;
}

.section-tab > :first-child {
  font-size: 22px;
}

.section-tab:hover {
  background: #253e4f;
}

.section-tab[aria-pressed='true'] {
  color: #e2fff8;
  background: #23505a;
  box-shadow: inset 3px 0 #64e0c8;
}

.section-rail .section-tab:focus-visible {
  outline-color: #a0f3e2;
}

.sidebar-content {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}

.logo {
  justify-content: space-between;
  padding: 0 10px 0 20px;
  border-bottom: 1px solid var(--line);
}

.logo-title {
  overflow: hidden;
  font-size: 17px;
  font-weight: 650;
  letter-spacing: -0.03em;
  color: var(--ink);
  white-space: nowrap;
  text-overflow: ellipsis;
}

.drawer-close {
  display: grid;
  flex: none;
  place-items: center;
  width: 44px;
  height: 44px;
  font-size: 20px;
  color: var(--ink-soft);
  background: transparent;
}

.app-menu {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 20px;
  min-height: 0;
  padding: 18px 10px;
  overflow: hidden auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
}

.menu-group {
  display: grid;
  flex: none;
  gap: 4px;
}

.menu-group-text {
  padding: 0 10px 4px;
  letter-spacing: 0.03em;
  font-size: 13px;
  font-weight: 600;
  color: var(--ink-faint);
}

.menu-item {
  display: flex;
  gap: 10px;
  align-items: center;
  width: 100%;
  min-width: 0;
  min-height: 42px;
  padding: 7px 10px;
  font-size: 14px;
  font-weight: 500;
  line-height: 1.4;
  color: var(--ink-soft);
  text-align: start;
  background: transparent;
  border-radius: var(--radius-control);
}

.menu-item:hover {
  color: var(--ink);
  background: var(--paper-deep);
}

.menu-item.active {
  font-weight: 600;
  color: var(--accent-strong);
  background: var(--accent-soft);
  box-shadow: inset 3px 0 var(--accent);
}

.menu-icon {
  flex: none;
  font-size: 18px;
}

.menu-label {
  overflow-wrap: anywhere;
}

@media (max-height: 780px) and (pointer: fine) {
  .menu-item { min-height: 36px; padding-block: 6px; }
  .app-menu { gap: 14px; padding-block: 12px; }
  .menu-group { gap: 2px; }
}

.sider-footer {
  display: flex;
  justify-content: space-between;
  padding: 16px;
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--ink-faint);
  border-top: 1px solid var(--line);
}

.compact {
  flex-direction: column;
}

.compact .section-rail {
  flex: 0 0 56px;
  overflow: hidden;
}

.compact .app-menu {
  gap: 10px;
  padding: 8px;
}

.compact .menu-group + .menu-group {
  padding-top: 10px;
  border-top: 1px solid var(--line);
}

.compact .menu-item {
  justify-content: center;
  padding: 0;
}

@media (pointer: coarse) {
  .menu-item { min-height: 44px; }
}

.nav-scrim {
  position: fixed;
  inset: 0;
  z-index: 1100;
  background: rgb(6 12 20 / 58%);
  backdrop-filter: blur(2px);
  animation: nav-scrim-in 0.2s ease both;
}

@keyframes nav-scrim-in {
  from { opacity: 0; }
}

@media (prefers-reduced-motion: reduce) {
  .nav-scrim { animation: none; }
}

@media (max-width: 899px) {
  .app-sider {
    box-shadow: 12px 0 36px color-mix(in srgb, var(--ink) 18%, transparent);
  }

  .menu-item {
    min-height: 44px;
  }
}
</style>
