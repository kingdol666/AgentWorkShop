<script setup lang="ts">
import { message } from 'ant-design-vue'
import { useWorkshopApi, type ChannelSessionSummaryDto, type SessionInviteDto, type WorkProjectDto } from '@/app/composables/workshop/useWorkshopApi'
import { useVisiblePolling } from '@/app/composables/workshop/useVisiblePolling'
import { useWorkspaceSessionPages } from '@/app/composables/workshop/useWorkspaceSessionPages'
import { useWorkspacesStore } from '@/app/stores/workshop/workspaces'
import { useWorkProjects } from '@/app/composables/workshop/useWorkProjects'
import { groupSessionsByWorkspace, loadWorkspaceGroupUiState, saveWorkspaceGroupUiState, type WorkspaceSessionGroup } from './session-directory-groups'

interface SessionChannel {
  id: string
  name: string
  directoryLabel: string
  /** 频道工作目录完整路径(复制路径用;受管目录是 data/workspaces/<uuid>) */
  workspacePath?: string
}

const props = defineProps<{
  wsId: string
  /** 仅包含当前选中频道(由父组件按 channelId 过滤);空 = 未选中/不可见 */
  channels: SessionChannel[]
  channelMetadataState: 'loading' | 'ready' | 'error'
  channelId?: string
  activeSessionId?: string | null
  /** 当前用户自己登记的工作目录 id(决定项目分组是否出现「+」) */
  ownedProjectIds: string[]
  /** 登记工作目录清单(分组标签回退 + 复制 rootPath) */
  workProjects?: WorkProjectDto[]
}>()

const emit = defineEmits<{
  (e: 'open', sessionId: null): void
  (e: 'retryChannels'): void
  (e: 'newSessionInWorkspace', payload: { workProjectId: string | null }): void
  (e: 'viewWorkspaceFiles' | 'archived', payload: { channelId: string, sessionId: string }): void
}>()

const api = useWorkshopApi()
const route = useRoute()
const router = useRouter()
const wsStore = useWorkspacesStore()
const { t, locale } = useI18n()
const { pages, failures, busy, hasMore, loadMore, retry, refresh } = useWorkspaceSessionPages(
  () => props.wsId,
  () => props.channels.map(channel => channel.id),
  () => props.channelId,
  api.listChannelSessionsPaged,
)
const invites = ref<SessionInviteDto[]>([])
const listRevision = useState<number>('aw-session-list-revision', () => 0)

const sessionRows = computed(() => {
  const names = new Map<string, number>()
  for (const channel of props.channels) names.set(channel.name, (names.get(channel.name) ?? 0) + 1)
  return props.channels.flatMap((channel) => {
    const channelLabel = names.get(channel.name) === 1 ? channel.name : `${channel.name} · ${channel.id}`
    return (pages.get(channel.id)?.items ?? []).map(s => ({ s, channelId: channel.id, channelLabel, meta: sessionMeta(s) }))
  }).sort((a, b) => (b.s.lastActiveAt || b.s.createdAt).localeCompare(a.s.lastActiveAt || a.s.createdAt))
})

// ===== workspace(工作目录)分组:登记项目各自成组,其余会话聚合进频道目录组 =====
const workProjectPathById = computed(() => new Map((props.workProjects ?? []).map(p => [p.id, p.rootPath])))
const workProjectNameById = computed(() => new Map((props.workProjects ?? []).map(p => [p.id, p.name])))
const channelDirectoryPath = computed(() => props.channels.length === 1 ? props.channels[0]?.workspacePath : undefined)

const directoryGroups = computed<WorkspaceSessionGroup[]>(() => groupSessionsByWorkspace(
  sessionRows.value,
  {
    workProjectFallback: id => t('chatSessions.projectGroup', { id }),
    projectGroup: id => t('chatSessions.projectGroup', { id }),
    channelDirectory: name => t('chatSessions.managedDirectoryGroup', { name }),
  },
  {
    workProjectPathById: workProjectPathById.value,
    workProjectNameById: workProjectNameById.value,
    channelDirectoryPath: channelDirectoryPath.value,
  },
  [...pinnedGroupIds.value],
))

