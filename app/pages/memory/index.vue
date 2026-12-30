<script setup lang="ts">
/**
 * 记忆中心（/memory）—— 所有 RSI 持久化内容的人工管理面。
 *
 * 分区：共享区（owner 级 global）/ 产线 / 产品 / Channel / 会话。
 * 能力：覆写（原文留版本）/ 批注 / 版本回滚 / 软删恢复 / 硬删（owner）/
 *       置顶 / 经验晋升 / 显式部署（晋升≠部署：部署后才参与自动注入）。
 *
 * 纪律：所有判定由服务端裁决（409/422 原样展示）；危险动作就地二次确认。
 */
import { computed, onMounted, ref, watch } from 'vue'
import { message } from 'ant-design-vue'
import { apiErrorMessage } from '@/app/utils/api-error'
import { apiFetch } from '~/composables/workshop/apiClient'
import type { DcwNodeView, LineRunState, RecipeView } from '#shared/dcw-protocol'

const { t } = useI18n()

interface MemoryItem {
  id: string
  channelId: string
  agentId: string
  kind: string
  title: string
  content: string
  importance: number
  scopeKind: string
  scopeKey: string
  status: string
  authorKind: string
  authorId: string
  ownerUserId: string | null
  revision: number
  pinned: boolean
  createdAt: string
  updatedAt: string
  deletedAt: string | null
  originRef: string
}

interface MemoryDetail extends MemoryItem {
  annotations: Array<{ id: string, body: string, authorId: string, createdAt: string }>
  revisions: Array<{ revision: number, title: string, content: string, authorKind: string, authorId: string, reason: string, createdAt: string }>
  effect: { uses: number, successes: number, failures: number, flagged: boolean, restoredAt: string | null } | null
}
interface CurationInfo {
  sources: Array<{ memoryId: string, title: string, kind: string, status: string, updatedAt: string }>
  runs: Array<{ id: string, mode: string, status: string, sourceCount: number, revision: number, fallbackReason: string, startedAt: string }>
}

const loading = ref(false)
const busy = ref(false)
const view = ref<'list' | 'graph' | 'injections' | 'health' | 'models'>('list')
const items = ref<MemoryItem[]>([])
const total = ref(0)
const facets = ref<{ byScope: Record<string, number>, byStatus: Record<string, number>, deleted: number }>({ byScope: {}, byStatus: {}, deleted: 0 })
const filters = ref<{ q: string, scopeKind: string, status: string, kind: string, includeDeleted: boolean }>({ q: '', scopeKind: '', status: '', kind: '', includeDeleted: false })
const page = ref(1)
const pageSize = 20

const detail = ref<MemoryDetail | null>(null)
const drawerOpen = ref(false)
const curationInfo = ref<CurationInfo | null>(null)

const editing = ref(false)
const editForm = ref({ title: '', content: '', reason: '' })
const annotating = ref('')
const rollbackTo = ref<number | null>(null)
const deleteReason = ref('')
const rejecting = ref(false)
const rejectReason = ref('')

/** 产线追溯（批次 N/M）：频道 → 操作+DAQ 事实 / 参数经验手册 */
interface OperationRow {
  id: string
  ts: string
  nodeName: string
  nodeId: string
  fromValue: number | null
  toValue: number
  path: string
  contextSource: string
  productId: string
  recipeId: string
  recipeRevision: string
  recipeRunId: string | null
  verdict: string
  effect: number | null
  attemptId: string
  approvalId: string | null
  daq: { joinQuality: string, pre: { mean?: number | null }, post: { mean?: number | null }, sampleCount: number, rawAvailable: boolean } | null
}
interface OperationAttempt {
  id: string
  nodeId: string
  state: string
  payload: Record<string, unknown>
  productId: string
  runId: string
}
const industryOpen = ref(false)
const industryLoading = ref(false)
let industrySeq = 0
let accessSeq = 0
let fileSeq = 0
const savingAccess = ref(false)
const proposing = ref(false)
const industryChannels = ref<Array<{ id: string, name: string, lineId?: string, ownerUserId?: string | null }>>([])
const industryChannelId = ref('')
const industryLineId = computed(() => industryChannels.value.find(c => c.id === industryChannelId.value)?.lineId)
const operationRows = ref<OperationRow[]>([])
const operationAttempts = ref<OperationAttempt[]>([])
const operationCoverage = ref<Record<string, number> | null>(null)
const handbookMarkdown = ref('')
const handbookStats = ref<{ claimCount: number, sourceCount: number } | null>(null)
const proposals = ref<Array<Record<string, unknown>>>([])
const accessMode = ref<string>()
const accessModes = ['inherit', 'isolated', 'disabled', 'readonly']
const accessScope = ref<'channel' | 'session'>('channel')
const accessSessionId = ref('')
const industrySessions = ref<Array<{ id: string, title: string, status?: string }>>([])
const accessReady = computed(() => Boolean(industryChannelId.value) && (accessScope.value === 'channel'
  || Boolean(accessSessionId.value.trim() && industrySessions.value.some(s => s.id === accessSessionId.value))))
const fabricBlocks = ref<Array<Record<string, unknown>>>([])
const fabricFiles = ref<Array<Record<string, unknown>>>([])
const newBlockLabel = ref('')
const newBlockValue = ref('')
const newFilePath = ref('')
const newFileContent = ref('')
const openFile = ref<Record<string, unknown> | null>(null)

async function loadIndustryChannels() {
  try {
    // apiFetch 已解包信封：data 就是频道数组
    const res = await api<Array<{ id: string, name: string, lineId?: string, ownerUserId?: string | null }>>('/api/workshop/channels')
    industryChannels.value = (Array.isArray(res) ? res : []).filter(c => Boolean(c.lineId))
    if (!industryChannelId.value && industryChannels.value[0]) industryChannelId.value = industryChannels.value[0].id
  }
  catch (err) {
    message.error(apiErrorMessage(err))
  }
}

