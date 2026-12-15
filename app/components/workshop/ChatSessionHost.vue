<script setup lang="ts">
/**
 * 对话页 · 会话宿主（2026-12-02 会话共享/会话页重构）。
 *
 * - 没有「群聊」对话面：未选中会话 = 新对话欢迎态；发送第一条消息由全局 Composer
 *   创建会话并选中（服务端 /sessions/start）。
 * - 选中会话 → SessionChatView（时间线/任务线/成员/共享/composer/实时执行块）。
 * - 顶部会话条负责切换/新对话；选中权仍归父层 chatSessionId（侧栏、深链共用）。
 */
import { useWorkshopApi, type ChannelSessionSummaryDto } from '@/app/composables/workshop/useWorkshopApi'
import { useVisiblePolling } from '@/app/composables/workshop/useVisiblePolling'
import type { IdeFileContext } from '@/app/composables/workshop/ide-types'
import SessionWelcome from './session-chat/SessionWelcome.vue'
import SessionChatView from './session-chat/SessionChatView.vue'

const props = defineProps<{ channelId: string, fileContext?: IdeFileContext | null }>()
const sessionId = defineModel<string | null>('sessionId', { default: null })
const emit = defineEmits<{
  (e: 'openAgent', id: string): void
  /** 会话消息里的任务引用 → 打开任务抽屉（由页面编排层承接） */
  (e: 'openTask', target: { channelId: string, taskId: string }): void
  /** 会话创建/关闭/改名/可见性变化 → 页面刷新侧栏与 URL */
  (e: 'sessionsChanged'): void
}>()

const { t } = useI18n()
const api = useWorkshopApi()
const sessionListRevision = useState<number>('aw-session-list-revision', () => 0)

const sessions = ref<ChannelSessionSummaryDto[]>([])
const selectedDetail = ref<ChannelSessionSummaryDto | null>(null)
const totalSessions = ref(0)
const activeSessions = ref(0)
const loading = ref(false)
const loadError = ref('')
const loaded = ref(false)
const sessionView = ref<InstanceType<typeof SessionChatView> | null>(null)
let listSeq = 0

defineExpose({ canLeaveDraft: () => sessionView.value?.canLeaveDraft() ?? true })

function selectSession(next: string | null): void {
  if (next !== sessionId.value && (sessionView.value?.canLeaveDraft() ?? true)) sessionId.value = next
}

/** a-select 哨兵：新对话（未选中会话） */
const NEW_VALUE = '__new_conversation__'
const scopeValue = computed<string>({
  get: () => sessionId.value ?? NEW_VALUE,
  set: value => selectSession(value === NEW_VALUE ? null : value),
})

const activeCount = computed(() => activeSessions.value)

async function loadSelectedDetail(channel: string, id: string): Promise<void> {
  try {
    const res = await api.getChannelSession(channel, id)
    if (props.channelId === channel && sessionId.value === id && res.data) selectedDetail.value = res.data as ChannelSessionSummaryDto
  }
  catch { /* The page validates deep links before selecting them. */ }
}

watch([sessionId, sessions], ([id, items]) => {
  selectedDetail.value = null
  if (loaded.value && id && !items.some(s => s.id === id)) void loadSelectedDetail(props.channelId, id)
})

async function loadSessions(silent = false): Promise<void> {
  const seq = ++listSeq
  const channelId = props.channelId
  if (!silent) {
    loading.value = true
    // 用户主动加载：清旧错误；静默轮询不得先清错误（失败时要保留 banner/重试）。
    loadError.value = ''
  }
  try {
    const res = await api.listChannelSessionsPaged(channelId, { limit: 30, status: 'all' })
    if (seq !== listSeq || channelId !== props.channelId) return
    const page = res.data
    sessions.value = page?.items ?? []
    totalSessions.value = page?.total ?? sessions.value.length
    activeSessions.value = page?.active ?? 0
    loaded.value = true
    // 成功后才清错误：静默轮询恢复时错误条自然消失；失败时保留上一次错误。
    loadError.value = ''
  }
  catch (err) {
    if (seq !== listSeq || channelId !== props.channelId) return
    // 静默失败保留当前列表与错误态，不把可用界面清空。
    if (silent) return
    loadError.value = apiErrorMessage(err)
    sessions.value = []
    loaded.value = true
  }
  finally {
    if (seq === listSeq) loading.value = false
  }
}

