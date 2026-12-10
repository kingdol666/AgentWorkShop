<script setup lang="ts">
/**
 * 侧栏「会话」分组（ChatGPT 历史语义 / 2026-12-02 会话共享）：
 *  - 新对话：清空选中，发送第一条消息时创建 session；
 *  - 我的会话：我创建/已加入（active）的会话；
 *  - 公开会话：频道公开但我尚未加入（可点开加入）；
 *  - 会话邀请：待接受邀请，直接接受/拒绝。
 */
import { message } from 'ant-design-vue'
import { useWorkshopApi, type ChannelSessionSummaryDto, type SessionInviteDto } from '@/app/composables/workshop/useWorkshopApi'
import { useVisiblePolling } from '@/app/composables/workshop/useVisiblePolling'
import { useWorkspacesStore } from '@/app/stores/workshop/workspaces'

const props = defineProps<{
  channelId?: string
  /** 当前对话页选中的会话；null = 新对话 */
  activeSessionId?: string | null
}>()

const emit = defineEmits<{
  (e: 'open', sessionId: string | null): void
}>()

const api = useWorkshopApi()
const wsStore = useWorkspacesStore()
const { t } = useI18n()
const sessions = ref<ChannelSessionSummaryDto[]>([])
const invites = ref<SessionInviteDto[]>([])
const loading = ref(false)
const loadingMore = ref(false)
const total = ref(0)
const activeTotal = ref(0)
const nextCursor = ref<string | null>(null)
const hasMore = ref(false)
const listRevision = useState<number>('aw-session-list-revision', () => 0)
let loadSeq = 0

/** 扁平会话列表：不再拆“我的/公开”两段；每行 badge 表达可见性与状态。 */
const load = async (silent = false): Promise<void> => {
  const seq = ++loadSeq
  const id = props.channelId
  // 邀请是跨频道的全局收件箱：没有选中频道时也要能看见/接受。
  const invitePromise = silent ? undefined : api.listSessionInvites().catch(() => ({ data: { invites: [] } }))
  if (!id) {
    sessions.value = []
    total.value = 0
    activeTotal.value = 0
    nextCursor.value = null
    hasMore.value = false
    loading.value = false
    const response = await invitePromise
    if (seq === loadSeq) invites.value = response?.data?.invites ?? []
    return
  }
  if (!silent) loading.value = true
  try {
    const [sessionRes, inviteRes] = await Promise.all([
      api.listChannelSessionsPaged(id, { limit: 30, status: 'all' }),
      invitePromise,
    ])
    if (seq !== loadSeq || id !== props.channelId) return
    const page = sessionRes.data
    if (!page) return
    const keepTail = silent && total.value === page.total
      && page.items.every((item, index) => item.id === sessions.value[index]?.id)
    sessions.value = keepTail ? [...page.items, ...sessions.value.slice(page.items.length)] : page.items
    total.value = page.total
    activeTotal.value = page.active
    if (!keepTail) {
      nextCursor.value = page.nextCursor
      hasMore.value = page.hasMore
    }
    // 全局邀请不再按当前频道过滤；行内展示 channelName。
    if (inviteRes) invites.value = inviteRes.data?.invites ?? []
  }
  catch {
    if (!silent && seq === loadSeq && id === props.channelId) {
      sessions.value = []
      invites.value = []
      total.value = 0
      activeTotal.value = 0
      nextCursor.value = null
      hasMore.value = false
    }
  }
  finally {
    if (seq === loadSeq) loading.value = false
  }
}

const loadMore = async (): Promise<void> => {
  const id = props.channelId
  if (!id || !nextCursor.value || loadingMore.value) return
  loadingMore.value = true
  const seq = loadSeq
  try {
    const res = await api.listChannelSessionsPaged(id, { limit: 30, status: 'all', cursor: nextCursor.value })
    if (seq !== loadSeq || id !== props.channelId) return
    const page = res.data
    if (!page) return
    const seen = new Set(sessions.value.map(s => s.id))
    sessions.value = [...sessions.value, ...page.items.filter(s => !seen.has(s.id))]
    nextCursor.value = page.nextCursor
    hasMore.value = page.hasMore
    total.value = page.total
    activeTotal.value = page.active
  }
  finally {
    loadingMore.value = false
  }
}

watch([() => props.channelId, listRevision], () => void load(), { immediate: true })