async function loadIndustryData() {
  const seq = ++industrySeq
  const lineId = industryLineId.value
  if (!industryChannelId.value || !lineId) return
  industryLoading.value = true
  try {
    const base = `/api/workshop/channels/${industryChannelId.value}`
    const [ops, book] = await Promise.all([
      api<{ items: OperationRow[], attempts: OperationAttempt[], coverage: Record<string, number> }>(`${base}/operations?limit=50&lineId=${encodeURIComponent(lineId)}`),
      api<{ markdown: string, claimCount: number, sourceCount: number }>(`${base}/parameter-handbook`),
    ])
    if (seq !== industrySeq) return
    operationRows.value = ops.items ?? []
    operationAttempts.value = ops.attempts ?? []
    operationCoverage.value = ops.coverage ?? null
    handbookMarkdown.value = book.markdown ?? ''
    handbookStats.value = { claimCount: book.claimCount ?? 0, sourceCount: book.sourceCount ?? 0 }
    const [props, sessions] = await Promise.all([
      api<{ items: Array<Record<string, unknown>> }>(`${base}/parameter-proposals?limit=20`).catch(() => ({ items: [] })),
      api<Array<{ id: string, title: string, status?: string }>>(`${base}/sessions`).catch(() => []),
    ])
    if (seq !== industrySeq) return
    proposals.value = props.items.filter(p => p.lineId === lineId)
    industrySessions.value = Array.isArray(sessions) ? sessions : []
    if (!industrySessions.value.some(s => s.id === accessSessionId.value)) accessSessionId.value = ''
    await loadAccessMode()
    if (seq !== industrySeq) return
    const [blocks, files] = await Promise.all([
      api<{ items: Array<Record<string, unknown>> }>(`${base}/memory-blocks`).catch(() => ({ items: [] })),
      api<{ items: Array<Record<string, unknown>> }>(`${base}/memory-files`).catch(() => ({ items: [] })),
    ])
    if (seq !== industrySeq) return
    fabricBlocks.value = blocks.items ?? []
    fabricFiles.value = files.items ?? []
    fileSeq++
    openFile.value = null
  }
  catch (err) {
    if (seq === industrySeq) message.error(apiErrorMessage(err))
  }
  finally {
    if (seq === industrySeq) industryLoading.value = false
  }
}

const operationColumns = computed(() => [
  { title: t('memoryCenter.industry.time'), dataIndex: 'ts', key: 'ts', width: 170 },
  { title: t('memoryCenter.industry.node'), key: 'node', width: 150 },
  { title: t('memoryCenter.industry.change'), key: 'change', width: 130 },
  { title: t('memoryCenter.industry.context'), key: 'context', width: 230 },
  { title: t('memoryCenter.industry.daq'), key: 'daq', width: 190 },
  { title: t('memoryCenter.industry.verdict'), dataIndex: 'verdict', key: 'verdict', width: 140 },
])

watch(industryChannelId, () => {
  industrySeq++
  accessSeq++
  fileSeq++
  newBlockLabel.value = ''
  newBlockValue.value = ''
  newFilePath.value = ''
  newFileContent.value = ''
  industryLoading.value = false
  operationRows.value = []
  operationAttempts.value = []
  operationCoverage.value = null
  proposals.value = []
  handbookMarkdown.value = ''
  handbookStats.value = null
  industrySessions.value = []
  accessSessionId.value = ''
  accessMode.value = undefined
  fabricBlocks.value = []
  fabricFiles.value = []
  openFile.value = null
  if (industryOpen.value) void loadIndustryData()
})

const toggleIndustry = async () => {
  industryOpen.value = !industryOpen.value
  if (industryOpen.value) {
    if (!industryChannelId.value) await loadIndustryChannels()
    else await loadIndustryData()
  }
}

const loadAccessMode = async () => {
  const seq = ++accessSeq
  accessMode.value = undefined
  if (!accessReady.value) return
  const sessionId = accessScope.value === 'session' ? accessSessionId.value : ''
  const query = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : ''
  try {
    const mode = await api<{ mode: string }>(`/api/workshop/channels/${industryChannelId.value}/memory-access-mode${query}`)
    if (seq === accessSeq) accessMode.value = mode.mode
  }
  catch (err) {
    if (seq === accessSeq) message.error(apiErrorMessage(err))
  }
}

const onAccessScopeChange = async (scope: unknown) => {
  accessScope.value = scope === 'session' ? 'session' : 'channel'
  if (accessScope.value === 'session' && !accessSessionId.value) accessSessionId.value = industrySessions.value[0]?.id ?? ''
  await loadAccessMode()
}

const onAccessSessionChange = async () => {
  await loadAccessMode()
}

const updateAccessMode = async (mode: string) => {
  if (savingAccess.value || !accessReady.value || industryLoading.value || !accessMode.value) return
  savingAccess.value = true
  const seq = ++accessSeq
  const sessionId = accessScope.value === 'session' ? accessSessionId.value : ''
  try {
    await api(`/api/workshop/channels/${industryChannelId.value}/memory-access-mode`, {
      method: 'PATCH',
      body: { mode, ...(sessionId ? { sessionId } : {}) },
    })
    if (seq === accessSeq) message.success(t('memoryCenter.industry.accessUpdated'))
  }
  catch (err) {
    if (seq === accessSeq) message.error(apiErrorMessage(err))
  }
  finally {
    // 服务端可能已在网络中断前应用 PATCH。只展示当前作用域的回读结果。
    try {
      await loadAccessMode()
    }
    finally {
      savingAccess.value = false
    }
  }
}

const generateProposals = async () => {
  const channelId = industryChannelId.value
  const lineId = industryLineId.value
  if (!channelId || !lineId || industryLoading.value || proposing.value) return
  const seq = industrySeq
  proposing.value = true
  try {
    // 操作台账中的 toValue 是历史设定值。只用本批次、最近写入之后的独立回读。
    const dcw = await api<{ nodes: DcwNodeView[], lineStates: LineRunState[], recipes: RecipeView[] }>('/api/workshop/dcw')
    if (seq !== industrySeq) return
    const run = dcw.lineStates.find(s => s.lineId === lineId && s.active)
    const recipe = dcw.recipes.find(r => r.lineId === lineId && r.id === run?.recipeId && r.productId === run?.productId)
    const startedAt = Date.parse(run?.startedAt ?? '')
    if (!run?.runId || !recipe || !Number.isFinite(startedAt)) {
      message.info(t('memoryCenter.industry.proposalNeedsRun'))
      return
    }
    const currentValues: Record<string, number> = {}
    const targets = new Set(recipe.params.map(p => p.nodeId))
    const now = Date.now()
    for (const node of dcw.nodes) {
      if (node.lineId !== lineId || !targets.has(node.id) || !node.enabled || node.state === 'writing' || node.state === 'error' || node.state === 'offline' || node.lastReadError) continue
      const at = Date.parse(node.lastReadAt ?? '')
      const after = Math.max(startedAt, ...[node.lastWriteAt, node.lastAttemptAt].map(ts => ts ? Date.parse(ts) : 0))
      if (!(at >= after && at <= now && now - at <= 60_000)) continue
      if (node.readValue != null && Number.isFinite(node.readValue)) currentValues[node.id] = node.readValue
    }
    // 空 nodeIds 在服务端表示不限节点。必须显式限定，避免缺值时从旧经验推断起点。
    const nodeIds = Object.keys(currentValues)
    if (!nodeIds.length) {
      message.warning(t('memoryCenter.industry.proposalNeedsRead'))
      return
    }
    const result = await api<{ mode: string, suggestions: unknown[] }>(`/api/workshop/channels/${channelId}/parameter-proposals`, {
      method: 'POST',
      body: { lineId, productId: recipe.productId, recipeId: recipe.id, recipeRevision: String(recipe.version ?? 1), nodeIds, currentValues },
    })
    if (seq !== industrySeq) return
    if (result.mode === 'exploit' && result.suggestions?.length) message.success(t('memoryCenter.industry.proposalGenerated'))
    else message.info(t('memoryCenter.industry.proposalEmpty'))
    await loadIndustryData()
  }
  catch (err) {
    if (seq === industrySeq) message.error(apiErrorMessage(err))
  }
  finally {
    proposing.value = false
  }
}

