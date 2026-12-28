<script setup lang="ts">
/**
 * Workspace 主控台(ChatGPT 式应用框)页面壳 —— 只做编排:
 * 图标轨(视图位/⌘K/A2A)+ 左栏 Channel 会话侧栏 + 中央列(标题条 + 中部视图 +
 * 底部 Composer)+ 右侧上下文面板 + Agent/Task 双抽屉。
 *
 * 2026-11-07 控制台 ChatGPT 化:页面改挂裸 `console` 布局(脱离全局头部/侧栏),
 * 壳层整幅视口无边框卡;视图切换桌面期移入图标轨,窄屏仍由顶栏切换条承载。
 * 设计规格见 docs/plans/2026-11-07-chatgpt-console-design.md。
 *
 * 状态各归其主(页面私有 composable,见 ./composables/):
 *  - useWorkspaceAuth    登录守卫 + workspace 服务端加载;
 *  - useWorkspaceChannels wsId 路由作用域 / 聚焦 channel / 挂载 channel 的 WS 订阅
 *                        (全页唯一注册点:挂载 workspace 全部 channel 的订阅);
 *  - useWorkspaceShell   视口档位(窄屏形态)/ 侧栏折叠与宽度 / 中部视图切换与数字快捷键;
 *  - useWorkspacePanels  Agent/Task 抽屉与 ⌘K、A2A 开关(+ provide 'aw:open-agent')。
 *
 * 视图区块在 components/workshop/console/ 下 —— **绝不放进 pages/**:Nuxt 会把
 * pages 下任何 .vue 当路由。scoped 样式随标记进各组件自己的 <style scoped>。
 */
import { useResponsive } from '@/app/composables/useResponsive'
import { useWorkshopApi } from '@/app/composables/workshop/useWorkshopApi'
import { useWorkspacesStore } from '@/app/stores/workshop/workspaces'
import ConsoleRail from '@/app/components/workshop/console/Rail.vue'
import ConsoleTopbar from '@/app/components/workshop/console/Topbar.vue'
import ConsoleLeftPane from '@/app/components/workshop/console/LeftPane.vue'
import ConsoleCenterPane from '@/app/components/workshop/console/CenterPane.vue'
import ConsoleRightPane from '@/app/components/workshop/console/RightPane.vue'
import IdeAgentDock from '@/app/components/workshop/console/IdeAgentDock.vue'
import ConsoleDock from '@/app/components/workshop/console/Dock.vue'
import DraftComposer from '@/app/components/workshop/console/DraftComposer.vue'
import WorkspaceSettingsModal from '@/app/components/workshop/workbench/WorkspaceSettingsModal.vue'
import type { IdeFileContext, IdeSource, SessionMetaLite } from '@/app/composables/workshop/ide-types'
// composable 放在 app/pages/workshop/composables/(与 teams.vue 共用同一目录):
// 本页在 w/ 子目录下,故是 `../composables/…` 而不是 `./composables/…`
import { useWorkspaceAuth } from '../composables/useWorkspaceAuth'
import { useWorkspaceChannels } from '../composables/useWorkspaceChannels'
import { useWorkspaceShell } from '../composables/useWorkspaceShell'
import { useWorkspacePanels } from '../composables/useWorkspacePanels'

definePageMeta({ layout: 'console' })

// 视口档位(唯一判据;SSR 期返回桌面档)—— 注入 useWorkspaceShell,档位监听只此一份
const { isDesktop } = useResponsive()

// 用户守卫 + workspace 服务端加载(返回值当前只有 authReady 且无消费方,故不接收)
useWorkspaceAuth()

// 路由作用域 + 实时订阅(wsId 从 route.params 取,订阅在此链路注册一次)
const { wsId, workspace, channelId, loaded, conn, stateColor, lastSeq } = useWorkspaceChannels()

