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
  leftWidth: number
  /** 窄屏档(≤1023):宽度不再由拖拽决定,改为抽屉定宽 */
  narrow: boolean
}>()

const emit = defineEmits<{
  (e: 'openAgent', target: { channelId: string, agentId: string }): void
  (e: 'openPalette'): void
  (e: 'openSession', sessionId: string | null): void
}>()
</script>

<template>
  <div
    class="left-pane"
    :style="{ flexBasis: narrow ? 'auto' : `${leftWidth}px` }"
  >
    <div class="left-scroll">
      <workshop-channel-session-list
        :ws-id="wsId"
        :channel-id="channelId"
        :active-session-id="activeSessionId"
        @open-session="emit('openSession', $event)"
        @open-palette="emit('openPalette')"
      />
    </div>
    <workshop-live-agent-bar
      :ws-id="wsId"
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
  font: 600 11px/1.4 var(--font-mono);
  letter-spacing: 0.045em;
  text-transform: uppercase;
}
.left-scroll :deep(.mini-row),
.left-scroll :deep(.channel-item) {
  border-radius: 8px;
  transition: background-color var(--ws-motion), box-shadow var(--ws-motion);
}
.left-scroll :deep(.mini-row) { min-height: 34px; }
.left-scroll :deep(.mini-row.active),
.left-scroll :deep(.channel-item.active) {
  background: var(--ws-selected);
  box-shadow: inset 2px 0 var(--ws-accent);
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
    border-inline-end: 1px solid var(--ws-line);
    box-shadow: 12px 0 36px rgb(0 0 0 / 24%);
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
