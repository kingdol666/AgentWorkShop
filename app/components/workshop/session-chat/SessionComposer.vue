<script setup lang="ts">
/**
 * 会话 composer（ChatGPT 式浮动输入卡）：
 *  - 消息：Enter 发送；无 @ 默认发给 Leader 并触发执行，@ 指定 Agent/人类成员；
 *  - 任务：首行=标题，其余=描述；Ctrl/⌘+Enter 下发；
 *  - @ 自动补全：Agent（会话 clone）+ 人类成员；
 *  - 公开未加入：显示加入 CTA；只读：诚实禁用。
 */
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { message } from 'ant-design-vue'
import { useScopedChatDraft } from '@/app/composables/workshop/useScopedChatDraft'
import { useUserStore } from '@/app/stores/workshop/user'
import type { SessionAgentMemberDto, SessionHumanMemberDto } from '@/app/composables/workshop/useWorkshopApi'
import type { IdeFileContext, IdeWorkspaceContext } from '@/app/composables/workshop/ide-types'
import { workspaceContextOf } from '@/app/composables/workshop/ide-types'
import FileContextChip from '@/app/components/workshop/ide/FileContextChip.vue'
import WorkspacePathBubble from './WorkspacePathBubble.vue'
import { useWorkspaceMentionCatalog } from '@/app/composables/workshop/useWorkspaceMentionCatalog'
import {
  filterWorkspaceMentionEntries,
  findWorkspaceMentionToken,
  mergeWorkspaceMention,
  removeWorkspaceMentionToken,
  withoutWorkspaceMention,
  workspaceMentionParent,
  type WorkspaceMentionRef,
  type WorkspaceMentionSource,
} from '@/app/composables/workshop/workspace-mentions'
import SessionRuntimeEditModal from '@/app/components/workshop/SessionRuntimeEditModal.vue'
import { useSessionComposerTools, uploadChatAttachment, type ChatAttachment, type SessionComposerSend, type SessionTaskMode } from '@/app/composables/workshop/useSessionComposerTools'
import { apiErrorMessage } from '@/app/utils/api-error'
import SessionCommandMenu from './SessionCommandMenu.vue'
import SessionCommandChip from './SessionCommandChip.vue'
import { filterCommands, skillMessage, slashSearch, type CommandItem } from '@/app/utils/session-commands'

const props = defineProps<{
  channelId: string
  sessionId: string
  draftScope?: string
  offline?: boolean
  recovering?: boolean
  canPost: boolean
  canManage: boolean
  canJoin: boolean
  closed: boolean
  sending: boolean
  taskSending: boolean
  agents: SessionAgentMemberDto[]
  humans: SessionHumanMemberDto[]
  fileContext?: IdeFileContext | null
}>()

const emit = defineEmits<{
  (e: 'send', payload: SessionComposerSend): void
  (e: 'join' | 'newChat'): void
}>()

const { t } = useI18n()
const mentionListId = useId()
const userStore = useUserStore()
const draftScope = computed(() => props.draftScope)
const draft = useScopedChatDraft(useNuxtApp(), draftScope, {
  text: '',
  mode: 'message' as 'message' | 'task',
  targetAgent: null as { id: string, name: string } | null,
  selectedCommand: undefined as { item: CommandItem, agentId?: string } | undefined,
  workspaceMentions: [] as WorkspaceMentionRef[],
})
const mode = draft.field('mode')
const text = draft.field('text')
/** 只在正文仍包含选中的提及时使用 ID，避免编辑后投递给旧收件人。 */
const targetAgent = draft.field('targetAgent')
const workspaceMentions = draft.field('workspaceMentions')
const mentionCatalog = useWorkspaceMentionCatalog(computed<WorkspaceMentionSource | null>(() => ({
  kind: 'session',
  channelId: props.channelId,
  sessionId: props.sessionId,
})))
const ta = ref<HTMLTextAreaElement | null>(null)
const mentionOpen = ref(false)
const mentionQuery = ref('')
const mentionHi = ref(0)
let mentionStart = -1
const slashListId = useId()
const slashQuery = ref<ReturnType<typeof slashSearch>>()
const selectedCommand = draft.field('selectedCommand')
const slashHi = ref(0)
const fileInput = ref<HTMLInputElement | null>(null)
const attachments = ref<ChatAttachment[]>([])
const uploading = ref(false)
const attachmentError = ref('')
const dragging = ref(false)
let dragDepth = 0
const taskModes = { task: 'goal', goal: 'goal', workflow: 'pipeline', loop: 'loop' } as const
function taskModeFor(command: string | undefined): SessionTaskMode | undefined {
  return command && Object.hasOwn(taskModes, command) ? taskModes[command as keyof typeof taskModes] : undefined
}

// Keep the leading recipient visible in the textarea, but separate it from slash syntax.
const commandDraft = computed(() => {
  const value = text.value.trimStart()
  if (value.startsWith('/')) return { prefix: '', body: value }
  const match = /^(@[^\n]+?[ \t]+)(\/[\s\S]*)$/.exec(value)
  if (!match) return
  const prefix = match[1]!
  const name = prefix.slice(1).trim().toLowerCase()
  // A multiword prefix must be a known name, so ordinary prose can still contain slash paths.
  if (/\s/.test(name) && targetAgent.value?.name.toLowerCase() !== name
    && !props.agents.some(agent => agent.name.toLowerCase() === name)) return
  return { prefix, body: match[2]! }
})
const explicitTarget = computed(() => {
  const draft = commandDraft.value
  const picked = targetAgent.value
  if (draft && !draft.prefix) return undefined
  const value = draft?.prefix ?? text.value.trimStart()
  const name = value.startsWith('@') ? value.slice(1).trim() : ''
  if (name) {
    if (picked && picked.name.toLowerCase() === name.toLowerCase()) return picked.id
    const matches = props.agents.filter(agent => agent.enabled === 1 && agent.name.toLowerCase() === name.toLowerCase())
    if (matches.length === 1) return matches[0]!.agentId
  }
  if (draft?.prefix) return null
  return picked && (` ${text.value.trim()} `).replace(/\s/g, ' ').includes(` @${picked.name} `) ? picked.id : undefined
})
const tools = useSessionComposerTools({ channelId: props.channelId, sessionId: props.sessionId, agents: () => props.agents, target: explicitTarget })
const slashItems = computed(() => filterCommands(tools.entries.value.filter(item => props.canManage || !['harness', 'model'].includes(item.id)), slashQuery.value))
watch(slashItems, (items) => {
  if (slashHi.value >= items.length) slashHi.value = 0
})
watch([() => slashQuery.value !== undefined, () => tools.agent.value?.agentId], ([open]) => {
  if (open) void tools.loadSkills()
})
const activeSlashId = computed(() => slashQuery.value !== undefined && slashItems.value[slashHi.value] ? `${slashListId}-${slashHi.value}` : undefined)
const canAttach = computed(() => !!draftScope.value && props.canPost && !props.closed && !props.offline && mode.value === 'message' && !busy.value && !uploading.value)
let disposed = false
onBeforeUnmount(() => {
  disposed = true
})