// API 可以在当前窗口之外建会话，轮询同时同步首屏会话和计数。
function refreshVisibleList(): void {
  if (props.channelId && !loading.value && !loadingMore.value) void load(true)
}
useVisiblePolling(refreshVisibleList)
defineExpose({ refresh: load })

function onPick(s: ChannelSessionSummaryDto): void {
  emit('open', s.id)
}

async function accept(invite: SessionInviteDto): Promise<void> {
  try {
    const res = await api.acceptSessionInvite(invite.sessionId)
    const channelId = res.data?.channelId ?? invite.channelId
    // 外部受邀者接受后频道已自动挂载；必须 reload workspace，否则侧栏仍看不到。
    await wsStore.load()
    const ws = wsStore.workspaces.find(w => w.channelIds.includes(channelId))
    if (ws) wsStore.setActiveChannel(ws.id, channelId)
    message.success(t('chatSessions.inviteAccepted'))
    listRevision.value += 1
    emit('open', invite.sessionId)
  }
  catch (err) {
    const e = err as { data?: { message?: string }, message?: string }
    message.error(e.data?.message ?? e.message ?? t('chatSessions.inviteFailed'))
  }
}

async function decline(invite: SessionInviteDto): Promise<void> {
  try {
    await api.declineSessionInvite(invite.sessionId)
    invites.value = invites.value.filter(item => item.sessionId !== invite.sessionId)
    message.success(t('chatSessions.inviteDeclined'))
  }
  catch (err) {
    message.error(err instanceof Error ? err.message : t('chatSessions.inviteFailed'))
  }
}

function sessionMeta(s: ChannelSessionSummaryDto): string {
  const parts: string[] = []
  if (s.visibility === 'channel') parts.push(t('chatSessions.public'))
  if (s.status === 'closed') parts.push(t('sessionManage.closed'))
  if (s.humanMemberCount) parts.push(t('chatSessions.memberCount', { p0: s.humanMemberCount }))
  return parts.join(' · ')
}
</script>

<template>
  <div class="mini">
    <button
      type="button"
      class="mini-row mini-new"
      :class="{ active: activeSessionId == null }"
      :title="t('chatSessions.newChat')"
      data-testid="session-mini-group"
      @click="emit('open', null)"
    >
      <span class="i-tabler-plus mini-group-icon" />
      <span class="mini-name">{{ t('chatSessions.newChat') }}</span>
      <span class="mini-tag">{{ t('chatSessions.newChatTag') }}</span>
    </button>

    <div
      v-if="loading && sessions.length === 0 && invites.length === 0"
      class="mini-sync"
    >
      {{ t('common.stateLoading') }}
    </div>

    <template v-if="invites.length">
      <div class="mini-label">
        {{ t('chatSessions.invites') }}
        <span class="mini-label-count">{{ invites.length }}</span>
      </div>
      <div
        v-for="invite in invites"
        :key="`invite:${invite.sessionId}`"
        class="mini-invite"
      >
        <div class="mini-invite-main">
          <span class="mini-invite-title">{{ invite.sessionTitle }}</span>
          <span class="mini-invite-sub">{{ invite.channelName }} · {{ invite.invitedByName }} 邀请你加入</span>
        </div>
        <div class="mini-invite-actions">
          <button
            type="button"
            class="mini-ia is-primary"
            @click="accept(invite)"
          >
            接受
          </button>
          <button
            type="button"
            class="mini-ia"
            @click="decline(invite)"
          >
            拒绝
          </button>
        </div>
      </div>
    </template>

    <template v-if="sessions.length">
      <div class="mini-label">
        {{ t('chatSessions.title') }}
        <span class="mini-label-count">{{ total || sessions.length }}{{ activeTotal ? ` · ${activeTotal} 进行中` : '' }}</span>
      </div>
      <button
        v-for="s in sessions"
        :key="s.id"
        type="button"
        class="mini-row"
        :class="{ 'closed': s.status === 'closed', 'active': activeSessionId === s.id, 'is-public': !s.isMember && s.visibility === 'channel' }"
        :title="s.title"
        :data-testid="`session-mini-${s.id}`"
        @click="onPick(s)"
      >
        <span
          class="mini-dot"
          :class="{ on: s.status === 'active' }"
        />
        <span class="mini-name">{{ s.title }}</span>
        <span class="mini-meta">{{ sessionMeta(s) }}</span>
      </button>
      <button
        v-if="hasMore"
        type="button"
        class="mini-more"
        :disabled="loadingMore"
        @click="loadMore"
      >
        {{ loadingMore ? t('common.stateLoading') : '加载更多' }}
      </button>
    </template>

    <div
      v-if="!loading && !sessions.length && !invites.length"
      class="mini-empty"
    >
      {{ channelId ? t('chatSessions.empty') : '选择频道后查看该频道的会话；邀请会显示在这里' }}
    </div>
  </div>
