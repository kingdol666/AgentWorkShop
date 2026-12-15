<script setup lang="ts">
/**
 * IDE 侧 AgentChannel 对话 dock。
 * 复用 ChatSessionHost 的会话选择 / 时间线 / HITL / 成员能力，仅注入文件上下文。
 * 文件上下文只有与当前会话根一致时才注入，避免把 A 项目相对路径发给 cwd 为 B 的 Agent。
 */
import { computed } from 'vue'
import ChatSessionHost from '../ChatSessionHost.vue'
import DraftComposer from './DraftComposer.vue'
import type { IdeFileContext, IdeSource, SessionMetaLite } from '@/app/composables/workshop/ide-types'

const props = defineProps<{
  channelId: string
  sessionId: string | null
  sessionMeta?: SessionMetaLite | null
  fileContext?: IdeFileContext | null
  source?: IdeSource | null
  narrow?: boolean
}>()

const emit = defineEmits<{
  (e: 'selectSession', id: string | null): void
  (e: 'sessionStarted', payload: { sessionId: string, kind: 'chat' | 'message' | 'task', toAgentName?: string }): void
  (e: 'openAgent', id: string): void
  (e: 'openTask', target: { channelId: string, taskId: string }): void
  (e: 'newSessionForProject'): void
}>()

const newChatProjectId = defineModel<string | null>('newChatProjectId', { default: null })
const hostRef = ref<InstanceType<typeof ChatSessionHost> | null>(null)
const { locale } = useI18n()

const labels = computed(() => locale.value.startsWith('zh')
  ? {
      agent: 'Agent 对话',
      mismatch: '当前会话工作目录与正在编辑的项目不同，文件上下文不会注入。',
      newSession: '用此项目新建会话',
      sourceProject: '项目',
    }
  : {
      agent: 'Agent chat',
      mismatch: 'The current session uses a different workspace; file context was not attached.',
      newSession: 'Start a session for this project',
      sourceProject: 'Project',
    })

const compatibleContext = computed<IdeFileContext | null>(() => {
  const context = props.fileContext
  if (!context) return null
  if (props.sessionId) {
    if (context.sourceKind === 'session' && context.sessionId === props.sessionId) return context
    if (context.sourceKind === 'work-project' && props.sessionMeta?.workProjectId === context.projectId) return context
    return null
  }
  if (context.sourceKind === 'work-project' && newChatProjectId.value === context.projectId) return context
  return null
})

const sourceMismatch = computed(() => {
  const source = props.source
  if (!source) return false
  if (props.sessionId) {
    if (source.kind === 'session') return source.sessionId !== props.sessionId
    if (props.sessionMeta?.id !== props.sessionId) return false
    return props.sessionMeta?.workProjectId !== source.projectId
  }
  if (source.kind === 'work-project') return newChatProjectId.value !== source.projectId
  return false
})
const hasMismatch = computed(() => sourceMismatch.value || (!!props.fileContext && !compatibleContext.value))
const canCreateProjectSession = computed(() => props.source?.kind === 'work-project' && !!props.source.projectId)

defineExpose({
  canLeaveDraft: () => hostRef.value?.canLeaveDraft() ?? true,
})
</script>

<template>
  <aside
    id="workspace-ide-agent-dock"
    class="ide-agent-dock"
    :class="{ 'is-narrow': narrow }"
    :aria-label="labels.agent"
  >
    <div
      v-if="hasMismatch && canCreateProjectSession"
      class="dock-mismatch"
      role="status"
    >
      <span
        class="i-tabler-alert-triangle"
        aria-hidden="true"
      />
      <span>{{ labels.mismatch }}</span>
      <button
        type="button"
        @click="emit('newSessionForProject')"
      >
        {{ labels.newSession }}
      </button>
    </div>
    <ChatSessionHost
      ref="hostRef"
      class="ide-chat-host"
      :channel-id="channelId"
      :session-id="sessionId"
      :file-context="compatibleContext"
      @update:session-id="emit('selectSession', $event)"
      @open-agent="emit('openAgent', $event)"
      @open-task="emit('openTask', $event)"
    >
      <template #draft-composer>
        <DraftComposer
          v-model:work-project-id="newChatProjectId"
          class="ide-draft-composer"
          :channel-id="channelId"
          :file-context="compatibleContext"
          @session-started="emit('sessionStarted', $event)"
        />
      </template>
    </ChatSessionHost>
  </aside>
</template>