type Candidate = {
  key: string
  name: string
  kind: 'agent' | 'human' | 'file' | 'directory'
  group: 'workspace' | 'members'
  path?: string
  parent?: string
}
const activeAgents = computed(() => props.agents.filter(agent => agent.enabled === 1))
const memberCandidates = computed<Candidate[]>(() => {
  const q = mentionQuery.value.trim().toLowerCase()
  const recipients: Candidate[] = [
    ...activeAgents.value.map(a => ({ key: `a:${a.agentId}`, name: a.name, kind: 'agent' as const, group: 'members' as const })),
    ...props.humans.filter(h => h.status === 'active').map(h => ({ key: `u:${h.userId}`, name: h.name, kind: 'human' as const, group: 'members' as const })),
  ]
  return (q ? recipients.filter(c => c.name.toLowerCase().includes(q)) : recipients).slice(0, 8)
})
const fileCandidates = computed<Candidate[]>(() => filterWorkspaceMentionEntries(mentionCatalog.entries.value, mentionQuery.value, 120).map(entry => ({
  key: `f:${entry.kind}:${entry.path}`,
  name: entry.name,
  kind: entry.kind,
  group: 'workspace' as const,
  path: entry.path,
  parent: workspaceMentionParent(entry.path),
})))
const mentionFiltered = computed<Candidate[]>(() => [...fileCandidates.value, ...memberCandidates.value])
watch(mentionFiltered, (list) => {
  if (mentionHi.value >= list.length) mentionHi.value = 0
})
watch(mentionOpen, (open) => {
  if (open) void mentionCatalog.load()
})

const busy = computed(() => props.sending || props.taskSending)
const dismissedContextKey = ref('')
const fileContextKey = computed(() => props.fileContext ? `${props.fileContext.sourceKey}:${props.fileContext.path}` : '')
watch(() => props.fileContext?.path, () => {
  dismissedContextKey.value = ''
})
const showFileContext = computed(() => !!props.fileContext && mode.value === 'message'
  && dismissedContextKey.value !== fileContextKey.value)
const sendWorkspaceContext = computed<IdeWorkspaceContext | undefined>(() => showFileContext.value
  ? workspaceContextOf(props.fileContext)
  : undefined)
const canSend = computed(() => !!draftScope.value && props.canPost && !props.closed && !props.offline && !busy.value && !uploading.value
  && (text.value.trim().length > 0 || !!selectedCommand.value?.item.skill
    || (mode.value === 'message' && (attachments.value.length > 0 || workspaceMentions.value.length > 0))))
const placeholder = computed(() => {
  if (props.closed) return t('sessionComposer.closed')
  if (props.canJoin) return t('sessionComposer.joinPrompt')
  if (!props.canPost) return t('sessionComposer.memberOnly')
  if (selectedCommand.value?.item.skill) return t('sessionComposer.slash.skillPlaceholder')
  return t(mode.value === 'task' ? 'sessionComposer.taskPlaceholder' : 'sessionComposer.messagePlaceholder')
})
const hint = computed(() => t(mode.value === 'task' ? 'sessionComposer.taskHint' : 'sessionComposer.messageHint'))
const activeMentionId = computed(() => mentionOpen.value && mentionFiltered.value[mentionHi.value]
  ? `${mentionListId}-${mentionHi.value}`
  : undefined)

function autoGrow(): void {
  const el = ta.value
  if (!el) return
  el.style.height = 'auto'
  el.style.height = `${Math.min(el.scrollHeight, 180)}px`
}
watch([ta, text], autoGrow, { flush: 'post' })
watch(ta, (el, _, onCleanup) => {
  if (!el || typeof ResizeObserver === 'undefined') return
  // Wrapping can change when the split pane moves without a text input event.
  let width = el.clientWidth
  const observer = new ResizeObserver(() => {
    if (width === el.clientWidth) return
    width = el.clientWidth
    autoGrow()
  })
  observer.observe(el)
  onCleanup(() => observer.disconnect())
})

function detectMention(): void {
  const el = ta.value
  if (!el) return
  const pos = el.selectionStart ?? text.value.length
  const token = findWorkspaceMentionToken(text.value, pos)
  if (!token) {
    mentionOpen.value = false
    return
  }
  mentionStart = token.start
  mentionQuery.value = token.query
  mentionHi.value = 0
  mentionOpen.value = true
}

function dropWorkspaceMention(path: string): void {
  workspaceMentions.value = withoutWorkspaceMention(workspaceMentions.value, path)
}

function pick(candidate: Candidate): void {
  if (mentionStart < 0) return
  const el = ta.value
  const pos = el?.selectionStart ?? text.value.length
  if (candidate.kind === 'file' || candidate.kind === 'directory') {
    const picked = mergeWorkspaceMention(workspaceMentions.value, { path: candidate.path!, kind: candidate.kind })
    workspaceMentions.value = picked.list
    if (picked.limitReached) tools.error.value = t('sessionComposer.workspace.limit')
    else tools.error.value = ''
    const next = removeWorkspaceMentionToken(text.value, mentionStart, pos)
    text.value = next.text
    mentionOpen.value = false
    nextTick(() => {
      el?.focus()
      el?.setSelectionRange(next.caret, next.caret)
      autoGrow()
    })
    return
  }
  const before = text.value.slice(0, mentionStart)
  const after = text.value.slice(pos)
  text.value = `${before}@${candidate.name} ${after}`
  targetAgent.value = candidate.kind === 'agent' ? { id: candidate.key.slice(2), name: candidate.name } : null
  mentionOpen.value = false
  nextTick(() => {
    el?.focus()
    const caret = before.length + candidate.name.length + 2
    el?.setSelectionRange(caret, caret)
    autoGrow()
  })
}

