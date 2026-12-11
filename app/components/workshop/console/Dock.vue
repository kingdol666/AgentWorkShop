<script setup lang="ts">
/**
 * 控制台底部区:Composer + 全部覆盖层(Agent/Task 抽屉、A2A 调试器、⌘K 命令面板)。
 *
 * 覆盖层与 Composer 同处一棵子树:抽屉宽度拖拽、⌘K 的「写消息」聚焦都依赖这层关系,
 * 故整块一起搬进本组件 —— composerBox 引用与 focusComposer 随之归位于此(聚焦目标
 * 仍是这棵子树里的第一个 textarea,与原页面 DOM 顺序一致)。
 *
 * 开关状态仍由页面持有(活动条、中部画布、右栏都要驱动抽屉),这里经 v-model
 * 读写同一份状态,不产生第二副本。
 */
import type { CenterView } from '@/app/pages/workshop/composables/useWorkspaceShell'

defineProps<{
  wsId: string
  /** 聚焦 channel(页面已确认存在,本组件只在其挂载时渲染) */
  channelId: string
  /** 对话页当前处于会话作用域：会话详情自带 composer，隐藏全局 Composer。 */
  sessionActive?: boolean
}>()

const view = defineModel<CenterView>('view', { required: true })
const agentOpen = defineModel<boolean>('agentOpen', { required: true })
const agentId = defineModel<string | null>('agentId', { required: true })
const taskOpen = defineModel<boolean>('taskOpen', { required: true })
const taskId = defineModel<string | null>('taskId', { required: true })
const paletteOpen = defineModel<boolean>('paletteOpen', { required: true })
const a2aOpen = defineModel<boolean>('a2aOpen', { required: true })
/** 新会话默认工作目录（页面持有；Composer 首条消息建会话时绑定） */
const workProjectId = defineModel<string | null>('workProjectId', { default: null })

const emit = defineEmits<{
  /** 无会话时发给 Agent → 服务端已建会话；页面据此选中并切到会话视图 */
  (e: 'sessionStarted', payload: { sessionId: string, kind: 'chat' | 'message' | 'task', toAgentName?: string }): void
}>()

/** 底部区根节点:⌘K「写消息」按 DOM 顺序取其中第一个 textarea 聚焦 */
const composerBox = ref<HTMLElement | null>(null)
const focusComposer = (): void => {
  composerBox.value?.querySelector('textarea')?.focus()
}
</script>

<template>
  <div
    ref="composerBox"
    class="composer-pane"
  >
    <!-- 会话作用域自带 session composer/上下文，隐藏全局群聊 composer，避免双输入框 -->
    <workshop-composer
      v-if="!sessionActive"
      v-model:work-project-id="workProjectId"
      :channel-id="channelId"
      @session-started="emit('sessionStarted', $event)"
    />

    <!-- 抽屉 -->
    <workshop-agent-inspector-drawer
      v-model:open="agentOpen"
      :channel-id="channelId"
      :agent-id="agentId"
    />
    <workshop-task-inspector-drawer
      v-model:open="taskOpen"
      :channel-id="channelId"
      :task-id="taskId"
    />
    <workshop-a2a-rpc-debugger
      v-model:open="a2aOpen"
      :channel-id="channelId"
    />

    <!-- ⌘K 命令面板 -->
    <workshop-command-palette
      v-model:open="paletteOpen"
      :ws-id="wsId"
      @set-view="view = $event"
      @open-a2a-debug="a2aOpen = true"
      @compose="focusComposer"
    />
  </div>
</template>

<style scoped>
.composer-pane { flex: 0 0 auto; }

/* Style only the composer child, not the overlay siblings or the empty dock in session mode. */
.composer-pane > .composer {
  padding: 8px var(--ws-gutter) 12px;
  background: linear-gradient(180deg, var(--chat-canvas), var(--ws-panel));
}
.composer-pane :deep(.composer-box) {
  max-width: var(--ws-content-width);
  background: var(--chat-surface);
  border-color: var(--ws-line);
  border-radius: 14px;
  box-shadow: 0 4px 18px rgb(0 0 0 / 7%);
  transition: border-color var(--ws-motion), box-shadow var(--ws-motion);
}
.composer-pane :deep(.composer-box:focus-within) {
  border-color: var(--ws-focus);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--ws-focus) 13%, transparent), 0 4px 18px rgb(0 0 0 / 7%);
}
.composer-pane :deep(.composer-hint) {
  max-width: var(--ws-content-width);
  gap: 4px 12px;
  padding-inline: 2px;
}
.composer-pane :deep(.composer-bar .aw-seg button.on) {
  color: var(--ws-accent);
  background: var(--ws-selected);
}
.composer-pane :deep(.composer-bar .send-btn) { border-radius: 10px; }
.composer-pane :deep(.composer-bar .send-btn:not(:disabled)) {
  color: var(--chat-canvas);
  background: var(--ws-accent);
}
.composer-pane :deep(.composer-box :is(.composer-input, .send-btn, .chip-toggle, .aw-seg button):focus-visible) {
  outline: 2px solid var(--ws-focus);
  outline-offset: 2px;
}
.composer-pane :deep(.composer-box .composer-input:focus-visible) { outline-offset: -2px; }

@media (max-width: 1023.98px) {
  .composer-pane > .composer { padding-block-end: calc(8px + env(safe-area-inset-bottom)); }
  .composer-pane :deep(.composer-bar .cb-left) { flex: 1 1 12rem; min-width: 0; }
  .composer-pane :deep(.composer-bar .cb-right) { flex: 0 0 auto; margin-inline-start: auto; }
}
@media (prefers-reduced-motion: reduce) {
  .composer-pane :deep(.composer-box .send-btn) { transition: none; transform: none; }
}
</style>
