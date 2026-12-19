<script setup lang="ts">
/**
 * Composer(底部输入区,open-tag composer 声部 + HITL 人类控制面):
 *  - 浮起输入卡(inset hairline + 柔和投影)+ 底部工具行 + 墨色药丸发送;
 *  - **群聊模式(默认,主计划 §2)**:发送走唯一入站口
 *    POST /channels/:id/chat/messages { text, mentions, replyToId, clientMessageId };
 *    路由 = 服务端重新解析文本后的 agent mention 集合 —— **没有 @Agent 就是 0 次执行**,
 *    绝不回落到"默认 Leader"(旧实现里 toAgentId 缺省即 lead,一句普通聊天会静默派单);
 *  - 任务/消息模式(owner 显式直发,保留原语义):@ 某成员 → 任务直发该成员 /
 *    消息发往该成员;无 @ 缺省 lead(任务走 lead 调度,消息发 lead);
 *  - @提及自动补全:候选同时包含 **Agent 与 active 人类成员**(稳定 ID 寻址,
 *    不靠昵称匹配 —— 昵称只在文本里给人看,mentions 数组由候选名精确回解);
 *  - 引用/回复:时间线「回复」→ 顶部"回复 <sender>"chip → replyToId;
 *  - clientMessageId 每次发送生成,重试同一份内容时保持不变(服务端据此幂等),
 *    内容变了就换新 key(否则服务端会原样返回上一条旧消息)。
 * 结构:菜单/回复 chip/状态行/工具行已拆到 workshop/composer/* 子组件,
 * @提及状态机拆到 composables/workshop/useComposerMentions.ts —— 这里仍是唯一状态持有者。
 */
import { message } from 'ant-design-vue'
import { useWorkshopApi } from '@/app/composables/workshop/useWorkshopApi'
import { useComposerBus } from '@/app/composables/workshop/useComposerBus'
import { useEntitiesStore } from '@/app/stores/workshop/entities'
import { useUserStore } from '@/app/stores/workshop/user'
import { useChatStore, chatErrorCode, chatErrorMessage } from '@/app/stores/workshop/chat'
import { useComposerMentions, type ComposerMode, type MentionCandidate } from '@/app/composables/workshop/useComposerMentions'
import { useWorkProjects } from '@/app/composables/workshop/useWorkProjects'
import { chatDraftKey, moveChatDraftScope, requestChatDraftFocus, useScopedChatDraft } from '@/app/composables/workshop/useScopedChatDraft'
import { sessionComposerPath, sessionSkillItems, uploadChatAttachment, useComposerSkillCatalog } from '@/app/composables/workshop/useSessionComposerTools'
import WorkProjectPicker from '@/app/components/workshop/WorkProjectPicker.vue'
import FileContextChip from '@/app/components/workshop/ide/FileContextChip.vue'
import WorkspacePathBubble from '@/app/components/workshop/session-chat/WorkspacePathBubble.vue'
import { useWorkspaceMentionCatalog } from '@/app/composables/workshop/useWorkspaceMentionCatalog'
import {
  findWorkspaceMentionToken,
  mergeWorkspaceMention,
  removeWorkspaceMentionToken,
  withoutWorkspaceMention,
  workspaceMentionParent,
  type WorkspaceMentionRef,
  type WorkspaceMentionSource,
} from '@/app/composables/workshop/workspace-mentions'
import { workspaceContextOf, type IdeFileContext, type IdeWorkspaceContext } from '@/app/composables/workshop/ide-types'
import ComposerToolbar from '@/app/components/workshop/composer/ComposerToolbar.vue'
import MentionMenu from '@/app/components/workshop/composer/MentionMenu.vue'
import ReplyChip from '@/app/components/workshop/composer/ReplyChip.vue'
import StatusChip from '@/app/components/workshop/composer/StatusChip.vue'
import SessionCommandMenu from '@/app/components/workshop/session-chat/SessionCommandMenu.vue'
import SessionCommandChip from '@/app/components/workshop/session-chat/SessionCommandChip.vue'
import { filterCommands, skillMessage, slashSearch, type CommandItem } from '@/app/utils/session-commands'
import type { AepChatMention } from '#shared/workshop-protocol'

const { t, locale } = useI18n()

const props = defineProps<{ channelId: string, fileContext?: IdeFileContext | null }>()
const workProjectId = defineModel<string | null>('workProjectId', { default: null })
const emit = defineEmits<{
  (e: 'submitted'): void
  /** 未选中会话时发给 Agent：服务端已建会话并落首条，页面据此选中新会话 */
  (e: 'session-started', payload: { sessionId: string, kind: 'chat' | 'message' | 'task', toAgentName?: string }): void
}>()
const api = useWorkshopApi()
const entities = useEntitiesStore()
const userStore = useUserStore()
const chat = useChatStore()

const route = useRoute()
const nuxtApp = useNuxtApp()
const composerScope = (sessionId?: string) => chatDraftKey({
  userId: userStore.user?.id,
  path: route.path,
  workspaceId: route.params.wsId,
  channelId: props.channelId,
  sessionId,
  workProjectId: workProjectId.value,
})
/** 会话请求体随带的 Workspace(路由作用域);服务端用于会话绑定,忽略也无害 */
const workspaceScope = (): string | undefined => typeof route.params.wsId === 'string' && route.params.wsId ? route.params.wsId : undefined
const draftScope = computed(() => composerScope())
const draft = useScopedChatDraft(nuxtApp, draftScope, {
  text: '',
  mode: 'chat' as ComposerMode,
  userPickedMode: false,
  toAgentId: '',
  taskMode: 'goal' as 'goal' | 'loop' | 'pipeline',
  loopIntervalSeconds: 60 as number | null,
  loopMaxIterations: null as number | null,
  budgetMinutes: null as number | null,
  selectedCommand: undefined as { item: CommandItem, agentId?: string } | undefined,
  workspaceMentions: [] as WorkspaceMentionRef[],
})
const mode = draft.field('mode')
/** 用户手动选过模式后不再自动切换(避免异步权限到达把界面从手里抢走) */
const userPickedMode = draft.field('userPickedMode')
const input = draft.field('text')
const selectedCommand = draft.field('selectedCommand')
const workspaceMentions = draft.field('workspaceMentions')
const workspaceMentionCatalog = useWorkspaceMentionCatalog(computed<WorkspaceMentionSource | null>(() => (
  workProjectId.value ? { kind: 'work-project', projectId: workProjectId.value } : null
)))
watch(() => workProjectId.value, (id) => {
  if (id) void workspaceMentionCatalog.load(true)
}, { immediate: true })

const dismissedContextKey = ref('')
const fileContextKey = computed(() => props.fileContext ? `${props.fileContext.sourceKey}:${props.fileContext.path}` : '')
watch(() => props.fileContext?.path, () => {
  dismissedContextKey.value = ''
})
const showFileContext = computed(() => !!props.fileContext && mode.value === 'chat'
  && dismissedContextKey.value !== fileContextKey.value)
const sendWorkspaceContext = computed(() => showFileContext.value ? workspaceContextOf(props.fileContext) : undefined)

