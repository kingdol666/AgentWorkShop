<script setup lang="ts">
/**
 * 控制台右栏:Inspector(成员/任务/记忆/统计)+ 定高下段的群成员名册。
 * workspace 列表未返回前显示「加载中」的诚实降级态(未加载 ≠ 空,不淡化整栏);
 * 已加载但无频道时整栏淡化,表示这一栏当前确实没有内容。
 */
import LineOperationsPanel from './LineOperationsPanel.vue'
import SessionProjectFiles from './SessionProjectFiles.vue'

type TaskTarget = { channelId: string, taskId: string }

defineProps<{
  /** 聚焦 channel;undefined = 无挂载频道 */
  channelId?: string
  /** 全工作台选中的平台 session */
  sessionId?: string | null
  rightWidth: number
  open: boolean
  narrow: boolean
  /** workspace 列表是否已从服务端返回 */
  loaded: boolean
  /** 当前中部视图:chat 视图隐藏产线作业面,让右栏专注成员/上下文 */
  view?: string
}>()

const { locale } = useI18n()
const mode = ref<'files' | 'inspector'>('files')
const inspectorVisited = ref(false)
watch(mode, (value) => {
  if (value === 'inspector') inspectorVisited.value = true
})
const labels = computed(() => locale.value.startsWith('zh')
  ? { heading: '项目面板', files: '文件', inspector: '检查器', close: '收起项目面板' }
  : { heading: 'Project panel', files: 'Files', inspector: 'Inspector', close: 'Collapse project panel' })

const filesRef = ref<InstanceType<typeof SessionProjectFiles> | null>(null)

/** 由页面在「查看文件」时调用:面板可能上次停在 Inspector,必须显式切回文件页。 */
function showFiles(): void {
  mode.value = 'files'
}
defineExpose({
  showFiles,
  hasUnsavedFiles: () => filesRef.value?.hasUnsavedFiles() ?? false,
})

const emit = defineEmits<{
  (e: 'openAgent', id: string): void
  (e: 'openTask', target: TaskTarget): void
  (e: 'close'): void
}>()
</script>

<template>
  <aside
    v-show="open"
    id="workspace-project-panel"
    class="right-pane"
    :aria-label="labels.heading"
    :class="{ 'empty': loaded && !channelId, 'is-narrow': narrow }"
    :style="{ flexBasis: `${rightWidth}px` }"
    @keydown.esc.stop="emit('close')"
  >
    <div class="project-panel-bar">
      <button
        type="button"
        :aria-pressed="mode === 'files'"
        @click="mode = 'files'"
      >
        <span
          class="i-tabler-folder"
          aria-hidden="true"
        />
        {{ labels.files }}
      </button>
      <button
        type="button"
        :aria-pressed="mode === 'inspector'"
        @click="mode = 'inspector'"
      >
        <span
          class="i-tabler-layout-list"
          aria-hidden="true"
        />
        {{ labels.inspector }}
      </button>
      <button
        v-if="narrow"
        type="button"
        class="project-panel-close"
        :title="labels.close"
        :aria-label="labels.close"
        @click="emit('close')"
      >
        <span
          class="i-tabler-x"
          aria-hidden="true"
        />
      </button>
    </div>
    <SessionProjectFiles
      v-show="mode === 'files'"
      ref="filesRef"
      :channel-id="channelId"
      :session-id="sessionId"
      :visible="open && mode === 'files'"
    />
    <div
      v-if="inspectorVisited"
      v-show="mode === 'inspector'"
      class="panel-inspector"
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
      <div
        v-else-if="!loaded"
        class="pane-loading"
      >
        {{ $t('wsView.loadingWs') }}
      </div>
      <div
        v-if="channelId"
        class="right-chat"
      >
        <workshop-chat-member-panel :channel-id="channelId" />
      </div>
    </div>
  </aside>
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
.project-panel-bar { display: flex; flex: none; gap: 3px; align-items: center; padding: 4px 8px; border-bottom: 1px solid var(--ws-line); }
.project-panel-bar button { display: inline-flex; gap: 5px; align-items: center; min-height: 29px; padding: 3px 7px; color: inherit; cursor: pointer; background: transparent; border: 0; border-radius: 5px; }
.project-panel-bar button:hover { background: var(--ws-hover); }
.project-panel-bar button[aria-pressed="true"] { background: var(--ws-selected); }
.project-panel-bar button:focus-visible { outline: 2px solid var(--ws-focus); outline-offset: -2px; }
.project-panel-close { margin-inline-start: auto; }
.panel-inspector { display: flex; flex: 1 1 auto; flex-direction: column; min-height: 0; }
.right-pane.is-narrow { position: absolute; z-index: 24; inset-block: 0; inset-inline-end: 0; width: min(100%, 460px); min-width: 0; border-inline-start: 1px solid var(--ws-line); }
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
.panel-inspector > .line-ops-panel {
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
