<script setup lang="ts">
/**
 * 控制台图标轨(ChatGPT 式 rail,56px 常驻左缘):
 *   顶部 侧栏开合 → 品牌(回总览) → ⌘K →
 *   中部六个视图位(对话/时间线/泳道/任务板/同屏/小镇;tooltip+active 填充态)
 *   → A2A 调试器 →
 *   底部 设置(带返回工作台上下文) · 头像(回总览;登录态逃生口)。
 *
 * 视图语义与数字快捷键/⌘K/深链同一份状态(页面持有的 view),本组件只做呈现与上抛。
 * 窄屏(≤1023)不渲染本轨(页面层 v-if)——切换条仍由顶栏承载。
 */
import { useUserStore } from '@/app/stores/workshop/user'
import type { CenterView } from '@/app/pages/workshop/composables/useWorkspaceShell'

const props = defineProps<{
  /** 聚焦 channel;undefined = 无频道(视图位禁用,仅品牌/侧栏/⌘K/A2A 可用) */
  channelId?: string
  /** 当前 workspace 与选中会话;设置页据此提供「返回工作台」上下文 */
  wsId?: string
  sessionId?: string | null
}>()

const view = defineModel<CenterView>('view', { required: true })
const leftOpen = defineModel<boolean>('leftOpen', { required: true })

const emit = defineEmits<{
  (e: 'openA2a' | 'openPalette'): void
}>()

const userStore = useUserStore()

const items: Array<{ value: CenterView, icon: string, key: string }> = [
  { value: 'ide', icon: 'i-tabler-file-code', key: 'wsView.ide' },
  { value: 'chat', icon: 'i-tabler-messages', key: 'wsView.chat' },
  { value: 'timeline', icon: 'i-tabler-activity', key: 'wsView.k3otu32010' },
  { value: 'lanes', icon: 'i-tabler-route', key: 'wsView.lanes' },
  { value: 'board', icon: 'i-tabler-list-check', key: 'wsView.k3ko7a8011' },
  { value: 'split', icon: 'i-tabler-layout-2', key: 'wsView.k3xbmo012' },
  { value: 'town', icon: 'i-tabler-map-2', key: 'wsView.k1cz0pbw013' },
]

/** 头像字母(邮箱首字符;未登录时回退站标) */
const avatarLetter = computed(() => (userStore.user?.email?.trim()?.[0] ?? 'A').toUpperCase())
const goOverview = (): void => {
  navigateTo('/workshop')
}
const openSettings = (): void => {
  const query: Record<string, string> = {}
  if (props.wsId) query.returnWorkspace = props.wsId
  if (props.channelId) query.returnChannel = props.channelId
  if (props.sessionId) query.returnSession = props.sessionId
  void navigateTo({ path: '/settings', query })
}
</script>

<template>
  <nav
    class="rail"
    aria-label="Console rail"
  >
    <div class="rail-group">
      <button
        class="rail-btn"
        :class="{ off: !leftOpen }"
        type="button"
        :aria-label="$t('wsView.k1tsy2e4002')"
        :aria-pressed="leftOpen"
        :title="$t('wsView.k1tsy2e4002')"
        @click="leftOpen = !leftOpen"
      >
        <span class="i-tabler-layout-sidebar-left-collapse im-pop" />
      </button>
      <button
        class="rail-btn rail-brand"
        data-aw-shell-brand
        type="button"
        aria-label="AgentWorkShop 工作区总览"
        title="AgentWorkShop"
        @click="goOverview"
      >
        <span class="i-tabler-box im-pop" />
      </button>
      <button
        class="rail-btn"
        type="button"
        :aria-label="$t('wsView.k1cvg8sb004')"
        :title="$t('wsView.k1cvg8sb004')"
        @click="emit('openPalette')"
      >
        <span class="i-tabler-command im-pop" />
      </button>
    </div>

    <div class="rail-rule" />

    <div class="rail-group rail-views">
      <button
        v-for="it in items"
        :key="it.value"
        class="rail-btn"
        :class="{ active: view === it.value, dim: !channelId }"
        type="button"
        :disabled="!channelId"
        :title="$t(it.key)"
        :aria-label="$t(it.key)"
        :aria-current="view === it.value ? 'page' : undefined"
        @click="view = it.value"
      >
        <span :class="[it.icon, 'im-pop']" />
      </button>
    </div>

    <div class="rail-rule" />

    <div class="rail-group">
      <button
        class="rail-btn"
        type="button"
        :aria-label="$t('wsView.a2aTitle')"
        :title="$t('wsView.a2aTitle')"
        @click="emit('openA2a')"
      >
        <span class="i-tabler-terminal-2 im-pop" />
      </button>
    </div>

    <div class="rail-foot">
      <button
        class="rail-btn"
        type="button"
        :aria-label="$t('menu.settings')"
        :title="$t('menu.settings')"
        @click="openSettings"
      >
        <span class="i-tabler-settings im-pop" />
      </button>
      <button
        class="rail-avatar"
        type="button"
        :title="userStore.user?.email ?? 'owner'"
        @click="goOverview"
      >
        {{ avatarLetter }}
      </button>
    </div>
  </nav>