// 外壳:窄屏形态 / 侧栏折叠与宽度 / 视图切换(依赖 isDesktop 与 channelId)
const {
  narrowUI,
  leftOpen,
  rightOpen,
  leftWidth,
  rightWidth,
  ideChatWidth,
  resizeLeft,
  resizeRight,
  resizeIdeChat,
  LEFT_W_DEFAULT,
  RIGHT_W_DEFAULT,
  IDE_CHAT_W_DEFAULT,
  view: currentView,
  viewOptions,
  onViewKey,
} = useWorkspaceShell(isDesktop, channelId, () => canLeaveComposer())
/** 右栏(非 IDE 视图):暴露文件页签与未保存检查。 */
const rightPaneRef = ref<{ showFiles: () => void, hasUnsavedFiles: () => boolean } | null>(null)
const ideDockRef = ref<InstanceType<typeof IdeAgentDock> | null>(null)
const { locale } = useI18n()
const view = computed({
  get: () => currentView.value,
  set: (next) => {
    if (next !== currentView.value && canLeaveComposer()) currentView.value = next
  },
})

/**
 * 全工作台会话选中态（2026-12-03）：侧栏/时间线/泳道/任务板/同屏/小镇/检查器共用。
 * 点击会话只切换选中，不强制跳回对话页；用户在哪个视图就按新 session 重渲染。
 */
const route = useRoute()
const router = useRouter()
const api = useWorkshopApi()
const wsStore = useWorkspacesStore()
const selection = shallowRef<{ channelId: string, id: string | null }>()
/** 新会话默认工作目录（侧栏项目「+」或上次选择；首条消息建会话时绑定） */
const newChatProjectId = ref<string | null>(null)
const mounted = ref(false)
onMounted(() => {
  mounted.value = true
  if (typeof window === 'undefined') return
  const saved = window.localStorage.getItem('aw:new-chat-project')
  if (saved) newChatProjectId.value = saved
})
watch(newChatProjectId, (id) => {
  if (typeof window === 'undefined') return
  if (id) window.localStorage.setItem('aw:new-chat-project', id)
  else window.localStorage.removeItem('aw:new-chat-project')
})
/**
 * workspace 分组上的「新建会话」(2026-12-13):在当前选中频道内起草新会话,
 * 首条消息发送时绑定悬停分组的工作目录(workProjectId=null = 随频道默认目录)。
 */
function startNewSessionInWorkspace(payload: { workProjectId: string | null }) {
  if (!channelId.value || !canLeaveComposer()) return
  newChatProjectId.value = payload.workProjectId
  openChatSession(null)
  view.value = 'chat'
  if (narrowUI.value) leftOpen.value = false
}
/**
 * workspace 分组上的「查看文件」:选中组内最近会话并切到 IDE 视图。
 * 文件 IDE 按会话授权,跨频道场景由通知/深链入口负责。
 */
function viewWorkspaceFiles(payload: { channelId: string, sessionId: string }) {
  if (payload.channelId !== channelId.value || !canLeaveComposer()) return
  openChatSession(payload.sessionId)
  view.value = 'ide'
  rightOpen.value = true
}
function onSessionArchived(payload: { channelId: string, sessionId: string }) {
  if (chatSessionId.value === payload.sessionId) openChatSession(null)
}
const chatSessionId = computed({
  get: () => selection.value?.channelId === channelId.value ? selection.value?.id ?? null : null,
  set: (id) => {
    if (canLeaveComposer()) openChatSession(id)
  },
})

function replaceSessionQuery(id: string | null): void {
  const query = { ...route.query }
  if (id) query.session = id
  else delete query.session
  void router.replace({ path: route.path, query, hash: route.hash })
}

function openChatSession(id: string | null): void {
  if (!channelId.value) return
  selection.value = { channelId: channelId.value, id }
  replaceSessionQuery(id)
}

function openNewChat(): void {
  if (!channelId.value || !canLeaveComposer()) return
  openChatSession(null)
  view.value = 'chat'
  if (narrowUI.value) leftOpen.value = false
}

