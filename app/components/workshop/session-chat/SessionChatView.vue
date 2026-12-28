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
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { chatDraftKey, consumeChatDraftFocus } from '@/app/composables/workshop/useScopedChatDraft'
import { message as toast } from 'ant-design-vue'
import { useChatStore, chatErrorMessage } from '@/app/stores/workshop/chat'
import { useWorkshopApi } from '@/app/composables/workshop/useWorkshopApi'
import { useSessionChat } from '@/app/composables/workshop/useSessionChat'
import { useWsConnectionStore } from '@/app/stores/workshop/connection'
import { useBackendConnectionStore } from '@/app/stores/workshop/backend'
import SessionHeader from './SessionHeader.vue'
import SessionTaskPanel from './SessionTaskPanel.vue'
import SessionThread from './SessionThread.vue'
import SessionComposer from './SessionComposer.vue'
import type { SessionComposerSend } from '@/app/composables/workshop/useSessionComposerTools'
import SessionInviteModal from './SessionInviteModal.vue'
import SessionContextDrawer from './SessionContextDrawer.vue'
import SessionSpacesDrawer from './SessionSpacesDrawer.vue'
import { useSpacesApi } from '@/app/composables/workshop/useSpacesApi'
import SessionHitlDialog from './SessionHitlDialog.vue'
import SessionAgentAddModal from './SessionAgentAddModal.vue'
import SessionMemberDrawer from '@/app/components/workshop/SessionMemberDrawer.vue'
import type { SessionMemberTarget } from '@/app/components/workshop/SessionMemberDrawer.vue'
import type { AepHitlItem } from '#shared/workshop-protocol'
import type { AddSessionAgentInput } from '#shared/session-worker'
import type { IdeFileContext } from '@/app/composables/workshop/ide-types'

const props = defineProps<{
  channelId: string
  sessionId: string
  channelName?: string
  fileContext?: IdeFileContext | null
}>()

const emit = defineEmits<{
  openTask: [taskId: string]
  openAgent: [agentId: string]
  sessionsChanged: []
  sessionClosed: []
  sessionLeft: []
  newChat: []
}>()

const api = useWorkshopApi()
const chat = useChatStore()
const wsConn = useWsConnectionStore()
const backend = useBackendConnectionStore()
const { t } = useI18n()
const sc = useSessionChat(props.channelId, props.sessionId)
provide('aw:session-scope', { channelId: props.channelId, sessionId: props.sessionId })
const route = useRoute()
const nuxtApp = useNuxtApp()
const draftScope = computed(() => chatDraftKey({
  userId: sc.currentUserId.value,
  path: route.path,
  workspaceId: route.params.wsId,
  channelId: props.channelId,
  sessionId: props.sessionId,
}))
let disposed = false
onBeforeUnmount(() => {
  disposed = true
})

async function runChatAction(action: () => Promise<unknown>): Promise<void> {
  try {
    await action()
  }
  catch (err) {
    toast.error(chatErrorMessage(err))
  }
}

const loadOlderSafe = (): Promise<void> => runChatAction(() => sc.loadOlder())
const refreshTasksSafe = (): Promise<void> => runChatAction(() => sc.loadTasks())

const threadRef = ref<InstanceType<typeof SessionThread> | null>(null)
const composerRef = ref<InstanceType<typeof SessionComposer> | null>(null)
const hitlDialogRef = ref<InstanceType<typeof SessionHitlDialog> | null>(null)
const inviteOpen = ref(false)
const inviteLoading = ref(false)
const agentAddOpen = ref(false)
const agentAddLoading = ref(false)
const agentAddModal = ref<InstanceType<typeof SessionAgentAddModal> | null>(null)
const memberDrawerOpen = ref(false)
const memberTarget = ref<SessionMemberTarget | null>(null)
const contextOpen = ref(false)
const spacesOpen = ref(false)
const spaceCount = ref(0)
const spacesApi = useSpacesApi()

async function loadSpaceCount(): Promise<void> {
  try {
    const res = await spacesApi.sessionSpaces(props.channelId, props.sessionId)
    spaceCount.value = res.data.bound ? res.data.effectiveSpaceIds.length : 0
  }
  catch {
    spaceCount.value = 0
  }
}
function startLoadSpaceCount(): void {
  void loadSpaceCount()
}

