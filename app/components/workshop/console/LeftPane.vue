<script setup lang="ts">
/**
 * 控制台左栏(ChatGPT 侧栏):Channel 会话侧栏(可滚动)+ 底部实时代理活动条。
 * 宽度由页面注入(拖拽分隔条住在页面那一层,宽度状态因此不在此组件);
 * 窄屏时本栏退化成覆盖式抽屉(见文末 @media:绝对定位 + pane-in 动画)。
 */
defineProps<{
  wsId: string
  /** 聚焦 channel(透传给侧栏的会话分组;undefined = 未聚焦) */
  channelId?: string
  /** 对话页当前选中会话(null=群聊)，侧栏会话高亮 */
  activeSessionId?: string | null
  /** 全工作台选中的平台 session（底部 LiveAgentBar 按此过滤） */
  sessionId?: string | null
  leftWidth: number
  /** 窄屏档(≤1023):宽度不再由拖拽决定,改为抽屉定宽 */
  narrow: boolean
}>()

const emit = defineEmits<{
  (e: 'openAgent', target: { channelId: string, agentId: string }): void
  (e: 'openPalette' | 'close'): void
  (e: 'openSession', sessionId: string | null): void
  (e: 'selectChannel' | 'newSessionInProject', value: string): void
  (e: 'archived', payload: { channelId: string, sessionId: string }): void
}>()

const pane = ref<HTMLElement | null>(null)
const closeButton = ref<HTMLButtonElement | null>(null)

/** 窄屏抽屉打开时把焦点移进来(键盘用户不被留在遮罩后的背景里) */
function focusDrawer(): void {
  closeButton.value?.focus({ preventScroll: true })
}