<style scoped>
.ide-agent-dock {
  display: flex;
  flex: 0 1 auto;
  flex-direction: column;
  min-width: 300px;
  min-height: 0;
  overflow: hidden;
  background: var(--chat-canvas);
}
.ide-agent-dock.is-narrow {
  position: absolute;
  z-index: 24;
  inset-block: 0;
  inset-inline-end: 0;
  width: min(100%, 430px);
  min-width: 0;
  border-inline-start: 1px solid var(--chat-line);
  box-shadow: var(--chat-shadow);
}
.dock-mismatch {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  gap: 4px 8px;
  align-items: center;
  padding: 6px 10px;
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--chat-ink-soft);
  background: var(--tone-warning-bg);
  border-bottom: 1px solid color-mix(in srgb, var(--tone-warning-dot) 30%, transparent);
}
.dock-mismatch > span:first-child { flex: none; font-size: 14px; color: var(--tone-warning-dot); }
.dock-mismatch > span:nth-child(2) { flex: 1 1 150px; min-width: 0; }
.dock-mismatch button {
  flex: none;
  padding: 2px 7px;
  font-size: 11.5px;
  color: var(--chat-ink);
  cursor: pointer;
  background: var(--chat-surface);
  border: 1px solid var(--chat-line);
  border-radius: 6px;
}
.dock-mismatch button:hover { border-color: var(--chat-line-strong); }
.dock-mismatch button:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; }

.ide-chat-host { height: 100%; }
.ide-chat-host :deep(.csh-bar) {
  gap: 6px;
  height: 42px;
  padding: 0 10px;
  background: var(--ws-nav);
}
.ide-chat-host :deep(.csh-label),
.ide-chat-host :deep(.csh-count) { display: none; }
.ide-chat-host :deep(.csh-select) {
  flex: 1 1 auto;
  width: auto;
  min-width: 0;
}
.ide-chat-host :deep(.csh-select .ant-select-selector) { height: 28px !important; line-height: 28px; }
.ide-chat-host :deep(.csh-select .ant-select-selection-item),
.ide-chat-host :deep(.csh-select .ant-select-selection-placeholder) { line-height: 26px !important; }
.ide-chat-host :deep(.csh-actions .ant-btn) {
  height: 28px;
  padding: 0 9px;
  font-size: 12px;
}
.ide-chat-host :deep(.scv) { background: var(--chat-canvas); }
.ide-chat-host :deep(.sh) {
  flex-wrap: wrap;
  gap: 6px;
  padding: 9px 10px 7px;
}
.ide-chat-host :deep(.sh-title) { font-size: 14px; }
.ide-chat-host :deep(.sh-sub) { display: none; }
.ide-chat-host :deep(.sh-actions) { gap: 4px; }
.ide-chat-host :deep(.sh-btn) {
  min-height: 26px;
  padding: 2px 7px;
  font-size: 11.5px;
}
.ide-chat-host :deep(.sh-btn-text) { display: none; }
.ide-chat-host :deep(.sh-status),
.ide-chat-host :deep(.sh-vis) { font-size: 11px; }
.ide-chat-host :deep(.st-thread) {
  width: calc(100% - 18px);
  padding-block-start: 12px;
  padding-bottom: 10px;
}
.ide-chat-host :deep(.event-block) {
  grid-template-columns: 24px minmax(0, 1fr);
  column-gap: 7px;
  padding-inline: 3px 4px;
}
.ide-chat-host :deep(.event-block .agent-name) { font-size: 12px; }
.ide-chat-host :deep(.st-turn) { column-gap: 7px; }
.ide-chat-host :deep(.st-bubble) { max-width: 100%; }
.ide-chat-host :deep(.st-live-head) { padding-inline: 4px; }
.ide-chat-host :deep(.st-hitl) { margin-inline: 4px; padding: 8px 10px; }
.ide-chat-host :deep(.sw) { padding-inline: 4px; }
.ide-chat-host :deep(.sw-card) {
  gap: 8px;
  width: 100%;
  padding-block: 18px 4px;
}
.ide-chat-host :deep(.sw-title) { margin-bottom: 4px; font-size: 21px; }
.ide-chat-host :deep(.sw-sub) { font-size: 12.5px; line-height: 1.5; }
.ide-chat-host :deep(.sw-suggestions) { gap: 5px; padding-inline: 6px; }
.ide-chat-host :deep(.sw-sug) { min-height: 30px; padding: 4px 9px; font-size: 12px; }
.ide-chat-host :deep(.sw-private) { display: none; }
.ide-chat-host :deep(.sc-wrap) { padding-inline: 6px; }
.ide-chat-host :deep(.sc-card) { padding: 7px 9px; border-radius: 14px; }
.ide-chat-host :deep(.sc-bottom) { gap: 4px; }
.ide-chat-host :deep(.sc-hint) { display: none; }
.ide-draft-composer {
  padding-inline: 6px !important;
}
.ide-draft-composer :deep(.composer-box) {
  max-width: none;
  border-radius: 14px;
}
.ide-draft-composer :deep(.composer-hint) { display: none; }
.ide-draft-composer :deep(.composer-input) { font-size: 13px; }
@media (pointer: coarse) {
  .dock-mismatch button { min-height: 36px; }
}
</style>