const saveBlock = async () => {
  const seq = industrySeq
  if (!industryChannelId.value || !newBlockLabel.value.trim()) return
  await api(`/api/workshop/channels/${industryChannelId.value}/memory-blocks`, {
    method: 'POST',
    body: { action: 'replace', label: newBlockLabel.value.trim(), value: newBlockValue.value },
  })
  if (seq !== industrySeq) return
  newBlockLabel.value = ''
  newBlockValue.value = ''
  await loadIndustryData()
  message.success(t('memoryCenter.fabric.saved'))
}

const lockBlock = async (block: Record<string, unknown>) => {
  if (!industryChannelId.value) return
  await api(`/api/workshop/channels/${industryChannelId.value}/memory-blocks`, {
    method: 'POST',
    body: { action: 'lock', label: block.label, locked: !block.locked },
  })
  await loadIndustryData()
}

const saveFile = async () => {
  const seq = industrySeq
  if (!industryChannelId.value || !newFilePath.value.trim()) return
  await api(`/api/workshop/channels/${industryChannelId.value}/memory-files`, {
    method: 'POST',
    body: { command: 'create', path: newFilePath.value.trim(), content: newFileContent.value },
  })
  if (seq !== industrySeq) return
  newFilePath.value = ''
  newFileContent.value = ''
  await loadIndustryData()
  message.success(t('memoryCenter.fabric.saved'))
}

const viewFile = async (file: Record<string, unknown>) => {
  if (!industryChannelId.value) return
  const seq = ++fileSeq
  const channelId = industryChannelId.value
  openFile.value = null
  try {
    const res = await api<{ document: Record<string, unknown> }>(`/api/workshop/channels/${channelId}/memory-files?path=${encodeURIComponent(String(file.path))}`)
    if (seq === fileSeq && channelId === industryChannelId.value) openFile.value = res.document
  }
  catch (err) {
    if (seq === fileSeq) message.error(apiErrorMessage(err))
  }
}

const deleteFile = async (file: Record<string, unknown>) => {
  if (!industryChannelId.value) return
  await api(`/api/workshop/channels/${industryChannelId.value}/memory-files`, {
    method: 'POST',
    body: { command: 'delete', path: file.path },
  })
  await loadIndustryData()
}

const scopes = ['global', 'line', 'product', 'channel', 'session']
const statuses = ['active', 'candidate', 'validated', 'contested', 'retired']

const scopeLabel = (s: string) => t(`memoryCenter.scope.${s}`)
const isExperience = computed(() => detail.value?.kind === 'experience')
const isCurated = computed(() => detail.value?.kind === 'curated')

/**
 * 统一 API 客户端：解析 {code,message,data} 信封并抛 ApiError。
 * 旧实现直接用 `$fetch` 读 `list.items`，拿到的是信封 → 列表恒空（2026-11-27 实机验收发现）。
 */
type ApiOptions = { method?: string, body?: unknown }
const api = <T = unknown>(url: string, opts?: ApiOptions): Promise<T> =>
  apiFetch<T>({
    base: '',
    path: url,
    retries: 1,
    init: opts
      ? {
          method: opts.method ?? 'GET',
          ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
        }
      : undefined,
  })

async function load() {
  loading.value = true
  try {
    const query = new URLSearchParams()
    if (filters.value.q) query.set('q', filters.value.q)
    if (filters.value.scopeKind) query.set('scopeKind', filters.value.scopeKind)
    if (filters.value.status) query.set('status', filters.value.status)
    if (filters.value.kind) query.set('kind', filters.value.kind)
    if (filters.value.includeDeleted) query.set('includeDeleted', '1')
    query.set('limit', String(pageSize))
    query.set('offset', String((page.value - 1) * pageSize))
    const [list, f] = await Promise.all([
      api(`/api/workshop/memory?${query.toString()}`) as Promise<{ items: MemoryItem[], total: number }>,
      api(`/api/workshop/memory?facets=1`) as Promise<{ byScope: Record<string, number>, byStatus: Record<string, number>, deleted: number }>,
    ])
    items.value = list?.items ?? []
    total.value = list?.total ?? 0
    facets.value = f ?? facets.value
  }
  catch (err) {
    message.error(apiErrorMessage(err))
  }
  finally {
    loading.value = false
  }
}

async function open(id: string) {
  try {
    detail.value = await api(`/api/workshop/memory/${id}?includeDeleted=1`) as MemoryDetail
    drawerOpen.value = true
    editing.value = false
    annotating.value = ''
    rollbackTo.value = null
    deleteReason.value = ''
    curationInfo.value = null
    if (detail.value.kind === 'curated') {
      try {
        curationInfo.value = await api<CurationInfo>(`/api/workshop/memory/curations/${id}`)
      }
      catch { /* 来源/运行历史读取失败不影响正文查看 */ }
    }
  }
  catch (err) {
    message.error(apiErrorMessage(err))
  }
}

async function openMemoryFromGraph(id: string) {
  view.value = 'list'
  await open(id)
}

const regenerateCuration = () => act(async () => {
  if (!detail.value) return
  await api(`/api/workshop/memory/curations/${detail.value.id}/regenerate`, { method: 'POST', body: {} })
}, t('memoryCenter.curation.regenerated'))

async function act(fn: () => Promise<unknown>, okText?: string) {
  busy.value = true
  try {
    await fn()
    message.success(okText ?? t('memoryCenter.actionDone'))
    await load()
    if (detail.value) await open(detail.value.id)
  }
  catch (err) {
    message.error(apiErrorMessage(err))
  }
  finally {
    busy.value = false
  }
}

function startEdit() {
  if (!detail.value) return
  editForm.value = { title: detail.value.title, content: detail.value.content, reason: '' }
  editing.value = true
}

const saveEdit = () => act(async () => {
  if (!detail.value) return
  await api(`/api/workshop/memory/${detail.value.id}`, {
    method: 'PATCH',
    body: {
      expectedRevision: detail.value.revision,
      title: editForm.value.title,
      content: editForm.value.content,
      reason: editForm.value.reason,
    },
  })
  editing.value = false
}, t('memoryCenter.saved'))