// 深链指定了频道时，侧栏选择要更新 URL；没有深链时继续由工作区状态驱动。
// 返回值 = 是否切换成功：页面内所有切换入口（侧栏/面板/⌘K/挂载后的自动聚焦）都
// 汇聚到这一条守卫路径，被草稿守卫拒绝时调用方据返回值中止后续动作。
// sessionId（可选）= 通知铃/消息搜索带来的目标会话：同频道直接选中（与侧栏点选同一语义）；
// 跨频道时与频道写进同一次 URL 替换，会话由深链校验落到选中项。
function selectWorkspaceChannel(id: string, sessionId?: string | null): boolean {
  if (!workspace.value?.channelIds.includes(id) || !canLeaveComposer()) return false
  if (narrowUI.value) leftOpen.value = false
  if (id === channelId.value) {
    if (sessionId) chatSessionId.value = sessionId
    return true
  }
  wsStore.setActiveChannel(wsId.value, id)
  if (typeof route.query.channel !== 'string' && !sessionId) return true
  const query = { ...route.query }
  query.channel = id
  if (sessionId) query.session = sessionId
  else delete query.session
  void router.replace({ path: route.path, query, hash: route.hash })
  return true
}

/**
 * 通知铃 / ⌘K 消息搜索的跳转目标。同工作区：经 selectWorkspaceChannel 的守卫路径；
 * 跨工作区：URL 导航（路由离开守卫即草稿守卫），不预先写 store。
 */
function openSessionTarget(target: { workspaceId?: string | null, channelId: string | null, sessionId?: string | null }): void {
  if (!target.channelId) return
  const workspaceId = target.workspaceId ?? wsId.value
  if (workspaceId !== wsId.value) {
    const query: Record<string, string> = { channel: target.channelId }
    if (target.sessionId) query.session = target.sessionId
    void navigateTo({ path: `/workshop/w/${workspaceId}`, query })
    return
  }
  selectWorkspaceChannel(target.channelId, target.sessionId ?? null)
}

/** 工作区设置（指令/记忆/知识）弹窗：标题条齿轮与 ⌘K 命令共用 */
const wsSettingsOpen = ref(false)

// Only new URL input can select a deep link. A store-driven channel switch can
// render before router.replace settles, so the unchanged query still belongs to the old channel.
const pendingSessionLookup = ref(false)
watch([channelId, () => route.query.channel, () => route.query.session], async ([channel, queryChannel, querySession], [, prevQueryChannel, prevQuerySession], onCleanup) => {
  if (!channel) return
  const previous = selection.value
  const sameQuery = queryChannel === prevQueryChannel && querySession === prevQuerySession
  if (previous && previous.channelId !== channel && sameQuery) {
    selection.value = { channelId: channel, id: null }
    if (querySession !== undefined || previous.id !== null) replaceSessionQuery(null)
    return
  }

  const wanted = typeof querySession === 'string' ? querySession : null
  if (previous?.channelId === channel && (previous.id === wanted || (sameQuery && previous.id))) return
  const pending = { channelId: channel, id: null }
  selection.value = pending
  if (!wanted) return

  // Valid sessions need not appear on the first page of the selector.
  pendingSessionLookup.value = true
  let current = true
  onCleanup(() => {
    current = false
    pendingSessionLookup.value = false
  })
  const isCurrent = () => current && selection.value === pending && channelId.value === channel
    && route.query.channel === queryChannel && route.query.session === querySession
  try {
    const { data } = await api.getChannelSession(channel, wanted)
    if (isCurrent() && data?.channelId === channel && data.id === wanted) selection.value = { channelId: channel, id: wanted }
  }
  catch (err) {
    const status = (err as { response?: { status?: number } })?.response?.status
    if (isCurrent() && (status === 403 || status === 404)) replaceSessionQuery(null)
  }
  finally {
    if (current) pendingSessionLookup.value = false
  }
}, { immediate: true })

