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
import SessionWelcome from './session-chat/SessionWelcome.vue'
import SessionChatView from './session-chat/SessionChatView.vue'

const props = defineProps<{ channelId: string }>()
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
const loading = ref(false)
const loadError = ref('')
const loaded = ref(false)
const route = useRoute()
let listSeq = 0
let consumedDeepLink = ''

/** a-select 哨兵：新对话（未选中会话） */
const NEW_VALUE = '__new_conversation__'
const scopeValue = computed<string>({
  get: () => sessionId.value ?? NEW_VALUE,
  set: (value) => {
    sessionId.value = value === NEW_VALUE ? null : value
  },
})

const selectedSession = computed(() =>
  sessionId.value ? sessions.value.find(s => s.id === sessionId.value) ?? null : null,
)
const activeCount = computed(() => sessions.value.filter(s => s.status === 'active').length)

/** 项目页/通知深链：?session=<id> 在清单到达后选中一次。 */
function applyDeepLink(): void {
  const wanted = typeof route.query.session === 'string' ? route.query.session : ''
  if (!wanted || consumedDeepLink === wanted) return
  if (!sessions.value.some(s => s.id === wanted)) return
  sessionId.value = wanted
  consumedDeepLink = wanted
}

async function loadSessions(silent = false): Promise<void> {
  const seq = ++listSeq
  const channelId = props.channelId
  if (!silent) loading.value = true
  loadError.value = ''
  try {
    const res = await api.listChannelSessions(channelId)
    if (seq !== listSeq || channelId !== props.channelId) return
    sessions.value = res.data ?? []
    loaded.value = true
    // 选中会话已归档/删除/无权限 → 回到新对话（只由宿主裁决）
    if (sessionId.value && !sessions.value.some(s => s.id === sessionId.value)) sessionId.value = null
    applyDeepLink()
  }
  catch (err) {
    if (seq !== listSeq || channelId !== props.channelId) return
    loadError.value = apiErrorMessage(err)
    sessions.value = []
    loaded.value = true
    sessionId.value = null
  }
  finally {
    if (seq === listSeq) loading.value = false
  }
}

// 公开会话/其他成员新建会话没有本端 revision 事件：轻轮询保持侧栏与下拉可见。
let pollTimer: ReturnType<typeof setInterval> | null = null
onMounted(() => {
  pollTimer = setInterval(() => {
    void loadSessions(true)
  }, 15_000)
})
onBeforeUnmount(() => {
  if (pollTimer) clearInterval(pollTimer)
  pollTimer = null
})

const scopeOptions = computed(() => [
  { value: NEW_VALUE, label: `＋ ${t('chatSessions.newChat')}` },
  ...sessions.value.map(s => ({
    value: s.id,
    label: `${s.title}${s.visibility === 'channel' ? ` · ${t('chatSessions.public')}` : ''}${s.status === 'closed' ? ` · ${t('sessionManage.closed')}` : ''}`,
  })),
])

const statusLabel = computed(() => {
  const status = selectedSession.value?.status
  if (!status) return ''
  return status === 'active' ? t('sessionManage.active') : t('sessionManage.closed')
})

function newChat(): void {
  sessionId.value = null
  void navigateTo({ path: route.path, query: { ...route.query, session: undefined } }, { replace: true })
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

watch(() => props.channelId, (_next, prev) => {
  // 初次挂载不清父层选中：自动建会话后宿主会被挂载/重挂载。
  if (prev !== undefined) sessionId.value = null
  loaded.value = false
  consumedDeepLink = ''
  void loadSessions()
}, { immediate: true })
watch(() => route.query.session, () => {
  consumedDeepLink = ''
  applyDeepLink()
})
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
        <span class="csh-eyebrow">
          <span
            class="i-tabler-message-chatbot"
            aria-hidden="true"
          />
          {{ t('chatSessions.title') }}
        </span>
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
        <a-tag
          v-if="selectedSession"
          :color="selectedSession.status === 'active' ? 'green' : 'default'"
        >
          {{ statusLabel }}
        </a-tag>
        <span
          v-if="selectedSession?.visibility === 'channel'"
          class="csh-public"
        >
          <span class="i-tabler-world" />
          {{ t('chatSessions.public') }}
        </span>
        <span
          v-if="sessions.length"
          class="csh-count"
          :title="t('chatSessions.activeCount', { p0: activeCount, p1: sessions.length })"
        >{{ t('chatSessions.activeCount', { p0: activeCount, p1: sessions.length }) }}</span>
        <span
          v-if="loadError"
          class="csh-error"
          role="alert"
        >{{ loadError }}</span>
      </div>
      <a-button
        v-if="loadError"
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

    <SessionWelcome v-if="!sessionId" />
    <SessionChatView
      v-else
      :key="sessionId"
      :channel-id="channelId"
      :session-id="sessionId"
      @open-task="emit('openTask', { channelId, taskId: $event })"
      @open-agent="emit('openAgent', $event)"
      @sessions-changed="onSessionsChanged(); emit('sessionsChanged')"
      @session-closed="onSessionClosed"
      @session-left="onSessionClosed"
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
  gap: 10px;
  align-items: center;
  justify-content: space-between;
  padding: 8px 18px;
  border-bottom: 1px solid var(--chat-line);
  background: var(--chat-canvas);
}
.csh-main {
  display: flex;
  flex: 1 1 auto;
  gap: 8px;
  align-items: center;
  min-width: 0;
}
.csh-eyebrow {
  display: inline-flex;
  flex: 0 0 auto;
  gap: 5px;
  align-items: center;
  font-size: 11.5px;
  font-weight: 600;
  letter-spacing: 0.04em;
  color: var(--chat-ink-faint);
  text-transform: uppercase;
}
.csh-eyebrow > span[class*="i-tabler"] {
  width: 13px;
  height: 13px;
}
.csh-select { width: min(360px, 42vw); }
.csh-public {
  display: inline-flex;
  flex: 0 0 auto;
  gap: 3px;
  align-items: center;
  font-size: 10px;
  color: var(--ws-accent);
}
.csh-count {
  flex: 0 0 auto;
  font-family: var(--font-mono);
  font-size: 10.5px;
  color: var(--chat-ink-faint);
}
.csh-error {
  overflow: hidden;
  font-size: 11.5px;
  color: var(--tone-danger-dot);
  text-overflow: ellipsis;
  white-space: nowrap;
}
@media (max-width: 760px) {
  .csh-bar {
    flex-wrap: wrap;
    padding: 8px 12px;
  }
  .csh-main { flex-wrap: wrap; }
  .csh-select { width: 100%; }
  .csh-count { display: none; }
}
</style>
