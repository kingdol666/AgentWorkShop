<script setup lang="ts">
/**
 * 会话项目文件 IDE（2026-12-11）。
 *
 * - 文件树按需展开（服务端只返回授权目录的一层）；
 * - 多标签编辑器 + 行号 + 未保存草稿；保存用 expectedRevision 做并发保护；
 * - 桌面端通过服务端签发的一次性 token 在系统文件管理器中打开当前根；
 * - 所有读写仍走会话授权 API，前端不接触绝对路径。
 */
import { onBeforeRouteLeave } from 'vue-router'
import ProjectFileTree from './ProjectFileTree.vue'
import SessionProjectCreate from './SessionProjectCreate.vue'
import type WorkspaceCodeEditor from './WorkspaceCodeEditor.client.vue'
import type { WorkspaceEntry, WorkspaceFileSnapshot, WorkspaceListing } from './session-workspace-types'

const CodeEditor = defineAsyncComponent(() => import('./WorkspaceCodeEditor.client.vue'))
const MAX_TABS = 12

const props = defineProps<{ channelId?: string, sessionId?: string | null, visible: boolean }>()
const { locale } = useI18n()
const http = useHttp()

type FileSnapshot = WorkspaceFileSnapshot
type Tab = { path: string, snapshot?: FileSnapshot, loading: boolean, error?: number }
type Draft = { baseline: FileSnapshot, content: string, conflict: boolean }

const labels = computed(() => locale.value.startsWith('zh')
  ? {
      loading: '正在读取…', empty: '此文件夹为空', select: '选择一个会话查看项目文件',
      error: '无法读取项目文件', forbidden: '你没有此会话文件的访问权限', unavailable: '此会话没有可浏览的受管目录',
      unsupported: '此文件不支持文本预览', truncated: '仅显示部分结果', refresh: '刷新目录',
      save: '保存', saving: '保存中…', readonly: '只读', dirty: '未保存', discard: '放弃修改',
      conflict: '文件已被修改，你的草稿已保留。', saveError: '保存失败，草稿已保留。',
      leave: '项目文件有未保存的修改，确定离开？', editor: '文本编辑器', folder: '项目文件',
      reveal: '在文件管理器中打开工作目录', revealFailed: '无法打开工作目录',
      root: '项目根目录', noFile: '从左侧文件树选择一个文件开始编辑', closeTab: '关闭标签',
      lines: '行', expand: '展开编辑器', shrink: '还原编辑器', find: '查找', wrap: '自动换行', reload: '重新读取文件',
      cancel: '取消', closeDirty: '放弃修改并关闭', tabLimit: '已打开 12 个标签，请先关闭一个。',
    }
  : {
      loading: 'Loading…', empty: 'This folder is empty', select: 'Select a session to view its project files',
      error: 'Could not read project files', forbidden: 'You do not have access to these session files', unavailable: 'No managed directory is available for this session',
      unsupported: 'This file cannot be previewed as text', truncated: 'Showing partial results', refresh: 'Refresh folder',
      save: 'Save', saving: 'Saving…', readonly: 'Read only', dirty: 'Unsaved', discard: 'Discard changes',
      conflict: 'The file changed on disk. Your draft was kept.', saveError: 'Could not save. Your draft was kept.',
      leave: 'Leave with unsaved project file changes?', editor: 'Text editor', folder: 'Project files',
      reveal: 'Open the work folder in the file manager', revealFailed: 'Could not open the work folder',
      root: 'Project root', noFile: 'Select a file from the tree to start editing', closeTab: 'Close tab',
      lines: 'lines', expand: 'Expand editor', shrink: 'Restore editor', find: 'Find', wrap: 'Word wrap', reload: 'Reload file',
      cancel: 'Cancel', closeDirty: 'Discard and close', tabLimit: '12 tabs are open. Close one to open another.',
    })

const workspaceUrl = computed(() => props.channelId && props.sessionId
  ? `/workshop/channels/${encodeURIComponent(props.channelId)}/sessions/${encodeURIComponent(props.sessionId)}/workspace`
  : '')

// ===== tree =====
const expanded = reactive(new Set<string>())
const listings = reactive(new Map<string, WorkspaceEntry[]>())
const dirLoading = reactive(new Set<string>())
const dirErrors = reactive(new Map<string, number>())
const rootListing = shallowRef<WorkspaceListing>()
const rootBusy = ref(false)
const rootError = ref<number>()
const dirRequests = new Map<string, AbortController>()