/**
 * 无会话时发给 Agent：服务端已建会话 + 落首条，页面立刻选中新会话。
 * 会话清单的选中权仍归本页（与侧栏/顶部会话条同一份状态）。
 */
const sessionListRevision = useState<number>('aw-session-list-revision', () => 0)
function onSessionStarted(payload: { sessionId: string }): void {
  openChatSession(payload.sessionId)
  view.value = 'chat'
  sessionListRevision.value += 1
}

// ===== IDE 工作区:会话元数据 / 文件上下文 / 项目根切换 / 工具跳转 =====
const activeSessionMeta = ref<SessionMetaLite | null>(null)
const ideFileContext = ref<IdeFileContext | null>(null)
const ideSource = ref<IdeSource | null>(null)

watch([channelId, chatSessionId], async ([cid, sid], _previous, onCleanup) => {
  activeSessionMeta.value = null
  if (!cid || !sid) return
  let cancelled = false
  onCleanup(() => {
    cancelled = true
  })
  try {
    const { data } = await api.getChannelSession(cid, sid)
    if (cancelled || !data) return
    activeSessionMeta.value = {
      id: data.id,
      title: data.title,
      workProjectId: data.workProjectId ?? null,
      workProjectName: data.workProjectName ?? null,
      workDirectoryMode: data.workDirectoryMode ?? null,
    }
  }
  catch {
    if (!cancelled) activeSessionMeta.value = null
  }
}, { immediate: true })

function onIdeActiveFile(context: IdeFileContext | null): void {
  ideFileContext.value = context
}

function onIdeSourceChange(source: IdeSource | null): void {
  ideSource.value = source
  if (source?.kind === 'work-project' && source.projectId && !chatSessionId.value) {
    newChatProjectId.value = source.projectId
  }
}

function selectIdeSession(id: string | null): void {
  if (!canLeaveComposer()) return
  openChatSession(id)
}

function newSessionForIdeProject(): void {
  if (!canLeaveComposer()) return
  if (ideSource.value?.kind === 'work-project' && ideSource.value.projectId) {
    newChatProjectId.value = ideSource.value.projectId
  }
  openChatSession(null)
}

function onIdeSessionStarted(payload: { sessionId: string }): void {
  openChatSession(payload.sessionId)
  sessionListRevision.value += 1
}

type IdeOpenTarget = { path: string, lineStart?: number, lineEnd?: number, channelId?: string, sessionId?: string }
async function openIdeFile(target: IdeOpenTarget): Promise<void> {
  if (!canLeaveComposer()) return
  if (target.sessionId && target.sessionId !== chatSessionId.value) {
    if (target.channelId && target.channelId !== channelId.value) return
    openChatSession(target.sessionId)
  }
  if (view.value !== 'ide') view.value = 'ide'
  rightOpen.value = true
  await nextTick()
  const options = { lineStart: target.lineStart, lineEnd: target.lineEnd }
  if (target.sessionId) await centerPaneRef.value?.openSessionFile(target.path, options)
  else await centerPaneRef.value?.openIdeFile(target.path, options)
}
provide('aw:open-ide-file', openIdeFile)

// 覆盖层(抽屉 / ⌘K / A2A):活动条、中部画布、右栏三处入口在此汇聚成一份状态
const {
  agentDrawerOpen,
  agentDrawerId,
  taskDrawerOpen,
  taskDrawerId,
  paletteOpen,
  a2aDebugOpen,
  openAgent,
  openAgentInChannel,
  openTask,
} = useWorkspacePanels(selectWorkspaceChannel)

useHead({ title: () => `${workspace.value?.name ?? 'Workspace'} · AgentWorkShop` })