const addAnnotation = () => act(async () => {
  if (!detail.value) return
  await api(`/api/workshop/memory/${detail.value.id}/annotations`, {
    method: 'POST',
    body: { body: annotating.value },
  })
  annotating.value = ''
}, t('memoryCenter.annotated'))

const togglePin = () => act(async () => {
  if (!detail.value) return
  await api(`/api/workshop/memory/${detail.value.id}/pin`, {
    method: 'POST',
    body: { pinned: !detail.value.pinned },
  })
})

const softDelete = () => act(async () => {
  if (!detail.value) return
  await api(`/api/workshop/memory/${detail.value.id}?reason=${encodeURIComponent(deleteReason.value || t('memoryCenter.defaultDeleteReason'))}`, { method: 'DELETE' })
  drawerOpen.value = false
}, t('memoryCenter.softDeleted'))

const restore = () => act(async () => {
  if (!detail.value) return
  await api(`/api/workshop/memory/${detail.value.id}/restore`, { method: 'POST' })
}, t('memoryCenter.restored'))

const purge = () => act(async () => {
  if (!detail.value) return
  await api(`/api/workshop/memory/${detail.value.id}/purge`, { method: 'POST' })
  drawerOpen.value = false
}, t('memoryCenter.purged'))

const rollback = () => act(async () => {
  if (!detail.value || rollbackTo.value === null) return
  await api(`/api/workshop/memory/${detail.value.id}/rollback`, {
    method: 'POST',
    body: { revision: rollbackTo.value, expectedRevision: detail.value.revision, reason: t('memoryCenter.rollbackReason') },
  })
}, t('memoryCenter.rolledBack'))

const promote = () => act(async () => {
  if (!detail.value) return
  const res = await api(`/api/workshop/memory/${detail.value.id}/promote`, {
    method: 'POST',
    body: { to: 'validated' },
  }) as { ok: boolean, reasons: string[] }
  if (!res.ok) throw new Error(res.reasons.join('；'))
}, t('memoryCenter.promoted'))

const deploy = (target: 'active' | 'withdrawn') => act(async () => {
  if (!detail.value) return
  const res = await api(`/api/workshop/memory/${detail.value.id}/deploy`, {
    method: 'POST',
    body: { target, reason: t('memoryCenter.deployReason') },
  }) as { ok: boolean, reasons: string[] }
  if (!res.ok) throw new Error(res.reasons.join('；'))
}, target === 'active' ? t('memoryCenter.deployed') : t('memoryCenter.withdrawn'))

const reject = () => act(async () => {
  if (!detail.value) return
  if (!rejectReason.value.trim()) return
  await api(`/api/workshop/memory/${detail.value.id}/reject`, {
    method: 'POST',
    body: { reason: rejectReason.value.trim() },
  })
  rejecting.value = false
  rejectReason.value = ''
}, t('memoryCenter.rejected'))

/** 解除人工保护：把行交还自动维护（简报/编年史/任务进展恢复刷新） */
const unprotect = () => act(async () => {
  if (!detail.value) return
  await api(`/api/workshop/memory/${detail.value.id}/unprotect`, {
    method: 'POST',
    body: { expectedRevision: detail.value.revision, reason: t('memoryCenter.unprotectReason') },
  })
}, t('memoryCenter.unprotected'))

const columns = computed(() => [
  { title: t('memoryCenter.col.title'), dataIndex: 'title', key: 'title', ellipsis: true },
  { title: t('memoryCenter.col.scope'), key: 'scope', width: 130 },
  { title: t('memoryCenter.col.status'), dataIndex: 'status', key: 'status', width: 110 },
  { title: t('memoryCenter.col.author'), key: 'author', width: 110 },
  { title: t('memoryCenter.col.updated'), dataIndex: 'updatedAt', key: 'updatedAt', width: 170 },
  { title: '', key: 'actions', width: 90 },
])

onMounted(async () => {
  await load()
  void loadProviderHint()
})

/**
 * 检索模型提示（2026-11-28）：未启用向量模型时在页面顶部给一条可操作提示 ——
 * 记忆检索当前只是字面匹配，装本地模型可升级为语义检索。点"去配置"切到检索模型视图。
 */
const providerKind = ref<'local' | 'http' | 'none' | ''>('')
const providerModel = ref('')
const hintDismissed = ref(false)
async function loadProviderHint(): Promise<void> {
  try {
    const res = await apiFetch<{ provider: { kind: 'local' | 'http' | 'none', model?: string } }>({
      base: '', path: '/api/workshop/memory/embedding/models',
    })
    providerKind.value = res.provider.kind
    providerModel.value = res.provider.model ?? ''
  }
  catch { /* 提示失败不影响页面主流程 */ }
}
</script>