/** 当前频道能力(服务端单一事实源;未加载时为 null) */
const perms = computed(() => chat.permissions[props.channelId] ?? null)
const canPost = computed(() => perms.value?.canPost === true)
const canManage = computed(() => perms.value?.canManage === true)
/** 我已是成员(owner 视为成员) */
const isMember = computed(() => perms.value?.isMember === true)

// ===== 新会话工作目录（用户选择；首条消息建会话时绑定） =====
const { items: workProjects, loaded: workProjectsLoaded, refresh: refreshWorkProjects } = useWorkProjects()
const projectPickerOpen = ref(false)
const selectedWorkProject = computed(() => workProjects.value.find(p => p.id === workProjectId.value) ?? null)
const projectLabels = computed(() => locale.value.startsWith('zh')
  ? { choose: '选择工作目录', none: '不在项目中工作', change: '更换工作目录' }
  : { choose: 'Choose work directory', none: 'Work outside a project', change: 'Change work directory' })
watch(isMember, (member) => {
  if (member) void refreshWorkProjects()
}, { immediate: true })
// A saved selection can outlive a deleted project; clear it once the owner list is authoritative.
watch([workProjects, workProjectsLoaded], ([list, loaded]) => {
  if (loaded && workProjectId.value && !list.some(project => project.id === workProjectId.value)) workProjectId.value = null
})
function onProjectSelected(project: { id: string } | null) {
  if (!canLeaveDraft()) return
  const previousScope = draftScope.value
  workProjectId.value = project?.id ?? null
  const nextScope = composerScope()
  if (previousScope && previousScope !== nextScope) {
    // 作用域键含 workProjectId:把已输入的文本与 @/skill/task 意图迁到新作用域,
    // 否则换项目的一瞬间可见文本就"消失"(textarea 被重键后读回空草稿)。
    moveChatDraftScope(nuxtApp, previousScope, nextScope, nextScope)
    // 旧作用域就此抛弃:排队文件(持有 File 句柄)与幂等 key 一并丢弃,附件不随行。
    firstMessageDrafts.delete(previousScope)
    pendingSends.delete(previousScope)
  }
}

// ===== 频道切换:拉权限(非成员也可调用)+ 名册(非成员 403 → 静默空名册) =====
watch(() => props.channelId, (cid) => {
  if (!cid) return
  void chat.loadPermissions(cid)
  void chat.loadMembers(cid)
}, { immediate: true })

/**
 * 默认模式：会话驱动下「对话」永远是主入口（会话独立于频道群聊开关）；
 * 非频道成员默认 task 由服务端明确拒绝，避免给出必然失败的死入口。
 */
watch([draftScope, isMember], ([, member]) => {
  if (userPickedMode.value || selectedCommand.value) return
  // 输入框已有草稿时不抢模式：权限晚到时静默改写 placeholder 与发送语义
  if (input.value.trim().length > 0) return
  mode.value = member ? 'chat' : 'task'
}, { immediate: true })

/** 工具行模式按钮:切换模式并锁定(不再被 canPost 自动改写) */
const pickMode = (m: ComposerMode): void => {
  if (sendLoading.value) return
  mode.value = m
  userPickedMode.value = true
}

// ===== 引用总线:块工具条「引用到输入框」→ 以 `> ` 前缀注入并聚焦 =====
const { quoteText, draftText } = useComposerBus()
const taEl = ref<HTMLTextAreaElement | null>(null)
let textareaScope: string | undefined
watch(taEl, () => {
  textareaScope = draftScope.value
}, { flush: 'sync' })
// An IME can emit a final input as its old textarea is being replaced.
function blockStaleInput(event: Event): void {
  if (event.currentTarget !== taEl.value || textareaScope !== draftScope.value) event.stopImmediatePropagation()
}
function focusDraft(scope: string): void {
  void nextTick(() => {
    if (draftScope.value === scope) taEl.value?.focus()
  })
}
// Consume the bus action in its originating scope, not after a queued navigation.
watch(quoteText, (text) => {
  if (!text) return
  const scope = draftScope.value
  quoteText.value = null
  if (!scope) return
  const quoted = text.trim().split('\n').map(l => `> ${l}`).join('\n')
  input.value = input.value ? `${input.value}\n\n${quoted}\n\n` : `${quoted}\n\n`
  focusDraft(scope)
}, { flush: 'sync' })
// 空态建议卡:直接带入完整 prompt(不自动发送;人仍可改)
watch(draftText, (text) => {
  if (!text) return
  const scope = draftScope.value
  draftText.value = null
  if (!scope) return
  input.value = text
  focusDraft(scope)
}, { flush: 'sync' })

const taskMode = draft.field('taskMode')
/** loop 间隔秒(留空由下方校验拦截) */
const loopIntervalSeconds = draft.field('loopIntervalSeconds')
/** 留空 = 不限次数 */
const loopMaxIterations = draft.field('loopMaxIterations')
/** antd InputNumber 模型用 undefined 表示空值;内部状态统一用 null 便于校验 */
const loopIntervalModel = computed<number | undefined>({
  get: () => loopIntervalSeconds.value ?? undefined,
  set: (v) => { loopIntervalSeconds.value = v ?? null },
})
const loopMaxIterationsModel = computed<number | undefined>({
  get: () => loopMaxIterations.value ?? undefined,
  set: (v) => { loopMaxIterations.value = v ?? null },
})
/** 根任务执行预算（分钟；留空沿用系统默认 60min） */
const budgetMinutes = draft.field('budgetMinutes')
const budgetMinutesModel = computed<number | undefined>({
  get: () => budgetMinutes.value ?? undefined,
  set: (v) => { budgetMinutes.value = v ?? null },
})
const sendLoading = ref(false)

// The channel stream also carries clones from open sessions.
const agents = computed(() => (entities.agents[props.channelId] ?? [])
  .filter(agent => !agent.sessionId && agent.enabled === 1 && !agent.name.includes('·session·')))
const workersAndLead = computed(() => agents.value)
/** 统一 HITL 目标(任务/消息共用):缺省 lead;@ 提及或下拉选择切换 */
const leadAgentId = computed(() =>
  agents.value.find(a => a.role === 'lead')?.agentId ?? agents.value[0]?.agentId ?? '')
const pickedTarget = draft.field('toAgentId')
const toAgentId = computed({
  get: () => agents.value.some(agent => agent.agentId === pickedTarget.value) ? pickedTarget.value : leadAgentId.value,
  set: (id: string) => { pickedTarget.value = id },
})
const priority = ref<'task' | 'immediate'>('immediate')
const requireReply = ref(false)

// ===== @提及候选(Agent ∪ active 人类成员;键 = 稳定 ID,不是昵称) =====
const mentionCandidates = computed<MentionCandidate[]>(() => {
  const out: MentionCandidate[] = []
  for (const a of workersAndLead.value) {
    out.push({ key: `agent:${a.agentId}`, type: 'agent', id: a.agentId, name: a.name, role: a.role, state: a.state })
  }
  const selfId = userStore.user?.id
  for (const m of chat.members[props.channelId] ?? []) {
    if (m.status !== 'active') continue
    if (selfId && m.userId === selfId) continue // 不给自己 @(服务端也不会给自己发通知)
    out.push({
      key: `user:${m.userId}`,
      type: 'user',
      id: m.userId,
      name: m.displayName || m.userId.slice(0, 8),
      role: m.role === 'owner' ? 'owner' : 'member',
    })
  }
  if (workProjectId.value) {
    for (const entry of workspaceMentionCatalog.entries.value) {
      out.push({
        key: `f:${entry.kind}:${entry.path}`,
        type: entry.kind,
        id: entry.path,
        name: entry.name,
        role: entry.kind,
        kind: entry.kind,
        path: entry.path,
        parent: workspaceMentionParent(entry.path),
      })
    }
  }
  return out
})