// ===== editor tabs =====
const tabs = reactive<Tab[]>([])
const activePath = ref('')
const drafts = reactive(new Map<string, Draft>())
const saving = ref(false)
const saveErrors = reactive(new Set<string>())
const closeCandidate = ref('')
const discardCandidate = ref('')
const tabsFull = ref(false)
const wrap = ref(false)
const expandedEditor = ref(false)
const editors = shallowReactive(new Map<string, InstanceType<typeof WorkspaceCodeEditor>>())
function bindEditor(path: string, node: unknown) {
  if (node) editors.set(path, node as InstanceType<typeof WorkspaceCodeEditor>)
  else editors.delete(path)
}
const revealError = ref(false)
const fileRequests = new Map<string, AbortController>()
const desktopBridge = shallowRef<{ revealWorkspaceToken?: (token: string) => Promise<boolean> }>()

const draftKey = (url: string, path: string) => JSON.stringify([url, path])
const statusOf = (error: unknown) => {
  const failed = error as { status?: number, response?: { status?: number } } | undefined
  return failed?.response?.status ?? failed?.status ?? 0
}
const codeOf = (error: unknown) => {
  const failed = error as { code?: string, response?: { data?: { code?: string } } } | undefined
  return failed?.response?.data?.code ?? failed?.code
}
const fileName = (path: string) => path.split('/').at(-1) ?? path
const errorLabel = (status: number) => status === 403
  ? labels.value.forbidden
  : status === 404 || status === 409 || status === 503 ? labels.value.unavailable : status === 415 || status === 413 ? labels.value.unsupported : labels.value.error

const activeTab = computed(() => tabs.find(tab => tab.path === activePath.value))
const activeDraft = computed(() => activePath.value ? drafts.get(draftKey(workspaceUrl.value, activePath.value)) : undefined)
function contentOf(tab: Tab) {
  return drafts.get(draftKey(workspaceUrl.value, tab.path))?.content ?? tab.snapshot?.content ?? ''
}
function changeText(tab: Tab, value: string) {
  const snapshot = tab.snapshot
  if (!snapshot?.canEdit || saving.value || tab.loading || tab.error !== undefined || activeTab.value !== tab) return
  const key = draftKey(workspaceUrl.value, tab.path)
  const previous = drafts.get(key)
  const baseline = previous?.baseline ?? snapshot
  if (value === baseline.content && !previous?.conflict) drafts.delete(key)
  else drafts.set(key, { baseline, content: value, conflict: previous?.conflict ?? false })
}
const canEditActive = computed(() => activeTab.value?.snapshot?.canEdit === true && !activeTab.value.loading && activeTab.value.error === undefined)
const dirtyPaths = computed(() => {
  const paths = new Set<string>()
  const url = workspaceUrl.value
  for (const key of drafts.keys()) {
    try {
      const [draftUrl, path] = JSON.parse(key) as [string, string]
      if (draftUrl === url) paths.add(path)
    }
    catch { /* Ignore malformed local draft keys. */ }
  }
  return paths
})
const createDirectory = computed(() => activePath.value ? activePath.value.split('/').slice(0, -1).join('/') : '')

async function loadDirectory(path: string, force = false) {
  const url = workspaceUrl.value
  if (!url || dirLoading.has(path) || (!force && listings.has(path))) return
  dirRequests.get(path)?.abort()
  const request = new AbortController()
  dirRequests.set(path, request)
  dirLoading.add(path)
  dirErrors.delete(path)
  try {
    const { data } = await http.get<{ data: WorkspaceListing }>(`${url}/entries`, path ? { path } : undefined, { signal: request.signal })
    if (request.signal.aborted || workspaceUrl.value !== url) return
    listings.set(path, data.entries)
    if (path === '') {
      rootListing.value = data
      rootError.value = undefined
    }
  }
  catch (error) {
    if (!request.signal.aborted && workspaceUrl.value === url) {
      dirErrors.set(path, statusOf(error))
      if (path === '') rootError.value = statusOf(error)
    }
  }
  finally {
    if (dirRequests.get(path) === request) {
      dirRequests.delete(path)
      dirLoading.delete(path)
      if (path === '') rootBusy.value = false
    }
  }
}