function onInput(event?: Event): void {
  autoGrow()
  if (event && 'isComposing' in event && event.isComposing) return
  const body = commandDraft.value?.body ?? ''
  const search = selectedCommand.value ? undefined : slashSearch(body)
  if (search) {
    slashQuery.value = search
    slashHi.value = 0
    mentionOpen.value = false
    return
  }
  slashQuery.value = undefined
  if (commandDraft.value || selectedCommand.value?.item.skill) mentionOpen.value = false
  else detectMention()
}

function checkCommandTarget(): boolean {
  if (!commandDraft.value?.prefix || tools.agent.value) return true
  tools.error.value = t('sessionComposer.slash.targetUnavailable', 'The selected recipient is not an active, unambiguous session agent.')
  return false
}

function pickCommand(item: CommandItem): void {
  if (!props.canPost || props.closed || busy.value) return
  const prefix = commandDraft.value?.prefix ?? ''
  slashQuery.value = undefined
  tools.error.value = ''
  if (item.skill || item.id === 'skill') {
    if (!checkCommandTarget() || !tools.agent.value) {
      if (!commandDraft.value?.prefix) tools.error.value = t('sessionComposer.slash.noAgent')
      return
    }
    if (item.skill) selectedCommand.value = { item, agentId: tools.agent.value.agentId }
    text.value = item.skill ? '' : `${prefix}/skill `
    mode.value = 'message'
    nextTick(() => {
      focusEnd()
      if (!item.skill) onInput()
    })
    return
  }
  if (item.id === 'new') {
    if (canLeaveDraft()) {
      text.value = prefix
      emit('newChat')
    }
    return
  }
  if (taskModeFor(item.id)) {
    if (!checkCommandTarget() || !setMode('task')) return
    selectedCommand.value = { item, agentId: explicitTarget.value ?? undefined }
    text.value = ''
    nextTick(focusEnd)
    return
  }
  if (item.id === 'help') {
    text.value = `${prefix}/`
    onInput()
    nextTick(focusEnd)
    return
  }
  if (item.id === 'skills' || item.id === 'context' || item.id === 'compact' || item.id === 'harness' || item.id === 'model') {
    if (['harness', 'model'].includes(item.id) && !props.canManage) return
    if (item.id !== 'skills' && !checkCommandTarget()) return
    if (item.id === 'skills' && !canLeaveDraft()) return
    if (tools.working.value && item.id !== 'skills') return
    text.value = prefix
    nextTick(focusEnd)
    void tools.run(item.id)
  }
}

async function addAttachments(files: FileList | File[]): Promise<void> {
  if (!canAttach.value) return
  const selected = Array.from(files)
  if (!selected.length) return
  const actor = userStore.user?.id
  const scope = draftScope.value
  const isCurrent = () => !disposed && userStore.user?.id === actor && draftScope.value === scope
  attachmentError.value = ''
  if (selected.length + attachments.value.length > 5) {
    attachmentError.value = t('sessionComposer.slash.fileLimit')
    return
  }
  uploading.value = true
  try {
    for (const file of selected) {
      if (!isCurrent()) break
      try {
        const attachment = await uploadChatAttachment(tools.base, file)
        if (isCurrent()) attachments.value.push(attachment)
      }
      catch (err) {
        if (isCurrent()) attachmentError.value = `${file.name}: ${apiErrorMessage(err)}`
      }
    }
  }
  finally {
    uploading.value = false
    if (isCurrent()) {
      if (attachmentError.value === uploadInProgress()) attachmentError.value = ''
      focus()
    }
  }
}

function handleFiles(event: Event): void {
  const el = event.currentTarget as HTMLInputElement
  if (el.files) void addAttachments(el.files)
  el.value = ''
}

function enterFiles(event: DragEvent): void {
  if (!event.dataTransfer?.types.includes('Files')) return
  event.preventDefault()
  if (canAttach.value) dragging.value = ++dragDepth > 0
}

function leaveFiles(): void {
  dragDepth = Math.max(0, dragDepth - 1)
  dragging.value = dragDepth > 0
}

function dropFiles(event: DragEvent): void {
  if (!event.dataTransfer?.types.includes('Files')) return
  event.preventDefault()
  dragDepth = 0
  dragging.value = false
  void addAttachments(event.dataTransfer.files)
}

function blurInput(): void {
  mentionOpen.value = false
  slashQuery.value = undefined
}

function onKeydown(ev: KeyboardEvent): void {
  if (ev.isComposing || ev.keyCode === 229) return
  if (ev.key === 'Enter' && ev.repeat && !ev.shiftKey && (mode.value === 'message' || ev.ctrlKey || ev.metaKey)) {
    ev.preventDefault()
    return
  }
  if (ev.key === 'Backspace' && selectedCommand.value && !text.value.trim()) {
    ev.preventDefault()
    removeCommand()
    return
  }
  if (slashQuery.value) {
    if (ev.key === 'Escape') {
      ev.preventDefault()
      slashQuery.value = undefined
      return
    }
    const length = slashItems.value.length
    if (length && (ev.key === 'ArrowDown' || ev.key === 'ArrowUp')) {
      ev.preventDefault()
      slashHi.value = (slashHi.value + (ev.key === 'ArrowDown' ? 1 : -1) + length) % length
      return
    }
    const item = slashItems.value[slashHi.value]
    if (item && (ev.key === 'Tab' || (ev.key === 'Enter' && !ev.shiftKey && !ev.metaKey && !ev.ctrlKey))) {
      ev.preventDefault()
      pickCommand(item)
      return
    }
  }
  if (mentionOpen.value && mentionFiltered.value.length) {
    if (ev.key === 'ArrowDown') {
      ev.preventDefault()
      mentionHi.value = (mentionHi.value + 1) % mentionFiltered.value.length
      return
    }
    if (ev.key === 'ArrowUp') {
      ev.preventDefault()
      mentionHi.value = (mentionHi.value - 1 + mentionFiltered.value.length) % mentionFiltered.value.length
      return
    }
    if (ev.key === 'Enter' || ev.key === 'Tab') {
      ev.preventDefault()
      const candidate = mentionFiltered.value[mentionHi.value]
      if (candidate) pick(candidate)
      return
    }
    if (ev.key === 'Escape') {
      mentionOpen.value = false
      return
    }
  }
  if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) {
    ev.preventDefault()
    submit()
    return
  }
  if (ev.key === 'Enter' && !ev.shiftKey && mode.value === 'message') {
    ev.preventDefault()
    submit()
  }
}