// 窄屏抽屉的键盘焦点闭环:开→焦点进抽屉(关闭钮);关→焦点还给触发钮。
// Escape/遮罩/关闭钮三条关闭路径都汇聚到 leftOpen,这里只需 watch 一处。
const topbarRef = ref<InstanceType<typeof ConsoleTopbar> | null>(null)
const leftPaneRef = ref<InstanceType<typeof ConsoleLeftPane> | null>(null)
const centerPaneRef = ref<InstanceType<typeof ConsoleCenterPane> | null>(null)
const centerColumn = ref<HTMLElement | null>(null)

const draftComposerRef = ref<InstanceType<typeof DraftComposer> | null>(null)
const backgroundComposerRef = ref<InstanceType<typeof DraftComposer> | null>(null)

function hasUnsavedIdeFiles(): boolean {
  return (centerPaneRef.value?.hasUnsavedFiles?.() ?? false)
    || (rightPaneRef.value?.hasUnsavedFiles?.() ?? false)
}

function canLeaveComposer(): boolean {
  if (!((centerPaneRef.value?.canLeaveDraft() ?? true)
    && (draftComposerRef.value?.canLeaveDraft() ?? true)
    && (backgroundComposerRef.value?.canLeaveDraft() ?? true)
    && (ideDockRef.value?.canLeaveDraft() ?? true))) return false
  if (hasUnsavedIdeFiles()) {
    const ok = typeof window !== 'undefined' && window.confirm(locale.value.startsWith('zh')
      ? '项目文件有未保存的修改，确定离开？'
      : 'Leave with unsaved project file changes?')
    if (!ok) return false
  }
  return true
}

function onRightResize(delta: number): void {
  if (view.value === 'ide') resizeIdeChat(delta)
  else resizeRight(delta)
}

function onRightReset(): void {
  if (view.value === 'ide') ideChatWidth.value = IDE_CHAT_W_DEFAULT
  else rightWidth.value = RIGHT_W_DEFAULT
}

async function focusComposer(): Promise<void> {
  if (view.value !== 'chat' && !canLeaveComposer()) return
  view.value = 'chat'
  await nextTick()
  // 只聚焦 composer 自己的输入面（新会话 .composer-input / 会话内 .sc-input），
  // 通用 `textarea:not(:disabled)` 会命中提及相关或弹窗里的无关输入框。
  centerColumn.value?.querySelector<HTMLTextAreaElement>('textarea.composer-input:not(:disabled), textarea.sc-input:not(:disabled)')?.focus()
}

provide('aw:can-archive-session', (id: string) => chatSessionId.value !== id || canLeaveComposer())

onBeforeRouteLeave(() => canLeaveComposer())
onBeforeRouteUpdate((to, from) => {
  if (to.params.wsId !== from.params.wsId || to.query.channel !== from.query.channel || to.query.session !== from.query.session) {
    return canLeaveComposer()
  }
})

watch(chatSessionId, (id) => {
  if (id && narrowUI.value) leftOpen.value = false
})
watch(leftOpen, (open) => {
  if (!narrowUI.value) return
  // flush:'post' —— 等抽屉 DOM 挂载后再移焦点,否则 closeButton 还是 null
  if (open) leftPaneRef.value?.focusDrawer()
  else topbarRef.value?.focusDrawerTrigger()
}, { flush: 'post' })

// The browser restores its session before hydration. Keep both initial trees identical.
</script>