function onDrawerKey(ev: KeyboardEvent): void {
  const el = pane.value
  if (!el || ev.defaultPrevented || ev.isComposing || ev.keyCode === 229) return
  const target = ev.target
  // 传送门弹层(模态/下拉)自带键盘语义,即便从本栏打开也不劫持
  if (target instanceof Node && target !== document.body && !el.contains(target)) return
  if (ev.key === 'Escape') {
    if (target instanceof Element && target.closest('[role="combobox"][aria-expanded="true"]')) return
    ev.preventDefault()
    emit('close')
  }
  else if (ev.key === 'Tab') {
    // 焦点圈闭:Tab 在抽屉内循环,不漏到遮罩后的页面
    const stops = [...el.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, summary, [tabindex], [contenteditable="true"]')]
      .filter(node => node.tabIndex >= 0 && !node.matches(':disabled') && !node.closest('[inert], [aria-hidden="true"]')
        && node.getClientRects().length > 0 && getComputedStyle(node).visibility === 'visible')
    const active = document.activeElement
    const edge = ev.shiftKey ? stops[stops.length - 1] : stops[0]
    if (!stops.some(node => node === active) || active === (ev.shiftKey ? stops[0] : stops[stops.length - 1])) {
      ev.preventDefault()
      ;(edge ?? el).focus()
    }
  }
}

defineExpose({ focusDrawer, onDrawerKey })
</script>

<template>
  <div
    id="workspace-channel-drawer"
    ref="pane"
    class="left-pane"
    :style="{ flexBasis: narrow ? 'auto' : `${leftWidth}px` }"
    :role="narrow ? 'dialog' : undefined"
    :aria-modal="narrow ? 'true' : undefined"
    :aria-labelledby="narrow ? 'workspace-channel-drawer-title' : undefined"
    :tabindex="narrow ? -1 : undefined"
    @keydown="onDrawerKey"
  >
    <div
      v-if="narrow"
      class="drawer-head"
    >
      <h2 id="workspace-channel-drawer-title">
        {{ $t('wsView.channelListTitle') }}
      </h2>
      <button
        ref="closeButton"
        class="drawer-close"
        type="button"
        :aria-label="$t('common.close')"
        @click="emit('close')"
      >
        <span
          class="i-tabler-x"
          aria-hidden="true"
        />
      </button>
    </div>
    <div class="left-scroll">
      <workshop-channel-session-list
        :ws-id="wsId"
        :channel-id="channelId"
        :active-session-id="activeSessionId"
        @open-session="emit('openSession', $event)"
        @select-channel="emit('selectChannel', $event)"
        @open-palette="emit('openPalette')"
        @new-session-in-project="emit('newSessionInProject', $event)"
        @archived="emit('archived', $event)"
      />
    </div>
    <workshop-live-agent-bar
      :ws-id="wsId"
      :channel-id="channelId"
      :session-id="sessionId"
      @open-agent="emit('openAgent', $event)"
    />
  </div>
</template>

<style scoped>
.left-pane {
  display: flex;
  flex: 0 1 auto; /* Inline flex-basis still follows the splitter. */
  flex-direction: column;
  min-width: 220px;
  min-height: 0;
  overflow: hidden;
  background: var(--ws-nav);
}
.drawer-head {
  display: flex;
  flex: 0 0 auto;
  gap: 8px;
  align-items: center;
  justify-content: space-between;
  padding: 5px 10px 5px 16px;
  border-bottom: 1px solid var(--chat-line);
}
.drawer-head h2 {
  margin: 0;
  font-size: 13px;
  font-weight: 650;
  color: var(--chat-ink);
}
.drawer-close {
  display: grid;
  flex: 0 0 auto;
  place-items: center;
  width: 40px;
  height: 40px;
  font-size: 19px;
  color: var(--chat-ink);
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: var(--radius-chip);
}
.drawer-close:hover { background: var(--chat-surface); }
.drawer-close:focus-visible { outline: 2px solid var(--chat-accent); outline-offset: -2px; }
.left-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow: hidden auto;
  overscroll-behavior-y: contain;
  scrollbar-width: thin;
  scroll-padding-block: 10px;
}
.left-scroll :deep(.channel-list) { background: transparent; }
.left-scroll :deep(.side-head) { padding-block-end: 12px; }
.left-scroll :deep(.ws-name) { font-size: 14px; }
.left-scroll :deep(.side-actions) { gap: 6px; }
.left-scroll :deep(.new-channel) {
  min-height: 38px;
  color: var(--chat-ink);
  background: var(--chat-surface);
  border-color: var(--ws-line);
  box-shadow: 0 1px 2px rgb(0 0 0 / 5%);
}
.left-scroll :deep(.search-btn) { color: var(--chat-ink-soft); }
.left-scroll :deep(.search-btn kbd) {
  padding: 1px 5px;
  background: var(--chat-surface);
  border: 1px solid var(--ws-line);
  border-radius: 5px;
}
.left-scroll :deep(.side-section) { margin-top: 16px; }
.left-scroll :deep(.side-label) {
  font: 600 12px/1.4 var(--font-body);
  letter-spacing: normal;
  text-transform: none;
}
.left-scroll :deep(.mini-row),
.left-scroll :deep(.channel-item) {
  border-radius: 8px;
  transition: background-color var(--ws-motion), box-shadow var(--ws-motion);
}
.left-scroll :deep(.mini-row) { min-height: 34px; }
.left-scroll :deep(.mini-row.active),
.left-scroll :deep(.channel-item.active) {
  color: var(--ws-accent);
  background: var(--ws-selected);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--ws-accent) 18%, transparent);
}
.left-scroll :deep(.channel-item:focus-within:not(.active)) { background: var(--ws-hover); }
.left-pane :deep(:is(.ws-link, .head-op, .new-channel, .search-btn, .mini-row, .op, .row2.ws, .live-main, .live-more):focus-visible) {
  outline: 2px solid var(--ws-focus);
  outline-offset: -2px;
}
@media (hover: hover) {
  .left-scroll :deep(.new-channel:hover) { background: var(--ws-selected); }
  .left-scroll :deep(.search-btn:hover) { background: var(--ws-hover); }
}
.left-scroll :deep(.mini-row:active) { background: var(--ws-selected); }
.left-pane :deep(.live-bar) {
  min-height: 54px;
  background: var(--ws-chrome);
  border-color: var(--ws-line);
}

@media (max-width: 1023.98px) {
  .left-pane {
    position: absolute;
    z-index: 30;
    inset-block: 0;
    inset-inline-start: 0;
    width: min(86%, 340px);
    min-width: 0;
    padding-block-end: env(safe-area-inset-bottom);
    background: var(--chat-material);
    border-inline-end: 1px solid var(--ws-line);
    border-start-end-radius: var(--radius-shell);
    border-end-end-radius: var(--radius-shell);
    box-shadow: var(--chat-shadow);
    backdrop-filter: var(--ui-material-filter);
  }

  @media (prefers-reduced-motion: no-preference) {
    .left-pane { animation: pane-in 180ms cubic-bezier(0.22, 1, 0.36, 1); }
  }
}
@media (pointer: coarse) {
  .left-scroll :deep(:is(.new-channel, .search-btn, .mini-row, .ws-link)) { min-height: 44px; }
  .left-scroll :deep(.op) { width: 30px; height: 32px; opacity: 0.85; }
}
@media (prefers-reduced-motion: reduce) {
  .left-scroll :deep(.new-channel:active) { transform: none; }
}
@keyframes pane-in {
  from { opacity: 0.75; transform: translateX(-14px); }
  to { opacity: 1; transform: none; }
}
</style>
