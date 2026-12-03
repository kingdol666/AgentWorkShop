<script setup lang="ts">
/**
 * 控制台右栏:Inspector(成员/任务/记忆/统计)+ 定高下段的群成员名册。
 * workspace 列表未返回前显示「加载中」的诚实降级态(未加载 ≠ 空,不淡化整栏);
 * 已加载但无频道时整栏淡化,表示这一栏当前确实没有内容。
 */
import LineOperationsPanel from './LineOperationsPanel.vue'

type TaskTarget = { channelId: string, taskId: string }

defineProps<{
  /** 聚焦 channel;undefined = 无挂载频道 */
  channelId?: string
  /** 全工作台选中的平台 session */
  sessionId?: string | null
  rightWidth: number
  /** workspace 列表是否已从服务端返回 */
  loaded: boolean
  /** 当前中部视图:chat 视图隐藏产线作业面,让右栏专注成员/上下文 */
  view?: string
}>()

const emit = defineEmits<{
  (e: 'openAgent', id: string): void
  (e: 'openTask', target: TaskTarget): void
}>()
</script>

<template>
  <div
    class="right-pane"
    :class="{ empty: loaded && !channelId }"
    :style="{ flexBasis: `${rightWidth}px` }"
  >
    <LineOperationsPanel
      v-if="channelId && view !== 'chat'"
      :channel-id="channelId"
    />
    <div
      v-if="channelId"
      class="right-main"
    >
      <workshop-inspector-panel
        :channel-id="channelId"
        :session-id="sessionId"
        @open-agent="emit('openAgent', $event)"
        @open-task="emit('openTask', { channelId, taskId: $event })"
      />
    </div>
    <!-- 加载中/无频道的诚实降级态(workspace 列表未返回前不误判为"空") -->
    <div
      v-else-if="!loaded"
      class="pane-loading"
    >
      {{ $t('wsView.loadingWs') }}
    </div>
    <!-- v17 群成员名册 + 加入/审批 + 群聊设置(权限由服务端能力视图驱动) -->
    <div
      v-if="channelId"
      class="right-chat"
    >
      <workshop-chat-member-panel :channel-id="channelId" />
    </div>
  </div>
</template>

<style scoped>
.right-pane {
  display: flex;
  flex: 0 1 auto; /* Inline flex-basis still follows the splitter. */
  flex-direction: column;
  min-width: 240px;
  min-height: 0;
  overflow: hidden;
  background: var(--ws-panel);
}
.right-main {
  flex: 1 1 auto;
  min-height: 0;
}
.right-main :deep(.inspector) { padding-inline: 10px; }
.right-main :deep(.inspector .ant-tabs-nav) {
  padding: 5px 3px 0;
  background: var(--ws-panel);
}
.right-main :deep(.inspector .ant-tabs-tab-active .ant-tabs-tab-btn) { color: var(--ws-accent); }
.right-main :deep(.inspector .ant-tabs-ink-bar) { background: var(--ws-accent); }
.right-main :deep(.inspector .ant-tabs-content-holder) { padding-inline: 2px; }
.right-main :deep(.inspector .aw-tile) { border-radius: 9px; }
@media (hover: hover) {
  .right-main :deep(.inspector .aw-tile:hover) {
    background: color-mix(in srgb, var(--ws-accent) 4%, var(--chat-surface));
    border-color: var(--ws-line);
  }
}
.right-pane :deep(:is(.ant-tabs-tab-btn, .ant-tabs-nav-more, .mp-refresh):focus-visible) {
  outline: 2px solid var(--ws-focus);
  outline-offset: 0;
  border-radius: 4px;
}

/* Keep every section reachable with the optional operations panel or a short viewport. */
.right-pane > .line-ops-panel {
  max-height: 42%;
  overflow: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
}
.right-chat {
  flex: 0 0 auto;
  max-height: 40%;
  min-height: 0;
  overflow: hidden auto;
  overscroll-behavior-y: contain;
  scrollbar-width: thin;
  border-top: 1px solid var(--ws-line);
}
.right-chat :deep(.member-panel) { background: var(--ws-panel); }
.right-chat :deep(.mp-head) {
  padding: 9px 12px;
  background: var(--ws-chrome);
  border-color: var(--chat-line);
}
.right-chat :deep(.mp-count) { background: var(--chat-surface); }
.right-pane.empty { background: var(--chat-canvas); }
.pane-loading {
  display: grid;
  flex: 1 1 auto;
  place-content: center;
  padding: 16px;
  font-size: 13px;
  color: var(--chat-ink-soft);
  text-align: center;
}
</style>
