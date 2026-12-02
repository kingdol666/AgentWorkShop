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

const props = defineProps<{
  channelId?: string
  /** 当前对话页选中的会话；null = 新对话 */
  activeSessionId?: string | null
}>()

const emit = defineEmits<{
  (e: 'open', sessionId: string | null): void
}>()

const api = useWorkshopApi()
const { t } = useI18n()
const sessions = ref<ChannelSessionSummaryDto[]>([])
const invites = ref<SessionInviteDto[]>([])
const loading = ref(false)
const listRevision = useState<number>('aw-session-list-revision', () => 0)
let loadSeq = 0

const mine = computed(() => sessions.value.filter(s => s.isMember || s.myRole === 'admin' || s.myRole === 'owner'))
const publicOnes = computed(() => sessions.value.filter(s => !s.isMember && s.visibility === 'channel'))

const load = async (): Promise<void> => {
  const seq = ++loadSeq
  const id = props.channelId
  if (!id) {
    sessions.value = []
    invites.value = []
    loading.value = false
    return
  }
  loading.value = true
  try {
    const [sessionRes, inviteRes] = await Promise.all([
      api.listChannelSessions(id),
      api.listSessionInvites().catch(() => ({ data: { invites: [] } })),
    ])
    if (seq !== loadSeq || id !== props.channelId) return
    sessions.value = sessionRes.data ?? []
    invites.value = (inviteRes.data?.invites ?? []).filter(invite => invite.channelId === id)
  }
  catch {
    if (seq === loadSeq && id === props.channelId) {
      sessions.value = []
      invites.value = []
    }
  }
  finally {
    if (seq === loadSeq) loading.value = false
  }
}

watch([() => props.channelId, listRevision], load, { immediate: true })
// 其他成员新建/公开的会话没有本端 revision 事件：15s 轻轮询保持可见。
let pollTimer: ReturnType<typeof setInterval> | null = null
onMounted(() => {
  pollTimer = setInterval(() => {
    void load()
  }, 15_000)
})
onBeforeUnmount(() => {
  if (pollTimer) clearInterval(pollTimer)
  pollTimer = null
})
defineExpose({ refresh: load })

function onPick(s: ChannelSessionSummaryDto): void {
  emit('open', s.id)
}

async function accept(invite: SessionInviteDto): Promise<void> {
  try {
    await api.acceptSessionInvite(invite.sessionId)
    message.success(t('chatSessions.inviteAccepted'))
    listRevision.value += 1
    emit('open', invite.sessionId)
  }
  catch (err) {
    message.error(err instanceof Error ? err.message : t('chatSessions.inviteFailed'))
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
        <span class="i-tabler-mail-opened" />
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
          <span class="mini-invite-sub">{{ invite.invitedByName }} 邀请你加入</span>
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

    <template v-if="mine.length">
      <div class="mini-label">
        <span class="i-tabler-messages" />
        {{ t('chatSessions.mine') }}
        <span class="mini-label-count">{{ mine.length }}</span>
      </div>
      <button
        v-for="s in mine"
        :key="s.id"
        type="button"
        class="mini-row"
        :class="{ closed: s.status === 'closed', active: activeSessionId === s.id }"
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
    </template>

    <template v-if="publicOnes.length">
      <div class="mini-label">
        <span class="i-tabler-world" />
        {{ t('chatSessions.publicSessions') }}
        <span class="mini-label-count">{{ publicOnes.length }}</span>
      </div>
      <button
        v-for="s in publicOnes"
        :key="s.id"
        type="button"
        class="mini-row is-public"
        :class="{ closed: s.status === 'closed', active: activeSessionId === s.id }"
        :title="s.title"
        :data-testid="`session-mini-${s.id}`"
        @click="onPick(s)"
      >
        <span class="i-tabler-world mini-public-icon" />
        <span class="mini-name">{{ s.title }}</span>
        <span class="mini-meta">{{ sessionMeta(s) }}</span>
      </button>
    </template>

    <div
      v-if="!loading && !mine.length && !publicOnes.length && !invites.length"
      class="mini-empty"
    >
      {{ t('chatSessions.empty') }}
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
  gap: 5px;
  align-items: center;
  padding: 8px 10px 3px;
  font-size: 9.5px;
  font-weight: 650;
  color: var(--chat-ink-faint);
  letter-spacing: 0.05em;
  text-transform: uppercase;
}
.mini-label-count {
  font-family: var(--font-mono);
  font-weight: 400;
  opacity: 0.8;
}
.mini-row {
  display: flex;
  gap: 8px;
  align-items: center;
  width: 100%;
  padding: 7px 10px;
  overflow: hidden;
  text-align: left;
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: 7px;
}
.mini-row:hover { background: var(--hover-tint); }
.mini-row.active { background: var(--ws-selected); }
.mini-row.closed { opacity: 0.6; }
.mini-new { margin-bottom: 2px; }
.mini-group-icon { color: var(--ws-accent); font-size: 14px; }
.mini-public-icon { color: var(--ws-accent); font-size: 12px; }
.mini-dot {
  flex: 0 0 auto;
  width: 6px;
  height: 6px;
  background: var(--chat-ink-faint);
  border-radius: 50%;
  opacity: 0.5;
}
.mini-dot.on { background: var(--tone-success-dot); opacity: 1; }
.mini-name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  font-size: 12.5px;
  color: var(--chat-ink);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mini-meta {
  flex: 0 0 auto;
  max-width: 45%;
  overflow: hidden;
  font-family: var(--font-mono);
  font-size: 8.5px;
  color: var(--chat-ink-faint);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mini-tag {
  flex: 0 0 auto;
  padding: 0 4px;
  font-family: var(--font-mono);
  font-size: 8px;
  color: var(--chat-ink-faint);
  border: 1px solid var(--chat-line);
  border-radius: 4px;
}
.mini-invite {
  padding: 8px 9px;
  margin: 2px 6px 4px;
  background: color-mix(in srgb, var(--ws-accent) 5%, var(--chat-surface));
  border: 1px solid color-mix(in srgb, var(--ws-accent) 22%, var(--chat-line));
  border-radius: 8px;
}
.mini-invite-main { display: flex; flex-direction: column; gap: 1px; }
.mini-invite-title { overflow: hidden; font-size: 12px; font-weight: 600; color: var(--chat-ink); text-overflow: ellipsis; white-space: nowrap; }
.mini-invite-sub { font-size: 10px; color: var(--chat-ink-faint); }
.mini-invite-actions { display: flex; gap: 5px; justify-content: flex-end; margin-top: 6px; }
.mini-ia {
  padding: 2px 8px;
  font-size: 10.5px;
  color: var(--chat-ink-soft);
  cursor: pointer;
  background: var(--chat-surface);
  border: 1px solid var(--chat-line);
  border-radius: 5px;
}
.mini-ia.is-primary { color: var(--chat-canvas); background: var(--ws-accent); border-color: var(--ws-accent); }
.mini-empty { padding: 8px 10px; font-size: 10.5px; color: var(--chat-ink-faint); }
</style>