// ===== 分组折叠/置顶(按 ws+channel 持久化) =====
const collapsedGroupIds = ref(new Set<string>())
const pinnedGroupIds = ref(new Set<string>())
const groupStateScope = computed(() => `${props.wsId}:${props.channelId ?? ''}`)
watch(groupStateScope, (scope) => {
  const state = loadWorkspaceGroupUiState(scope)
  collapsedGroupIds.value = new Set(state.collapsed)
  pinnedGroupIds.value = new Set(state.pinned)
}, { immediate: true })
watch([collapsedGroupIds, pinnedGroupIds], ([collapsed, pinned]) => {
  saveWorkspaceGroupUiState(groupStateScope.value, { collapsed: [...collapsed], pinned: [...pinned] })
}, { deep: true })

const isCollapsed = (id: string): boolean => collapsedGroupIds.value.has(id)
function toggleCollapse(id: string): void {
  const next = new Set(collapsedGroupIds.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  collapsedGroupIds.value = next
}
const isPinned = (id: string): boolean => pinnedGroupIds.value.has(id)
function togglePin(id: string): void {
  const next = new Set(pinnedGroupIds.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  pinnedGroupIds.value = next
}

/** 分组菜单受控单开:打开一个自动收起其他,动作执行后立即收起(antd 默认不关) */
const openMenuId = ref<string | null>(null)
function onMenuOpenChange(id: string, visible: boolean): void {
  openMenuId.value = visible ? id : openMenuId.value === id ? null : openMenuId.value
}

/** 侧栏会话区标题:选中频道后明确「该频道」的会话 */
const sessionsLabel = computed(() => {
  const name = props.channels.length === 1 ? props.channels[0]?.name : undefined
  return name ? `${t('chatSessions.title')} · ${name}` : t('chatSessions.title')
})

function onGroupMenu(group: WorkspaceSessionGroup, key: string | number): void {
  openMenuId.value = null
  if (key === 'new') {
    emit('newSessionInWorkspace', { workProjectId: group.workProjectId })
  }
  else if (key === 'files') {
    // 文件 IDE 按会话授权:用组内最近活跃的会话打开项目文件面板
    const row = group.rows[0]
    if (row) emit('viewWorkspaceFiles', { channelId: row.channelId, sessionId: row.s.id })
  }
  else if (key === 'copy') {
    void copyGroupPath(group)
  }
  else if (key === 'rename') {
    askRename(group)
  }
  else if (key === 'pin') {
    togglePin(group.id)
  }
}

async function copyGroupPath(group: WorkspaceSessionGroup): Promise<void> {
  if (!group.copyPath) return
  try {
    await navigator.clipboard.writeText(group.copyPath)
    message.success(t('chatSessions.pathCopied'))
  }
  catch {
    message.error(t('chatSessions.copyPathFailed'))
  }
}

// ===== 重命名工作目录(仅登记项目;owner 由服务端校验,入口按 ownedProjectIds 收敛) =====
const workProjectsStore = useWorkProjects()
const renaming = ref<string | null>(null)
const renameValue = ref('')
const renameSaving = ref(false)
const canRenameGroup = (group: WorkspaceSessionGroup): boolean =>
  !!group.workProjectId && props.ownedProjectIds.includes(group.workProjectId)

function askRename(group: WorkspaceSessionGroup): void {
  if (!canRenameGroup(group)) return
  renaming.value = group.workProjectId
  const current = (props.workProjects ?? []).find(p => p.id === group.workProjectId)?.name
  renameValue.value = current ?? group.label
  void nextTick(() => {
    ;(document.getElementById(`mini-rename-${group.workProjectId}`) as HTMLInputElement | null)?.focus()
  })
}

function cancelRename(): void {
  renaming.value = null
  renameValue.value = ''
}

async function saveRename(): Promise<void> {
  const projectId = renaming.value
  const name = renameValue.value.trim()
  if (!projectId || !name || renameSaving.value) return
  renameSaving.value = true
  try {
    await api.renameWorkProject(projectId, { name })
    // 共享 useState 同步更新(复制路径/回退标签即时生效),会话行 refresh 拉新 workProjectName
    workProjectsStore.items.value = workProjectsStore.items.value.map(p => p.id === projectId ? { ...p, name } : p)
    renaming.value = null
    renameValue.value = ''
    message.success(t('chatSessions.renameSaved'))
    listRevision.value += 1
    await refresh(true)
  }
  catch (err) {
    const e = err as { data?: { message?: string }, message?: string }
    message.error(e.data?.message ?? e.message ?? t('chatSessions.renameFailed'))
  }
  finally {
    renameSaving.value = false
  }
}

function sessionLocation(channel: string, session: string, wsId = props.wsId) {
  if (wsId !== props.wsId) {
    return { path: `/workshop/w/${encodeURIComponent(wsId)}`, query: { channel, session } }
  }
  return { path: route.path, query: { ...route.query, channel, session }, hash: route.hash }
}

watch([() => props.channelId, () => props.wsId, listRevision], async (_next, _previous, onCleanup) => {
  // Invitations are a global inbox and can refer to channels outside this workspace.
  let current = true
  onCleanup(() => {
    current = false
  })
  const response = await api.listSessionInvites().catch(() => null)
  if (current && response) invites.value = response.data?.invites ?? []
}, { immediate: true })
watch(listRevision, () => void refresh(true))
useVisiblePolling(() => void refresh())

async function accept(invite: SessionInviteDto): Promise<void> {
  try {
    const res = await api.acceptSessionInvite(invite.sessionId)
    const channel = res.data?.channelId ?? invite.channelId
    invites.value = invites.value.filter(item => item.sessionId !== invite.sessionId)
    await wsStore.load()
    const workspaces = wsStore.workspaces.filter(w => w.channelIds.includes(channel))
    const ws = workspaces.find(w => w.id === props.wsId)
      ?? workspaces.find(w => w.id === res.data?.workspaceId)
      ?? workspaces[0]
    message.success(t('chatSessions.inviteAccepted'))
    listRevision.value += 1
    if (ws) await router.push(sessionLocation(channel, invite.sessionId, ws.id))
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
  if (s.workProjectId && s.isMember) parts.push(t('chatSessions.projectDirectory'))
  else if (s.projectId && s.isMember && s.workDirectoryMode) {
    parts.push(t(s.workDirectoryMode === 'managed' ? 'chatSessions.managedDirectory' : 'chatSessions.legacyDirectory'))
  }
  if (s.visibility === 'channel') parts.push(t('chatSessions.public'))
  if (s.status === 'closed') parts.push(t('sessionManage.closed'))
  if (s.humanMemberCount) parts.push(t('chatSessions.memberCount', { p0: s.humanMemberCount }))
  return parts.join(' · ')
}

const archiveLabels = computed(() => locale.value.startsWith('zh')
  ? { archive: '归档会话', confirm: '归档后会话会关闭并移入「设置 → 归档对话」，可恢复或永久删除。', ok: '归档', cancel: '取消', done: '会话已归档', failed: '归档失败' }
  : { archive: 'Archive session', confirm: 'The session will be closed and moved to Settings → Archived chats, where it can be restored or deleted.', ok: 'Archive', cancel: 'Cancel', done: 'Session archived', failed: 'Could not archive the session' })
const canArchiveSession = inject<(id: string) => boolean>('aw:can-archive-session', () => true)
const archiving = ref<string>()
const archiveCandidate = ref<{ channelId: string, sessionId: string } | null>(null)
function askArchive(channelId: string, s: ChannelSessionSummaryDto) {
  archiveCandidate.value = { channelId, sessionId: s.id }
}
function cancelArchive() {
  archiveCandidate.value = null
}
async function archiveSession(channelId: string, s: ChannelSessionSummaryDto) {
  if (archiving.value || !canArchiveSession(s.id)) return
  archiving.value = s.id
  try {
    await api.archiveChannelSession(channelId, s.id)
    message.success(archiveLabels.value.done)
    emit('archived', { channelId, sessionId: s.id })
    listRevision.value += 1
    await refresh(true)
  }
  catch (err) {
    message.error(err instanceof Error ? err.message : archiveLabels.value.failed)
  }
  finally {
    archiving.value = undefined
    archiveCandidate.value = null
  }
}
</script>

<template>
  <div class="mini">
    <button
      type="button"
      class="mini-row mini-new"
      :class="{ active: !!channelId && activeSessionId == null }"
      :disabled="!channelId"
      :title="t('chatSessions.newChat')"
      data-testid="session-mini-group"
      @click="emit('open', null)"
    >
      <span
        class="i-tabler-edit mini-group-icon"
        aria-hidden="true"
      />
      <span class="mini-name">{{ t('chatSessions.newChat') }}</span>
    </button>

    <slot name="shortcuts" />

    <div
      v-if="(busy || channelMetadataState === 'loading') && !sessionRows.length"
      class="mini-sync"
      role="status"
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
          <span class="mini-invite-sub">{{ invite.channelName }} · {{ t('chatSessions.invitedBy', { name: invite.invitedByName }) }}</span>
        </div>
        <div class="mini-invite-actions">
          <button
            type="button"
            class="mini-ia is-primary"
            @click="accept(invite)"
          >
            {{ t('chatSessions.acceptInvite') }}
          </button>
          <button
            type="button"
            class="mini-ia"
            @click="decline(invite)"
          >
            {{ t('chatSessions.declineInvite') }}
          </button>
        </div>
      </div>
    </template>

    <div
      v-if="sessionRows.length || hasMore"
      class="mini-label"
    >
      {{ sessionsLabel }}
    </div>
    <div
      v-for="group in directoryGroups"
      :key="group.id"
      role="group"
      :aria-label="group.label"
    >
      <div
        class="mini-label mini-directory"
        :title="group.label"
      >
        <button
          type="button"
          class="mini-collapse"
          :aria-expanded="!isCollapsed(group.id)"
          :aria-label="isCollapsed(group.id) ? t('chatSessions.expandGroup') : t('chatSessions.collapseGroup')"
          @click="toggleCollapse(group.id)"
        >
          <span
            class="i-tabler-chevron-right"
            :class="{ 'is-open': !isCollapsed(group.id) }"
            aria-hidden="true"
          />
        </button>
        <span
          class="mini-group-icon"
          :class="isPinned(group.id) ? 'i-tabler-pin-filled' : 'i-tabler-folder'"
          aria-hidden="true"
        />
        <span class="mini-group-label">{{ group.label }}</span>
        <span
          v-if="group.rows.length"
          class="mini-label-count"
        >{{ group.rows.length }}</span>
        <button
          v-if="group.workProjectId && ownedProjectIds.includes(group.workProjectId)"
          type="button"
          class="mini-group-action"
          :title="t('chatSessions.newChat')"
          :aria-label="t('chatSessions.newChat')"
          @click="emit('newSessionInWorkspace', { workProjectId: group.workProjectId })"
        >
          <span
            class="i-tabler-plus"
            aria-hidden="true"
          />
        </button>
        <a-dropdown
          :open="openMenuId === group.id"
          trigger="click"
          placement="bottomRight"
          @open-change="onMenuOpenChange(group.id, $event)"
        >
          <button
            type="button"
            class="mini-group-action mini-group-more"
            :title="t('chatSessions.groupActions')"
            :aria-label="t('chatSessions.groupActions')"
          >
            <span
              class="i-tabler-dots"
              aria-hidden="true"
            />
          </button>
          <template #overlay>
            <a-menu
              class="mini-group-menu"
              @click="({ key }: { key: string | number }) => onGroupMenu(group, key)"
            >
              <a-menu-item key="new">
                <span
                  class="i-tabler-plus menu-ic"
                  aria-hidden="true"
                />
                {{ t('chatSessions.new') }}
              </a-menu-item>
              <a-menu-item key="files">
                <span
                  class="i-tabler-folder-open menu-ic"
                  aria-hidden="true"
                />
                {{ t('chatSessions.viewFiles') }}
              </a-menu-item>
              <a-menu-item
                key="copy"
                :disabled="!group.copyPath"
              >
                <span
                  class="i-tabler-copy menu-ic"
                  aria-hidden="true"
                />
                {{ t('chatSessions.copyPath') }}
              </a-menu-item>
              <a-menu-item
                key="rename"
                :disabled="!canRenameGroup(group)"
              >
                <span
                  class="i-tabler-pencil menu-ic"
                  aria-hidden="true"
                />
                {{ t('chatSessions.renameGroup') }}
              </a-menu-item>
              <a-menu-item key="pin">
                <span
                  class="menu-ic"
                  :class="isPinned(group.id) ? 'i-tabler-pin-filled' : 'i-tabler-pin'"
                  aria-hidden="true"
                />
                {{ isPinned(group.id) ? t('chatSessions.unpinGroup') : t('chatSessions.pinGroup') }}
              </a-menu-item>
            </a-menu>
          </template>
        </a-dropdown>
      </div>
      <!-- 就地重命名(登记项目;Esc 取消,Enter 保存) -->
      <div
        v-if="group.workProjectId && renaming === group.workProjectId"
        class="mini-confirm"
        role="form"
        :aria-label="t('chatSessions.renameGroupTitle')"
      >
        <input
          :id="`mini-rename-${group.workProjectId}`"
          v-model="renameValue"
          class="mini-rename-input"
          type="text"
          :maxlength="64"
          :placeholder="t('chatSessions.renameGroupTitle')"
          @keydown.enter.prevent="saveRename"
          @keydown.esc.prevent="cancelRename"
        >
        <div class="mini-confirm-actions">
          <button
            type="button"
            class="mini-confirm-cancel"
            :disabled="renameSaving"
            @click="cancelRename"
          >
            {{ t('common.cancel') }}
          </button>
          <button
            type="button"
            class="mini-confirm-ok"
            :disabled="renameSaving || !renameValue.trim()"
            @click="saveRename"
          >
            {{ renameSaving ? '…' : t('common.save') }}
          </button>
        </div>
      </div>
      <div v-show="!isCollapsed(group.id)">
        <div
          v-for="{ s, channelId: rowChannelId, channelLabel, meta } in group.rows"
          :key="`${rowChannelId}:${s.id}`"
          class="mini-row-wrap"
        >
          <NuxtLink
            :to="sessionLocation(rowChannelId, s.id)"
            no-prefetch
            class="mini-row"
            :class="{ closed: s.status === 'closed', active: channelId === rowChannelId && activeSessionId === s.id }"
            :title="`${s.title} · ${channelLabel}`"
            :aria-current="channelId === rowChannelId && activeSessionId === s.id ? 'true' : undefined"
            :data-testid="`session-mini-${s.id}`"
          >
            <span
              class="mini-dot"
              :class="{ on: s.status === 'active' }"
              aria-hidden="true"
            />
            <span class="mini-session-text">
              <span class="mini-name">{{ s.title }}</span>
              <span class="mini-meta">{{ meta ? `${channelLabel} · ${meta}` : channelLabel }}</span>
            </span>
          </NuxtLink>
          <button
            v-if="s.canManage"
            type="button"
            class="mini-row-action"
            :aria-label="archiveLabels.archive"
            :title="archiveLabels.archive"
            :disabled="!!archiving"
            @click.stop="askArchive(rowChannelId, s)"
          >
            <span
              class="i-tabler-archive"
              aria-hidden="true"
            />
          </button>
          <div
            v-if="archiveCandidate?.sessionId === s.id"
            class="mini-confirm"
            role="alertdialog"
            :aria-label="archiveLabels.archive"
          >
            <p class="mini-confirm-text">
              {{ archiveLabels.confirm }}
            </p>
            <div class="mini-confirm-actions">
              <button
                type="button"
                class="mini-confirm-cancel"
                :disabled="!!archiving"
                @click="cancelArchive"
              >
                {{ archiveLabels.cancel }}
              </button>
              <button
                type="button"
                class="mini-confirm-ok"
                :disabled="!!archiving"
                @click="archiveSession(rowChannelId, s)"
              >
                {{ archiving ? '…' : archiveLabels.ok }}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
    <button
      v-if="hasMore"
      type="button"
      class="mini-more"
      :disabled="busy"
      @click="loadMore"
    >
      {{ busy ? t('common.stateLoading') : t('chatSessions.loadMore') }}
    </button>

    <div
      v-if="failures.size || channelMetadataState === 'error'"
      class="mini-empty"
      role="status"
    >
      {{ t('chatSessions.loadFailed') }}
      <button
        type="button"
        class="mini-more"
        :disabled="busy"
        @click="channelMetadataState === 'error' ? emit('retryChannels') : retry()"
      >
        {{ t('chatSessions.retry') }}
      </button>
    </div>
    <div
      v-else-if="!busy && channelMetadataState === 'ready' && !sessionRows.length && !hasMore"
      class="mini-empty"
    >
      {{ channelId ? t('chatSessions.channelEmpty') : t('chatSessions.selectChannelHint') }}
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
.mini-directory {
  display: flex;
  gap: 4px;
  align-items: center;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mini-collapse {
  display: grid;
  flex: none;
  place-items: center;
  width: 20px;
  height: 20px;
  padding: 0;
  color: var(--chat-ink-faint);
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: 5px;
}
.mini-collapse:hover { color: var(--chat-ink); background: var(--hover-tint); }
.mini-collapse .i-tabler-chevron-right {
  font-size: 12px;
  transition: transform 0.15s ease;
}
.mini-collapse .i-tabler-chevron-right.is-open { transform: rotate(90deg); }
.mini-collapse:focus-visible { outline: 2px solid var(--ws-focus, var(--chat-accent)); outline-offset: -2px; }
.mini-group-icon { flex: none; font-size: 13px; color: var(--chat-ink-faint); }
.mini-group-label { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mini-group-action {
  display: grid;
  flex: none;
  place-items: center;
  width: 22px;
  height: 22px;
  padding: 0;
  color: var(--chat-ink-faint);
  cursor: pointer;
  visibility: hidden;
  background: transparent;
  border: 0;
  border-radius: 5px;
}
.mini-label:hover .mini-group-action, .mini-group-action:focus-visible { visibility: visible; }
.mini-group-action:hover { color: var(--chat-ink); background: var(--hover-tint); }
/* Reserve a trailing column so neither a long title nor the confirmation can wrap the button. */
.mini-row-wrap { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 2px; align-items: center; }
.mini-row-wrap .mini-row { grid-column: 1; grid-row: 1; min-width: 0; }
.mini-row-action {
  display: grid;
  grid-column: 2;
  grid-row: 1;
  place-items: center;
  width: 28px;
  height: 28px;
  padding: 0;
  color: var(--chat-ink-faint);
  cursor: pointer;
  visibility: hidden;
  background: transparent;
  border: 0;
  border-radius: 6px;
}
.mini-row-wrap:hover .mini-row-action,
.mini-row-wrap:focus-within .mini-row-action { visibility: visible; }
.mini-confirm {
  grid-column: 1 / -1;
  grid-row: 2;
  padding: 6px 8px;
  margin: 2px 0 4px 8px;
  font-size: 12px;
  color: var(--chat-ink-soft);
  background: var(--chat-surface);
  border: 1px solid var(--chat-line);
  border-radius: 7px;
}
.mini-confirm-text { margin: 0 0 6px; line-height: 1.45; }
.mini-rename-input {
  width: 100%;
  min-height: 28px;
  padding: 4px 8px;
  margin-bottom: 6px;
  font-size: 12.5px;
  color: var(--chat-ink);
  background: var(--chat-canvas, var(--chat-surface));
  border: 1px solid var(--chat-line-strong);
  border-radius: 6px;
}
.mini-rename-input:focus-visible { outline: 2px solid var(--ws-focus, var(--chat-accent)); outline-offset: -2px; }
.mini-confirm-actions { display: flex; gap: 6px; justify-content: flex-end; }
.mini-confirm-actions button { min-height: 25px; padding: 0 9px; font-size: 12px; cursor: pointer; border-radius: 5px; }
.mini-confirm-cancel { color: var(--chat-ink-soft); background: transparent; border: 1px solid var(--chat-line); }
.mini-confirm-ok { color: var(--on-accent); background: var(--chat-accent); border: 1px solid transparent; }
.mini-confirm-actions button:disabled { cursor: default; opacity: .6; }
@media (hover: none) {
  .mini-row-action, .mini-group-action { visibility: visible; }
}
.mini-row-action:hover { color: var(--chat-ink); background: var(--hover-tint); }
.mini-label-count {
  flex: none;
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
  text-decoration: none;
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
  min-height: 40px;
  margin-bottom: 2px;
  font-weight: 600;
  color: var(--chat-ink);
  background: var(--chat-surface);
  border-color: var(--chat-line);
}
.mini-new:hover:not(:disabled) { background: var(--hover-tint); }
.mini-new:disabled { opacity: 0.55; cursor: not-allowed; }
.mini-group-icon { color: var(--chat-ink-faint); font-size: 14px; }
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
.mini-session-text {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.mini-meta {
  overflow: hidden;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: var(--chat-ink-faint);
  text-overflow: ellipsis;
  white-space: nowrap;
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
.menu-ic { font-size: 14px; margin-inline-end: 2px; }
</style>