<template>
  <div class="aw-memory-page">
    <header class="head">
      <h1>{{ t('memoryCenter.title') }}</h1>
      <p class="hint">
        {{ t('memoryCenter.subtitle') }}
      </p>
    </header>

    <div class="view-switch">
      <a-segmented
        v-model:value="view"
        data-testid="memory-view-switch"
        :options="[
          { label: t('memoryCenter.views.list'), value: 'list' },
          { label: t('memoryCenter.views.graph'), value: 'graph' },
          { label: t('memoryCenter.views.injections'), value: 'injections' },
          { label: t('memoryCenter.views.health'), value: 'health' },
          { label: t('memoryCenter.views.models'), value: 'models' },
        ]"
      />
    </div>

    <a-alert
      v-if="providerKind === 'none' && !hintDismissed && view !== 'models'"
      class="provider-hint"
      type="info"
      show-icon
      data-testid="memory-provider-hint"
      closable
      @close="hintDismissed = true"
    >
      <template #message>
        {{ t('memoryCenter.models.hintTitle') }}
      </template>
      <template #description>
        <span>{{ t('memoryCenter.models.hintBody') }}</span>
        <a-button
          size="small"
          type="link"
          data-testid="memory-provider-hint-action"
          @click="view = 'models'"
        >
          {{ t('memoryCenter.models.hintAction') }}
        </a-button>
      </template>
    </a-alert>

    <template v-if="view === 'list'">
      <section class="industry">
        <a-button
          size="small"
          data-testid="memory-industry-toggle"
          @click="toggleIndustry"
        >
          {{ industryOpen ? t('memoryCenter.industry.hide') : t('memoryCenter.industry.show') }}
        </a-button>
        <div
          v-if="industryOpen"
          class="industry-body"
        >
          <a-space wrap>
            <a-select
              v-model:value="industryChannelId"
              :disabled="savingAccess"
              :placeholder="t('memoryCenter.industry.selectChannel')"
              style="width: 320px"
            >
              <a-select-option
                v-for="c in industryChannels"
                :key="c.id"
                :value="c.id"
              >
                {{ c.name }} · {{ c.lineId }}
              </a-select-option>
            </a-select>
            <a-button
              size="small"
              :loading="industryLoading"
              @click="loadIndustryData"
            >
              {{ t('memoryCenter.industry.refresh') }}
            </a-button>
            <a-select
              :value="accessScope"
              :disabled="savingAccess"
              style="width: 110px"
              data-testid="memory-access-scope"
              @change="onAccessScopeChange"
            >
              <a-select-option value="channel">
                频道
              </a-select-option>
              <a-select-option value="session">
                会话
              </a-select-option>
            </a-select>
            <a-select
              v-if="accessScope === 'session'"
              :value="accessSessionId"
              :disabled="savingAccess"
              style="width: 190px"
              data-testid="memory-access-session"
              @change="(v: unknown) => { accessSessionId = String(v); onAccessSessionChange() }"
            >
              <a-select-option
                v-for="s in industrySessions"
                :key="s.id"
                :value="s.id"
              >
                {{ s.title || s.id.slice(0, 8) }}
              </a-select-option>
            </a-select>
            <a-select
              :value="accessMode"
              :disabled="savingAccess || industryLoading || !accessReady || !accessMode"
              style="width: 150px"
              data-testid="memory-access-mode"
              @change="(v: unknown) => updateAccessMode(String(v))"
            >
              <a-select-option
                v-for="m in accessModes"
                :key="m"
                :value="m"
              >
                {{ t(`memoryCenter.industry.access.${m}`) }}
              </a-select-option>
            </a-select>
            <span
              v-if="operationCoverage"
              class="mono"
            >
              exact {{ operationCoverage.exact }} / run {{ operationCoverage.run }} / time-window {{ operationCoverage.timeWindow }} / unknown {{ operationCoverage.unknown }} / raw过期 {{ operationCoverage.rawExpired }}
            </span>
          </a-space>
          <a-spin :spinning="industryLoading">
            <a-table
              :columns="operationColumns"
              :data-source="operationRows"
              :pagination="false"
              row-key="id"
              size="small"
              class="mt"
              data-testid="memory-industry-operations"
            >
              <template #bodyCell="{ column, record }">
                <template v-if="column.key === 'ts'">
                  {{ String(record.ts).slice(0, 19).replace('T', ' ') }}
                </template>
                <template v-else-if="column.key === 'node'">
                  {{ record.nodeName || record.nodeId }}
                </template>
                <template v-else-if="column.key === 'change'">
                  {{ record.fromValue ?? '?' }} → {{ record.toValue }}
                </template>
                <template v-else-if="column.key === 'context'">
                  {{ record.productId || '?' }} / {{ record.recipeId || '?' }}@v{{ record.recipeRevision || '?' }} · {{ record.contextSource }}
                </template>
                <template v-else-if="column.key === 'daq'">
                  <span v-if="record.daq">前 {{ record.daq.pre?.mean ?? '?' }} / 后 {{ record.daq.post?.mean ?? '?' }} (n={{ record.daq.sampleCount }}{{ record.daq.rawAvailable ? '' : ', raw过期' }})</span>
                  <span v-else>—</span>
                </template>
              </template>
            </a-table>
            <div
              v-if="operationAttempts.length > 0"
              class="mt"
            >
              <strong>{{ t('memoryCenter.industry.rejected') }}</strong>
              <ul class="notes">
                <li
                  v-for="a in operationAttempts"
                  :key="a.id"
                >
                  <span class="mono">{{ a.state }}</span>
                  {{ a.nodeId }} · 想写值 {{ a.payload.eng ?? '?' }} · {{ a.productId || '?' }}{{ a.runId ? ` · run=${a.runId}` : '' }}
                </li>
              </ul>
            </div>
            <div class="mt">
              <strong>{{ t('memoryCenter.industry.proposals') }}</strong>
              <a-button
                size="small"
                class="mt"
                data-testid="memory-generate-proposals"
                :loading="industryLoading || proposing"
                :disabled="!industryLineId"
                @click="generateProposals"
              >
                {{ t('memoryCenter.industry.generateProposals') }}
              </a-button>
              <ul
                v-if="proposals.length > 0"
                class="notes mt"
              >
                <li
                  v-for="p in proposals"
                  :key="String(p.id)"
                >
                  <span class="mono">{{ p.status }} / {{ p.mode }}</span>
                  {{ p.nodeName || p.nodeId }} {{ p.fromValue ?? '?' }} → {{ p.toValue }} ·
                  期望 {{ Number(p.expectedEffect ?? 0).toPrecision(4) }} · 置信 {{ Math.round(Number(p.confidence ?? 0) * 100) }}%
                </li>
              </ul>
              <p
                v-else
                class="hint"
              >
                {{ t('memoryCenter.industry.empty') }}
              </p>
            </div>
            <div class="mt">
              <strong>{{ t('memoryCenter.fabric.blocks') }}</strong>
              <ul
                v-if="fabricBlocks.length > 0"
                class="notes mt"
              >
                <li
                  v-for="b in fabricBlocks"
                  :key="String(b.id)"
                >
                  <span class="mono">[{{ b.label }}] r{{ b.revision }}{{ b.locked ? ' 🔒' : '' }}</span>
                  {{ String(b.value).slice(0, 160) }}
                  <a-button
                    size="small"
                    type="link"
                    @click="lockBlock(b)"
                  >
                    {{ b.locked ? t('memoryCenter.fabric.unlock') : t('memoryCenter.fabric.lock') }}
                  </a-button>
                </li>
              </ul>
              <p
                v-else
                class="hint"
              >
                {{ t('memoryCenter.industry.empty') }}
              </p>
              <a-space class="mt">
                <a-input
                  v-model:value="newBlockLabel"
                  :placeholder="t('memoryCenter.fabric.blockLabel')"
                  style="width: 180px"
                />
                <a-input
                  v-model:value="newBlockValue"
                  :placeholder="t('memoryCenter.fabric.blockValue')"
                  style="width: 320px"
                  @press-enter="saveBlock"
                />
                <a-button
                  size="small"
                  @click="saveBlock"
                >
                  {{ t('memoryCenter.save') }}
                </a-button>
              </a-space>
            </div>
            <div class="mt">
              <strong>{{ t('memoryCenter.fabric.files') }}</strong>
              <ul
                v-if="fabricFiles.length > 0"
                class="notes mt"
              >
                <li
                  v-for="f in fabricFiles"
                  :key="String(f.id)"
                >
                  <span class="mono">{{ f.path }} ({{ f.size }}B, r{{ f.revision }})</span>
                  <a-button
                    size="small"
                    type="link"
                    @click="viewFile(f)"
                  >
                    {{ t('memoryCenter.open') }}
                  </a-button>
                  <a-button
                    size="small"
                    type="link"
                    danger
                    @click="deleteFile(f)"
                  >
                    {{ t('memoryCenter.softDelete') }}
                  </a-button>
                </li>
              </ul>
              <p
                v-else
                class="hint"
              >
                {{ t('memoryCenter.industry.empty') }}
              </p>
              <a-space class="mt">
                <a-input
                  v-model:value="newFilePath"
                  placeholder="/memories/channel/note.md"
                  style="width: 260px"
                />
                <a-input
                  v-model:value="newFileContent"
                  :placeholder="t('memoryCenter.fabric.fileContent')"
                  style="width: 280px"
                />
                <a-button
                  size="small"
                  @click="saveFile"
                >
                  {{ t('memoryCenter.save') }}
                </a-button>
              </a-space>
              <pre
                v-if="openFile"
                class="handbook mt"
              >{{ openFile.content }}</pre>
            </div>
            <div class="mt">
              <strong>{{ t('memoryCenter.industry.handbook') }}</strong>
              <span
                v-if="handbookStats"
                class="mono"
              >{{ handbookStats.claimCount }} claims / {{ handbookStats.sourceCount }} sources</span>
              <pre class="handbook">{{ handbookMarkdown || t('memoryCenter.industry.empty') }}</pre>
            </div>
          </a-spin>
        </div>
      </section>

      <section class="toolbar">
        <a-input
          v-model:value="filters.q"
          allow-clear
          :placeholder="t('memoryCenter.searchPlaceholder')"
          :aria-label="t('memoryCenter.searchPlaceholder')"
          @press-enter="load"
        />
        <a-select
          v-model:value="filters.scopeKind"
          allow-clear
          :placeholder="t('memoryCenter.col.scope')"
          :aria-label="t('memoryCenter.col.scope')"
        >
          <a-select-option
            v-for="s in scopes"
            :key="s"
            :value="s"
          >
            {{ scopeLabel(s) }}（{{ facets.byScope[s] ?? 0 }}）
          </a-select-option>
        </a-select>
        <a-select
          v-model:value="filters.status"
          allow-clear
          :placeholder="t('memoryCenter.col.status')"
          :aria-label="t('memoryCenter.col.status')"
        >
          <a-select-option
            v-for="s in statuses"
            :key="s"
            :value="s"
          >
            {{ s }}（{{ facets.byStatus[s] ?? 0 }}）
          </a-select-option>
        </a-select>
        <a-select
          v-model:value="filters.kind"
          allow-clear
          :placeholder="t('memoryCenter.curation.kind')"
          :aria-label="t('memoryCenter.curation.kind')"
          @change="load"
        >
          <a-select-option value="semantic">
            {{ t('memoryCenter.curation.semantic') }}
          </a-select-option>
          <a-select-option value="experience">
            {{ t('memoryCenter.curation.experience') }}
          </a-select-option>
          <a-select-option value="curated">
            {{ t('memoryCenter.curation.curated') }}
          </a-select-option>
        </a-select>
        <a-checkbox v-model:checked="filters.includeDeleted">
          {{ t('memoryCenter.includeDeleted') }}（{{ facets.deleted }}）
        </a-checkbox>
        <a-button
          type="primary"
          data-testid="memory-search"
          @click="load"
        >
          {{ t('memoryCenter.search') }}
        </a-button>
      </section>

      <a-table
        :scroll="{ x: 780 }"
        :columns="columns"
        :data-source="items"
        :loading="loading"
        row-key="id"
        size="small"
        :pagination="{ current: page, pageSize, total, onChange: (p: number) => { page = p; load() } }"
      >
        <template #bodyCell="{ column, record }">
          <template v-if="column.key === 'scope'">
            <a-tag color="blue">
              {{ scopeLabel(record.scopeKind) }}
            </a-tag>
            <span
              v-if="record.scopeKey"
              class="mono"
            >{{ record.scopeKey.slice(0, 10) }}</span>
          </template>
          <template v-else-if="column.key === 'status'">
            <a-tag :color="record.status === 'validated' ? 'green' : record.status === 'candidate' ? 'gold' : record.status === 'retired' ? 'default' : 'blue'">
              {{ record.status }}
            </a-tag>
          </template>
          <template v-else-if="column.key === 'author'">
            <a-tag :color="record.authorKind === 'human' ? 'purple' : 'default'">
              {{ record.authorKind }}
            </a-tag>
          </template>
          <template v-else-if="column.key === 'title'">
            <span
              v-if="record.pinned"
              title="pinned"
            >📌</span>
            <a
              class="link"
              @click="open(record.id)"
            >{{ record.title }}</a>
            <a-tag
              v-if="record.deletedAt"
              color="red"
            >
              {{ t('memoryCenter.deleted') }}
            </a-tag>
          </template>
          <template v-else-if="column.key === 'updatedAt'">
            <span class="mono">{{ String(record.updatedAt || record.createdAt).slice(0, 16).replace('T', ' ') }}</span>
          </template>
          <template v-else-if="column.key === 'actions'">
            <a-button
              size="small"
              type="link"
              data-testid="memory-open"
              @click="open(record.id)"
            >
              {{ t('memoryCenter.open') }}
            </a-button>
          </template>
        </template>
      </a-table>
    </template>

    <MemoryGraphView
      v-else-if="view === 'graph'"
      :channels="industryChannels"
      :initial-channel-id="industryChannelId"
      @open-memory="openMemoryFromGraph"
    />
    <MemoryInjectionTracePanel
      v-else-if="view === 'injections'"
      :channels="industryChannels"
      :initial-channel-id="industryChannelId"
      @open-memory="openMemoryFromGraph"
    />
    <MemoryHealthPanel
      v-else-if="view === 'health'"
      :channels="industryChannels"
      :initial-channel-id="industryChannelId"
    />
    <MemoryEmbeddingModelPanel v-else />

    <a-drawer
      v-model:open="drawerOpen"
      :width="620"
      :title="detail?.title ?? t('memoryCenter.detail')"
    >
      <template v-if="detail">
        <a-descriptions
          :column="2"
          size="small"
          bordered
        >
          <a-descriptions-item :label="t('memoryCenter.col.scope')">
            {{ scopeLabel(detail.scopeKind) }} {{ detail.scopeKey }}
          </a-descriptions-item>
          <a-descriptions-item :label="t('memoryCenter.col.status')">
            {{ detail.status }}
          </a-descriptions-item>
          <a-descriptions-item :label="t('memoryCenter.field.kind')">
            {{ detail.kind }}
          </a-descriptions-item>
          <a-descriptions-item :label="t('memoryCenter.field.revision')">
            r{{ detail.revision }}
          </a-descriptions-item>
          <a-descriptions-item :label="t('memoryCenter.field.channel')">
            <span class="mono">{{ detail.channelId }}</span>
          </a-descriptions-item>
          <a-descriptions-item :label="t('memoryCenter.col.author')">
            {{ detail.authorKind }}{{ detail.authorId ? ` / ${detail.authorId.slice(0, 8)}` : '' }}
          </a-descriptions-item>
        </a-descriptions>
        <p
          v-if="detail.effect"
          class="hint mono"
          data-testid="memory-effect"
        >
          {{ t('memoryCenter.effect', { uses: detail.effect.uses, successes: detail.effect.successes, failures: detail.effect.failures }) }}
        </p>

        <div class="block">
          <template v-if="!editing">
            <p class="content">
              {{ detail.content }}
            </p>
            <a-space wrap>
              <a-button
                size="small"
                data-testid="memory-edit"
                :disabled="detail.status === 'validated' || detail.status === 'retired'"
                @click="startEdit"
              >
                {{ t('memoryCenter.edit') }}
              </a-button>
              <a-button
                size="small"
                @click="togglePin"
              >
                {{ detail.pinned ? t('memoryCenter.unpin') : t('memoryCenter.pin') }}
              </a-button>
            </a-space>
          </template>
          <template v-else>
            <a-input
              v-model:value="editForm.title"
              :placeholder="t('memoryCenter.field.title')"
            />
            <a-textarea
              v-model:value="editForm.content"
              :rows="5"
              class="mt"
            />
            <a-input
              v-model:value="editForm.reason"
              :placeholder="t('memoryCenter.field.reason')"
              class="mt"
            />
            <a-space class="mt">
              <a-button
                type="primary"
                size="small"
                data-testid="memory-save"
                :loading="busy"
                @click="saveEdit"
              >
                {{ t('memoryCenter.save') }}
              </a-button>
              <a-button
                size="small"
                @click="editing = false"
              >
                {{ t('memoryCenter.cancel') }}
              </a-button>
            </a-space>
          </template>
        </div>

        <a-divider
          v-if="isCurated"
          orientation="left"
        >
          {{ t('memoryCenter.curation.title') }}
        </a-divider>
        <div v-if="isCurated">
          <a-space wrap>
            <span
              v-if="curationInfo"
              class="mono"
            >{{ curationInfo.sources.length }} {{ t('memoryCenter.curation.sources') }} · {{ curationInfo.runs[0]?.mode || '—' }} · {{ curationInfo.runs[0]?.status || '—' }}</span>
            <a-button
              size="small"
              data-testid="memory-curation-regenerate"
              :loading="busy"
              @click="regenerateCuration"
            >
              {{ t('memoryCenter.curation.regenerate') }}
            </a-button>
          </a-space>
          <ul
            v-if="curationInfo && curationInfo.sources.length > 0"
            class="notes mt"
          >
            <li
              v-for="s in curationInfo.sources.slice(0, 20)"
              :key="s.memoryId"
            >
              <span class="mono">{{ s.kind }}</span>
              {{ s.title }}
            </li>
          </ul>
          <ul
            v-if="curationInfo && curationInfo.runs.length > 0"
            class="notes"
          >
            <li
              v-for="r in curationInfo.runs.slice(0, 5)"
              :key="r.id"
            >
              <span class="mono">{{ r.startedAt.slice(0, 16).replace('T', ' ') }}</span>
              {{ r.status }} · {{ r.mode }} · {{ r.sourceCount }} sources
              <template v-if="r.fallbackReason">
                · {{ r.fallbackReason }}
              </template>
            </li>
          </ul>
        </div>

        <a-divider orientation="left">
          {{ t('memoryCenter.annotations') }}
        </a-divider>
        <a-empty
          v-if="detail.annotations.length === 0"
          :description="t('memoryCenter.noAnnotations')"
        />
        <ul
          v-else
          class="notes"
        >
          <li
            v-for="a in detail.annotations"
            :key="a.id"
          >
            <span class="mono">{{ a.createdAt.slice(0, 16).replace('T', ' ') }}</span>
            <span class="mono">{{ a.authorId.slice(0, 8) }}</span>
            {{ a.body }}
          </li>
        </ul>
        <a-textarea
          v-model:value="annotating"
          :rows="2"
          :placeholder="t('memoryCenter.annotationPlaceholder')"
        />
        <a-button
          size="small"
          class="mt"
          :disabled="!annotating.trim()"
          :loading="busy"
          @click="addAnnotation"
        >
          {{ t('memoryCenter.annotate') }}
        </a-button>

        <a-divider orientation="left">
          {{ t('memoryCenter.revisions') }}
        </a-divider>
        <a-empty
          v-if="detail.revisions.length === 0"
          :description="t('memoryCenter.noRevisions')"
        />
        <ul
          v-else
          class="notes"
        >
          <li
            v-for="r in detail.revisions"
            :key="r.revision"
          >
            <a-button
              size="small"
              type="link"
              @click="rollbackTo = r.revision"
            >
              r{{ r.revision }}
            </a-button>
            <span class="mono">{{ r.createdAt.slice(0, 16).replace('T', ' ') }}</span>
            <span class="mono">{{ r.authorKind }}</span>
            {{ r.reason }}
          </li>
        </ul>
        <a-button
          v-if="rollbackTo !== null"
          size="small"
          type="primary"
          ghost
          :loading="busy"
          @click="rollback"
        >
          {{ t('memoryCenter.rollbackTo', { r: rollbackTo }) }}
        </a-button>

        <a-divider orientation="left">
          {{ t('memoryCenter.governance') }}
        </a-divider>
        <a-space wrap>
          <a-button
            v-if="isExperience && detail.status === 'candidate'"
            size="small"
            type="primary"
            :loading="busy"
            @click="promote"
          >
            {{ t('memoryCenter.promote') }}
          </a-button>
          <a-button
            v-if="isExperience && detail.status === 'validated'"
            size="small"
            :loading="busy"
            @click="deploy('active')"
          >
            {{ t('memoryCenter.deploy') }}
          </a-button>
          <a-button
            v-if="isExperience && detail.status === 'validated'"
            size="small"
            :loading="busy"
            @click="deploy('withdrawn')"
          >
            {{ t('memoryCenter.withdraw') }}
          </a-button>
          <a-button
            v-if="detail.status !== 'retired' && !detail.deletedAt"
            size="small"
            danger
            data-testid="memory-reject"
            :loading="busy"
            @click="rejecting = !rejecting"
          >
            {{ t('memoryCenter.reject') }}
          </a-button>
          <a-popconfirm
            v-if="!detail.deletedAt"
            :title="t('memoryCenter.confirmSoftDelete')"
            @confirm="softDelete"
          >
            <a-input
              v-model:value="deleteReason"
              :placeholder="t('memoryCenter.field.reason')"
              size="small"
              style="width: 180px"
            />
            <a-button
              size="small"
              danger
            >
              {{ t('memoryCenter.softDelete') }}
            </a-button>
          </a-popconfirm>
          <!-- 解除人工保护：覆写/回滚会把行锁成人工所有，运行时自动写入从此停摆；
               这是唯一的回退通道（旧正文先入版本链）。 -->
          <a-popconfirm
            v-if="detail.authorKind === 'human' && !detail.deletedAt && detail.status !== 'validated'"
            :title="t('memoryCenter.unprotectConfirm')"
            :ok-text="t('memoryCenter.unprotect')"
            :cancel-text="t('memoryCenter.cancel')"
            @confirm="unprotect"
          >
            <a-button
              size="small"
              :loading="busy"
              data-testid="memory-unprotect"
            >
              {{ t('memoryCenter.unprotect') }}
            </a-button>
          </a-popconfirm>
          <a-button
            v-if="detail.deletedAt"
            size="small"
            :loading="busy"
            @click="restore"
          >
            {{ t('memoryCenter.restore') }}
          </a-button>
          <a-popconfirm
            v-if="detail.deletedAt"
            :title="t('memoryCenter.confirmPurge')"
            @confirm="purge"
          >
            <a-button
              size="small"
              danger
            >
              {{ t('memoryCenter.purge') }}
            </a-button>
          </a-popconfirm>
        </a-space>
        <div
          v-if="rejecting"
          class="block"
        >
          <a-textarea
            v-model:value="rejectReason"
            :rows="2"
            :placeholder="t('memoryCenter.rejectReason')"
          />
          <a-space class="mt">
            <a-button
              type="primary"
              danger
              size="small"
              data-testid="memory-reject-confirm"
              :disabled="!rejectReason.trim()"
              :loading="busy"
              @click="reject"
            >
              {{ t('memoryCenter.reject') }}
            </a-button>
            <a-button
              size="small"
              @click="rejecting = false"
            >
              {{ t('memoryCenter.cancel') }}
            </a-button>
          </a-space>
        </div>
      </template>
    </a-drawer>
  </div>
