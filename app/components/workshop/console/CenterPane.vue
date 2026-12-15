<script setup lang="ts">
/**
 * 控制台中部画布:按 view 挂载七个视图之一(时间线 / 群聊 / Agent lanes / 任务板 /
 * 多通道同屏 / RPG 小镇),窄屏另有第 4 区「检查器」并入切换条;无频道时给诚实空态。
 * 各视图组件自带数据流,本层只负责选路与把 open-task / open-agent 上抛。
 */
import type { CenterView } from '@/app/pages/workshop/composables/useWorkspaceShell'
import type { IdeFileContext, IdeSource, SessionMetaLite } from '@/app/composables/workshop/ide-types'
import ChatSessionHost from '../ChatSessionHost.vue'
import IdeWorkspaceView from './IdeWorkspaceView.vue'

type TaskTarget = { channelId: string, taskId: string }

defineProps<{
  /** 路由作用域(多通道同屏视图按 workspace 取挂载清单) */
  wsId: string
  /** 聚焦 channel;undefined = 无挂载频道(空态) */
  channelId?: string
  /** 全工作台选中的平台 session（时间线/泳道/任务板/同屏/小镇共用） */
  sessionId?: string | null
  /** 当前会话元数据（IDE 文件源标签 / workProject 绑定） */
  sessionMeta?: SessionMetaLite | null
  /** 新会话选择的项目文件夹（IDE 无会话时的默认源） */
  workProjectId?: string | null
  view: CenterView
  /** 窄屏档(≤1023):检查器不占右侧栏,作为中部独立一区出现 */
  narrow: boolean
}>()

const emit = defineEmits<{
  (e: 'openTask', target: TaskTarget): void
  (e: 'openAgent', id: string): void
  (e: 'activeFile', context: IdeFileContext | null): void
  (e: 'sourceChange', source: IdeSource | null): void
}>()

/** 对话页会话作用域：null=群聊；侧栏/会话条/详情共用这一份选中。 */
const chatSessionId = defineModel<string | null>('chatSessionId', { default: null })
const chatHost = ref<InstanceType<typeof ChatSessionHost> | null>(null)
const ideFiles = ref<InstanceType<typeof IdeWorkspaceView> | null>(null)
defineExpose({
  canLeaveDraft: () => chatHost.value?.canLeaveDraft() ?? true,
  hasUnsavedFiles: () => ideFiles.value?.hasUnsavedFiles() ?? false,
  openIdeFile: (path: string, options?: { lineStart?: number, lineEnd?: number }) =>
    ideFiles.value?.openPath(path, options) ?? Promise.resolve(false),
  openSessionFile: (path: string, options?: { lineStart?: number, lineEnd?: number }) =>
    ideFiles.value?.openSessionPath(path, options) ?? Promise.resolve(false),
})
</script>

<template>
  <div
    class="center-pane"
    :class="{ 'is-chat': view === 'chat', 'is-ide': view === 'ide' }"
  >
    <template v-if="channelId">
      <IdeWorkspaceView
        v-if="view === 'ide'"
        ref="ideFiles"
        :visible="view === 'ide'"
        :channel-id="channelId"
        :session-id="sessionId"
        :session-meta="sessionMeta"
        :work-project-id="workProjectId"
        @active-file="emit('activeFile', $event)"
        @source-change="emit('sourceChange', $event)"
      />
      <workshop-transcript-timeline
        v-else-if="view === 'timeline'"
        :channel-id="channelId"
        :session-id="sessionId"
      />
      <!-- 对话页统一入口：群聊 ↔ 会话在同一页切换（多会话不再单开页面） -->
      <ChatSessionHost
        v-else-if="view === 'chat'"
        ref="chatHost"
        v-model:session-id="chatSessionId"
        :channel-id="channelId"
        @open-agent="emit('openAgent', $event)"
        @open-task="emit('openTask', $event)"
      >
        <template #draft-composer>
          <slot name="draft-composer" />
        </template>
      </ChatSessionHost>
      <workshop-agent-lanes-view
        v-else-if="view === 'lanes'"
        :channel-id="channelId"
        :session-id="sessionId"
      />
      <workshop-task-board-view
        v-else-if="view === 'board'"
        :channel-id="channelId"
        :session-id="sessionId"
        @open-task="emit('openTask', { channelId, taskId: $event })"
      />
      <workshop-multi-channel-view
        v-else-if="view === 'split'"
        :ws-id="wsId"
        :session-id="sessionId"
        :active-channel-id="channelId"
        @open-task="emit('openTask', $event)"
      />
      <workshop-town-view
        v-else-if="view === 'town'"
        :channel-id="channelId"
        :session-id="sessionId"
      />
      <!-- 窄屏第 4 区:检查器并入切换条(桌面仍是右侧常驻栏) -->
      <workshop-inspector-panel
        v-else-if="view === 'inspector' && narrow"
        :channel-id="channelId"
        :session-id="sessionId"
        @open-agent="emit('openAgent', $event)"
        @open-task="emit('openTask', { channelId, taskId: $event })"
      />
    </template>
    <div
      v-else
      class="pane-empty"
    >
      <span class="pe-icon i-tabler-messages" />
      <div class="pe-title">
        {{ $t('wsView.klzbtyp007') }} <span class="aw-serif-accent-italic">Channel</span> {{ $t('wsView.k3zaj4008') }}
      </div>
      <div class="pe-sub">
        {{ $t('wsView.k1us0cxy009') }}
      </div>
    </div>
  </div>