function toggleDirectory(path: string) {
  if (expanded.has(path)) {
    expanded.delete(path)
    return
  }
  expanded.add(path)
  void loadDirectory(path)
}

async function refreshTree() {
  const url = workspaceUrl.value
  if (!url || rootBusy.value) return
  rootError.value = undefined
  rootBusy.value = true
  await loadDirectory('', true)
  if (workspaceUrl.value !== url || rootError.value !== undefined) return
  await Promise.all([...expanded].map(path => loadDirectory(path, true)))
}

function refreshFile() {
  if (activeTab.value && !saving.value) void fetchFile(activeTab.value.path, activeTab.value)
}

function toggleEditor() {
  expandedEditor.value = !expandedEditor.value
}

function handleEditorUpdate(tab: Tab, content: string) {
  changeText(tab, content)
}

function confirmClose(path: string) {
  drafts.delete(draftKey(workspaceUrl.value, path))
  closeCandidate.value = ''
  closeTab(path)
}

async function fetchFile(path: string, tab: Tab) {
  const url = workspaceUrl.value
  if (!url) return
  fileRequests.get(path)?.abort()
  const request = new AbortController()
  fileRequests.set(path, request)
  tab.loading = true
  tab.error = undefined
  try {
    const { data } = await http.get<{ data: FileSnapshot }>(`${url}/file`, { path }, { signal: request.signal })
    if (request.signal.aborted || workspaceUrl.value !== url) return
    tab.snapshot = data
    const draft = drafts.get(draftKey(url, path))
    if (draft && draft.baseline.revision !== data.revision) drafts.set(draftKey(url, path), { ...draft, conflict: true })
  }
  catch (error) {
    if (!request.signal.aborted && workspaceUrl.value === url) tab.error = statusOf(error)
  }
  finally {
    if (fileRequests.get(path) === request) {
      fileRequests.delete(path)
      tab.loading = false
    }
  }
}

function openFile(path: string) {
  const url = workspaceUrl.value
  if (!url) return
  let tab = tabs.find(item => item.path === path)
  if (!tab) {
    if (tabs.length >= MAX_TABS) {
      tabsFull.value = true
      return
    }
    tab = reactive<Tab>({ path, loading: true })
    tabs.push(tab)
  }
  activePath.value = path
  closeCandidate.value = ''
  discardCandidate.value = ''
  if (!tab.snapshot || tab.error !== undefined) void fetchFile(path, tab)
}

function closeTab(path: string) {
  if (saving.value) return
  const index = tabs.findIndex(tab => tab.path === path)
  if (index < 0) return
  if (dirtyPaths.value.has(path)) {
    closeCandidate.value = path
    return
  }
  tabs.splice(index, 1)
  fileRequests.get(path)?.abort()
  fileRequests.delete(path)
  saveErrors.delete(draftKey(workspaceUrl.value, path))
  tabsFull.value = false
  if (activePath.value === path) activePath.value = tabs[Math.max(0, index - 1)]?.path ?? ''
}

async function save() {
  const url = workspaceUrl.value
  const path = activePath.value
  const draft = activeDraft.value
  if (!url || !draft || draft.conflict || saving.value || !canEditActive.value) return
  const key = draftKey(url, path)
  saving.value = true
  saveErrors.delete(key)
  try {
    const { data } = await http.put<{ data: FileSnapshot }>(`${url}/file`, { path, content: draft.content, expectedRevision: draft.baseline.revision })
    if (workspaceUrl.value === url) {
      const tab = tabs.find(item => item.path === path)
      if (tab) tab.snapshot = data
    }
    if (drafts.get(key) === draft) drafts.delete(key)
  }
  catch (error) {
    if (codeOf(error) === 'SESSION_WORKSPACE_STALE' && drafts.get(key) === draft) drafts.set(key, { ...draft, conflict: true })
    else saveErrors.add(key)
  }
  finally {
    saving.value = false
  }
}

async function discard() {
  discardCandidate.value = ''
  const path = activePath.value
  const url = workspaceUrl.value
  const tab = activeTab.value
  if (saving.value || !tab) return
  const key = draftKey(url, path)
  const draft = drafts.get(key)
  await fetchFile(path, tab)
  if (workspaceUrl.value !== url || tab.error !== undefined || drafts.get(key)?.content !== draft?.content) return
  drafts.delete(key)
  saveErrors.delete(key)
}

