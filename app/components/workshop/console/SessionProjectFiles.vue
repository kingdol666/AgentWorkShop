<script setup lang="ts">
/**
 * 会话项目文件 IDE（2026-12-11）。
 *
 * - 文件树按需展开（服务端只返回授权目录的一层）；
 * - 多标签编辑器 + 行号 + 未保存草稿；保存用 expectedRevision 做并发保护；
 * - 桌面端通过服务端签发的一次性 token 在系统文件管理器中打开当前根；
 * - 所有读写仍走会话授权 API，前端不接触绝对路径。
 */
import ProjectFileTree from './ProjectFileTree.vue'
import SessionProjectCreate from './SessionProjectCreate.vue'
import WorkProjectPicker from '@/app/components/workshop/WorkProjectPicker.vue'
import { useWorkProjects } from '@/app/composables/workshop/useWorkProjects'
import type { WorkProjectDto } from '@/app/composables/workshop/useWorkshopApi'
import type { IdeFileContext, IdeSource, SessionMetaLite } from '@/app/composables/workshop/ide-types'
import type WorkspaceCodeEditor from './WorkspaceCodeEditor.client.vue'
import type WorkspaceDocumentEditor from './document/WorkspaceDocumentEditor.client.vue'
import type { WorkspaceEntry, WorkspaceFileSnapshot, WorkspaceListing } from './session-workspace-types'
import { decodeBase64Bytes, documentKindLabel, encodeBase64Bytes, formatBytes, isBinarySnapshot } from './document/workspace-document'
import { planBinaryFetch } from './document/binary-document-state'

const CodeEditor = defineAsyncComponent(() => import('./WorkspaceCodeEditor.client.vue'))
const DocumentEditor = defineAsyncComponent(() => import('./document/WorkspaceDocumentEditor.client.vue'))
const MAX_TABS = 12
const MAX_AUTO_EXPAND_DIRS = 8

const props = defineProps<{
  channelId?: string
  sessionId?: string | null
  visible: boolean
  mode?: 'panel' | 'ide'
  sessionMeta?: SessionMetaLite | null
  workProjectId?: string | null
}>()
const emit = defineEmits<{
  (e: 'activeFile', context: IdeFileContext | null): void
  (e: 'sourceChange', source: IdeSource | null): void
}>()
const { locale } = useI18n()
const http = useHttp()
const { items: workProjects, refresh: refreshWorkProjects } = useWorkProjects()

type FileSnapshot = WorkspaceFileSnapshot
type Tab = { path: string, snapshot?: FileSnapshot, loading: boolean, error?: number }
type Draft = { baseline: FileSnapshot, content: string, conflict: boolean }
type BinaryState = { dirty: boolean, conflict: boolean, error: string }

const labels = computed(() => locale.value.startsWith('zh')
  ? {
      loading: '正在读取…', empty: '此文件夹为空', select: '选择一个项目文件夹开始编辑',
      error: '无法读取项目文件', forbidden: '你没有此文件的访问权限', unavailable: '此目录不可用或未受管',
      unsupported: '此文件格式暂不支持在线查看/编辑', truncated: '仅显示部分结果', refresh: '刷新目录',
      save: '保存', saving: '保存中…', readonly: '只读', dirty: '未保存', discard: '放弃修改',
      conflict: '文件已被修改，你的草稿已保留。', saveError: '保存失败，草稿已保留。',
      leave: '项目文件有未保存的修改，确定离开？', editor: '文本编辑器', folder: '项目文件',
      reveal: '在文件管理器中打开工作目录', revealFailed: '无法打开工作目录',
      root: '项目根目录', sessionRoot: '会话工作目录', projectBadge: '项目', sessionBadge: '会话',
      chooseFolder: '选择项目文件夹', projects: '项目文件夹', openFolder: '打开其他文件夹…',
      switchConfirm: '当前文件有未保存修改，切换后草稿将丢失。', switchDiscard: '放弃并切换',
      searchFiles: '搜索文件…', noMatches: '没有匹配的文件', breadcrumb: '文件路径',
      emptyTitle: '打开项目文件夹', emptyHint: '选择已登记的项目文件夹，或添加本机目录开始编辑。',
      openFolderAction: '选择文件夹…', noFile: '从左侧文件树选择一个文件开始编辑', closeTab: '关闭标签',
      lines: '行', expand: '展开编辑器', shrink: '还原编辑器', find: '查找', wrap: '自动换行', reload: '重新读取文件',
      cancel: '取消', closeDirty: '放弃修改并关闭', tabLimit: '已打开 12 个标签，请先关闭一个。',
    }
  : {
      loading: 'Loading…', empty: 'This folder is empty', select: 'Choose a project folder to start editing',
      error: 'Could not read project files', forbidden: 'You do not have access to these files', unavailable: 'This directory is unavailable or unmanaged',
      unsupported: 'This file format is not supported for viewing/editing yet', truncated: 'Showing partial results', refresh: 'Refresh folder',
      save: 'Save', saving: 'Saving…', readonly: 'Read only', dirty: 'Unsaved', discard: 'Discard changes',
      conflict: 'The file changed on disk. Your draft was kept.', saveError: 'Could not save. Your draft was kept.',
      leave: 'Leave with unsaved project file changes?', editor: 'Text editor', folder: 'Project files',
      reveal: 'Open the work folder in the file manager', revealFailed: 'Could not open the work folder',
      root: 'Project root', sessionRoot: 'Session workspace', projectBadge: 'Project', sessionBadge: 'Session',
      chooseFolder: 'Choose project folder', projects: 'Project folders', openFolder: 'Open another folder…',
      switchConfirm: 'This file has unsaved changes. Switching will discard your draft.', switchDiscard: 'Discard and switch',
      searchFiles: 'Search files…', noMatches: 'No matching files', breadcrumb: 'File path',
      emptyTitle: 'Open a project folder', emptyHint: 'Choose a registered project folder or add a local directory to start editing.',
      openFolderAction: 'Choose folder…', noFile: 'Select a file from the tree to start editing', closeTab: 'Close tab',
      lines: 'lines', expand: 'Expand editor', shrink: 'Restore editor', find: 'Find', wrap: 'Word wrap', reload: 'Reload file',
      cancel: 'Cancel', closeDirty: 'Discard and close', tabLimit: '12 tabs are open. Close one to open another.',
    })