</template>

<style scoped>
.mini {
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.mini-sync {
  padding: 4px 10px;
  font-size: 11px;
  color: var(--chat-ink-faint);
  opacity: 0.7;
}
.mini-label {
  display: flex;
  gap: 6px;
  align-items: center;
  padding: 12px 9px 4px;
  font-size: 11.5px;
  font-weight: 500;
  color: var(--chat-ink-faint);
}
.mini-label-count {
  font-weight: 400;
  font-variant-numeric: tabular-nums;
  opacity: 0.9;
}
.mini-row {
  display: flex;
  gap: 8px;
  align-items: center;
  width: 100%;
  min-height: 32px;
  padding: 6px 9px;
  overflow: hidden;
  text-align: left;
  cursor: pointer;
  background: transparent;
  border: 1px solid transparent;
  border-radius: 8px;
  transition: background-color 0.12s ease, box-shadow 0.12s ease;
}
.mini-row:hover { background: var(--hover-tint); }
.mini-row.active {
  background: var(--chat-surface);
  box-shadow: inset 0 0 0 1px var(--chat-line);
}
.mini-row.closed { opacity: 0.6; }
.mini-new {
  margin-bottom: 2px;
  color: var(--chat-ink-soft);
  border-color: var(--chat-line);
}
.mini-new:hover { color: var(--chat-ink); background: var(--chat-surface); }
.mini-new.active { background: var(--chat-surface); }
.mini-group-icon { color: var(--chat-ink-faint); font-size: 14px; }
.mini-public-icon { color: var(--ws-accent); font-size: 12px; }
.mini-dot {
  flex: 0 0 auto;
  width: 5px;
  height: 5px;
  background: var(--chat-ink-faint);
  border-radius: 50%;
  opacity: 0.4;
}
.mini-dot.on { background: var(--tone-success-dot); opacity: 1; }
.mini-name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  font-size: 13px;
  color: var(--chat-ink);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mini-meta {
  flex: 0 0 auto;
  max-width: 45%;
  overflow: hidden;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: var(--chat-ink-faint);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mini-tag {
  flex: 0 0 auto;
  font-size: 10.5px;
  color: var(--chat-ink-faint);
}
.mini-invite {
  padding: 9px 10px;
  margin: 2px 4px 4px;
  background: var(--chat-surface);
  border: 1px solid var(--chat-line);
  border-radius: 9px;
}
.mini-invite-main { display: flex; flex-direction: column; gap: 2px; }
.mini-invite-title { overflow: hidden; font-size: 12.5px; font-weight: 600; color: var(--chat-ink); text-overflow: ellipsis; white-space: nowrap; }
.mini-invite-sub { font-size: 11px; color: var(--chat-ink-faint); }
.mini-invite-actions { display: flex; gap: 6px; justify-content: flex-end; margin-top: 8px; }
.mini-ia {
  height: 24px;
  padding: 0 9px;
  font-size: 11.5px;
  color: var(--chat-ink-soft);
  cursor: pointer;
  background: var(--chat-surface);
  border: 1px solid var(--chat-line);
  border-radius: 6px;
}
.mini-ia:hover { color: var(--chat-ink); border-color: var(--chat-line-strong); }
.mini-ia.is-primary { color: var(--chat-surface); background: var(--chat-accent); border-color: var(--chat-accent); }
.mini-empty { padding: 8px 10px; font-size: 11.5px; color: var(--chat-ink-faint); }
.mini-more {
  padding: 6px 10px;
  font-size: 11.5px;
  color: var(--chat-ink-soft);
  cursor: pointer;
  background: transparent;
  border: 0;
  text-align: left;
}
.mini-more:hover { color: var(--chat-ink); }
.mini-more:disabled { opacity: 0.5; cursor: default; }
</style>