async function onCreated(entry: WorkspaceEntry) {
  const url = workspaceUrl.value
  const parts = entry.path.split('/').slice(0, -1)
  for (let index = 1; index <= parts.length; index++) {
    if (workspaceUrl.value !== url) return
    const directory = parts.slice(0, index).join('/')
    expanded.add(directory)
    if (!listings.has(directory)) await loadDirectory(directory)
  }
  if (workspaceUrl.value !== url) return
  void loadDirectory(parts.join('/'), true)
  if (entry.kind === 'file') openFile(entry.path)
}

async function revealFolder() {
  if (!workspaceUrl.value || !desktopBridge.value?.revealWorkspaceToken) return
  revealError.value = false
  try {
    const { data } = await http.post<{ data: { token: string } }>(`${workspaceUrl.value}/reveal`, {})
    const opened = data?.token ? await desktopBridge.value.revealWorkspaceToken(data.token) : false
    if (!opened) revealError.value = true
  }
  catch {
    revealError.value = true
  }
}

watch(workspaceUrl, () => {
  for (const request of dirRequests.values()) request.abort()
  for (const request of fileRequests.values()) request.abort()
  dirRequests.clear()
  fileRequests.clear()
  expanded.clear()
  listings.clear()
  dirLoading.clear()
  dirErrors.clear()
  rootListing.value = undefined
  rootError.value = undefined
  rootBusy.value = false
  tabs.splice(0)
  activePath.value = ''
  closeCandidate.value = ''
  discardCandidate.value = ''
  tabsFull.value = false
  saveErrors.clear()
  editors.clear()
  revealError.value = false
}, { flush: 'sync' })

watch([workspaceUrl, () => props.visible], ([url, visible]) => {
  if (url && visible && !rootListing.value && !rootBusy.value) {
    rootBusy.value = true
    void loadDirectory('')
  }
}, { immediate: true })

function protectDrafts(event: BeforeUnloadEvent) {
  if (!drafts.size) return
  event.preventDefault()
  event.returnValue = ''
}
onMounted(() => {
  window.addEventListener('beforeunload', protectDrafts)
  const bridge = (window as Window & { awDesktop?: { revealWorkspaceToken?: (token: string) => Promise<boolean> } }).awDesktop
  if (typeof bridge?.revealWorkspaceToken === 'function') desktopBridge.value = bridge
})
onBeforeUnmount(() => {
  window.removeEventListener('beforeunload', protectDrafts)
  for (const request of dirRequests.values()) request.abort()
  for (const request of fileRequests.values()) request.abort()
})
onBeforeRouteLeave(() => !drafts.size || window.confirm(labels.value.leave))
</script>