// ===== file source (session workspace or registered project folder) =====
const sessionSource = computed<IdeSource | null>(() => {
  if (!props.channelId || !props.sessionId) return null
  return {
    key: `session:${props.channelId}:${props.sessionId}`,
    kind: 'session',
    channelId: props.channelId,
    sessionId: props.sessionId,
    label: props.sessionMeta?.workProjectName || labels.value.sessionRoot,
    workProjectId: props.sessionMeta?.workProjectId ?? null,
    rootPath: workProjects.value.find(project => project.id === props.sessionMeta?.workProjectId)?.rootPath,
  }
})
const projectSources = computed<IdeSource[]>(() => workProjects.value.map(project => ({
  key: `project:${project.id}`,
  kind: 'work-project',
  projectId: project.id,
  label: project.name,
  rootPath: project.rootPath,
})))
const activeSource = shallowRef<IdeSource | null>(null)
const sourceMenuOpen = ref(false)
const pickerOpen = ref(false)
const pendingSwitch = ref<IdeSource | null>(null)
const filterQuery = ref('')
const activeLineStart = ref<number | undefined>()
const activeLineEnd = ref<number | undefined>()
const autoExpandedUrl = ref('')

const workspaceUrl = computed(() => {
  const source = activeSource.value
  if (!source) return ''
  if (source.kind === 'session' && source.channelId && source.sessionId) {
    return `/workshop/channels/${encodeURIComponent(source.channelId)}/sessions/${encodeURIComponent(source.sessionId)}/workspace`
  }
  if (source.kind === 'work-project' && source.projectId) {
    return `/workshop/work-projects/${encodeURIComponent(source.projectId)}/workspace`
  }
  return ''
})

function projectSourceOf(id: string | null | undefined): IdeSource | null {
  if (!id) return null
  return projectSources.value.find(source => source.projectId === id) ?? null
}

function initialSource(): IdeSource | null {
  if (sessionSource.value) return sessionSource.value
  return projectSourceOf(props.workProjectId) ?? projectSources.value[0] ?? null
}

function applySource(next: IdeSource | null) {
  pendingSwitch.value = null
  sourceMenuOpen.value = false
  activeSource.value = next
  emit('sourceChange', next)
}

function requestSource(next: IdeSource) {
  if (activeSource.value?.key === next.key) {
    sourceMenuOpen.value = false
    return
  }
  if (hasUnsavedChanges()) {
    pendingSwitch.value = next
    sourceMenuOpen.value = false
    return
  }
  applySource(next)
}

function confirmPendingSwitch() {
  const next = pendingSwitch.value
  if (!next) return
  drafts.clear()
  clearBinaryState()
  saveErrors.clear()
  closeCandidate.value = ''
  discardCandidate.value = ''
  applySource(next)
}

function clearBinaryState() {
  binaryStates.clear()
  binaryBytes.clear()
  binaryKeys.clear()
  documentEditors.clear()
}

function cancelPendingSwitch() {
  pendingSwitch.value = null
}

async function onProjectPicked(project: WorkProjectDto | null) {
  pickerOpen.value = false
  if (!project) return
  const existing = projectSourceOf(project.id)
  const next: IdeSource = existing ?? {
    key: `project:${project.id}`,
    kind: 'work-project',
    projectId: project.id,
    label: project.name,
    rootPath: project.rootPath,
  }
  requestSource(next)
  if (!existing) await refreshWorkProjects()
}

watch(() => props.sessionMeta?.workProjectName, () => {
  if (activeSource.value?.kind === 'session' && sessionSource.value) activeSource.value = sessionSource.value
})

