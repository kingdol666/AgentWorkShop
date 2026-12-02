<script setup lang="ts">
/**
 * SessionChatView —— 会话对话页（2026-12-02）。
 *
 * 编排层只做：数据 composable + 视觉组件 + 动作落点。
 *  - 头部：标题/可见性/成员/邀请/上下文/关闭
 *  - 任务线：root 任务卡片
 *  - 时间线：人类/Agent/任务/系统 + 实时执行块 + HITL
 *  - composer：消息/任务、@补全、加入公开会话
 */
import { computed, nextTick, onMounted, ref } from 'vue'
import { message as toast } from 'ant-design-vue'
import { useChatStore, chatErrorMessage } from '@/app/stores/workshop/chat'
import { useWorkshopApi } from '@/app/composables/workshop/useWorkshopApi'
import { useSessionChat } from '@/app/composables/workshop/useSessionChat'
import { useWsConnectionStore } from '@/app/stores/workshop/connection'
import SessionHeader from './SessionHeader.vue'
import SessionTaskPanel from './SessionTaskPanel.vue'
import SessionThread from './SessionThread.vue'
import SessionComposer from './SessionComposer.vue'
import SessionInviteModal from './SessionInviteModal.vue'
import SessionContextDrawer from './SessionContextDrawer.vue'
import SessionHitlDialog from './SessionHitlDialog.vue'
import type { AepHitlItem } from '#shared/workshop-protocol'

const props = defineProps<{
  channelId: string
  sessionId: string
  channelName?: string
}>()

const emit = defineEmits<{
  openTask: [taskId: string]
  openAgent: [agentId: string]
  sessionsChanged: []
  sessionClosed: []
  sessionLeft: []
}>()

const api = useWorkshopApi()
const chat = useChatStore()
const wsConn = useWsConnectionStore()
const sc = useSessionChat(props.channelId, props.sessionId)

const threadRef = ref<InstanceType<typeof SessionThread> | null>(null)
const composerRef = ref<InstanceType<typeof SessionComposer> | null>(null)
const hitlDialogRef = ref<InstanceType<typeof SessionHitlDialog> | null>(null)
const inviteOpen = ref(false)
const inviteLoading = ref(false)
const contextOpen = ref(false)

const liveOpen = computed(() => wsConn.state === 'open')
const sessionTitle = computed(() => sc.session.value?.title ?? '会话')
const inviteCandidates = computed(() => {
  const inSession = new Set((sc.members.value?.humans ?? []).map(h => h.userId))
  return (chat.members[props.channelId] ?? [])
    .filter(m => m.status === 'active' && m.userId !== sc.currentUserId.value && !inSession.has(m.userId))
    .map(m => ({
      userId: m.userId,
      name: m.displayName || m.userId.slice(0, 8),
      role: m.role === 'owner' ? 'owner' as const : 'member' as const,
    }))
})

onMounted(async () => {
  await sc.loadAll()
  await chat.loadMembers(props.channelId).catch(() => {})
  // HITL 应答资格以服务端能力视图为准：会话页也要先把 permissions 拉齐，
  // 否则弹窗会停在“读取审批权限…”。
  await chat.loadPermissions(props.channelId).catch(() => {})
  await nextTick()
  if (sc.canPost.value) composerRef.value?.focus()
})

async function onSend(payload: { kind: 'message' | 'task', text: string }): Promise<void> {
  try {
    if (payload.kind === 'task') {
      const [first, ...rest] = payload.text.split('\n')
      const title = (first ?? '').trim().slice(0, 120)
      if (!title) {
        toast.warning('任务标题不能为空')
        return
      }
      await sc.sendTask({
        title,
        description: rest.join('\n').trim() || undefined,
        parts: [{ text: payload.text }],
      })
      toast.success('任务已下发到当前会话')
    }
    else {
      const result = await sc.sendMessage(payload.text)
      toast.success(result.human ? '已发送到会话' : '已发送给 Agent')
    }
    composerRef.value?.clear()
    await nextTick()
    threadRef.value?.toBottom(true)
  }
  catch (err) {
    toast.error(chatErrorMessage(err))
  }
}

async function onJoin(): Promise<void> {
  try {
    await sc.join()
    toast.success('已加入会话')
    await nextTick()
    composerRef.value?.focus()
  }
  catch (err) {
    toast.error(chatErrorMessage(err))
  }
}

async function onInvite(userIds: string[]): Promise<void> {
  inviteLoading.value = true
  try {
    const result = await sc.invite(userIds)
    inviteOpen.value = false
    const skipped = result.skipped.length
    toast.success(`已邀请 ${result.invited.length} 人${skipped ? `，跳过 ${skipped} 人` : ''}`)
    emit('sessionsChanged')
  }
  catch (err) {
    toast.error(chatErrorMessage(err))
  }
  finally {
    inviteLoading.value = false
  }
}

async function onToggleVisibility(): Promise<void> {
  try {
    const next = sc.visibility.value === 'channel' ? 'private' : 'channel'
    await sc.setVisibility(next)
    toast.success(next === 'channel' ? '会话已公开给频道成员' : '会话已设为私有')
    emit('sessionsChanged')
  }
  catch (err) {
    toast.error(chatErrorMessage(err))
  }
}

async function onRename(title: string): Promise<void> {
  try {
    await api.renameChannelSession(props.channelId, props.sessionId, { title })
    if (sc.session.value) sc.session.value.title = title
    toast.success('已改名')
    emit('sessionsChanged')
  }
  catch (err) {
    toast.error(chatErrorMessage(err))
  }
}