</template>

<style scoped>
.rail {
  display: flex;
  flex: 0 0 56px;
  flex-direction: column;
  align-items: center;
  min-height: 0;
  padding: 10px 0 12px;
  overflow: hidden auto;
  overscroll-behavior-y: contain;
  scrollbar-width: none;
  background: var(--ws-chrome);
  border-inline-end: 1px solid var(--ws-line);
}
.rail-group {
  display: flex;
  flex: none;
  flex-direction: column;
  gap: 4px;
  align-items: center;
}
.rail-rule {
  flex: 0 0 1px;
  width: 25px;
  margin: 9px 0;
  background: var(--ws-line);
}
.rail-btn,
.rail-avatar {
  position: relative;
  display: grid;
  place-items: center;
  padding: 0;
  cursor: pointer;
  border: 1px solid transparent;
  transition: color var(--ws-motion), background-color var(--ws-motion), transform var(--ws-motion);
}
.rail-btn {
  width: 38px;
  height: 38px;
  font-size: 18px;
  color: var(--chat-ink-soft);
  background: transparent;
  border-radius: 9px;
}
.rail-btn.active:not(:disabled),
.rail-btn[aria-pressed='true'] {
  color: var(--ws-accent);
  background: var(--ws-selected);
  border-color: color-mix(in srgb, var(--ws-accent) 26%, transparent);
}
.rail-btn.active:not(:disabled)::before {
  position: absolute;
  inset-block: 8px;
  inset-inline-start: -8px;
  width: 3px;
  content: '';
  background: var(--ws-accent);
  border-radius: 2px;
}
.rail-btn:disabled {
  opacity: 0.38;
  cursor: not-allowed;
}
.rail-btn.rail-brand {
  font-size: 19px;
  color: var(--ws-accent);
  background: var(--chat-surface);
  border-color: var(--ws-line);
}
.rail-btn:focus-visible,
.rail-avatar:focus-visible {
  outline: 2px solid var(--ws-focus);
  outline-offset: 2px;
}
.rail-foot {
  display: grid;
  flex: none;
  place-items: center;
  padding-top: 12px;
  margin-top: auto;
}
.rail-avatar {
  width: 32px;
  height: 32px;
  font: 650 12px var(--font-mono);
  color: var(--chat-ink);
  background: var(--chat-surface);
  border-color: var(--ws-line);
  border-radius: 50%;
}
@media (hover: hover) {
  .rail-btn:hover:not(:disabled):not(.active),
  .rail-avatar:hover { color: var(--chat-ink); background-color: var(--ws-hover); }
}
.rail-btn:active:not(:disabled),
.rail-avatar:active { background-color: var(--ws-selected); }
@media (prefers-reduced-motion: no-preference) {
  .rail-btn:active:not(:disabled),
  .rail-avatar:active { transform: scale(0.96); }
}
@media (max-width: 1023.98px) {
  .rail { display: none; }
}
</style>