function pickWorkspaceMention(candidate: MentionCandidate): void {
  if (!candidate.path || (candidate.kind !== 'file' && candidate.kind !== 'directory')) return
  const picked = mergeWorkspaceMention(workspaceMentions.value, { path: candidate.path, kind: candidate.kind })
  workspaceMentions.value = picked.list
  if (picked.limitReached) message.warning(t('sessionComposer.workspace.limit'))
  const caret = taEl.value?.selectionStart ?? input.value.length
  const token = findWorkspaceMentionToken(input.value, caret)
  if (!token) return
  const next = removeWorkspaceMentionToken(input.value, token.start, caret)
  input.value = next.text
  nextTick(() => {
    taEl.value?.focus()
    taEl.value?.setSelectionRange(next.caret, next.caret)
    autoGrow()
  })
}

function dropWorkspaceMention(path: string): void {
  workspaceMentions.value = withoutWorkspaceMention(workspaceMentions.value, path)
}

// @提及自动补全(状态机 + 候选过滤)见 useComposerMentions;此处只注入依赖
const {
  mentionOpen,
  mentionHi,
  mentionFiltered,
  detectMention,
  pickMention,
  onMentionKeydown,
  parseMentions,
} = useComposerMentions({ input, mentionCandidates, mode, toAgentId, onPickWorkspace: pickWorkspaceMention })
watch(mentionOpen, (open) => {
  if (open) void workspaceMentionCatalog.load()
})

/** 当前文本将要触发的 Agent(0 = 纯群聊,无任何 Agent 执行) */
const draftAgentMentions = computed(() => (mode.value === 'chat' ? parseMentions(input.value).filter(m => m.type === 'agent') : []))
const draftUserMentions = computed(() => (mode.value === 'chat' ? parseMentions(input.value).filter(m => m.type === 'user') : []))

// ===== 回复目标(ChatTimeline「回复」→ chat store → 此处 chip) =====
const replyTarget = computed(() =>
  chat.replyTarget && chat.replyTarget.channelId === props.channelId ? chat.replyTarget : null)
watch(() => chat.replyTarget, (r) => {
  const scope = draftScope.value
  if (!r || r !== replyTarget.value || !scope) return
  // 回复群聊消息 = 群聊语义:自动切到群聊模式(引用链只有群聊入站口支持)
  if (canPost.value) mode.value = 'chat'
  focusDraft(scope)
})