function sourceKindLabel(source: IdeSource): string {
  return source.kind === 'session' ? labels.value.sessionBadge : labels.value.projectBadge
}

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
const documentEditors = shallowReactive(new Map<string, InstanceType<typeof WorkspaceDocumentEditor>>())
const binaryBytes = shallowReactive(new Map<string, Uint8Array>())
const binaryStates = reactive(new Map<string, BinaryState>())
const binaryKeys = reactive(new Map<string, number>())
function bindDocumentEditor(path: string, node: unknown) {
  if (node) documentEditors.set(path, node as InstanceType<typeof WorkspaceDocumentEditor>)
  else documentEditors.delete(path)
}
function binaryStateOf(path: string): BinaryState | undefined {
  return binaryStates.get(path)
}
function bumpBinaryKey(path: string) {
  binaryKeys.set(path, (binaryKeys.get(path) ?? 0) + 1)
}
function hasUnsavedChanges(): boolean {
  return drafts.size > 0 || [...binaryStates.values()].some(state => state.dirty || state.conflict)
}
function forgetBinary(path: string) {
  binaryStates.delete(path)
  binaryBytes.delete(path)
  binaryKeys.delete(path)
  documentEditors.delete(path)
}
const revealError = ref(false)
const fileRequests = new Map<string, AbortController>()
const desktopBridge = shallowRef<{ revealWorkspaceToken?: (token: string) => Promise<boolean> }>()

function sameProjectAsSession(): boolean {
  const current = activeSource.value
  return current?.kind === 'work-project' && !!current.projectId
    && props.sessionMeta?.workProjectId === current.projectId
}

watch(() => props.sessionId, (id, previousId) => {
  if (id && sessionSource.value) {
    if (activeSource.value?.key !== sessionSource.value.key) {
      const current = activeSource.value
      const startingFromProject = !previousId && current?.kind === 'work-project'
        && !!current.projectId && current.projectId === props.workProjectId
      // New session started from the currently open project: wait for its meta so the
      // project source (and its open tabs) can stay put when the root is identical.
      if (startingFromProject && props.sessionMeta?.id !== props.sessionId) return
      if (sameProjectAsSession()) return
      if (hasUnsavedChanges() && current) pendingSwitch.value = sessionSource.value
      else applySource(sessionSource.value)
    }
    return
  }
  if (!id && activeSource.value?.kind === 'session') {
    applySource(initialSource())
  }
}, { immediate: true })

watch(() => props.sessionMeta?.workProjectId, () => {
  if (!props.sessionId || !sessionSource.value) return
  if (activeSource.value?.key === sessionSource.value.key || sameProjectAsSession()) return
  if (hasUnsavedChanges() && activeSource.value) pendingSwitch.value = sessionSource.value
  else applySource(sessionSource.value)
})

watch([workProjects, () => props.workProjectId], () => {
  if (!activeSource.value) {
    const next = initialSource()
    if (next) applySource(next)
  }
  else if (activeSource.value.kind === 'work-project' && !workProjects.value.some(project => project.id === activeSource.value?.projectId)) {
    applySource(initialSource())
  }
}, { immediate: true })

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
const isBinaryActive = computed(() => isBinarySnapshot(activeTab.value?.snapshot))
const activeBinaryState = computed(() => activePath.value ? binaryStateOf(activePath.value) : undefined)
const activeBinaryDirty = computed(() => Boolean(activeBinaryState.value?.dirty || activeBinaryState.value?.conflict))
const isDirtyActive = computed(() => Boolean(activeDraft.value) || activeBinaryDirty.value)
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
  for (const [path, state] of binaryStates) {
    if (state.dirty || state.conflict) paths.add(path)
  }
  return paths
})
const createDirectory = computed(() => activePath.value ? activePath.value.split('/').slice(0, -1).join('/') : '')
const breadcrumbs = computed(() => {
  const source = activeSource.value
  if (!source) return []
  const rootParts = source.rootPath
    ? source.rootPath.replace(/\\/g, '/').split('/').filter(Boolean)
    : [source.label]
  const fileParts = activePath.value ? activePath.value.split('/') : []
  const crumbs = [
    ...rootParts.map(part => ({ label: part, path: '', current: false })),
    ...fileParts.map((part, index) => ({
      label: part,
      path: fileParts.slice(0, index + 1).join('/'),
      current: index === fileParts.length - 1,
    })),
  ]
  if (crumbs.length <= 5 || !activePath.value) return crumbs
  return [
    crumbs[0]!,
    { label: '…', path: '', current: false },
    ...crumbs.slice(-3),
  ]
})
const activeFileContext = computed<IdeFileContext | null>(() => {
  const source = activeSource.value
  const tab = activeTab.value
  if (!source || !tab) return null
  return {
    path: tab.path,
    fileName: fileName(tab.path),
    sourceKey: source.key,
    sourceKind: source.kind,
    projectId: source.projectId,
    sessionId: source.sessionId,
    lineStart: activeLineStart.value,
    lineEnd: activeLineEnd.value,
    dirty: drafts.has(draftKey(workspaceUrl.value, tab.path))
      || Boolean(binaryStates.get(tab.path)?.dirty || binaryStates.get(tab.path)?.conflict),
  }
})
watch(activeFileContext, (context) => {
  emit('activeFile', context)
}, { immediate: true })
watch(() => activePath.value, () => {
  activeLineStart.value = undefined
  activeLineEnd.value = undefined
})
watch(() => props.mode, () => {
  autoExpandedUrl.value = ''
})