function submit(): void {
  if (!canSend.value) return
  const selection = selectedCommand.value
  const args = text.value.trim()
  const recipient = selection?.agentId ?? explicitTarget.value
  const workspaceRefs = workspaceMentions.value.map(({ path, kind }) => ({ path, kind }))
  // An explicitly picked Worker may be removed while this draft is open.
  if (recipient && !activeAgents.value.some(agent => agent.agentId === recipient)) {
    tools.error.value = t('sessionComposer.slash.targetUnavailable', 'The selected recipient is no longer available.')
    return
  }
  if (selection?.item.skill) {
    if (!selection.agentId) {
      tools.error.value = t('sessionComposer.slash.noAgent')
      return
    }
    emit('send', {
      kind: 'message',
      text: skillMessage(selection.item.skill, args),
      targetAgentId: selection.agentId,
      attachmentIds: attachments.value.map(file => file.id),
      ...(workspaceRefs.length ? { workspaceMentions: workspaceRefs } : {}),
      ...(sendWorkspaceContext.value ? { workspaceContext: sendWorkspaceContext.value } : {}),
    })
    return
  }
  const selectedTaskMode = taskModeFor(selection?.item.id)
  if (selectedTaskMode) {
    if (args && canSwitchToTask()) {
      emit('send', { kind: 'task', text: args, taskMode: selectedTaskMode, targetAgentId: selection?.agentId ?? explicitTarget.value ?? undefined, ...(workspaceRefs.length ? { workspaceMentions: workspaceRefs } : {}) })
    }
    return
  }
  const draft = commandDraft.value
  const value = (draft?.body ?? text.value).trim()
  if (value === '/') return
  const label = value.toLowerCase()
  const item = tools.commands.value.find(command => command.label === label)
    ?? tools.entries.value.find(entry => entry.group === 'skills' && entry.label.toLowerCase() === label)
  if (item) {
    pickCommand(item)
    return
  }
  const targetAgentId = recipient ?? undefined
  const taskMatch = /^\/(\S+)(?:\s+([\s\S]+))?$/.exec(value)
  const taskMode = taskModeFor(taskMatch?.[1]?.toLowerCase())
  const skill = /^\/skill(?:\s|$)/i.test(value)
  if ((taskMode || skill) && !checkCommandTarget()) return
  if (taskMode || (mode.value === 'task' && !skill)) {
    const taskText = taskMode ? taskMatch?.[2]?.trim() : text.value.trim()
    if (!taskText || !canSwitchToTask()) return
    slashQuery.value = undefined
    emit('send', { kind: 'task', text: taskText, targetAgentId, taskMode: taskMode ?? 'goal', ...(workspaceRefs.length ? { workspaceMentions: workspaceRefs } : {}) })
    return
  }
  if (skill && !tools.agent.value) {
    tools.error.value = t('sessionComposer.slash.noAgent')
    return
  }
  slashQuery.value = undefined
  // The server parses /skill at the start of the message; the visible @ prefix is routing only.
  emit('send', {
    kind: 'message',
    text: skill ? value : text.value.trim(),
    targetAgentId: skill ? tools.agent.value?.agentId : targetAgentId,
    attachmentIds: attachments.value.map(file => file.id),
    ...(workspaceRefs.length ? { workspaceMentions: workspaceRefs } : {}),
    ...(sendWorkspaceContext.value ? { workspaceContext: sendWorkspaceContext.value } : {}),
  })
}

function canSwitchToTask(): boolean {
  if (!uploading.value && !attachments.value.length) return true
  attachmentError.value = uploading.value ? uploadInProgress() : t('sessionComposer.slash.filesMessageOnly')
  return false
}

function uploadInProgress(): string {
  return t('sessionComposer.slash.uploadInProgress', 'Wait for the attachment upload to finish.')
}

function canLeaveDraft(): boolean {
  // 发送中不允许离开:与频道 composer 同一口径(sendingBeforeLeave),
  // 否则切会话/切频道会丢掉这一条正在投递的消息上下文。
  if (busy.value) {
    message.warning(t('sessionComposer.slash.sendingBeforeLeave'))
    return false
  }
  if (!uploading.value && !attachments.value.length) return true
  attachmentError.value = uploading.value
    ? uploadInProgress()
    : t('sessionComposer.slash.leaveWithFiles', 'Send or remove the attachments before leaving this session.')
  return false
}

function setMode(next: 'message' | 'task'): boolean {
  if (next === 'task' && !canSwitchToTask()) return false
  if (next !== mode.value) selectedCommand.value = undefined
  mode.value = next
  nextTick(focus)
  return true
}

function captureSend(): () => void {
  const clearSentDraft = draft.captureClear({ text: '', selectedCommand: undefined, targetAgent: null, workspaceMentions: [] })
  return () => {
    clearSentDraft()
    if (disposed) return
    mentionOpen.value = false
    slashQuery.value = undefined
    attachments.value = []
    attachmentError.value = ''
    void nextTick(focus)
  }
}

function removeCommand(): void {
  if (!selectedCommand.value || busy.value) return
  if (!selectedCommand.value.item.skill) mode.value = 'message'
  selectedCommand.value = undefined
  tools.error.value = ''
  nextTick(focusEnd)
}