<template>
  <div
    class="harness"
    tabindex="-1"
    @keydown="onViewKey"
  >
    <AwStateBlock
      v-if="!mounted"
      state="loading"
    />
    <div
      v-else
      class="main"
    >
      <!-- @提及悬停信息卡(文档级委托;时间线/lanes 全树生效) -->
      <workshop-mention-hover-card />

      <!-- 图标轨:桌面常驻;窄屏不渲染(顶栏切换条承载视图切换) -->
      <ConsoleRail
        v-if="!narrowUI"
        v-model:view="view"
        v-model:left-open="leftOpen"
        :channel-id="channelId"
        :ws-id="wsId"
        :session-id="chatSessionId"
        @open-a2a="a2aDebugOpen = true"
        @open-palette="paletteOpen = true"
      />

      <!-- 窄屏抽屉遮罩:点空白收起(不盖住底部 Composer,输入不被"锁在"抽屉后) -->
      <div
        v-if="narrowUI && leftOpen"
        class="drawer-scrim"
        @click="leftOpen = false"
      />
      <ConsoleLeftPane
        v-if="leftOpen"
        ref="leftPaneRef"
        :ws-id="wsId"
        :channel-id="channelId"
        :session-id="chatSessionId"
        :active-session-id="chatSessionId"
        :left-width="leftWidth"
        :narrow="narrowUI"
        @close="leftOpen = false"
        @open-agent="openAgentInChannel"
        @open-palette="paletteOpen = true"
        @open-session="openNewChat"
        @select-channel="selectWorkspaceChannel"
        @new-session-in-workspace="startNewSessionInWorkspace"
        @view-workspace-files="viewWorkspaceFiles"
        @archived="onSessionArchived"
      />
      <workshop-pane-splitter
        v-if="leftOpen && !narrowUI"
        :label="$t('wsView.k1fkfvra005')"
        @resize="resizeLeft"
        @reset="leftWidth = LEFT_W_DEFAULT"
      />

      <!-- 中央列:标题条 + 中部视图 + Composer(对话语义的主轴,ChatGPT 同构) -->
      <section
        ref="centerColumn"
        class="center-col"
      >
        <ConsoleTopbar
          ref="topbarRef"
          v-model:view="view"
          v-model:left-open="leftOpen"
          v-model:right-open="rightOpen"
          :ws-name="workspace?.name"
          :channel-id="channelId"
          :view-options="viewOptions"
          :narrow="narrowUI"
          :state-color="stateColor"
          :conn-state="conn.state"
          :last-seq="lastSeq"
          @view-key="onViewKey"
          @open-a2a="a2aDebugOpen = true"
          @open-palette="paletteOpen = true"
          @open-notification="openSessionTarget"
          @open-workspace-settings="wsSettingsOpen = true"
        />
        <ConsoleCenterPane
          ref="centerPaneRef"
          v-model:chat-session-id="chatSessionId"
          :session-id="chatSessionId"
          :session-meta="activeSessionMeta"
          :work-project-id="newChatProjectId"
          :ws-id="wsId"
          :channel-id="channelId"
          :view="view"
          :narrow="narrowUI"
          @open-task="openTask"
          @open-agent="openAgent"
          @active-file="onIdeActiveFile"
          @source-change="onIdeSourceChange"
        >
          <template #draft-composer>
            <DraftComposer
              v-if="channelId && !pendingSessionLookup"
              ref="draftComposerRef"
              v-model:work-project-id="newChatProjectId"
              :channel-id="channelId"
              @session-started="onSessionStarted"
            />
          </template>
        </ConsoleCenterPane>
        <DraftComposer
          v-if="channelId && view !== 'chat' && view !== 'ide' && !chatSessionId && !pendingSessionLookup"
          ref="backgroundComposerRef"
          v-model:work-project-id="newChatProjectId"
          :channel-id="channelId"
          @session-started="onSessionStarted"
        />
        <ConsoleDock
          v-if="channelId"
          v-model:view="view"
          v-model:agent-open="agentDrawerOpen"
          v-model:agent-id="agentDrawerId"
          v-model:task-open="taskDrawerOpen"
          v-model:task-id="taskDrawerId"
          v-model:palette-open="paletteOpen"
          v-model:a2a-open="a2aDebugOpen"
          :ws-id="wsId"
          :channel-id="channelId"
          @compose="focusComposer"
          @select-channel="selectWorkspaceChannel"
          @open-session="openSessionTarget"
          @open-workspace-settings="wsSettingsOpen = true"
        />
      </section>

      <workshop-pane-splitter
        v-if="rightOpen && !narrowUI"
        :label="$t('wsView.kwqb0st006')"
        @resize="onRightResize"
        @reset="onRightReset"
      />
      <IdeAgentDock
        v-if="view === 'ide' && channelId"
        v-show="rightOpen"
        ref="ideDockRef"
        v-model:new-chat-project-id="newChatProjectId"
        :channel-id="channelId"
        :session-id="chatSessionId"
        :session-meta="activeSessionMeta"
        :file-context="ideFileContext"
        :source="ideSource"
        :narrow="narrowUI"
        :style="!narrowUI ? { flexBasis: `${ideChatWidth}px` } : undefined"
        @select-session="selectIdeSession"
        @session-started="onIdeSessionStarted"
        @open-agent="openAgent"
        @open-task="openTask"
        @new-session-for-project="newSessionForIdeProject"
      />
      <ConsoleRightPane
        v-if="view !== 'ide'"
        ref="rightPaneRef"
        :channel-id="channelId"
        :session-id="chatSessionId"
        :right-width="rightWidth"
        :open="rightOpen"
        :narrow="narrowUI"
        :loaded="loaded"
        :view="view"
        @open-agent="openAgent"
        @open-task="openTask"
        @close="rightOpen = false"
      />
      <!-- 工作区设置(指令/记忆/知识):所有者专用;入口 = 标题条齿轮 / ⌘K 命令 -->
      <WorkspaceSettingsModal
        v-if="wsSettingsOpen"
        :workspace-id="wsId"
        :workspace-name="workspace?.name ?? ''"
        @close="wsSettingsOpen = false"
      />
    </div>
  </div>