onMounted(startLoadSpaceCount)
watch(() => props.sessionId, startLoadSpaceCount)

const offline = computed(() => backend.status === 'offline')
const syncNotice = computed(() => {
  if (offline.value || wsConn.state !== 'open') return t('sessionThread.control.interrupted')
  if (sc.syncState.value === 'failed') return t('sessionThread.control.incomplete')
  return sc.syncState.value === 'syncing' ? t('sessionThread.control.restoring') : ''
})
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
/** 有被中断回合的目标 agent（优先显示「继续」） */
const interruptedTarget = computed(() => Object.keys(sc.interruptedTurns.value)[0] ?? '')
/** 当前正在执行的 agent（停止按钮目标） */
const busyTarget = computed(() => Object.keys(sc.busyAgents.value)[0] ?? sc.liveAgents.value[0]?.agentId ?? '')

onMounted(async () => {
  const scope = draftScope.value
  const focusFromSend = consumeChatDraftFocus(nuxtApp, scope)
  await sc.loadAll()
  await chat.loadMembers(props.channelId).catch(() => {})
  // HITL 应答资格以服务端能力视图为准：会话页也要先把 permissions 拉齐，
  // 否则弹窗会停在“读取审批权限…”。
  await chat.loadPermissions(props.channelId).catch(() => {})
  if (!focusFromSend) return
  await nextTick()
  // Opening history must not take focus from the user's navigation control.
  if (!disposed && draftScope.value === scope && sc.canPost.value && document.activeElement === document.body) {
    composerRef.value?.focus()
  }
})

function canLeaveDraft(): boolean {
  return composerRef.value?.canLeaveDraft() ?? true
}

defineExpose({ canLeaveDraft })

async function onSend(payload: SessionComposerSend): Promise<void> {
  const scope = draftScope.value
  if (!scope || offline.value || sc.sending.value || sc.taskSending.value) return
  const completeSend = composerRef.value?.captureSend()
  const isCurrent = () => !disposed && draftScope.value === scope
  try {
    if (payload.kind === 'task') {
      const [first, ...rest] = payload.text.split('\n')
      const title = (first ?? '').trim().slice(0, 120)
      if (!title) {
        toast.warning(t('sessionChat.taskTitleRequired'))
        return
      }
      await sc.sendTask({
        title,
        description: rest.join('\n').trim() || undefined,
        parts: [{ text: payload.text }],
        assigneeId: payload.targetAgentId,
        mode: payload.taskMode,
        workspaceMentions: payload.workspaceMentions,
      })
      if (isCurrent()) toast.success(t('sessionChat.taskDispatched'))
    }
    else {
      const result = await sc.sendMessage(payload.text, payload.targetAgentId, undefined, payload.attachmentIds, payload.workspaceContext, payload.workspaceMentions)
      if (!result.sent) return
      if (isCurrent()) toast.success(result.human ? t('sessionChat.sentToSession') : t('sessionChat.sentToAgent'))
    }
    completeSend?.()
    await nextTick()
    if (isCurrent()) threadRef.value?.toBottom(true)
  }
  catch (err) {
    if (isCurrent()) toast.error(chatErrorMessage(err))
  }
}

async function onInterrupt(): Promise<void> {
  try {
    const ok = await sc.interruptTurn(busyTarget.value || undefined)
    if (ok) toast.success('已中断当前回合，部分输出已保留')
    else toast.info('当前没有可中断的回合')
  }
  catch (err) {
    toast.error(chatErrorMessage(err))
  }
}