</template>

<style scoped>
.center-pane {
  display: flex;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  max-width: 100%;
  overflow: hidden;
  background: var(--chat-canvas);
}
.center-pane > * {
  min-width: 0;
  max-width: 100%;
}
.center-pane.is-ide { background: var(--chat-canvas); }
.pane-empty {
  flex: 1 1 auto;
  min-height: 0;
  padding: 24px var(--ws-gutter);
  background: radial-gradient(ellipse at 50% 35%, var(--ws-selected), transparent 64%);
}
.pane-empty .pe-icon {
  display: grid;
  place-items: center;
  width: 52px;
  height: 52px;
  box-sizing: border-box;
  color: var(--ws-accent);
  background: var(--chat-surface);
  border: 1px solid var(--ws-line);
  border-radius: 15px;
}
.pane-empty .pe-title {
  font-size: clamp(20px, 2vw, 26px);
  color: var(--chat-ink);
}

/* Session strip spans the pane (ChatGPT/Claude header line); the thread keeps the reading measure. */
.is-chat :deep(.csh-bar) {
  gap: 6px 10px;
  padding-block: 0;
  padding-inline: 20px;
  background: var(--chat-canvas);
}
.is-chat :deep(.csh-select) {
  flex: 0 1 300px;
  min-width: 0;
}
.is-chat :deep(.ct-thread) {
  width: min(var(--ws-content-width), calc(100% - 2 * var(--ws-gutter)));
  padding-block-start: clamp(18px, 3vh, 30px);
}
.is-chat :deep(.ct-text) { overflow-wrap: anywhere; }
.is-chat :deep(.sm-wrap.is-embedded .sm-compose) {
  margin: 4px var(--ws-gutter) 12px;
  background: var(--chat-surface);
  border: 1px solid var(--ws-line);
  border-radius: 12px;
}
.is-chat :deep(.sm-wrap.is-embedded .sm-compose:focus-within) { border-color: var(--ws-focus); }
.is-chat :deep(:is(.csh-bar .ant-btn, .ct-scroll-fab, .ct-earlier, .sm-compose .ant-btn, .sm-compose textarea):focus-visible),
.center-pane :deep(.inspector :is(.ant-tabs-tab-btn, .ant-tabs-nav-more):focus-visible) {
  outline: 2px solid var(--ws-focus);
  outline-offset: -2px;
}
@media (max-width: 1023.98px) {
  .center-pane :deep(.inspector .ant-tabs-tab-active .ant-tabs-tab-btn) { color: var(--ws-accent); }
  .center-pane :deep(.inspector .ant-tabs-ink-bar) { background: var(--ws-accent); }
}
@media (max-width: 640px) {
  .is-chat :deep(.csh-select) { flex: 1 1 10rem; }
}
@media (pointer: coarse) {
  .is-chat :deep(.sm-compose textarea) { font-size: 16px; }
}
@media (prefers-reduced-motion: reduce) {
  .is-chat :deep(.ct-scroll) { scroll-behavior: auto; }
}
</style>