</template>

<style scoped>
.aw-memory-page { max-width: 1240px; min-width: 0; margin: 0 auto; }
.head { padding-block: 8px 16px; margin-bottom: 16px; border-bottom: 1px solid var(--line); }
.head h1 { margin: 0; font-size: clamp(23px, 3vw, 30px); font-weight: 600; line-height: 1.2; }
.head .hint { margin: 8px 0 0; }
.hint { margin: 4px 0 12px; font-size: 13px; line-height: 1.55; color: var(--ink-faint); }
.view-switch { margin-bottom: 16px; }
.view-switch :deep(.ant-segmented) { max-width: 100%; padding: 4px; background: var(--paper-deep); border: 1px solid var(--line); }
.view-switch :deep(.ant-segmented-group) { flex-wrap: wrap; gap: 4px; }
.view-switch :deep(.ant-segmented-item) { display: inline-flex; align-items: center; min-height: 36px; }
/* Independent selected surfaces also work when translated labels wrap. */
.view-switch :deep(.ant-segmented-thumb) { display: none; }
.view-switch :deep(.ant-segmented-item-selected) { background: var(--paper-raised); box-shadow: var(--bubble-shadow); }
.provider-hint { margin-bottom: 14px; }
.toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 10px;
  align-items: center;
  padding: 10px 12px;
  margin-bottom: 12px;
  background: var(--surface-sunken);
  border: 1px solid var(--line);
  border-radius: var(--radius-control);
}
.toolbar > :deep(.ant-input-affix-wrapper) { flex: 2 1 220px; min-width: 0; }
.toolbar > :deep(.ant-select) { flex: 1 1 128px; min-width: 0; }
.aw-memory-page > :deep(.ant-table-wrapper) { min-width: 0; background: var(--surface-card); border: 1px solid var(--line); border-radius: var(--radius-shell); }
.aw-memory-page > :deep(.ant-table-wrapper .ant-table-thead > tr > th) { font-size: 12px; color: var(--ink-soft); background: var(--paper-deep); }
.aw-memory-page > :deep(.ant-table-wrapper .ant-table-tbody > tr > td) { padding-block: 11px; }
.aw-memory-page > :deep(.ant-table-wrapper .ant-table-placeholder .ant-table-cell) { padding-block: 28px; }
.aw-memory-page > :deep(.ant-table-wrapper .ant-table-pagination) { margin-inline: 12px; }
.link { font-weight: 550; cursor: pointer; }
.mono { margin-inline-start: 6px; font: 11.5px/1.5 var(--font-mono); color: var(--ink-faint); overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
.block { margin-top: 14px; }
.content { padding: 12px; line-height: 1.65; overflow-wrap: anywhere; white-space: pre-wrap; background: var(--surface-sunken); border: 1px solid var(--line); border-radius: var(--radius-control); }
.mt { margin-top: 8px; }
.notes { display: grid; gap: 8px; padding: 0; margin: 0 0 10px; font-size: 13px; list-style: none; }
.notes li { padding-bottom: 8px; overflow-wrap: anywhere; border-bottom: 1px solid var(--line); }
.industry { margin-bottom: 12px; }
.industry-body { min-width: 0; padding: 12px; margin-top: 10px; background: var(--surface-card); border: 1px solid var(--line); border-radius: var(--radius-shell); }
.industry-body :deep(.ant-table-content > table) { min-width: 650px; }
.handbook { max-width: 100%; max-height: 320px; padding: 10px; overflow: auto; font: 12px/1.55 var(--font-mono); color: var(--ink-soft); overflow-wrap: anywhere; white-space: pre-wrap; background: var(--surface-sunken); border-radius: var(--radius-control); }

@media (max-width: 640px) {
  .view-switch :deep(.ant-segmented) { width: 100%; }
  .view-switch :deep(.ant-segmented-item) { flex: 1 1 calc(50% - 4px); justify-content: center; }
  .toolbar > :deep(.ant-input-affix-wrapper) { flex-basis: 100%; }
  .industry-body :deep(.ant-space) { display: flex; flex-wrap: wrap; max-width: 100%; }
  .industry-body :deep(.ant-space-item) { min-width: 0; max-width: 100%; }
  .industry-body :deep(.ant-select), .industry-body :deep(.ant-input) { max-width: 100%; }
}
@media (pointer: coarse) {
  .view-switch :deep(.ant-segmented-item) { min-height: 44px; }
}
</style>