</template>

<style scoped>
.harness {
  /* Local surface hierarchy: quiet navigation, clear reading canvas, cool selection accents. */
  --ws-nav: var(--chat-surface-raised);
  --ws-panel: color-mix(in srgb, var(--chat-surface-raised) 55%, var(--chat-canvas));
  --ws-chrome: var(--ui-chrome);
  --ws-line: var(--chat-line);
  --ws-accent: var(--chat-accent);
  --ws-hover: color-mix(in srgb, var(--chat-ink) 7%, transparent);
  --ws-selected: var(--chat-accent-soft);
  --ws-focus: var(--focus-ring);
  --ws-motion: var(--transition-fast);
  --ws-content-width: var(--chat-column);
  --ws-gutter: clamp(16px, 2.25vw, 32px);

  display: flex;
  flex-direction: column;
  height: 100vh;
  height: 100dvh;
  min-height: 0;
  margin: 0;
  overflow: hidden;
  color: var(--chat-ink);
  background: var(--chat-canvas);
}
.main {
  display: flex;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
}
.center-col {
  display: flex;
  flex: 1 1 0;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}
.main > .pane-splitter::before {
  background: var(--ws-line);
}
.main > .pane-splitter:is(:hover, :focus-visible, .dragging)::before {
  background: var(--ws-focus);
}
.main > .pane-splitter:focus-visible {
  outline: 2px solid var(--ws-focus);
  outline-offset: -2px;
}

@media (min-width: 1024px) {
  /* Stored splitter widths still lead; only yield when their sum would squeeze the reader. */
  .center-col { min-width: 360px; }
}

/* Keep the same breakpoint as useResponsive; the left pane is out of flow on narrow screens. */
@media (max-width: 1023.98px) {
  .harness { --ws-gutter: clamp(12px, 3vw, 24px); }
  .main { position: relative; }
  .main > .pane-splitter { display: none; }
  .drawer-scrim {
    position: absolute;
    inset: 0;
    z-index: 25;
    background: rgb(15 20 27 / 50%);
  }
}

@media (prefers-reduced-motion: reduce) {
  .harness { --ws-motion: 0s; }
}
</style>