// ===== clientMessageId:同一份内容重试保持同一个 key =====
interface PendingSend { clientMessageId: string, fingerprint: string }
const pendingSends = new Map<string, PendingSend>()
const newClientMessageId = (): string => {
  const c = globalThis.crypto as Crypto | undefined
  if (c && typeof c.randomUUID === 'function') return c.randomUUID()
  return `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}
const fingerprintOf = (text: string, replyToId: string | null, mentions: AepChatMention[]): string =>
  JSON.stringify([text, replyToId, mentions.map(m => `${m.type}:${m.id}`).sort()])

// Files and uploaded IDs stay local and never enter the shared text draft store.
interface DraftAttachment { key: string, file: File, uploadedId?: string }
interface FirstMessageDraft { files: DraftAttachment[], sessionId?: string, pending?: PendingSend }
const firstMessageDrafts = reactive(new Map<string, FirstMessageDraft>())
/** 排队文件持有 File 句柄、pendingSends 无限累积:按最近写入保留有限个作用域(当前作用域不淘汰) */
const SCOPE_CACHE_CAP = 6
function trimScopeCache<T>(cache: Map<string, T>, activeScope: string | undefined): void {
  let guard = cache.size
  while (cache.size > SCOPE_CACHE_CAP && guard-- > 0) {
    const oldest = cache.keys().next().value as string
    if (oldest === activeScope) break
    cache.delete(oldest)
  }
}
const currentFileDraft = computed(() => draftScope.value ? firstMessageDrafts.get(draftScope.value) : undefined)
const queuedFiles = computed(() => currentFileDraft.value?.files ?? [])
const fileInput = ref<HTMLInputElement | null>(null)
const dragActive = ref(false)
const hasSessionAccess = computed(() => !!(perms.value?.isMember || perms.value?.isOwner || perms.value?.isAdmin))
const canAttach = computed(() => !!draftScope.value && hasSessionAccess.value && mode.value !== 'task')
// ComposerToolbar uses this prop only to test whether the draft is empty.
const toolbarInput = computed(() => input.value.trim() || selectedCommand.value?.item.skill?.name || (canAttach.value ? queuedFiles.value[0]?.file.name ?? '' : ''))

function canLeaveDraft(): boolean {
  if (sendLoading.value) {
    message.warning(t('sessionComposer.slash.sendingBeforeLeave'))
    return false
  }
  if (!queuedFiles.value.length) return true
  message.warning(t('sessionComposer.slash.leaveWithFiles'))
  return false
}

defineExpose({ canLeaveDraft })

function addFiles(files: FileList | null | undefined): void {
  const scope = draftScope.value
  if (!scope || !files?.length || !canAttach.value || sendLoading.value) return
  if (queuedFiles.value.length + files.length > 5) {
    message.warning(t('sessionComposer.slash.fileLimit'))
    return
  }
  if (!firstMessageDrafts.has(scope)) firstMessageDrafts.set(scope, { files: [] })
  for (const file of Array.from(files)) firstMessageDrafts.get(scope)!.files.push({ key: newClientMessageId(), file })
  trimScopeCache(firstMessageDrafts, scope)
  trimScopeCache(pendingSends, scope)
}

function onFilesSelected(event: Event): void {
  const el = event.currentTarget as HTMLInputElement
  if (el !== fileInput.value) return
  addFiles(el.files)
  el.value = ''
}

function onDragOver(event: DragEvent): void {
  const transfer = event.dataTransfer
  if (!transfer?.types.includes('Files')) return
  event.preventDefault()
  dragActive.value = canAttach.value && !sendLoading.value
  transfer.dropEffect = dragActive.value ? 'copy' : 'none'
}

function onDragLeave(event: DragEvent): void {
  if (!(event.currentTarget as HTMLElement).contains(event.relatedTarget as Node | null)) dragActive.value = false
}

function onFilesDropped(event: DragEvent): void {
  dragActive.value = false
  if (!event.dataTransfer?.files.length && !event.dataTransfer?.types.includes('Files')) return
  event.preventDefault()
  addFiles(event.dataTransfer?.files)
}

function removeFile(key: string): void {
  const fileDraft = currentFileDraft.value
  if (fileDraft && !sendLoading.value) fileDraft.files = fileDraft.files.filter(file => file.key !== key)
}

const firstMessageCommands = ['new', 'task', 'goal', 'loop', 'workflow', 'skill', 'skills', 'help'] as const
const taskCommandModes = new Map<string, typeof taskMode.value>([
  ['task', 'goal'], ['goal', 'goal'], ['loop', 'loop'], ['workflow', 'pipeline'],
])
const inputFocused = ref(false)
const slashDismissed = ref(false)
const slashSelected = ref(0)
const slashMenuId = useId()
const slashDraft = computed(() => {
  const body = input.value.trimStart()
  if (body.startsWith('/')) return { body, prefix: '', agentId: undefined }
  const match = /^(@[^\n]+?[ \t]+)(\/.*)$/.exec(body)
  if (!match) return
  const name = match[1]!.slice(1).trim().toLowerCase()
  const agentsForDraft = agents.value.filter(agent => !agent.sessionId && agent.enabled !== 0 && agent.name.toLowerCase() === name)
  return { body: match[2]!, prefix: match[1]!, agentId: agentsForDraft.length === 1 ? agentsForDraft[0]!.agentId : undefined }
})
const catalogTarget = computed(() => {
  const draft = slashDraft.value
  if (draft?.prefix) return draft.agentId
  return agents.value.find(agent => !agent.sessionId && agent.enabled !== 0 && agent.role === 'lead')?.agentId
})
const catalog = useComposerSkillCatalog(computed(() => `/api/workshop/channels/${encodeURIComponent(props.channelId)}/sessions`), catalogTarget)
const slashQuery = computed(() => selectedCommand.value ? undefined : slashSearch(slashDraft.value?.body ?? ''))
const canUseSlash = computed(() => hasSessionAccess.value && mode.value === 'chat' && !sendLoading.value && !selectedCommand.value)
const slashOpen = computed(() => canUseSlash.value && inputFocused.value && !slashDismissed.value && slashQuery.value !== undefined)
const slashItems = computed(() => filterCommands([
  ...firstMessageCommands.map((id): CommandItem => ({ id, label: `/${id}`, description: t(`sessionComposer.slash.command.${id}`), group: 'commands' })),
  ...sessionSkillItems(catalog.skills.value),
], slashQuery.value))
watch([slashOpen, catalogTarget, () => props.channelId], ([open]) => {
  if (open) void catalog.load()
})
watch(slashItems, (items) => {
  if (slashSelected.value >= items.length) slashSelected.value = 0
})
watch([mode, taskMode], ([nextMode, nextTaskMode]) => {
  const item = selectedCommand.value?.item
  if (item && (item.skill ? nextMode !== 'chat' : nextMode !== 'task' || nextTaskMode !== taskCommandModes.get(item.id))) {
    selectedCommand.value = undefined
  }
}, { flush: 'sync' })
watch(input, () => {
  slashDismissed.value = false
  slashSelected.value = 0
}, { flush: 'sync' })

function showSlashMenu(): void {
  if (!canUseSlash.value || (input.value.trim() && slashQuery.value === undefined)) return
  if (!input.value.trim()) input.value = '/'
  slashDismissed.value = false
  nextTick(focusEnd)
}

function focusEnd(): void {
  taEl.value?.focus()
  taEl.value?.setSelectionRange(input.value.length, input.value.length)
}

function removeSlashCommand(): void {
  if (sendLoading.value || !selectedCommand.value) return
  if (!selectedCommand.value.item.skill) pickMode('chat')
  selectedCommand.value = undefined
  nextTick(focusEnd)
}

function pickSlashCommand(item: CommandItem): void {
  const draft = slashDraft.value
  if (item.id === 'help') {
    input.value = `${draft?.prefix ?? ''}/`
    slashDismissed.value = false
    nextTick(focusEnd)
    return
  }
  if (item.skill || item.id === 'skill') {
    if (!catalogTarget.value) {
      message.warning(t('sessionComposer.slash.targetUnavailable'))
      return
    }
    if (item.skill) selectedCommand.value = { item, agentId: catalogTarget.value }
    input.value = item.skill ? '' : `${draft?.prefix ?? ''}/skill `
    nextTick(focusEnd)
    return
  }
  const nextTaskMode = taskCommandModes.get(item.id)
  if (nextTaskMode) {
    if (queuedFiles.value.length) {
      message.warning(t('sessionComposer.slash.filesMessageOnly'))
      return
    }
    if (draft?.prefix && !draft.agentId) {
      message.warning(t('sessionComposer.slash.targetUnavailable'))
      return
    }
    if (draft?.agentId) toAgentId.value = draft.agentId
    taskMode.value = nextTaskMode
    pickMode('task')
    selectedCommand.value = { item }
    input.value = ''
    nextTick(focusEnd)
    return
  }
  input.value = item.label
  slashDismissed.value = true
  void send()
}

let disposed = false
onBeforeUnmount(() => {
  disposed = true
})

// Reset only transient UI. Draft text and submit intent are already scoped.
let scopeRevision = 0
watch(draftScope, () => {
  ++scopeRevision
  inputFocused.value = false
  mentionOpen.value = false
  dragActive.value = false
  slashDismissed.value = true
  projectPickerOpen.value = false
}, { flush: 'sync' })

/** 任务模式:首行=标题,其余=描述(与聊天输入习惯兼容) */
const parseTitleDesc = (): { title: string, description?: string } => {
  const [first, ...rest] = input.value.trim().split('\n')
  return { title: (first ?? '').slice(0, 120), description: rest.join('\n').trim() || undefined }
}

/** 会话标题候选：首行截断（服务端还会再截 60 字） */
const firstLine = (text: string): string => (text.trim().split('\n')[0] ?? '').slice(0, 60)

// The direct create endpoint requires a product even when there is only one binding.
// Match /sessions/start: auto-select the sole binding, never guess among several.
async function createDraftSession(channelId: string, workProjectId: string | undefined, checkAccount: () => void, title?: string): Promise<string> {
  try {
    return (await api.createChannelSession(channelId, { title, workProjectId })).data!.sessionId
  }
  catch (error) {
    if (chatErrorCode(error) !== 'SESSION_PRODUCT_REQUIRED') throw error
    checkAccount()
    const products = (await api.getChannelProducts(channelId)).data?.productIds
    if (products?.length !== 1 || !products[0]) throw error
    checkAccount()
    return (await api.createChannelSession(channelId, { title, productId: products[0], workProjectId })).data!.sessionId
  }
}

async function sendFirstMessage(channelId: string, draft: FirstMessageDraft, createSession: (title?: string) => Promise<string>, checkAccount: () => void, text: string, target?: string, title?: string, workspaceContext?: IdeWorkspaceContext, workspaceMentions?: WorkspaceMentionRef[]) {
  const sessionId = draft.sessionId ??= await createSession(title || firstLine(text) || undefined)
  const base = sessionComposerPath(channelId, sessionId)
  const attachmentIds: string[] = []
  // Store each successful upload before continuing. A failed upload or send leaves the draft intact.
  for (const item of draft.files) {
    checkAccount()
    item.uploadedId ??= (await uploadChatAttachment(base, item.file)).id
    attachmentIds.push(item.uploadedId)
  }
  checkAccount()
  const fingerprint = JSON.stringify([text, target, attachmentIds, workspaceContext ?? null, workspaceMentions ?? null])
  if (draft.pending?.fingerprint !== fingerprint) draft.pending = { fingerprint, clientMessageId: newClientMessageId() }
  const result = await api.sendSessionMessage(channelId, sessionId, {
    text,
    toAgentId: target,
    clientMessageId: draft.pending.clientMessageId,
    attachmentIds,
    ...(workspaceContext ? { workspaceContext } : {}),
    ...(workspaceMentions?.length ? { workspaceMentions } : {}),
    workspaceId: workspaceScope(),
  })
  return { sessionId, toAgentName: result.data?.toAgentName }
}

async function send(): Promise<void> {
  const scope = draftScope.value
  const userId = userStore.user?.id
  if (!scope || !userId) return
  const channelId = props.channelId
  const rawInput = input.value
  const selection = selectedCommand.value
  const invocation = selection?.item.skill
  const text = invocation ? skillMessage(invocation, rawInput.trim()) : rawInput.trim()
  const title = invocation ? `/skill ${invocation.name}` : firstLine(text)
  const workspaceContext = sendWorkspaceContext.value
  const workspaceRefs = workspaceMentions.value.length
    ? workspaceMentions.value.map(({ path, kind }) => ({ path, kind }))
    : undefined
  const sendMode = mode.value
  const fileDraft = currentFileDraft.value
  const hasFiles = !!fileDraft?.files.length
  const isNewCommand = sendMode === 'chat' && text.toLowerCase() === '/new'
  if (invocation && !agents.value.some(agent => agent.agentId === selection?.agentId && !agent.sessionId && agent.enabled !== 0)) {
    message.warning(t('sessionComposer.slash.targetUnavailable'))
    return
  }
  const isSkillsCommand = sendMode === 'chat' && text.toLowerCase() === '/skills'
  const isAttachmentSend = !!fileDraft && sendMode !== 'task' && (hasFiles || !!fileDraft.sessionId)
  if (sendLoading.value || (!text && !hasFiles) || (sendMode === 'chat' && text === '/')) return
  if ((perms.value || isNewCommand || isSkillsCommand || isAttachmentSend) && !hasSessionAccess.value) return
  if (isSkillsCommand) {
    if (!canLeaveDraft()) return
    input.value = ''
    await navigateTo({ path: '/settings', query: { tab: 'skills' } })
    return
  }
  if (hasFiles && (sendMode === 'task' || isNewCommand)) {
    message.warning(t(isNewCommand ? 'sessionComposer.slash.newWithFiles' : 'sessionComposer.slash.filesMessageOnly'))
    return
  }
  if (sendMode === 'message' && !toAgentId.value) {
    message.warning(t('composer.k1bw65is016'))
    return
  }
  const sentFromRevision = scopeRevision
  const isCurrent = (): boolean => !disposed && scopeRevision === sentFromRevision
  const clearSent = draft.captureClear({ text: '', selectedCommand: undefined, workspaceMentions: [], ...(sendMode !== 'chat' ? { toAgentId: '' } : {}) })
  const projectId = workProjectId.value || undefined
  function checkAccount(): void {
    if (userStore.user?.id !== userId) throw new Error('Account changed during send')
  }
  const createSession = (title?: string) => createDraftSession(channelId, projectId, checkAccount, title)
  sendLoading.value = true
  let startedSession: { sessionId: string, kind: 'chat' | 'message' | 'task', toAgentName?: string }
  try {
    if (isNewCommand) {
      const sessionId = fileDraft?.sessionId ?? await createSession()
      startedSession = { sessionId, kind: 'chat' }
      if (isCurrent()) message.success(t('chat.sessionStartedHuman'))
    }
    else if (sendMode === 'chat') {
      const agent = invocation && selection?.agentId ? { id: selection.agentId } : draftAgentMentions.value[0]
      const mentionedName = mentionCandidates.value.find(c => c.type === 'agent' && c.id === agent?.id)?.name
      let data: { sessionId: string, toAgentName?: string }
      if (isAttachmentSend) {
        data = await sendFirstMessage(channelId, fileDraft, createSession, checkAccount, text, agent?.id, title, workspaceContext, workspaceRefs)
      }
      else {
        const fp = fingerprintOf(text, null, parseMentions(text))
        let pending = pendingSends.get(scope)
        if (pending?.fingerprint !== fp) {
          pending = { clientMessageId: newClientMessageId(), fingerprint: fp }
          pendingSends.set(scope, pending)
          trimScopeCache(pendingSends, scope)
        }
        const res = await api.startSession(channelId, {
          kind: 'chat',
          text,
          title,
          toAgentId: agent?.id,
          clientMessageId: pending.clientMessageId,
          workProjectId: projectId,
          workspaceId: workspaceScope(),
          ...(workspaceContext ? { workspaceContext } : {}),
          ...(workspaceRefs ? { workspaceMentions: workspaceRefs } : {}),
        })
        data = res.data!
      }
      if (isCurrent()) {
        if (agent) message.success(t('chat.sessionStarted', { p0: data.toAgentName || mentionedName || agent.id.slice(0, 8) }))
        else message.success(t('chat.sessionStartedHuman'))
      }
      startedSession = { sessionId: data.sessionId, kind: 'chat', toAgentName: data.toAgentName }
    }
    else if (sendMode === 'task') {
      const { title, description } = parseTitleDesc()
      if (!title) {
        message.warning(t('composer.kqdhdlq014'))
        return
      }
      // 根任务预算：留空=系统默认；填了必须是 1..360 的整数（服务端同口径校验）
      if (budgetMinutes.value !== null
        && (!Number.isInteger(budgetMinutes.value) || budgetMinutes.value < 1 || budgetMinutes.value > 360)) {
        message.warning(t('composer.budgetRange'))
        return
      }
      // loop 参数(先校验后使用;校验通过后下方 modeConfig 才可能引用)
      const intervalSeconds = loopIntervalSeconds.value
      const maxIterations = loopMaxIterations.value
      if (taskMode.value === 'loop') {
        if (intervalSeconds === null || !Number.isFinite(intervalSeconds) || intervalSeconds < 1 || intervalSeconds > 86400) {
          message.warning(t('composer.loopIntervalRange'))
          return
        }
        if (maxIterations !== null && (!Number.isInteger(maxIterations) || maxIterations < 1 || maxIterations > 10000)) {
          message.warning(t('composer.k1l36qf9015'))
          return
        }
      }
      // 任务一律会话驱动：服务端建会话 + 根任务（任务行/assign/子任务继承 session_id）。
      const res = await api.startSession(channelId, {
        kind: 'task',
        title,
        workProjectId: projectId,
        workspaceId: workspaceScope(),
        task: {
          title,
          description,
          mode: taskMode.value,
          ...(taskMode.value === 'loop'
            ? {
                modeConfig: {
                  intervalMs: Math.round(intervalSeconds! * 1000),
                  ...(maxIterations !== null
                    ? { maxIterations: Math.floor(maxIterations) }
                    : {}),
                },
              }
            : {}),
          // HITL:@ 指定成员 → 任务直发(服务端映射到本会话 clone);缺省 lead clone
          assigneeId: toAgentId.value || undefined,
          // 根任务执行预算（分钟；缺省沿用 workshop.root_timeout_ms）
          budget_minutes: budgetMinutes.value ?? undefined,
          // 任务全文随 assign 消息进时间线(人类提交内容在聊天界面可见)
          parts: [{ text: input.value.trim() }],
          ...(workspaceRefs ? { workspaceMentions: workspaceRefs } : {}),
        },
      })
      const data = res.data!
      if (isCurrent()) {
        message.success(t('composer.sessionTaskStarted', { p0: targetName.value || 'lead', p1: taskMode.value }))
      }
      startedSession = { sessionId: data.sessionId, kind: 'task', toAgentName: data.toAgentName }
    }
    else {
      const target = toAgentId.value
      const name = targetName.value
      const data = isAttachmentSend
        ? await sendFirstMessage(channelId, fileDraft, createSession, checkAccount, text, target, firstLine(text), workspaceContext, workspaceRefs)
        : (await api.startSession(channelId, {
            kind: 'message',
            text,
            title: firstLine(text),
            toAgentId: target,
            workProjectId: projectId,
            workspaceId: workspaceScope(),
            ...(workspaceContext ? { workspaceContext } : {}),
            ...(workspaceRefs ? { workspaceMentions: workspaceRefs } : {}),
          })).data!
      if (isCurrent()) {
        message.success(t('composer.sessionMessageStarted', { p0: name || data.toAgentName || 'Agent' }))
      }
      startedSession = { sessionId: data.sessionId, kind: 'message', toAgentName: data.toAgentName }
    }
    firstMessageDrafts.delete(scope)
    pendingSends.delete(scope)
    clearSent()
    if (!isCurrent()) return
    await nextTick()
    if (!isCurrent()) return
    taEl.value?.focus()
    const nextScope = composerScope(startedSession.sessionId)
    if (nextScope) requestChatDraftFocus(nuxtApp, nextScope)
    emit('submitted')
    sendLoading.value = false
    emit('session-started', startedSession)
  }
  catch (e) {
    if (!isCurrent()) return
    const code = chatErrorCode(e)
    if (sendMode === 'chat' && code === 'CHAT_DISABLED') {
      message.warning(t('chat.composerChatDisabled'))
    }
    else if (sendMode === 'chat' && (code === 'NOT_CHANNEL_MEMBER' || code === 'FORBIDDEN_LEGACY')) {
      message.warning(t('chat.composerNotMember'))
    }
    else if (code === 'SESSION_PRODUCT_REQUIRED') {
      // 集成产线多产品：必须先选定产品（新建会话弹窗），不静默猜一个
      message.warning(t('chat.sessionProductRequired'))
    }
    else if (code === 'SESSION_CLOSED') {
      message.warning(t('chat.sessionClosed'))
    }
    else {
      message.error(chatErrorMessage(e))
    }
  }
  finally {
    sendLoading.value = false
  }
}

function onDraftInput(): void {
  if (selectedCommand.value?.item.skill || slashDraft.value) {
    mentionOpen.value = false
    return
  }
  detectMention()
}

const onKeydown = (ev: KeyboardEvent): void => {
  // IME 组合中不拦截按键(中文输入法选词确认的 Enter/方向键不做快捷处理)
  if (ev.isComposing) return
  if (ev.key === 'Backspace' && selectedCommand.value && !input.value.trim()) {
    ev.preventDefault()
    removeSlashCommand()
    return
  }
  if (slashOpen.value) {
    if (ev.key === 'Escape') {
      ev.preventDefault()
      slashDismissed.value = true
      return
    }
    const length = slashItems.value.length
    if (length && (ev.key === 'Tab' || (ev.key === 'Enter' && !ev.shiftKey))) {
      ev.preventDefault()
      const item = slashItems.value[slashSelected.value]
      if (item) pickSlashCommand(item)
      return
    }
    if (length && (ev.key === 'ArrowUp' || ev.key === 'ArrowDown')) {
      ev.preventDefault()
      const step = ev.key === 'ArrowUp' ? -1 : 1
      slashSelected.value = (slashSelected.value + step + length) % length
      return
    }
  }
  if (onMentionKeydown(ev)) return
  if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) {
    ev.preventDefault()
    void send()
    return
  }
  // 群聊模式按聊天软件习惯:Enter 发送,Shift+Enter 换行(菜单展开时上面已拦走 Enter)
  if (ev.key === 'Enter' && !ev.shiftKey && mode.value === 'chat') {
    ev.preventDefault()
    void send()
  }
}

// ===== 输入框自适应高度(open-tag composer auto-resize) =====
function autoGrow(): void {
  const el = taEl.value
  if (!el) return
  el.style.height = 'auto'
  el.style.height = `${Math.min(el.scrollHeight, 160)}px`
}
watch([taEl, input], autoGrow, { flush: 'post' })

/** 当前目标成员(状态行 chip 与提及回显) */
const targetAgent = computed(() => workersAndLead.value.find(a => a.agentId === toAgentId.value))
const targetName = computed(() => targetAgent.value?.name ?? '')
/** 目标是否为缺省路由(lead)——chip 提示"@ 可切换" */
const isDefaultLead = computed(() => !!leadAgentId.value && toAgentId.value === leadAgentId.value)

/**
 * 可达性提示(open-tag reach hint 移植 + HITL 送达语义):直接回答
 * "我发的东西对方以何种方式收到"。任务模式 = 排队进信箱;消息模式即时 =
 * busy 时实时注入运行中的回合(HITL steer)。
 */
type Reach = { tone: 'ok' | 'info' | 'warn', text: string, title: string }
const reachHint = computed<Reach | null>(() => {
  if (!targetAgent.value) return null
  const st = targetAgent.value.state
  if (mode.value === 'task') {
    if (st === 'busy') {
      return {
        tone: 'info',
        text: t('composer.k1ww0ftm017'),
        title: t('composer.k9eq10w018'),
      }
    }
    if (st === 'stopped') {
      return {
        tone: 'warn',
        text: t('composer.kbhz1rp019'),
        title: t('composer.kophjf5020'),
      }
    }
    return { tone: 'ok', text: t('composer.k4qgtiw021'), title: t('composer.kfmjwas022') }
  }
  if (st === 'busy') {
    return {
      tone: 'info',
      text: priority.value === 'immediate' ? t('composer.kwg68t0023') : t('composer.k7w1etd024'),
      title: t('composer.k9m6p7u025'),
    }
  }
  if (st === 'stopped') {
    return {
      tone: 'warn',
      text: t('composer.kj1ngpo026'),
      title: t('composer.kmf7lcc027'),
    }
  }
  return { tone: 'ok', text: t('composer.k1tet5df028'), title: t('composer.kn600in029') }
})

const placeholder = computed(() => {
  if (selectedCommand.value?.item.skill) return t('sessionComposer.slash.skillPlaceholder')
  if (mode.value === 'chat') return t('chat.composerPlaceholder')
  return mode.value === 'task'
    ? t('composer.k2h5jwc030')
    : t('composer.k15mwzt7031')
})
</script>

<template>
  <div class="composer">
    <div
      class="composer-box"
      :class="{ 'is-dragging': dragActive }"
      :aria-busy="sendLoading"
      @dragover="onDragOver"
      @dragleave="onDragLeave"
      @drop="onFilesDropped"
    >
      <SessionCommandMenu
        v-if="slashOpen"
        :id="slashMenuId"
        :items="slashItems"
        :selected="slashSelected"
        :loading="catalog.loading.value"
        :catalog-error="catalog.error.value"
        @select="pickSlashCommand"
        @highlight="slashSelected = $event"
      />
      <!-- @提及菜单(输入卡上方;候选 = Agent ∪ active 人类成员) -->
      <MentionMenu
        v-else-if="mentionOpen"
        :candidates="mentionFiltered"
        :highlighted="mentionHi"
        @pick="pickMention"
        @hover="mentionHi = $event"
      />

      <!-- 回复目标 chip(引用链:replyToId) -->
      <ReplyChip
        v-if="replyTarget"
        :sender-name="replyTarget.senderName"
        :excerpt="replyTarget.excerpt"
        @cancel="chat.clearReplyTarget()"
      />

      <!-- 新会话工作目录：只在此处（未选中会话）出现；首条消息建会话时绑定 -->
      <button
        v-if="isMember"
        type="button"
        class="composer-project"
        :title="projectLabels.change"
        @click="projectPickerOpen = true"
      >
        <span
          class="i-tabler-folder"
          aria-hidden="true"
        />
        <span class="composer-project-name">{{ selectedWorkProject?.name ?? projectLabels.choose }}</span>
        <span
          v-if="!selectedWorkProject"
          class="composer-project-hint"
        >{{ projectLabels.none }}</span>
      </button>

      <FileContextChip
        v-if="showFileContext && fileContext"
        :context="fileContext"
        dismissible
        @dismiss="dismissedContextKey = fileContextKey"
      />

      <div
        v-if="workspaceMentions.length"
        class="composer-workspace-refs"
        :aria-label="$t('sessionComposer.workspace.selected')"
      >
        <WorkspacePathBubble
          v-for="mention in workspaceMentions"
          :key="`${mention.kind}:${mention.path}`"
          :mention="mention"
          dismissible
          compact
          :disabled="sendLoading"
          @remove="dropWorkspaceMention(mention.path)"
        />
      </div>

      <StatusChip
        v-if="mode !== 'chat' || draftAgentMentions.length > 0"
        :mode="mode"
        :draft-agent-mentions="draftAgentMentions"
        :draft-user-mentions="draftUserMentions"
        :task-mode="taskMode"
        :loop-interval-seconds="loopIntervalSeconds"
        :target-name="targetName"
        :is-default-lead="isDefaultLead"
        :reach-hint="reachHint"
        :priority="priority"
      />

      <!-- 非频道成员：会话创建需要频道成员资格，给出诚实提示 -->
      <div
        v-if="mode === 'chat' && perms && !isMember"
        class="composer-block-hint"
      >
        <span class="i-tabler-lock" />
        {{ $t('chat.blockNotMember') }}
      </div>

      <ul
        v-if="queuedFiles.length"
        class="composer-files"
      >
        <li
          v-for="item in queuedFiles"
          :key="item.key"
          class="composer-file"
        >
          <span
            class="i-tabler-paperclip"
            aria-hidden="true"
          />
          <span
            class="composer-file-name"
            :title="item.file.name"
          >{{ item.file.name }}</span>
          <button
            type="button"
            class="composer-icon composer-remove-file"
            :disabled="sendLoading"
            :aria-label="$t('sessionComposer.slash.removeFile', { name: item.file.name })"
            @click="removeFile(item.key)"
          >
            <span
              class="i-tabler-x"
              aria-hidden="true"
            />
          </button>
        </li>
      </ul>
      <div
        v-if="mode === 'task' && queuedFiles.length"
        class="composer-block-hint"
        role="status"
      >
        {{ $t('sessionComposer.slash.filesMessageOnly') }}
      </div>

      <SessionCommandChip
        v-if="selectedCommand"
        class="composer-command"
        :item="selectedCommand.item"
        :disabled="sendLoading"
        removable
        @remove="removeSlashCommand"
      />
      <div class="composer-editor">
        <textarea
          :key="draftScope"
          ref="taEl"
          v-model="input"
          class="composer-input"
          rows="1"
          :readonly="!draftScope || sendLoading"
          :placeholder="placeholder"
          :aria-label="placeholder"
          :aria-controls="slashOpen ? slashMenuId : undefined"
          :aria-autocomplete="slashOpen ? 'list' : undefined"
          :aria-activedescendant="slashOpen && slashItems.length ? `${slashMenuId}-${slashSelected}` : undefined"
          @input.capture="blockStaleInput"
          @input="onDraftInput"
          @keydown="onKeydown"
          @focus="inputFocused = true"
          @blur="inputFocused = false; mentionOpen = false"
        />
        <div
          v-if="canAttach"
          class="composer-tools"
        >
          <input
            :key="draftScope"
            ref="fileInput"
            type="file"
            multiple
            hidden
            @change="onFilesSelected"
          >
          <button
            type="button"
            class="composer-icon"
            :aria-label="$t('sessionComposer.slash.attach')"
            :title="$t('sessionComposer.slash.attach')"
            :disabled="sendLoading"
            @click="fileInput?.click()"
          >
            <span
              class="i-tabler-paperclip"
              aria-hidden="true"
            />
          </button>
          <button
            v-if="mode === 'chat'"
            type="button"
            class="composer-icon"
            :aria-label="$t('sessionComposer.slash.commands')"
            :title="$t('sessionComposer.slash.commands')"
            :aria-expanded="slashOpen"
            :disabled="!canUseSlash || (!!input.trim() && slashQuery === undefined)"
            @click="showSlashMenu"
          >
            <span
              class="i-tabler-command"
              aria-hidden="true"
            />
          </button>
        </div>
      </div>

      <div
        v-if="dragActive"
        class="composer-drop"
        aria-hidden="true"
      >
        <span class="i-tabler-paperclip" /> {{ $t('sessionComposer.slash.drop') }}
      </div>

      <ComposerToolbar
        v-model:mode="mode"
        v-model:to-agent-id="toAgentId"
        v-model:task-mode="taskMode"
        v-model:loop-interval-model="loopIntervalModel"
        v-model:loop-max-iterations-model="loopMaxIterationsModel"
        v-model:budget-minutes-model="budgetMinutesModel"
        v-model:priority="priority"
        v-model:require-reply="requireReply"
        :can-post="canPost"
        :can-manage="canManage"
        :perms="perms"
        :workers-and-lead="workersAndLead"
        :send-loading="sendLoading"
        :input="toolbarInput"
        @pick="pickMode"
        @send="send"
      />
    </div>
    <div class="composer-hint">
      <template v-if="mode === 'task'">
        <span><kbd>Ctrl</kbd><span class="hint-plus">+</span><kbd>Enter</kbd> {{ $t('composer.submitHint') }}</span>
        <span><kbd>Enter</kbd> {{ $t('composer.newlineHint') }}</span>
      </template>
      <template v-else>
        <span><kbd>Enter</kbd> {{ $t('chat.enterHint') }}</span>
        <span><kbd>Shift</kbd><span class="hint-plus">+</span><kbd>Enter</kbd> {{ $t('chat.shiftEnterHint') }}</span>
      </template>
      <span class="composer-hint-spacer" />
      <span class="composer-disclaimer">{{ $t('chat.disclaimer') }}</span>
    </div>
    <WorkProjectPicker
      v-model:open="projectPickerOpen"
      :selected-id="workProjectId"
      @select="onProjectSelected"
    />
  </div>
</template>

<style scoped>
/* 输入区:ChatGPT 式浮动 prompt 卡 + 底部快捷键/边界提示。
 * 画布来自 chat 视图;本组件只在 workspace dock 内使用,不改全局表单。 */
.composer {
  position: relative;
  padding: 6px 24px 14px;
  background: var(--chat-canvas);
}

.composer-project {
  display: flex;
  gap: 6px;
  align-items: center;
  width: fit-content;
  max-width: 100%;
  min-height: 27px;
  padding: 2px 9px;
  margin: 2px 2px 4px;
  font-size: 12.5px;
  color: var(--chat-ink-soft);
  cursor: pointer;
  background: var(--chat-canvas);
  border: 1px solid var(--chat-line);
  border-radius: 999px;
}
.composer-project:hover { color: var(--chat-ink); background: var(--hover-tint); }
.composer-project > .i-tabler-folder { flex: none; font-size: 14px; color: var(--chat-accent); }
.composer-project-name { max-width: 260px; overflow: hidden; font-weight: 500; text-overflow: ellipsis; white-space: nowrap; }
.composer-project-hint { color: var(--chat-ink-faint); }

.composer-box {
  position: relative;
  z-index: 1;
  max-width: 784px;
  padding: 10px 12px 8px;
  margin: 0 auto;
  background: var(--chat-surface);
  border: 1px solid var(--chat-line);
  border-radius: 16px;
  box-shadow:
    0 1px 0 rgb(23 22 20 / 3%),
    0 2px 10px rgb(23 22 20 / 5%);
  transition: border-color var(--transition-slow), box-shadow var(--transition-slow);
}
.composer-box:focus-within {
  border-color: color-mix(in srgb, var(--chat-ink) 26%, var(--chat-line));
  box-shadow:
    0 0 0 3px color-mix(in srgb, var(--chat-ink) 5%, transparent),
    0 2px 10px rgb(23 22 20 / 6%);
}

/* 群聊不可发言时的诚实提示(不渲染必然失败的发送) */
.composer-block-hint {
  display: flex;
  gap: 6px;
  align-items: center;
  margin: 0 0 6px 2px;
  font-size: 11.5px;
  color: var(--tone-warning-dot);
}

.composer-command { margin: 3px 3px 4px; }

.composer-editor {
  display: flex;
  gap: 4px;
  align-items: flex-end;
}

.composer-tools {
  display: flex;
  flex: none;
  gap: 2px;
  align-items: center;
}

.composer-icon {
  display: inline-grid;
  flex: none;
  width: 32px;
  height: 32px;
  padding: 0;
  font-size: 16px;
  color: var(--chat-ink-soft);
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: var(--radius-control);
  place-items: center;
}
.composer-icon:hover:not(:disabled) { background: var(--hover-tint); }
.composer-icon:focus-visible { outline: 2px solid var(--focus-ring); }
.composer-icon:disabled { opacity: .45; cursor: default; }

.composer-files {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 0;
  margin: 0 0 6px;
  list-style: none;
}
.composer-workspace-refs {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-block-end: 7px;
}
.composer-file {
  display: flex;
  gap: 6px;
  align-items: center;
  max-width: min(100%, 248px);
  padding-inline: 8px 2px;
  font-size: 12px;
  color: var(--chat-ink);
  background: var(--chat-surface-raised);
  border: 1px solid var(--chat-line);
  border-radius: var(--radius-control);
}
.composer-file-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.composer-remove-file { width: 24px; height: 26px; font-size: 13px; }

.composer-box.is-dragging { border-color: var(--focus-ring); }
.composer-drop {
  position: absolute;
  inset: 0;
  z-index: 2;
  display: flex;
  gap: 6px;
  align-items: center;
  justify-content: center;
  font-size: 14px;
  color: var(--chat-ink);
  pointer-events: none;
  background: var(--chat-surface-raised);
  border: 1px dashed var(--focus-ring);
  border-radius: inherit;
}
@media (pointer: coarse) {
  .composer-icon { width: 44px; height: 44px; }
}

.composer-input {
  display: block;
  flex: 1 1 auto;
  min-width: 0;
  max-height: 200px;
  min-height: 48px;
  padding: 4px 4px 2px;
  overflow-y: auto;
  font-family: var(--font-body);
  font-size: 14.5px;
  line-height: 1.7;
  color: var(--chat-ink);
  resize: none;
  background: transparent;
  border: 0;
}
/* 焦点由父容器 border 表达;键盘用户仍需要可辨的焦点环 */
.composer-input:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: -2px;
  border-radius: 6px;
}
.composer-input::placeholder { color: var(--chat-ink-faint); }

.composer-hint {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  align-items: center;
  max-width: 784px;
  padding: 0 10px;
  margin: 7px auto 0;
  font-size: 11px;
  color: var(--chat-ink-faint);
}
.composer-hint > span {
  display: inline-flex;
  gap: 4px;
  align-items: center;
}
.composer-hint kbd {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  font-family: var(--font-mono);
  font-size: 9px;
  color: var(--chat-ink-soft);
  background: var(--chat-surface);
  border: 1px solid var(--chat-line);
  border-bottom-color: var(--chat-line-strong);
  border-radius: 5px;
}
.hint-plus { color: var(--chat-ink-faint); }
.composer-hint-spacer { flex: 1 1 auto; }
.composer-disclaimer {
  color: var(--chat-ink-faint);
  opacity: 0.9;
}

/* ── 窄屏(≤1023):输入区是手持设备的"主操作面",键盘弹出时它必须还在 ── */
@media (max-width: 1023.98px) {
  .composer {
    padding: 8px 10px calc(8px + env(safe-area-inset-bottom));
  }

  .composer-box {
    padding: 10px 10px 7px;
    border-radius: 20px;
  }

  /* 16px 是 iOS 不缩放输入框的下限(小于它聚焦时整页被放大) */
  .composer-input {
    min-height: 44px;
    max-height: 30dvh;
    font-size: 16px;
  }

  .composer-hint { display: none; }
}

/* v6 composer polish: make the input feel like the active work surface. */
.composer {
  padding-top: 12px;
  background: linear-gradient(180deg, color-mix(in srgb, var(--chat-canvas) 76%, transparent), var(--chat-canvas) 28%);
  border-top: 1px solid color-mix(in srgb, var(--chat-line) 70%, transparent);
}

.composer-box {
  box-shadow: 0 1px 0 color-mix(in srgb, var(--chat-ink) 4%, transparent), 0 14px 34px color-mix(in srgb, var(--chat-ink) 8%, transparent);
}

.composer-box::before {
  position: absolute;
  top: -1px;
  right: 22px;
  left: 22px;
  height: 1px;
  pointer-events: none;
  content: '';
  background: linear-gradient(90deg, transparent, color-mix(in srgb, var(--chat-accent) 35%, transparent), transparent);
}

.composer-input {
  min-height: 44px;
  padding-top: 6px;
}

@media (max-width: 1023.98px) {
  .composer { padding-top: 8px; }
  .composer-box::before { right: 28px; left: 28px; }
}
</style>