function refreshVisibleSessions(): void {
  if (!loading.value) void loadSessions(true)
}
useVisiblePolling(refreshVisibleSessions)

const scopeOptions = computed(() => {
  const list = [...sessions.value]
  const fallback = selectedDetail.value
  if (fallback && !list.some(s => s.id === fallback.id)) list.unshift(fallback)
  return [
    { value: NEW_VALUE, label: t('chatSessions.newChat') },
    ...list.map(s => ({
      value: s.id,
      label: `${s.title}${s.visibility === 'channel' ? ` · ${t('chatSessions.public')}` : ''}${s.status === 'closed' ? ` · ${t('sessionManage.closed')}` : ''}`,
    })),
  ]
})

function newChat(): void {
  selectSession(null)
}

async function retry(): Promise<void> {
  await loadSessions()
}

async function onSessionsChanged(): Promise<void> {
  sessionListRevision.value += 1
  await loadSessions()
}

function onSessionClosed(): void {
  sessionId.value = null
  sessionListRevision.value += 1
  void loadSessions()
}

watch(() => props.channelId, () => {
  loaded.value = false
  sessions.value = []
  selectedDetail.value = null
  totalSessions.value = 0
  activeSessions.value = 0
  void loadSessions()
}, { immediate: true })
watch(sessionListRevision, () => {
  void loadSessions()
})
</script>

<template>
  <div
    class="chat-session-host"
    data-testid="chat-session-host"
  >
    <div class="csh-bar">
      <div class="csh-main">
        <span class="csh-label">{{ t('chatSessions.title') }}</span>
        <a-select
          v-model:value="scopeValue"
          class="csh-select"
          size="small"
          show-search
          option-filter-prop="label"
          :loading="loading"
          :options="scopeOptions"
          :aria-label="t('chatSessions.switchLabel')"
          data-testid="chat-session-select"
        />
        <span
          v-if="totalSessions"
          class="csh-count"
          :title="t('chatSessions.activeCount', { p0: activeCount, p1: totalSessions })"
        >{{ totalSessions }} 个会话<template v-if="activeCount"> · {{ activeCount }} 进行中</template></span>
        <span
          v-if="loadError"
          class="csh-error"
          role="alert"
        >{{ loadError }}</span>
      </div>
      <div class="csh-actions">
        <a-button
          v-if="loadError"
          class="csh-retry"
          size="small"
          data-testid="chat-session-retry"
          @click="retry"
        >
          <span
            class="i-tabler-refresh"
            aria-hidden="true"
          />
          <span>{{ t('common.stateRetry') }}</span>
        </a-button>
        <a-button
          class="csh-create"
          size="small"
          :disabled="loading || (loaded && !!loadError)"
          data-testid="chat-session-create"
          @click="newChat"
        >
          <span
            class="i-tabler-plus"
            aria-hidden="true"
          />
          <span>{{ t('chatSessions.new') }}</span>
        </a-button>
      </div>
    </div>

    <SessionWelcome v-if="!sessionId">
      <slot name="draft-composer" />
    </SessionWelcome>
    <SessionChatView
      v-else
      :key="sessionId"
      ref="sessionView"
      :channel-id="channelId"
      :session-id="sessionId"
      :file-context="fileContext"
      @open-task="emit('openTask', { channelId, taskId: $event })"
      @open-agent="emit('openAgent', $event)"
      @sessions-changed="onSessionsChanged(); emit('sessionsChanged')"
      @session-closed="onSessionClosed"
      @session-left="onSessionClosed"
      @new-chat="newChat"
    />
  </div>