<template>
  <section
    class="project-files"
    :class="{ 'is-expanded': expandedEditor, 'has-tabs': tabs.length }"
    :aria-label="labels.folder"
    @keydown.esc="expandedEditor = false"
  >
    <p
      v-if="!workspaceUrl"
      class="file-status"
    >
      {{ labels.select }}
    </p>
    <template v-else>
      <div class="file-toolbar">
        <span
          class="file-root"
          :title="labels.root"
        >
          <span
            class="i-tabler-folder"
            aria-hidden="true"
          />
          {{ labels.root }}
        </span>
        <button
          type="button"
          :title="labels.refresh"
          :aria-label="labels.refresh"
          :disabled="rootBusy"
          @click="refreshTree"
        >
          <span
            class="i-tabler-refresh"
            aria-hidden="true"
          />
        </button>
        <button
          v-if="desktopBridge"
          type="button"
          :title="labels.reveal"
          :aria-label="labels.reveal"
          @click="revealFolder"
        >
          <span
            class="i-tabler-folder-open"
            aria-hidden="true"
          />
        </button>
        <button
          type="button"
          :title="expandedEditor ? labels.shrink : labels.expand"
          :aria-label="expandedEditor ? labels.shrink : labels.expand"
          :aria-pressed="expandedEditor"
          @click="toggleEditor"
        >
          <span
            :class="expandedEditor ? 'i-tabler-arrows-minimize' : 'i-tabler-arrows-maximize'"
            aria-hidden="true"
          />
        </button>
      </div>
      <p
        v-if="revealError"
        class="file-status"
        role="status"
      >
        {{ labels.revealFailed }}
      </p>
      <SessionProjectCreate
        v-if="rootListing?.canEdit && rootError === undefined"
        :workspace-url="workspaceUrl"
        :directory="createDirectory"
        :disabled="rootBusy || saving"
        @created="onCreated"
      />

      <p
        v-if="rootBusy && !listings.has('')"
        class="file-status"
        role="status"
      >
        {{ labels.loading }}
      </p>
      <p
        v-else-if="rootError !== undefined"
        class="file-status"
        role="status"
      >
        {{ errorLabel(rootError) }}
      </p>
      <p
        v-else-if="listings.has('') && !(listings.get('') ?? []).length"
        class="file-status"
      >
        {{ labels.empty }}
      </p>

      <div class="ide-layout">
        <div class="ide-tree">
          <ul
            v-if="listings.get('')?.length"
            class="tree-root"
          >
            <ProjectFileTree
              v-for="entry in (listings.get('') ?? [])"
              :key="entry.path"
              :entry="entry"
              :depth="0"
              :active-path="activePath"
              :expanded="expanded"
              :listings="listings"
              :loading="dirLoading"
              :dirty="dirtyPaths"
              @open="openFile"
              @toggle="toggleDirectory"
            />
          </ul>
          <p
            v-for="[path, status] in [...dirErrors.entries()]"
            :key="path"
            class="file-status"
            role="status"
          >
            {{ path }}: {{ errorLabel(status) }}
          </p>
          <p
            v-if="rootListing?.truncated"
            class="file-status"
            role="status"
          >
            {{ labels.truncated }}
          </p>
          <p
            v-else-if="rootBusy && listings.has('')"
            class="file-status"
            role="status"
          >
            {{ labels.loading }}
          </p>
        </div>

        <div class="ide-editor">
          <div
            v-if="tabs.length"
            class="file-tabs"
            role="tablist"
          >
            <div
              v-for="tab in tabs"
              :key="tab.path"
              class="file-tab"
              :class="{ 'is-active': activePath === tab.path }"
            >
              <button
                type="button"
                class="file-tab-main"
                role="tab"
                :aria-selected="activePath === tab.path"
                :title="tab.path"
                @click="openFile(tab.path)"
              >
                <span
                  v-if="drafts.has(draftKey(workspaceUrl, tab.path))"
                  class="tab-dirty"
                  aria-hidden="true"
                />
                <span class="file-tab-name">{{ tab.path.split('/').at(-1) }}</span>
              </button>
              <button
                type="button"
                class="file-tab-close"
                :title="labels.closeTab"
                :aria-label="labels.closeTab"
                @click.stop="closeTab(tab.path)"
              >
                <span
                  class="i-tabler-x"
                  aria-hidden="true"
                />
              </button>
            </div>
          </div>

          <p
            v-if="tabsFull"
            class="file-status"
            role="status"
          >
            {{ labels.tabLimit }}
          </p>
          <div
            v-if="closeCandidate"
            class="editor-notice"
            role="group"
            :aria-label="labels.dirty"
          >
            <span :title="closeCandidate">{{ fileName(closeCandidate) }}</span>
            <button
              type="button"
              @click="closeCandidate = ''"
            >
              {{ labels.cancel }}
            </button>
            <button
              type="button"
              @click="confirmClose(closeCandidate)"
            >
              {{ labels.closeDirty }}
            </button>
          </div>
          <template v-if="!tabs.length">
            <div class="editor-empty">
              <span
                class="i-tabler-file-code"
                aria-hidden="true"
              />
              <p>{{ labels.noFile }}</p>
            </div>
          </template>
          <p
            v-else-if="activeTab?.loading && !activeTab.snapshot"
            class="file-status"
            role="status"
          >
            {{ labels.loading }}
          </p>
          <p
            v-else-if="activeTab?.error !== undefined && !activeTab.snapshot"
            class="file-status"
            role="status"
          >
            {{ errorLabel(activeTab.error) }}
            <button
              type="button"
              @click="refreshFile"
            >
              {{ labels.reload }}
            </button>
          </p>
          <template v-else-if="activeTab?.snapshot || activeDraft">
            <div class="file-toolbar file-editor-head">
              <span
                class="file-path"
                :title="activePath"
              >{{ activePath }}</span>
              <span
                v-if="activeDraft || !canEditActive"
                class="file-hint"
              >{{ activeDraft ? labels.dirty : labels.readonly }}</span>
              <button
                type="button"
                :aria-label="labels.find"
                :title="labels.find"
                :disabled="!editors.has(activePath)"
                @click="editors.get(activePath)?.find()"
              >
                <span
                  class="i-tabler-search"
                  aria-hidden="true"
                />
              </button>
              <button
                type="button"
                :aria-pressed="wrap"
                :aria-label="labels.wrap"
                :title="labels.wrap"
                @click="wrap = !wrap"
              >
                <span
                  class="i-tabler-text-wrap"
                  aria-hidden="true"
                />
              </button>
              <button
                type="button"
                :aria-label="labels.reload"
                :title="labels.reload"
                :disabled="saving || activeTab?.loading"
                @click="refreshFile"
              >
                <span
                  class="i-tabler-refresh"
                  aria-hidden="true"
                />
              </button>
              <button
                v-if="canEditActive"
                class="file-save"
                type="button"
                :disabled="!activeDraft || activeDraft.conflict || saving"
                :title="labels.save"
                @click="save"
              >
                <span
                  class="i-tabler-device-floppy"
                  aria-hidden="true"
                />
                {{ saving ? labels.saving : labels.save }}
              </button>
            </div>
            <div
              v-if="activeDraft?.conflict || saveErrors.has(draftKey(workspaceUrl, activePath)) || activeTab?.error !== undefined || activeDraft"
              class="editor-notice"
            >
              <span role="status">{{ activeDraft?.conflict ? labels.conflict : saveErrors.has(draftKey(workspaceUrl, activePath)) ? labels.saveError : activeTab?.error !== undefined ? errorLabel(activeTab.error) : '' }}</span>
              <template v-if="discardCandidate === activePath">
                <button
                  type="button"
                  @click="discardCandidate = ''"
                >
                  {{ labels.cancel }}
                </button>
                <button
                  type="button"
                  :disabled="saving"
                  @click="discard"
                >
                  {{ labels.discard }}
                </button>
              </template>
              <button
                v-else-if="activeDraft"
                type="button"
                :disabled="saving"
                @click="discardCandidate = activePath"
              >
                {{ labels.discard }}
              </button>
            </div>
          </template>
          <div
            v-show="activeTab?.snapshot || activeDraft"
            class="editor-body"
          >
            <ClientOnly>
              <template
                v-for="tab in tabs"
                :key="tab.path"
              >
                <CodeEditor
                  v-if="tab.snapshot"
                  v-show="activePath === tab.path"
                  :ref="node => bindEditor(tab.path, node)"
                  :model-value="contentOf(tab)"
                  :label="`${labels.editor}: ${tab.path}`"
                  :path="tab.path"
                  :read-only="!tab.snapshot.canEdit || saving || tab.loading || tab.error !== undefined"
                  :wrap="wrap"
                  @update:model-value="handleEditorUpdate(tab, $event)"
                  @save="save"
                />
              </template>
              <template #fallback>
                <p class="file-status">
                  {{ labels.loading }}
                </p>
              </template>
            </ClientOnly>
          </div>
        </div>
      </div>
    </template>
  </section>