async function onResumeTurn(): Promise<void> {
  try {
    const ok = await sc.resumeInterrupted(interruptedTarget.value || undefined)
    if (ok) toast.success('已从上次中断处继续执行')
    else toast.info('没有需要继续的回合')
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

async function onAddAgent(input: AddSessionAgentInput): Promise<void> {
  agentAddLoading.value = true
  try {
    const res = await api.addSessionAgent(props.channelId, props.sessionId, input)
    agentAddOpen.value = false
    toast.success(`已追加 ${res.data?.member.name ?? 'Agent'}（独立 runtime）`)
    await sc.loadAll()
    emit('sessionsChanged')
  }
  catch (err) {
    toast.error(chatErrorMessage(err))
    if (!disposed && !('create' in input)) void agentAddModal.value?.loadSources()
  }
  finally {
    agentAddLoading.value = false
  }
}

async function onPauseTask(payload: { taskId: string, note?: string }): Promise<void> {
  try {
    await api.pauseSessionTask(props.channelId, props.sessionId, payload.taskId, payload.note ? { note: payload.note } : {})
    toast.success('任务已暂停，可随时继续')
    await sc.loadTasks()
  }
  catch (err) {
    toast.error(chatErrorMessage(err))
  }
}

async function onResumeTask(payload: { taskId: string }): Promise<void> {
  try {
    await api.resumeSessionTask(props.channelId, props.sessionId, payload.taskId)
    toast.success('已恢复任务执行')
    await sc.loadTasks()
  }
  catch (err) {
    toast.error(chatErrorMessage(err))
  }
}

async function onResolveTask(payload: { taskId: string, action: 'complete' | 'terminate', note: string }): Promise<void> {
  try {
    await api.resolveSessionTask(props.channelId, props.sessionId, payload.taskId, {
      action: payload.action,
      note: payload.note,
    })
    toast.success(payload.action === 'complete' ? '已标记完成' : '已终止任务')
    await sc.loadTasks()
    emit('sessionsChanged')
  }
  catch (err) {
    toast.error(chatErrorMessage(err))
  }
}

function openAgentMember(agentId: string): void {
  const agent = sc.members.value?.agents.find(item => item.agentId === agentId)
  if (!agent) return
  memberTarget.value = {
    agentId: agent.agentId,
    name: agent.name,
    role: agent.role,
    enabled: agent.enabled,
  }
  memberDrawerOpen.value = true
}

async function onMemberChanged(): Promise<void> {
  await sc.loadMembers()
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
  if (!canLeaveDraft()) return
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
  if (!canLeaveDraft()) return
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
  if (!canLeaveDraft()) return
  void navigateTo({ path: '/monitor', query: { agentId: item.agentId, channelId: props.channelId } })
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
      :space-count="spaceCount"
      @invite="inviteOpen = true"
      @add-agent="agentAddOpen = true"
      @open-agent="openAgentMember"
      @toggle-visibility="onToggleVisibility"
      @rename="onRename"
      @close="onClose"
      @leave="onLeave"
      @join="onJoin"
      @open-context="contextOpen = true"
      @open-spaces="spacesOpen = true"
    />

    <div
      v-if="syncNotice"
      class="scv-offline"
      role="status"
    >
      <span
        :class="sc.syncState.value === 'syncing' ? 'i-tabler-refresh' : 'i-tabler-plug-off'"
        aria-hidden="true"
      />
      <span>{{ syncNotice }}</span>
      <span
        v-if="sc.lastSync.value"
        class="scv-sync-time"
      >{{ t('sessionThread.control.synced', { time: new Date(sc.lastSync.value).toLocaleTimeString() }) }}</span>
      <button
        v-if="!offline && wsConn.state === 'open' && sc.syncState.value === 'failed'"
        type="button"
        class="scv-sync"
        @click="sc.resync()"
      >
        {{ t('sessionThread.control.refresh') }}
      </button>
    </div>

    <SessionTaskPanel
      :tasks="sc.tasks.value"
      :agents="sc.members.value?.agents ?? []"
      :loading="sc.loading.value"
      @open-task="emit('openTask', $event)"
      @refresh="refreshTasksSafe()"
      @resolve="onResolveTask"
      @pause="onPauseTask"
      @resume="onResumeTask"
    />

    <div
      v-if="busyTarget || interruptedTarget"
      class="scv-turn-actions"
    >
      <button
        v-if="busyTarget"
        type="button"
        class="scv-turn-btn is-stop"
        :disabled="sc.interrupting.value"
        @click="onInterrupt"
      >
        <span class="i-tabler-player-stop-filled" />
        停止
      </button>
      <button
        v-else
        type="button"
        class="scv-turn-btn"
        @click="onResumeTurn"
      >
        <span class="i-tabler-refresh" />
        继续
      </button>
      <span
        v-if="!busyTarget && interruptedTarget"
        class="scv-turn-hint"
      >上次回合已中断，部分输出已保留</span>
    </div>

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
      :activity="sc.activity.value"
      :message-event-times="sc.messageEventTimes.value"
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
      @load-older="loadOlderSafe()"
      @open-task="emit('openTask', $event)"
      @open-hitl="openHitl"
    />

    <SessionHitlDialog
      ref="hitlDialogRef"
      :items="sc.sessionHitl.value"
      :paused="!!syncNotice"
      @open-runtime="onOpenHitlRuntime"
    />

    <SessionComposer
      v-if="!sc.error.value && draftScope"
      :key="draftScope"
      ref="composerRef"
      :channel-id="channelId"
      :session-id="sessionId"
      :file-context="fileContext"
      :draft-scope="draftScope"
      :offline="offline"
      :recovering="!!syncNotice"
      :can-post="sc.canPost.value"
      :can-manage="sc.members.value?.canManage === true"
      :can-join="sc.canJoin.value"
      :closed="sc.session.value?.status !== 'active'"
      :sending="sc.sending.value"
      :task-sending="sc.taskSending.value"
      :agents="sc.members.value?.agents ?? []"
      :humans="sc.members.value?.humans ?? []"
      @send="onSend"
      @join="onJoin"
      @new-chat="emit('newChat')"
    />

    <SessionInviteModal
      v-model:open="inviteOpen"
      :session-title="sessionTitle"
      :candidates="inviteCandidates"
      :loading="inviteLoading"
      @invite="onInvite"
    />

    <SessionAgentAddModal
      ref="agentAddModal"
      v-model:open="agentAddOpen"
      :channel-id="channelId"
      :session-id="sessionId"
      :loading="agentAddLoading"
      @add="onAddAgent"
    />

    <SessionMemberDrawer
      v-model:open="memberDrawerOpen"
      :channel-id="channelId"
      :session-id="sessionId"
      :member="memberTarget"
      @changed="onMemberChanged"
      @open-agent="emit('openAgent', $event)"
    />

    <SessionContextDrawer
      v-model:open="contextOpen"
      :brief="sc.brief.value"
      :block-preview="sc.blockPreview.value"
    />

    <SessionSpacesDrawer
      v-model:open="spacesOpen"
      :channel-id="channelId"
      :session-id="sessionId"
      :can-manage="sc.canManage.value"
      @changed="spaceCount = $event"
    />
  </div>
</template>

<style scoped>
.scv {
  display: flex;
  flex: 1 1 auto;
  min-height: 0;
  flex-direction: column;
  background: var(--chat-surface);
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
.scv-offline {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 8px;
  align-items: center;
  padding: 8px var(--ws-gutter, 16px);
  font-size: 13px;
  color: var(--tone-warning-dot);
  background: color-mix(in srgb, var(--tone-warning-dot) 8%, var(--chat-canvas));
  border-bottom: 1px solid color-mix(in srgb, var(--tone-warning-dot) 25%, var(--chat-line));
}
.scv-sync-time { font-variant-numeric: tabular-nums; }
.scv-sync { min-height: 36px; margin-inline-start: auto; font-weight: 600; color: inherit; cursor: pointer; background: transparent; border: 0; }
.scv-error-main { display: flex; flex: 1 1 auto; flex-direction: column; gap: 2px; min-width: 0; }
.scv-error-main strong { font-size: 12.5px; color: var(--chat-ink); }
.scv-error-main span { overflow: hidden; font-size: 11.5px; color: var(--chat-ink-soft); text-overflow: ellipsis; white-space: nowrap; }
.scv-turn-actions {
  display: flex;
  gap: 8px;
  align-items: center;
  padding: 6px max(var(--ws-gutter), calc((100% - var(--ws-content-width)) / 2));
}
.scv-turn-btn {
  display: inline-flex;
  gap: 5px;
  align-items: center;
  padding: 4px 12px;
  font-size: 11.5px;
  color: var(--chat-ink);
  cursor: pointer;
  background: var(--chat-surface);
  border: 1px solid var(--chat-line);
  border-radius: 999px;
}
.scv-turn-btn:hover { border-color: var(--ws-accent); color: var(--ws-accent); }
.scv-turn-btn.is-stop { color: var(--tone-danger-dot); border-color: color-mix(in srgb, var(--tone-danger-dot) 40%, var(--chat-line)); }
.scv-turn-btn:disabled { cursor: not-allowed; opacity: 0.55; }
.scv-turn-hint { font-size: 11px; color: var(--chat-ink-soft); }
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