function removeAttachment(id: string): void {
  attachments.value = attachments.value.filter(item => item.id !== id)
  if (!attachments.value.length) attachmentError.value = ''
}

function showSlashMenu(): void {
  if (selectedCommand.value || (text.value.trim() && !slashSearch(commandDraft.value?.body ?? ''))) return
  if (!text.value.trim()) text.value = '/'
  onInput()
  nextTick(focusEnd)
}

function focus(): void {
  ta.value?.focus()
}

function focusEnd(): void {
  focus()
  ta.value?.setSelectionRange(text.value.length, text.value.length)
  autoGrow()
}

defineExpose({ captureSend, focus, canLeaveDraft })
</script>

<template>
  <div class="sc-wrap">
    <div
      class="sc-card"
      :class="{ 'is-disabled': !canPost || closed, 'is-dragging': dragging }"
      @dragenter="enterFiles"
      @dragover="event => { if (event.dataTransfer?.types.includes('Files')) event.preventDefault() }"
      @dragleave="leaveFiles"
      @drop="dropFiles"
    >
      <Transition name="sc-pop">
        <SessionCommandMenu
          v-if="slashQuery !== undefined"
          :id="slashListId"
          :items="slashItems"
          :selected="slashHi"
          :loading="tools.catalogLoading.value"
          :catalog-error="tools.catalogError.value"
          @highlight="slashHi = $event"
          @select="pickCommand"
        />
      </Transition>
      <Transition name="sc-pop">
        <div
          v-if="mentionOpen"
          :id="mentionListId"
          class="sc-mention"
          role="listbox"
          :aria-label="$t('sessionComposer.workspace.picker')"
        >
          <div class="sc-mention-section">
            <div class="sc-mention-head">
              {{ $t('sessionComposer.workspace.files') }}
            </div>
            <div
              v-for="(candidate, index) in fileCandidates"
              :id="`${mentionListId}-${index}`"
              :key="candidate.key"
              class="sc-mention-item"
              role="option"
              :aria-selected="index === mentionHi"
              @mousedown.prevent
              @click="pick(candidate)"
              @mouseenter="mentionHi = index"
            >
              <span
                class="sc-mention-file-icon"
                aria-hidden="true"
              ><span :class="candidate.kind === 'directory' ? 'i-tabler-folder' : 'i-tabler-file-text'" /></span>
              <span class="sc-mention-file-body">
                <span class="sc-mention-name">{{ candidate.name }}</span>
                <span class="sc-mention-sub">{{ candidate.parent || $t('sessionComposer.workspace.root') }}</span>
              </span>
              <span class="sc-mention-kind">{{ candidate.kind === 'directory' ? $t('sessionComposer.workspace.folder') : $t('sessionComposer.workspace.file') }}</span>
            </div>
            <div
              v-if="mentionCatalog.loading.value && !fileCandidates.length"
              class="sc-mention-state"
              role="status"
            >
              {{ $t('sessionComposer.workspace.loading') }}
            </div>
            <div
              v-else-if="mentionCatalog.error.value && !fileCandidates.length"
              class="sc-mention-state is-error"
              role="status"
            >
              {{ $t('sessionComposer.workspace.error') }}
              <button
                type="button"
                @mousedown.prevent
                @click="mentionCatalog.load(true)"
              >
                {{ $t('sessionComposer.workspace.retry') }}
              </button>
            </div>
            <div
              v-else-if="mentionCatalog.loaded.value && !fileCandidates.length"
              class="sc-mention-state"
              role="status"
            >
              {{ mentionCatalog.entries.value.length ? $t('sessionComposer.workspace.noMatch') : $t('sessionComposer.workspace.empty') }}
            </div>
            <div
              v-if="mentionCatalog.truncated.value && fileCandidates.length"
              class="sc-mention-state"
              role="status"
            >
              {{ $t('sessionComposer.workspace.truncated') }}
            </div>
          </div>
          <div
            v-if="memberCandidates.length"
            class="sc-mention-section"
          >
            <div class="sc-mention-head">
              {{ $t('sessionComposer.recipients') }}
            </div>
            <div
              v-for="(candidate, index) in memberCandidates"
              :id="`${mentionListId}-${fileCandidates.length + index}`"
              :key="candidate.key"
              class="sc-mention-item"
              role="option"
              :aria-selected="fileCandidates.length + index === mentionHi"
              @mousedown.prevent
              @click="pick(candidate)"
              @mouseenter="mentionHi = fileCandidates.length + index"
            >
              <span
                class="sc-mention-avatar"
                :class="candidate.kind"
                aria-hidden="true"
              >{{ candidate.name.charAt(0) }}</span>
              <span class="sc-mention-name">{{ candidate.name }}</span>
              <span class="sc-mention-kind">{{ candidate.kind === 'agent' ? 'Agent' : $t('sessionComposer.member') }}</span>
            </div>
          </div>
        </div>
      </Transition>

      <div
        v-if="tools.contextOpen.value"
        class="sc-context"
        aria-live="polite"
      >
        <div class="sc-context-head">
          <strong>{{ $t('sessionComposer.slash.contextTitle') }}</strong>
          <span>{{ tools.agent.value?.name }}</span>
          <button
            type="button"
            class="sc-icon"
            :aria-label="$t('sessionComposer.slash.close')"
            @click="tools.contextOpen.value = false"
          >
            <span
              class="i-tabler-x"
              aria-hidden="true"
            />
          </button>
        </div>
        <div v-if="tools.working.value">
          {{ $t('sessionComposer.slash.contextLoading') }}
        </div>
        <template v-else-if="tools.context.value || !tools.error.value">
          <div v-if="tools.compacted.value">
            {{ $t('sessionComposer.slash.compacted') }}
          </div>
          <div class="sc-context-count">
            <span>{{ tools.contextLabel.value }}</span>
            <span v-if="tools.context.value?.context?.percent != null">{{ Math.round(tools.context.value.context.percent * 100) }}%</span>
          </div>
          <progress
            v-if="tools.context.value?.context?.percent != null"
            :value="tools.context.value.context.percent"
            max="1"
            :aria-label="$t('sessionComposer.slash.contextTitle')"
          />
          <button
            v-if="tools.context.value?.capabilities.compact && canPost && !closed"
            class="sc-action"
            type="button"
            :disabled="tools.context.value.context?.compacting"
            @click="tools.run('compact')"
          >
            {{ $t('sessionComposer.slash.compactAction') }}
          </button>
        </template>
      </div>
      <div
        v-if="showFileContext && fileContext"
        class="sc-context-file"
      >
        <FileContextChip
          :context="fileContext"
          dismissible
          compact
          @dismiss="dismissedContextKey = fileContextKey"
        />
      </div>
      <div
        v-if="workspaceMentions.length"
        class="sc-workspace-refs"
        :aria-label="$t('sessionComposer.workspace.selected')"
      >
        <WorkspacePathBubble
          v-for="mention in workspaceMentions"
          :key="`${mention.kind}:${mention.path}`"
          :mention="mention"
          dismissible
          compact
          :disabled="busy"
          @remove="dropWorkspaceMention(mention.path)"
        />
      </div>
      <div
        v-if="attachments.length"
        class="sc-files"
      >
        <div
          v-for="file in attachments"
          :key="file.id"
          class="sc-file"
        >
          <span
            class="i-tabler-file"
            aria-hidden="true"
          />
          <span :title="file.name">{{ file.name }}</span>
          <button
            type="button"
            class="sc-icon"
            :disabled="busy"
            :aria-label="$t('sessionComposer.slash.removeFile', { name: file.name })"
            @click="removeAttachment(file.id)"
          >
            <span
              class="i-tabler-x"
              aria-hidden="true"
            />
          </button>
        </div>
      </div>
      <p
        v-if="attachmentError || tools.error.value"
        class="sc-error"
        role="alert"
      >
        {{ attachmentError || tools.error.value }}
      </p>
      <SessionCommandChip
        v-if="selectedCommand"
        class="sc-selected-command"
        :item="selectedCommand.item"
        :disabled="busy"
        removable
        @remove="removeCommand"
      />
      <textarea
        ref="ta"
        v-model="text"
        class="sc-input"
        rows="1"
        :maxlength="8000"
        :placeholder="placeholder"
        :disabled="!canPost || closed"
        :aria-label="placeholder"
        aria-autocomplete="list"
        :aria-controls="slashQuery !== undefined ? slashListId : mentionOpen ? mentionListId : undefined"
        :aria-activedescendant="activeSlashId ?? activeMentionId"
        @input="onInput"
        @keydown="onKeydown"
        @blur="blurInput"
      />

      <div
        v-if="recovering && canPost && !closed && text.trim()"
        class="sc-draft-note"
      >
        <span
          class="i-tabler-file-text"
          aria-hidden="true"
        />
        {{ $t('sessionThread.control.draft') }}
      </div>
      <div class="sc-bottom">
        <input
          ref="fileInput"
          type="file"
          multiple
          hidden
          @change="handleFiles"
        >
        <button
          v-if="canPost && !closed"
          type="button"
          class="sc-icon sc-attach"
          :disabled="!canAttach"
          :aria-label="$t('sessionComposer.slash.attach')"
          :title="$t('sessionComposer.slash.attach')"
          @click="fileInput?.click()"
        >
          <span
            :class="uploading ? 'i-tabler-loader-2 spin' : 'i-tabler-paperclip'"
            aria-hidden="true"
          />
        </button>
        <div
          v-if="canPost && !closed"
          class="sc-seg"
          role="group"
          :aria-label="$t('sessionComposer.sendType')"
        >
          <button
            type="button"
            :aria-pressed="mode === 'message'"
            @click="setMode('message')"
          >
            {{ $t('sessionComposer.message') }}
          </button>
          <button
            type="button"
            :aria-pressed="mode === 'task'"
            @click="setMode('task')"
          >
            {{ $t('sessionComposer.task') }}
          </button>
        </div>
        <span
          v-if="canPost && !closed"
          class="sc-hint"
        >{{ hint }}</span>
        <div
          v-if="canPost && !closed"
          class="sc-tools"
        >
          <button
            type="button"
            class="sc-icon"
            :disabled="busy || !!selectedCommand || (!!text.trim() && !slashSearch(commandDraft?.body ?? ''))"
            :aria-label="$t('sessionComposer.slash.commands')"
            :title="$t('sessionComposer.slash.commands')"
            @click="showSlashMenu"
          >
            <span
              class="i-tabler-slash"
              aria-hidden="true"
            />
          </button>
          <button
            type="button"
            class="sc-icon"
            :disabled="!tools.agent.value || tools.working.value"
            :aria-label="$t('sessionComposer.slash.contextTitle')"
            :title="$t('sessionComposer.slash.contextTitle')"
            @click="tools.run('context')"
          >
            <span
              class="i-tabler-chart-donut"
              aria-hidden="true"
            />
          </button>
          <button
            v-if="canManage && tools.agent.value"
            type="button"
            class="sc-action sc-model"
            :aria-label="$t('sessionComposer.slash.runtimeTitle')"
            :title="$t('sessionComposer.slash.runtimeTitle')"
            @click="tools.run('model')"
          >
            <span>{{ tools.runtime.value?.effective.model || tools.runtime.value?.harness || $t('sessionComposer.slash.runtimeTitle') }}</span>
            <span
              class="i-tabler-chevron-down"
              aria-hidden="true"
            />
          </button>
        </div>
        <button
          v-if="canJoin"
          type="button"
          class="sc-join"
          @click="emit('join')"
        >
          <span class="i-tabler-user-plus" />
          {{ $t('sessionComposer.join') }}
        </button>
        <button
          v-else-if="canPost && !closed"
          type="button"
          class="sc-send"
          :disabled="!canSend"
          :aria-busy="busy"
          :aria-label="$t(mode === 'task' ? 'sessionComposer.sendTask' : 'sessionComposer.sendMessage')"
          :title="$t(mode === 'task' ? 'sessionComposer.sendTask' : 'sessionComposer.sendMessage')"
          :aria-keyshortcuts="mode === 'task' ? 'Control+Enter Meta+Enter' : 'Enter'"
          @click="submit"
        >
          <span :class="busy ? 'i-tabler-loader-2 spin' : mode === 'task' ? 'i-tabler-arrow-up-right' : 'i-tabler-arrow-up'" />
        </button>
      </div>
      <div
        v-if="dragging"
        class="sc-drop"
        aria-hidden="true"
      >
        <span class="i-tabler-paperclip" /> {{ $t('sessionComposer.slash.drop') }}
      </div>
    </div>
    <SessionRuntimeEditModal
      v-if="tools.runtime.value && tools.runtimeOpen.value"
      v-model:open="tools.runtimeOpen.value"
      :channel-id="channelId"
      :session-id="sessionId"
      :runtime="tools.runtime.value"
      @saved="tools.runtime.value = $event"
    />
  </div>