async function onClose(): Promise<void> {
  try {
    const res = await api.closeChannelSession(props.channelId, props.sessionId, { reason: 'owner closed from session chat' })
    toast.success(`会话已关闭${res.data?.canceledTasks ? `，取消 ${res.data.canceledTasks} 个在飞任务` : ''}`)
    emit('sessionClosed')
    emit('sessionsChanged')
  }
  catch (err) {
    toast.error(chatErrorMessage(err))
  }
}

async function onLeave(): Promise<void> {
  try {
    await api.leaveChannelSession(props.channelId, props.sessionId)
    toast.success('已离开会话')
    emit('sessionLeft')
    emit('sessionsChanged')
  }
  catch (err) {
    toast.error(chatErrorMessage(err))
  }
}

function openHitl(item: AepHitlItem): void {
  hitlDialogRef.value?.open(item)
}

function onOpenHitlRuntime(item: AepHitlItem): void {
  void navigateTo({ path: '/monitor', query: { agentId: item.agentId, channelId: props.channelId } })
}

function onHitlClosed(): void {
  if (sc.canPost.value && !sc.error.value) {
    void nextTick(() => composerRef.value?.focus())
  }
}

function retry(): void {
  void sc.loadAll()
}
</script>

<template>
  <div class="scv">
    <SessionHeader
      :session="sc.session.value"
      :humans="sc.members.value?.humans ?? []"
      :agents="sc.members.value?.agents ?? []"
      :visibility="sc.visibility.value"
      :can-manage="sc.canManage.value"
      :can-join="sc.canJoin.value"
      :can-post="sc.canPost.value"
      :is-member="sc.members.value?.isMember === true"
      :can-leave="sc.members.value?.isMember === true && sc.members.value?.role !== 'owner' && sc.members.value?.role !== 'admin'"
      :live-open="liveOpen"
      @invite="inviteOpen = true"
      @toggle-visibility="onToggleVisibility"
      @rename="onRename"
      @close="onClose"
      @leave="onLeave"
      @join="onJoin"
      @open-context="contextOpen = true"
    />

    <SessionTaskPanel
      :tasks="sc.tasks.value"
      :agents="sc.members.value?.agents ?? []"
      :loading="sc.loading.value"
      @open-task="emit('openTask', $event)"
      @refresh="sc.loadTasks()"
    />

    <div
      v-if="sc.error.value"
      class="scv-error"
      role="alert"
    >
      <span class="i-tabler-alert-circle scv-error-icon" />
      <div class="scv-error-main">
        <strong>会话加载失败</strong>
        <span>{{ sc.error.value }}</span>
      </div>
      <button
        type="button"
        class="scv-retry"
        @click="retry"
      >
        重试
      </button>
    </div>

    <SessionThread
      v-else
      ref="threadRef"
      :messages="sc.messages.value"
      :live="sc.live.value"
      :live-agents="sc.liveAgents.value"
      :hitl-items="sc.sessionHitl.value"
      :agents="sc.members.value?.agents ?? []"
      :humans="sc.members.value?.humans ?? []"
      :session="sc.session.value"
      :current-user-id="sc.currentUserId.value"
      :loading="sc.loading.value"
      :loading-older="sc.loadingOlder.value"
      :has-more="sc.hasMore.value"
      @load-older="sc.loadOlder()"
      @open-task="emit('openTask', $event)"
      @open-hitl="openHitl"
    />

    <SessionHitlDialog
      ref="hitlDialogRef"
      :items="sc.sessionHitl.value"
      @open-runtime="onOpenHitlRuntime"
      @closed="onHitlClosed"
    />

    <SessionComposer
      v-if="!sc.error.value"
      ref="composerRef"
      :can-post="sc.canPost.value"
      :can-join="sc.canJoin.value"
      :closed="sc.session.value?.status !== 'active'"
      :sending="sc.sending.value"
      :task-sending="sc.taskSending.value"
      :agents="sc.members.value?.agents ?? []"
      :humans="sc.members.value?.humans ?? []"
      @send="onSend"
      @join="onJoin"
    />

    <SessionInviteModal
      v-model:open="inviteOpen"
      :session-title="sessionTitle"
      :candidates="inviteCandidates"
      :loading="inviteLoading"
      @invite="onInvite"
    />

    <SessionContextDrawer
      v-model:open="contextOpen"
      :brief="sc.brief.value"
      :block-preview="sc.blockPreview.value"
    />
  </div>
</template>

<style scoped>
.scv {
  display: flex;
  flex: 1 1 auto;
  min-height: 0;
  flex-direction: column;
  background: var(--chat-canvas);
}
.scv-error {
  display: flex;
  gap: 10px;
  align-items: center;
  padding: 14px 16px;
  margin: 20px auto;
  width: min(680px, calc(100% - 32px));
  background: color-mix(in srgb, var(--tone-danger-dot) 5%, var(--chat-surface));
  border: 1px solid color-mix(in srgb, var(--tone-danger-dot) 26%, var(--chat-line));
  border-radius: 12px;
}
.scv-error-icon { color: var(--tone-danger-dot); font-size: 18px; }
.scv-error-main { display: flex; flex: 1 1 auto; flex-direction: column; gap: 2px; min-width: 0; }
.scv-error-main strong { font-size: 12.5px; color: var(--chat-ink); }
.scv-error-main span { overflow: hidden; font-size: 11.5px; color: var(--chat-ink-soft); text-overflow: ellipsis; white-space: nowrap; }
.scv-retry {
  flex: 0 0 auto;
  padding: 4px 11px;
  font-size: 11.5px;
  color: var(--chat-canvas);
  cursor: pointer;
  background: var(--ws-accent);
  border: 0;
  border-radius: 6px;
}
</style>