</template>

<style scoped>
.project-files { display: flex; flex: 1 1 0; flex-direction: column; min-width: 0; min-height: 0; overflow: hidden; container-type: inline-size; }
.project-files.is-expanded { position: fixed; z-index: 80; inset: 12px; background: var(--chat-canvas); border: 1px solid var(--ws-line); border-radius: 8px; box-shadow: 0 0 0 16px var(--chat-canvas); }
.file-toolbar { display: flex; flex: none; flex-wrap: wrap; gap: 4px; align-items: center; min-height: 36px; padding: 3px 8px; border-bottom: 1px solid var(--ws-line); }
.file-root { display: inline-flex; flex: 1 1 auto; gap: 7px; align-items: center; min-width: 0; overflow: hidden; font-size: 13px; font-weight: 550; color: var(--chat-ink); text-overflow: ellipsis; white-space: nowrap; }
.file-root .i-tabler-folder { flex: none; color: var(--chat-ink-soft); }
.project-files button { display: inline-flex; gap: 6px; align-items: center; justify-content: center; min-width: 28px; min-height: 28px; padding: 2px 6px; font-size: 13px; color: inherit; white-space: nowrap; cursor: pointer; background: transparent; border: 0; border-radius: 5px; }
.project-files button:not(:disabled):hover, .project-files button[aria-pressed='true'] { background: var(--ws-hover); }
.project-files button:disabled { cursor: default; opacity: .52; }
.project-files button:focus-visible { outline: 2px solid var(--ws-focus); outline-offset: -2px; }
.file-status { padding: 8px 12px; margin: 0; font-size: 13px; color: var(--chat-ink-soft); overflow-wrap: anywhere; }
.ide-layout { display: flex; flex: 1 1 0; flex-direction: column; min-height: 0; }
.ide-tree { flex: 1 1 auto; min-height: 42px; padding: 4px 5px 6px; overflow: auto; border-bottom: 1px solid var(--ws-line); scrollbar-width: thin; }
.has-tabs .ide-tree { flex: 0 1 34%; max-height: 46%; }
.tree-root { padding: 0; margin: 0; }
.ide-editor { display: flex; flex: 1 1 0; flex-direction: column; min-width: 0; min-height: 0; }
.project-files:not(.has-tabs) .ide-editor { flex: 0 0 auto; }
.file-tabs { display: flex; flex: none; align-items: stretch; max-width: 100%; padding: 2px 4px 0; overflow-x: auto; background: var(--ws-panel); border-bottom: 1px solid var(--ws-line); scrollbar-width: thin; }
.file-tab { display: flex; flex: none; align-items: center; min-width: 0; max-width: 208px; border: 1px solid transparent; border-radius: 5px 5px 0 0; }
.file-tab.is-active { background: var(--chat-canvas); border-color: var(--ws-line); border-bottom-color: transparent; }
.project-files .file-tab-main { justify-content: start; min-width: 0; padding: 2px 4px 2px 8px; overflow: hidden; color: var(--chat-ink-soft); }
.file-tab.is-active .file-tab-main { color: var(--chat-ink); }
.file-tab-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tab-dirty { flex: none; width: 6px; height: 6px; background: var(--chat-accent); border-radius: 50%; }
.project-files .file-tab-close { flex: none; color: var(--chat-ink-soft); }
.file-tab-close .i-tabler-x { font-size: 13px; }
.file-path { flex: 1 1 64px; min-width: 0; overflow: hidden; font: 12px/1.4 var(--font-mono); color: var(--chat-ink-soft); text-overflow: ellipsis; white-space: nowrap; }
.file-hint { font-size: 12px; color: var(--chat-ink-soft); white-space: nowrap; }
.project-files .file-save:not(:disabled) { color: var(--chat-ink); background: var(--ws-hover); }
.editor-empty { display: flex; gap: 8px; align-items: center; justify-content: center; padding: 12px; color: var(--chat-ink-soft); }
.editor-empty p { margin: 0; font-size: 13px; }
.editor-body { position: relative; flex: 1 1 0; min-height: 56px; overflow: hidden; background: var(--chat-canvas); }
.editor-notice { display: flex; flex: none; flex-wrap: wrap; gap: 4px; align-items: center; justify-content: flex-end; padding: 2px 8px; font-size: 12px; color: var(--chat-ink-soft); border-bottom: 1px solid var(--ws-line); }
.editor-notice span:not(:empty) { flex: 1 1 100px; min-width: 0; overflow-wrap: anywhere; }
.editor-notice button:last-child { text-decoration: underline; text-underline-offset: 3px; }
@container (min-width: 640px) {
  .ide-layout { flex-direction: row; }
  .ide-tree, .has-tabs .ide-tree { flex: 0 0 220px; max-height: none; border-inline-end: 1px solid var(--ws-line); border-bottom: 0; }
  .project-files:not(.has-tabs) .ide-editor { flex: 1 1 auto; justify-content: center; }
}
@media (pointer: coarse) {
  .project-files button { min-width: 40px; min-height: 40px; }
}
@media (max-width: 540px) {
  .project-files.is-expanded { inset: 0; border-radius: 0; }
}
</style>