</template>

<style scoped>
.chat-session-host {
  display: flex;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  flex-direction: column;
  background: var(--chat-canvas);
}
.csh-bar {
  display: flex;
  flex: 0 0 auto;
  gap: 12px;
  align-items: center;
  justify-content: space-between;
  height: 52px;
  padding: 0 20px;
  border-bottom: 1px solid var(--chat-line);
  background: var(--chat-canvas);
}
.csh-main {
  display: flex;
  flex: 1 1 auto;
  gap: 10px;
  align-items: center;
  min-width: 0;
}
/* 行内标签/计数/按钮统一 12–13px 节奏，不再用 uppercase 眉标（曾造成按钮基线偏移） */
.csh-label {
  flex: 0 0 auto;
  font-size: 12px;
  font-weight: 500;
  line-height: 1;
  color: var(--chat-ink-faint);
}
.csh-select {
  flex: 0 1 300px;
  width: min(300px, 38vw);
}
.csh-select :deep(.ant-select-selector) {
  height: 30px !important;
  padding: 0 10px !important;
  font-size: 13px;
  line-height: 30px;
  background: var(--chat-surface) !important;
  border-color: var(--chat-line) !important;
  border-radius: 8px !important;
  box-shadow: none !important;
}
.csh-select :deep(.ant-select-selection-item),
.csh-select :deep(.ant-select-selection-placeholder) {
  font-size: 13px;
  line-height: 28px !important;
}
.csh-select :deep(.ant-select-arrow) {
  font-size: 11px;
  color: var(--chat-ink-faint);
}
.csh-select:hover :deep(.ant-select-selector) { border-color: var(--chat-line-strong) !important; }
.csh-select.ant-select-focused :deep(.ant-select-selector) {
  border-color: color-mix(in srgb, var(--chat-ink) 30%, var(--chat-line)) !important;
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--chat-ink) 6%, transparent) !important;
}
.csh-count {
  flex: 0 0 auto;
  overflow: hidden;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: var(--chat-ink-faint);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.csh-error {
  overflow: hidden;
  font-size: 12px;
  color: var(--tone-danger-dot);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.csh-actions {
  display: flex;
  flex: 0 0 auto;
  gap: 8px;
  align-items: center;
}
/* Antd 小按钮统一为 30px 高、13px 字、8px 圆角：与左侧 select 精确同高同基线 */
.csh-actions :deep(.ant-btn) {
  display: inline-flex;
  gap: 5px;
  align-items: center;
  height: 30px;
  padding: 0 12px;
  font-size: 13px;
  font-weight: 500;
  line-height: 1;
  border-radius: 8px;
  box-shadow: none;
}
.csh-actions :deep(.ant-btn > span) { display: inline-flex; align-items: center; gap: 5px; }
.csh-actions :deep(.ant-btn [class*="i-tabler"]) {
  width: 15px;
  height: 15px;
  font-size: 15px;
}
.csh-create {
  color: var(--chat-ink);
  background: var(--chat-surface);
  border-color: var(--chat-line-strong);
}
.csh-create:hover:not(:disabled) {
  color: var(--chat-ink);
  background: var(--chat-surface-raised);
  border-color: color-mix(in srgb, var(--chat-ink) 28%, var(--chat-line));
}
.csh-retry { color: var(--chat-ink-soft); }
@media (max-width: 760px) {
  .csh-bar {
    flex-wrap: wrap;
    height: auto;
    padding: 10px 12px;
    row-gap: 8px;
  }
  .csh-main { flex-wrap: wrap; row-gap: 6px; }
  .csh-select { flex: 1 1 100%; width: 100%; }
  .csh-count, .csh-label { display: none; }
}
</style>