</template>

<style scoped>
.sc-wrap {
  container: composer / inline-size;
  flex: 0 0 auto;
  min-width: 0;
  padding: 8px var(--ws-gutter, 16px) max(18px, env(safe-area-inset-bottom));
  background: var(--chat-surface);
}
.sc-draft-note { display: flex; gap: 6px; align-items: center; padding: 4px; font-size: 13px; color: var(--chat-ink-soft); }
.sc-card {
  position: relative;
  width: min(var(--chat-column), 100%);
  padding: 12px 12px 10px;
  margin: 0 auto;
  background: var(--chat-surface);
  border: 1px solid var(--chat-line);
  border-radius: 21px;
  box-shadow: 0 2px 9px color-mix(in srgb, var(--chat-ink) 7%, transparent);
  transition: border-color var(--transition-fast), box-shadow var(--transition-fast);
}
.sc-card:focus-within {
  border-color: color-mix(in srgb, var(--chat-accent) 56%, var(--chat-line));
  box-shadow: 0 0 0 2px var(--chat-accent-soft), 0 4px 16px color-mix(in srgb, var(--chat-ink) 6%, transparent);
}
.sc-card button:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
.sc-card.is-disabled { box-shadow: none; }
.sc-card.is-disabled .sc-bottom:empty { display: none; }
.sc-card.is-dragging { border-color: var(--chat-accent); }
.sc-drop { position: absolute; inset: 0; z-index: 9; display: grid; place-content: center; grid-auto-flow: column; gap: 8px; align-items: center; color: var(--chat-accent); pointer-events: none; background: var(--chat-material); border: 1px dashed var(--chat-accent); border-radius: inherit; }
.sc-tools { display: flex; flex: 0 1 auto; gap: 3px; align-items: center; min-width: 0; margin-inline-start: auto; }
.sc-icon, .sc-action { display: inline-flex; gap: 5px; align-items: center; justify-content: center; min-width: 30px; min-height: 30px; padding: 0 6px; font-size: 13px; color: var(--chat-ink-soft); cursor: pointer; background: transparent; border: 0; border-radius: var(--radius-control); }
.sc-icon:hover:not(:disabled), .sc-action:hover:not(:disabled) { color: var(--chat-ink); background: var(--hover-tint); }
.sc-icon:disabled { opacity: 0.55; cursor: default; }
.sc-attach { flex: 0 0 auto; font-size: 17px; }
.sc-model { min-width: 32px; max-width: min(180px, 28cqi); }
.sc-model span:last-child { flex: none; }
.sc-model span:first-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sc-tools + .sc-send { margin-inline-start: 0; }
.sc-context { display: grid; gap: 7px; min-width: 0; padding: 7px 9px; margin-block-end: 6px; font-size: 13px; color: var(--chat-ink-soft); background: var(--chat-surface-raised); border: 1px solid var(--chat-line); border-radius: var(--radius-control); }
.sc-context-head, .sc-context-count { display: flex; gap: 8px; align-items: center; }
.sc-context-head strong { color: var(--chat-ink); }
.sc-context-head button { margin-inline-start: auto; }
.sc-context-count { justify-content: space-between; }
.sc-context progress { width: 100%; height: 6px; accent-color: var(--chat-accent); }
.sc-context > button { justify-self: start; }
.sc-context-file { display: flex; min-width: 0; margin-block-end: 6px; }
.sc-workspace-refs { display: flex; flex-wrap: wrap; gap: 6px; margin-block-end: 7px; }
.sc-files { display: flex; flex-wrap: wrap; gap: 6px; margin-block-end: 8px; }
.sc-file { display: inline-flex; gap: 5px; align-items: center; max-width: 100%; min-width: 0; padding-inline-start: 7px; font-size: 13px; color: var(--chat-ink); background: var(--chat-surface-raised); border: 1px solid var(--chat-line); border-radius: var(--radius-control); }
.sc-file span[title] { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sc-selected-command { margin: 2px 4px 3px; }
.sc-error { margin: 4px; font-size: 13px; color: var(--tone-danger-dot); }
.sc-seg {
  display: inline-flex;
  flex: none;
  gap: 2px;
  align-items: center;
  padding: 2px;
  background: var(--chat-surface-raised);
  border: 1px solid transparent;
  border-radius: 999px;
}
.sc-seg button {
  height: 28px;
  padding: 0 10px;
  font-size: 13px;
  font-weight: 500;
  color: var(--chat-ink-soft);
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: 999px;
  transition: color var(--transition-fast), background-color var(--transition-fast), transform var(--transition-fast);
}
.sc-seg button:hover { color: var(--chat-ink); background: var(--hover-tint); }
.sc-seg button[aria-pressed='true'] {
  color: var(--chat-accent);
  background: var(--chat-surface);
  box-shadow: var(--ui-control-edge);
}
.sc-seg button:active { transform: scale(0.96); }
.sc-join {
  display: inline-flex;
  gap: 6px;
  align-items: center;
  min-height: 34px;
  padding: 0 11px;
  margin-inline-start: auto;
  font-size: 13px;
  font-weight: 600;
  color: var(--chat-surface);
  cursor: pointer;
  background: var(--chat-accent);
  border: 1px solid var(--chat-accent);
  border-radius: 8px;
}
.sc-join:hover { background: var(--chat-accent-strong); }
.sc-input {
  display: block;
  width: 100%;
  max-height: min(180px, 32dvh);
  min-height: 40px;
  padding: 3px 6px 4px;
  overflow-y: auto;
  font-family: var(--font-body);
  font-size: 16px;
  line-height: 26px;
  color: var(--chat-ink);
  resize: none;
  background: transparent;
  border: 0;
}
.sc-input:focus { outline: none; }
.sc-input::placeholder { color: var(--chat-ink-faint); }
.sc-input:disabled { cursor: not-allowed; }
.sc-bottom {
  display: flex;
  gap: 8px;
  align-items: center;
  padding: 4px 0 0;
}
.sc-hint {
  min-width: 0;
  overflow: hidden;
  font-size: 12px;
  color: var(--chat-ink-faint);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sc-send {
  display: grid;
  flex: 0 0 auto;
  place-items: center;
  width: 36px;
  height: 36px;
  margin-inline-start: auto;
  font-size: 18px;
  color: var(--chat-surface);
  cursor: pointer;
  background: var(--chat-accent);
  border: 0;
  border-radius: 50%;
  transition: transform var(--transition-fast), color var(--transition-fast), background-color var(--transition-fast);
}
.sc-send:hover:not(:disabled) { background: var(--chat-accent-strong); }
.sc-send:active:not(:disabled) { transform: scale(0.94); }
.sc-send:disabled { color: var(--chat-ink-faint); cursor: default; background: var(--chat-surface-raised); }
.sc-mention {
  position: absolute;
  inset-block-end: calc(100% + 8px);
  inset-inline-start: 0;
  z-index: 5;
  width: min(430px, 100%);
  max-height: min(420px, 42dvh);
  padding: 6px;
  overflow-y: auto;
  overscroll-behavior: contain;
  background: var(--chat-material);
  border: 1px solid var(--chat-line-strong);
  border-radius: var(--radius-shell);
  box-shadow: var(--chat-shadow);
  backdrop-filter: var(--ui-material-filter);
}
.sc-mention-section + .sc-mention-section {
  padding-block-start: 4px;
  margin-block-start: 4px;
  border-block-start: 1px solid var(--chat-line);
}
.sc-mention-head {
  padding: 5px 8px 3px;
  font-size: 11px;
  font-weight: 650;
  letter-spacing: 0.04em;
  color: var(--chat-ink-faint);
  text-transform: uppercase;
}
.sc-mention-file-icon {
  display: grid;
  flex: 0 0 auto;
  place-items: center;
  width: 28px;
  height: 28px;
  font-size: 15px;
  color: var(--chat-accent);
  background: var(--chat-accent-soft);
  border: 1px solid var(--chat-line);
  border-radius: 9px;
}
.sc-mention-file-body {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}
.sc-mention-file-body .sc-mention-name { flex: none; font-weight: 600; }
.sc-mention-sub {
  overflow: hidden;
  font: 11px/1.3 var(--font-mono);
  color: var(--chat-ink-faint);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sc-mention-state {
  display: flex;
  gap: 6px;
  align-items: center;
  justify-content: center;
  padding: 10px 8px;
  font-size: 12.5px;
  color: var(--chat-ink-soft);
  text-align: center;
}
.sc-mention-state.is-error { color: var(--tone-danger-dot); }
.sc-mention-state button {
  padding: 2px 8px;
  font-size: 12px;
  color: var(--chat-accent);
  cursor: pointer;
  background: var(--chat-surface-raised);
  border: 1px solid var(--chat-line);
  border-radius: 7px;
}
.sc-mention-state button:hover { background: var(--hover-tint); }
.sc-mention-item {
  display: flex;
  gap: 8px;
  align-items: center;
  width: 100%;
  min-height: 34px;
  padding: 6px 8px;
  font-size: 13px;
  color: var(--chat-ink);
  cursor: pointer;
  border-radius: var(--radius-control);
}
.sc-mention-item[aria-selected='true'] { color: var(--chat-accent); background: var(--chat-accent-soft); }
.sc-mention-avatar {
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  font-size: 9px;
  font-weight: 650;
  color: var(--chat-surface);
  background: var(--chat-ink-faint);
  border-radius: 50%;
}
.sc-mention-avatar.agent { background: var(--chat-ink-soft); }
.sc-mention-name { flex: 1 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sc-mention-kind { font-size: 12px; color: var(--chat-ink-faint); }
.spin { animation: spin 1s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
@media (max-width: 760px) {
  .sc-wrap { padding: 6px var(--ws-gutter, 12px) calc(8px + env(safe-area-inset-bottom)); }
}
@container composer (max-width: 600px) {
  .sc-card { padding: 9px 10px 8px; border-radius: 18px; }
  .sc-hint { display: none; }
  .sc-bottom { gap: 4px; }
  .sc-seg button { padding: 0 8px; }
  .sc-input { padding-inline: 4px; }
}
@container composer (max-width: 350px) {
  .sc-bottom { flex-wrap: wrap; }
  .sc-tools { order: 1; flex: 1 0 100%; flex-wrap: wrap; }
  .sc-model { max-width: 54cqi; }
  .sc-tools + .sc-send { margin-inline-start: auto; }
}
@media (pointer: coarse) {
  .sc-send { width: 44px; height: 44px; }
  .sc-icon, .sc-action { min-width: 44px; min-height: 44px; }
  .sc-seg button, .sc-mention-item, .sc-join { min-height: 44px; }
  @container composer (max-width: 430px) {
    .sc-bottom { flex-wrap: wrap; }
    .sc-tools { order: 1; flex: 1 0 100%; flex-wrap: wrap; }
    .sc-model { max-width: 54cqi; }
    .sc-tools + .sc-send { margin-inline-start: auto; }
  }
}
@media (prefers-reduced-motion: no-preference) {
  .sc-pop-enter-active,
  .sc-pop-leave-active { transition: opacity var(--transition-fast), transform var(--transition-fast); }
  .sc-pop-enter-from,
  .sc-pop-leave-to { opacity: 0; transform: translateY(6px); }
}
@media (prefers-reduced-motion: reduce) {
  .sc-card, .sc-send, .sc-seg button { transition: none; }
  .sc-send:active:not(:disabled), .sc-seg button:active { transform: none; }
  .spin { animation: none; }
}
</style>