async function loadDirectory(path: string, force = false) {
  const url = workspaceUrl.value
  if (!url || dirLoading.has(path) || (!force && listings.has(path))) return
  dirRequests.get(path)?.abort()
  const request = new AbortController()
  dirRequests.set(path, request)
  dirLoading.add(path)
  dirErrors.delete(path)
  try {
    const { data } = await http.get<{ data: WorkspaceListing }>(`${url}/entries`, path ? { path } : undefined, { signal: request.signal, silentError: true })
    if (request.signal.aborted || workspaceUrl.value !== url) return
    listings.set(path, data.entries)
    if (path === '') {
      rootListing.value = data
      rootError.value = undefined
      void autoExpandRoot(url)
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

async function autoExpandRoot(url: string) {
  if (props.mode !== 'ide' || autoExpandedUrl.value === url) return
  const root = rootListing.value
  if (!root) return
  autoExpandedUrl.value = url
  const directories = root.entries.filter(entry => entry.kind === 'directory').slice(0, MAX_AUTO_EXPAND_DIRS)
  await Promise.all(directories.map((directory) => {
    expanded.add(directory.path)
    return loadDirectory(directory.path)
  }))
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
  const tab = activeTab.value
  if (!tab || saving.value) return
  if (isBinarySnapshot(tab.snapshot)) {
    if (activeBinaryDirty.value) {
      discardCandidate.value = tab.path
      return
    }
    void fetchFile(tab.path, tab, true)
    return
  }
  void fetchFile(tab.path, tab)
}

function toggleEditor() {
  expandedEditor.value = !expandedEditor.value
}

function handleEditorUpdate(tab: Tab, content: string) {
  changeText(tab, content)
}

function onEditorSelection(tab: Tab, selection: { lineStart: number, lineEnd: number, empty: boolean }) {
  if (tab.path !== activePath.value) return
  if (selection.empty) {
    activeLineStart.value = undefined
    activeLineEnd.value = undefined
    return
  }
  activeLineStart.value = selection.lineStart
  activeLineEnd.value = selection.lineEnd
}

function confirmClose(path: string) {
  drafts.delete(draftKey(workspaceUrl.value, path))
  forgetBinary(path)
  closeCandidate.value = ''
  closeTab(path)
}

function onDocumentChange(tab: Tab) {
  const state = binaryStates.get(tab.path)
  if (state) {
    state.dirty = true
    state.error = ''
  }
  else {
    binaryStates.set(tab.path, { dirty: true, conflict: false, error: '' })
  }
}

function onDocumentError(tab: Tab, message: string) {
  const state = binaryStates.get(tab.path)
  if (state) state.error = message
  else binaryStates.set(tab.path, { dirty: false, conflict: false, error: message })
}

async function fetchFile(path: string, tab: Tab, resetBinary = false) {
  const url = workspaceUrl.value
  if (!url) return
  fileRequests.get(path)?.abort()
  const request = new AbortController()
  fileRequests.set(path, request)
  tab.loading = true
  tab.error = undefined
  try {
    const { data } = await http.get<{ data: FileSnapshot }>(`${url}/file`, { path }, { signal: request.signal, silentError: true })
    if (request.signal.aborted || workspaceUrl.value !== url) return
    if (isBinarySnapshot(data)) {
      const plan = planBinaryFetch(binaryStates.get(path), binaryBytes.has(path), resetBinary)
      // 有未保存草稿时只标冲突:保留旧字节与编辑器实例,不能把磁盘内容盖掉草稿却提示“草稿已保留”。
      const nextBytes = plan.replaceBytes ? decodeBase64Bytes(data.content) : null
      tab.snapshot = data
      if (nextBytes) {
        bumpBinaryKey(path)
        binaryBytes.set(path, nextBytes)
      }
      if (plan.resetState) binaryStates.set(path, { dirty: false, conflict: false, error: '' })
      else if (plan.markConflict) {
        const state = binaryStates.get(path)
        if (state) state.conflict = true
      }
      return
    }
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
  if (binaryStates.has(path) || binaryBytes.has(path)) forgetBinary(path)
  saveErrors.delete(draftKey(workspaceUrl.value, path))
  tabsFull.value = false
  if (activePath.value === path) activePath.value = tabs[Math.max(0, index - 1)]?.path ?? ''
}

async function save() {
  const url = workspaceUrl.value
  const path = activePath.value
  const tab = activeTab.value
  if (!url || !tab || saving.value || !canEditActive.value) return
  const key = draftKey(url, path)
  const snapshot = tab.snapshot
  if (isBinarySnapshot(snapshot)) {
    const state = binaryStates.get(path)
    if (!state || state.conflict || !state.dirty) return
    const editor = documentEditors.get(path)
    if (!editor) return
    saving.value = true
    saveErrors.delete(key)
    try {
      const bytes = await editor.saveBytes()
      const { data } = await http.put<{ data: FileSnapshot }>(`${url}/file`, {
        path, contentBase64: encodeBase64Bytes(bytes), expectedRevision: snapshot!.revision,
      }, { silentError: true })
      if (workspaceUrl.value === url) {
        tab.snapshot = data
        editor.markSaved?.()
        state.dirty = false
        state.conflict = false
        state.error = ''
      }
    }
    catch (error) {
      if (codeOf(error) === 'SESSION_WORKSPACE_STALE') state.conflict = true
      else saveErrors.add(key)
    }
    finally {
      saving.value = false
    }
    return
  }
  const draft = activeDraft.value
  if (!draft || draft.conflict) return
  saving.value = true
  saveErrors.delete(key)
  try {
    const { data } = await http.put<{ data: FileSnapshot }>(`${url}/file`, { path, content: draft.content, expectedRevision: draft.baseline.revision }, { silentError: true })
    if (workspaceUrl.value === url) {
      const current = tabs.find(item => item.path === path)
      if (current) current.snapshot = data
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
  if (isBinarySnapshot(tab.snapshot)) {
    await fetchFile(path, tab, true)
    if (workspaceUrl.value !== url || tab.error !== undefined) return
    binaryStates.set(path, { dirty: false, conflict: false, error: '' })
    saveErrors.delete(key)
    return
  }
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
  if (activeSource.value?.kind !== 'session' || !workspaceUrl.value || !desktopBridge.value?.revealWorkspaceToken) return
  revealError.value = false
  try {
    const { data } = await http.post<{ data: { token: string } }>(`${workspaceUrl.value}/reveal`, {}, { silentError: true })
    const opened = data?.token ? await desktopBridge.value.revealWorkspaceToken(data.token) : false
    if (!opened) revealError.value = true
  }
  catch {
    revealError.value = true
  }
}

async function openPath(path: string, options?: { lineStart?: number, lineEnd?: number }) {
  const url = workspaceUrl.value
  if (!url || !path) return false
  const segments = path.split('/')
  if (!segments.length || segments.some(segment => !segment || segment === '.' || segment === '..')) return false
  for (let index = 1; index < segments.length; index++) {
    const directory = segments.slice(0, index).join('/')
    expanded.add(directory)
    if (!listings.has(directory)) await loadDirectory(directory)
    if (workspaceUrl.value !== url) return false
  }
  openFile(path)
  const tab = tabs.find(item => item.path === path)
  if (!tab) return false
  for (let attempt = 0; attempt < 80 && !tab.snapshot && tab.error === undefined; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 50))
    if (workspaceUrl.value !== url) return false
  }
  if (options?.lineStart) {
    await nextTick()
    editors.get(path)?.revealLine?.(options.lineStart, options.lineEnd)
  }
  return true
}

async function openSessionPath(path: string, options?: { lineStart?: number, lineEnd?: number }) {
  const target = sessionSource.value
  if (!target) return false
  if (activeSource.value?.key !== target.key && !sameProjectAsSession()) {
    if (hasUnsavedChanges()) {
      pendingSwitch.value = target
      return false
    }
    applySource(target)
    await nextTick()
  }
  return openPath(path, options)
}

function hasUnsavedFiles() {
  return hasUnsavedChanges()
}

defineExpose({ openPath, openSessionPath, hasUnsavedFiles })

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
  activeLineStart.value = undefined
  activeLineEnd.value = undefined
  filterQuery.value = ''
  autoExpandedUrl.value = ''
  closeCandidate.value = ''
  discardCandidate.value = ''
  tabsFull.value = false
  saveErrors.clear()
  editors.clear()
  clearBinaryState()
  revealError.value = false
}, { flush: 'sync' })

watch([workspaceUrl, () => props.visible], ([url, visible]) => {
  if (url && visible && !rootListing.value && !rootBusy.value) {
    rootBusy.value = true
    void loadDirectory('')
  }
}, { immediate: true })

function protectDrafts(event: BeforeUnloadEvent) {
  if (!hasUnsavedChanges()) return
  event.preventDefault()
  event.returnValue = ''
}
onMounted(() => {
  window.addEventListener('beforeunload', protectDrafts)
  const bridge = (window as Window & { awDesktop?: { revealWorkspaceToken?: (token: string) => Promise<boolean> } }).awDesktop
  if (typeof bridge?.revealWorkspaceToken === 'function') desktopBridge.value = bridge
  void refreshWorkProjects()
  if (!activeSource.value) {
    const next = initialSource()
    if (next) applySource(next)
  }
})
onBeforeUnmount(() => {
  window.removeEventListener('beforeunload', protectDrafts)
  for (const request of dirRequests.values()) request.abort()
  for (const request of fileRequests.values()) request.abort()
})
</script>

<template>
  <section
    class="project-files"
    :class="{ 'is-expanded': expandedEditor, 'has-tabs': tabs.length, 'is-ide': mode === 'ide' }"
    :aria-label="labels.folder"
    @keydown.esc="expandedEditor = false"
  >
    <WorkProjectPicker
      v-model:open="pickerOpen"
      :selected-id="activeSource?.kind === 'work-project' ? activeSource.projectId ?? null : null"
      @select="onProjectPicked"
    />
    <div class="file-toolbar">
      <div class="source-switch">
        <button
          type="button"
          class="file-root source-trigger"
          :aria-expanded="sourceMenuOpen"
          aria-haspopup="menu"
          :title="activeSource?.rootPath ?? labels.chooseFolder"
          @click="sourceMenuOpen = !sourceMenuOpen"
        >
          <span
            class="i-tabler-folder"
            aria-hidden="true"
          />
          <span class="source-label">{{ activeSource?.label ?? labels.chooseFolder }}</span>
          <span
            v-if="activeSource"
            class="source-kind"
          >{{ sourceKindLabel(activeSource) }}</span>
          <span
            class="i-tabler-chevron-down source-chevron"
            :class="{ 'is-open': sourceMenuOpen }"
            aria-hidden="true"
          />
        </button>
        <div
          v-if="sourceMenuOpen"
          class="source-menu"
          role="menu"
        >
          <button
            v-if="sessionSource"
            type="button"
            class="source-option"
            :class="{ active: activeSource?.key === sessionSource.key }"
            role="menuitem"
            @click="requestSource(sessionSource)"
          >
            <span
              class="i-tabler-folder"
              aria-hidden="true"
            />
            <span class="source-option-text">
              <span class="source-option-name">{{ sessionSource.label }}</span>
              <span class="source-option-meta">{{ labels.sessionBadge }}</span>
            </span>
            <span
              v-if="activeSource?.key === sessionSource.key"
              class="i-tabler-check"
              aria-hidden="true"
            />
          </button>
          <div
            v-if="projectSources.length"
            class="source-menu-label"
          >
            {{ labels.projects }}
          </div>
          <button
            v-for="source in projectSources"
            :key="source.key"
            type="button"
            class="source-option"
            :class="{ active: activeSource?.key === source.key }"
            role="menuitem"
            :title="source.rootPath"
            @click="requestSource(source)"
          >
            <span
              class="i-tabler-folder"
              aria-hidden="true"
            />
            <span class="source-option-text">
              <span class="source-option-name">{{ source.label }}</span>
              <span class="source-option-meta">{{ source.rootPath }}</span>
            </span>
            <span
              v-if="activeSource?.key === source.key"
              class="i-tabler-check"
              aria-hidden="true"
            />
          </button>
          <button
            type="button"
            class="source-option source-add"
            role="menuitem"
            @click="sourceMenuOpen = false; pickerOpen = true"
          >
            <span
              class="i-tabler-folder-plus"
              aria-hidden="true"
            />
            <span class="source-option-text">
              <span class="source-option-name">{{ labels.openFolder }}</span>
            </span>
          </button>
        </div>
      </div>
      <button
        type="button"
        :title="labels.refresh"
        :aria-label="labels.refresh"
        :disabled="!workspaceUrl || rootBusy"
        @click="refreshTree"
      >
        <span
          class="i-tabler-refresh"
          aria-hidden="true"
        />
      </button>
      <button
        v-if="desktopBridge && activeSource?.kind === 'session'"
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
        v-if="mode !== 'ide'"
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
      <button
        type="button"
        class="source-open-btn"
        :title="labels.openFolder"
        :aria-label="labels.openFolder"
        @click="pickerOpen = true"
      >
        <span
          class="i-tabler-folder-plus"
          aria-hidden="true"
        />
      </button>
    </div>
    <div
      v-if="sourceMenuOpen"
      class="source-backdrop"
      aria-hidden="true"
      @click="sourceMenuOpen = false"
    />
    <div
      v-if="pendingSwitch"
      class="switch-confirm"
      role="alert"
    >
      <span>{{ labels.switchConfirm }}</span>
      <button
        type="button"
        @click="cancelPendingSwitch"
      >
        {{ labels.cancel }}
      </button>
      <button
        type="button"
        class="is-danger"
        @click="confirmPendingSwitch"
      >
        {{ labels.switchDiscard }}
      </button>
    </div>
    <p
      v-if="revealError"
      class="file-status"
      role="status"
    >
      {{ labels.revealFailed }}
    </p>
    <div
      v-if="!workspaceUrl"
      class="source-empty"
    >
      <span
        class="i-tabler-folder-code source-empty-icon"
        aria-hidden="true"
      />
      <strong>{{ labels.emptyTitle }}</strong>
      <p>{{ labels.emptyHint }}</p>
      <button
        type="button"
        class="source-empty-btn"
        @click="pickerOpen = true"
      >
        <span
          class="i-tabler-folder-plus"
          aria-hidden="true"
        />
        {{ labels.openFolderAction }}
      </button>
    </div>
    <template v-else>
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
          <label class="tree-search">
            <span
              class="i-tabler-search"
              aria-hidden="true"
            />
            <input
              v-model="filterQuery"
              type="search"
              :aria-label="labels.searchFiles"
              :placeholder="labels.searchFiles"
              autocomplete="off"
              spellcheck="false"
            >
            <button
              v-if="filterQuery"
              type="button"
              :aria-label="labels.cancel"
              @click="filterQuery = ''"
            >
              <span
                class="i-tabler-x"
                aria-hidden="true"
              />
            </button>
          </label>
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
              :filter="filterQuery"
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
                  v-if="drafts.has(draftKey(workspaceUrl, tab.path)) || binaryStates.get(tab.path)?.dirty || binaryStates.get(tab.path)?.conflict"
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
              <nav
                class="file-breadcrumb"
                :aria-label="labels.breadcrumb"
                :title="activePath"
              >
                <template
                  v-for="(crumb, index) in breadcrumbs"
                  :key="`${index}:${crumb.label}`"
                >
                  <span
                    v-if="index"
                    class="i-tabler-chevron-right breadcrumb-sep"
                    aria-hidden="true"
                  />
                  <span
                    class="breadcrumb-part"
                    :class="{ 'is-current': crumb.current }"
                  >{{ crumb.label }}</span>
                </template>
              </nav>
              <span
                v-if="isDirtyActive || !canEditActive"
                class="file-hint"
              >{{ isDirtyActive ? labels.dirty : labels.readonly }}</span>
              <template v-if="!isBinaryActive">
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
              </template>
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
                :disabled="!isDirtyActive || Boolean(activeBinaryState?.conflict) || saving"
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
              v-if="activeDraft?.conflict || activeBinaryState?.conflict || saveErrors.has(draftKey(workspaceUrl, activePath)) || activeTab?.error !== undefined || isDirtyActive || activeBinaryState?.error"
              class="editor-notice"
            >
              <span role="status">{{ activeDraft?.conflict || activeBinaryState?.conflict ? labels.conflict : activeBinaryState?.error ? activeBinaryState.error : saveErrors.has(draftKey(workspaceUrl, activePath)) ? labels.saveError : activeTab?.error !== undefined ? errorLabel(activeTab.error) : isDirtyActive ? labels.dirty : '' }}</span>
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
                v-else-if="isDirtyActive"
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
            <div
              v-if="activePath"
              class="editor-statusbar"
              aria-hidden="true"
            >
              <span :class="isBinaryActive ? 'i-tabler-file-description' : 'i-tabler-file-code'" />
              <span class="status-path">{{ activePath }}</span>
              <span
                v-if="isBinaryActive && activeTab?.snapshot?.kind"
                class="status-lines"
              >{{ documentKindLabel(activeTab.snapshot.kind) }}<template v-if="activeTab.snapshot.size"> · {{ formatBytes(activeTab.snapshot.size) }}</template></span>
              <span
                v-if="activeLineStart"
                class="status-lines"
              >{{ labels.lines }} {{ activeLineStart }}<template v-if="activeLineEnd && activeLineEnd !== activeLineStart">-{{ activeLineEnd }}</template></span>
            </div>
            <ClientOnly>
              <template
                v-for="tab in tabs"
                :key="tab.path"
              >
                <CodeEditor
                  v-if="tab.snapshot && !isBinarySnapshot(tab.snapshot)"
                  v-show="activePath === tab.path"
                  :ref="node => bindEditor(tab.path, node)"
                  :model-value="contentOf(tab)"
                  :label="`${labels.editor}: ${tab.path}`"
                  :path="tab.path"
                  :read-only="!tab.snapshot.canEdit || saving || tab.loading || tab.error !== undefined"
                  :wrap="wrap"
                  @update:model-value="handleEditorUpdate(tab, $event)"
                  @selection="onEditorSelection(tab, $event)"
                  @save="save"
                />
                <DocumentEditor
                  v-else-if="tab.snapshot && isBinarySnapshot(tab.snapshot) && binaryBytes.has(tab.path)"
                  v-show="activePath === tab.path"
                  :key="`${tab.path}:${binaryKeys.get(tab.path) ?? 0}`"
                  :ref="node => bindDocumentEditor(tab.path, node)"
                  :bytes="binaryBytes.get(tab.path)!"
                  :snapshot="tab.snapshot"
                  :read-only="!tab.snapshot.canEdit || saving || tab.loading || tab.error !== undefined"
                  :locale="locale"
                  @change="onDocumentChange(tab)"
                  @error="onDocumentError(tab, $event)"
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
.source-switch { position: relative; z-index: 42; display: flex; flex: 1 1 140px; min-width: 0; }
.project-files .source-trigger { flex: 1 1 auto; justify-content: flex-start; width: 100%; min-width: 0; min-height: 30px; padding-inline: 6px 4px; text-align: start; }
.source-label { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.source-kind { flex: none; padding: 0 5px; font: 500 10.5px/16px var(--font-body); color: var(--chat-ink-faint); background: var(--chat-surface); border: 1px solid var(--ws-line); border-radius: 999px; }
.source-chevron { flex: none; font-size: 12px; color: var(--chat-ink-faint); transition: transform .12s ease; }
.source-chevron.is-open { transform: rotate(180deg); }
.source-menu { position: absolute; top: calc(100% + 5px); left: 0; z-index: 43; display: grid; gap: 2px; width: min(340px, calc(100vw - 28px)); max-height: min(380px, 60vh); padding: 5px; overflow: auto; background: var(--chat-surface); border: 1px solid var(--chat-line); border-radius: 10px; box-shadow: var(--chat-shadow); scrollbar-width: thin; }
.source-menu-label { padding: 6px 8px 3px; font-size: 11px; font-weight: 600; color: var(--chat-ink-faint); }
.project-files .source-option { display: flex; gap: 8px; align-items: center; justify-content: flex-start; width: 100%; min-height: 38px; padding: 5px 8px; color: var(--chat-ink); text-align: start; border-radius: 7px; }
.project-files .source-option > .i-tabler-folder, .project-files .source-option > .i-tabler-folder-plus { flex: none; font-size: 15px; color: var(--chat-accent); }
.project-files .source-option > .i-tabler-check { flex: none; margin-inline-start: auto; font-size: 14px; color: var(--chat-accent); }
.project-files .source-option.active { background: var(--chat-accent-soft); }
.source-option-text { display: flex; flex: 1 1 auto; flex-direction: column; gap: 1px; min-width: 0; }
.source-option-name { overflow: hidden; font-size: 12.5px; font-weight: 550; text-overflow: ellipsis; white-space: nowrap; }
.source-option-meta { overflow: hidden; font: 11px/1.35 var(--font-mono); color: var(--chat-ink-faint); text-overflow: ellipsis; white-space: nowrap; }
.project-files .source-add { margin-block-start: 3px; border-block-start: 1px solid var(--ws-line); border-radius: 0 0 7px 7px; }
.source-add .source-option-name { color: var(--chat-accent); }
.source-backdrop { position: fixed; z-index: 41; inset: 0; }
.source-empty { display: flex; flex: 1 1 auto; flex-direction: column; gap: 7px; align-items: center; justify-content: center; min-height: 180px; padding: 28px 18px; text-align: center; }
.source-empty-icon { font-size: 30px; color: var(--chat-accent); }
.source-empty strong { font-size: 14px; color: var(--chat-ink); }
.source-empty p { max-width: 34ch; margin: 0; font-size: 12.5px; line-height: 1.55; color: var(--chat-ink-soft); }
.project-files .source-empty-btn { min-height: 32px; padding: 5px 12px; margin-top: 4px; color: var(--chat-canvas); background: var(--chat-ink); border-radius: 8px; }
.project-files .source-empty-btn:hover { background: var(--chat-ink); opacity: .88; }
.switch-confirm { display: flex; flex: none; flex-wrap: wrap; gap: 6px; align-items: center; padding: 6px 9px; font-size: 12px; color: var(--chat-ink); background: var(--tone-warning-bg); border-bottom: 1px solid color-mix(in srgb, var(--tone-warning-dot) 28%, transparent); }
.switch-confirm > span { flex: 1 1 160px; min-width: 0; }
.project-files .switch-confirm button { min-height: 26px; padding: 2px 8px; font-size: 12px; background: var(--chat-surface); border: 1px solid var(--chat-line); border-radius: 6px; }
.project-files .switch-confirm button.is-danger { color: var(--tone-danger-dot); border-color: color-mix(in srgb, var(--tone-danger-dot) 35%, var(--chat-line)); }
.tree-search { display: flex; gap: 6px; align-items: center; min-height: 30px; padding: 0 7px; margin: 2px 2px 6px; background: var(--chat-canvas); border: 1px solid var(--ws-line); border-radius: 7px; }
.tree-search:focus-within { border-color: var(--chat-line-strong); }
.tree-search > span { flex: none; font-size: 14px; color: var(--chat-ink-faint); }
.tree-search input { flex: 1 1 auto; min-width: 0; height: 28px; padding: 0; font: 12.5px/1.4 var(--font-body); color: var(--chat-ink); background: transparent; border: 0; outline: 0; }
.tree-search input::placeholder { color: var(--chat-ink-faint); }
.project-files .tree-search button { flex: none; min-width: 20px; min-height: 20px; padding: 0; font-size: 11px; border-radius: 4px; }
.file-breadcrumb { display: flex; flex: 1 1 100px; gap: 3px; align-items: center; min-width: 0; overflow: hidden; font: 12px/1.4 var(--font-body); color: var(--chat-ink-faint); white-space: nowrap; }
.breadcrumb-part { flex: 0 0 auto; max-width: 180px; overflow: hidden; text-overflow: ellipsis; }
.breadcrumb-part.is-current { max-width: 55%; font-weight: 550; color: var(--chat-ink); }
.breadcrumb-sep { flex: none; font-size: 11px; color: var(--chat-ink-faint); opacity: .75; }
.editor-statusbar { position: absolute; right: 8px; bottom: 6px; z-index: 3; display: inline-flex; gap: 5px; align-items: center; max-width: calc(100% - 16px); padding: 2px 7px; font-size: 11px; line-height: 1.45; color: var(--chat-ink-soft); pointer-events: none; background: color-mix(in srgb, var(--chat-surface) 88%, transparent); border: 1px solid var(--chat-line); border-radius: 6px; }
.editor-statusbar > span:first-child { flex: none; font-size: 12px; color: var(--chat-accent); }
.status-path { min-width: 0; overflow: hidden; font-family: var(--font-mono); text-overflow: ellipsis; white-space: nowrap; }
.status-lines { flex: none; font-family: var(--font-mono); font-variant-numeric: tabular-nums; color: var(--chat-ink-faint); }
.project-files.is-ide { background: var(--chat-canvas); }
.project-files.is-ide .file-toolbar { min-height: 38px; padding-inline: 7px; background: var(--ws-nav); }
.project-files.is-ide .ide-tree { padding-top: 2px; background: color-mix(in srgb, var(--ws-nav) 52%, var(--chat-canvas)); }
.project-files.is-ide .ide-editor { background: var(--chat-canvas); }
@container (min-width: 540px) {
  .ide-layout { flex-direction: row; }
  .ide-tree, .has-tabs .ide-tree { flex: 0 0 228px; max-height: none; border-inline-end: 1px solid var(--ws-line); border-bottom: 0; }
  .project-files:not(.has-tabs) .ide-editor { flex: 1 1 auto; justify-content: center; }
  .project-files.is-ide:not(.has-tabs) .ide-editor { justify-content: flex-start; }
}
@container (max-width: 539px) {
  .project-files.is-ide:not(.has-tabs) .editor-empty { display: none; }
}
@media (pointer: coarse) {
  .project-files button { min-width: 40px; min-height: 40px; }
}
@media (max-width: 540px) {
  .project-files.is-expanded { inset: 0; border-radius: 0; }
}
</style>
