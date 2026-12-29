/**
 * 产线操作页的数据面:统一操作流水(REST 快照为底 + WS 实时帧合并)与操作分类。
 *
 * 数据权威在 server audit_log:GET /api/workshop/ops-logs 按维度查询(useOpsLog.fetchLogs);
 * 实时面是 WS ops.log 帧(useOpsLog.recent 环形缓冲)—— 按当前筛选前插进流水,与快照
 * 以 at+actor+action+summary 去重。分类语义与 workshop 操作面板(operation-events)同源:
 * 写控 / 数采 / 建模 / 配方 / 回退 / 告警 / 产线 / 人工 / 系统。
 */
import { computed, reactive, ref, watch } from 'vue'
import type { WriteAckLevel } from '#shared/dcw-protocol'
import { sessionRevision } from '@/app/utils/api-token'
import { useOpsLog, type OpsLogRow } from '@/app/composables/workshop/useOpsLog'

/** 流水分类(渲染配色/图标的唯一键;文案走 operations.cat.*) */
export type OperationCategory = 'write' | 'daq' | 'aml' | 'recipe' | 'rollback' | 'alarm' | 'line' | 'manual' | 'analysis' | 'system'

export const OPERATION_KINDS: OperationCategory[] = ['write', 'recipe', 'rollback', 'daq', 'alarm', 'aml', 'line', 'manual', 'analysis', 'system']

/** REST kind 筛选值:与 audit_log.kind 对齐(aml 是建模动作的 kind,其余按 kind 直查;analysis=分析留痕) */
export const OPERATION_KIND_FILTERS = ['write', 'recipe', 'rollback', 'daq', 'alarm', 'aml', 'manual', 'line', 'analysis', 'system'] as const

/** 行 → 分类:kind 优先,action 前缀兜底(audit_log 的 kind 与 action 是两套自由面) */
export function classifyOpsRow(row: OpsLogRow): OperationCategory {
  if (row.kind === 'write' || row.action.startsWith('dcw.write')) return 'write'
  if (row.kind === 'alarm' || row.action.startsWith('daq.alarm')) return 'alarm'
  if (row.kind === 'aml' || row.action.startsWith('aml.')) return 'aml'
  if (row.kind === 'rollback' || row.action.startsWith('rollback')) return 'rollback'
  if (row.kind === 'recipe' || row.action.startsWith('recipe')) return 'recipe'
  if (row.kind === 'daq' || row.action.startsWith('daq.')) return 'daq'
  if (row.kind === 'line' || row.action.startsWith('line.')) return 'line'
  if (row.kind === 'manual') return 'manual'
  if (row.kind === 'analysis' || row.action.startsWith('analysis.')) return 'analysis'
  return 'system'
}

/** 分类 → 图标(tabler);与 workshop 面板的图标语义保持一族 */
export const CATEGORY_ICONS: Record<OperationCategory, string> = {
  write: 'i-tabler-bolt',
  daq: 'i-tabler-activity',
  aml: 'i-tabler-flask',
  recipe: 'i-tabler-clipboard-list',
  rollback: 'i-tabler-arrow-back-up',
  alarm: 'i-tabler-alert-triangle',
  line: 'i-tabler-player-play',
  manual: 'i-tabler-user',
  analysis: 'i-tabler-file-analytics',
  system: 'i-tabler-server',
}

export interface OperationDiff {
  prev: number | null
  next: number | null
  ok: boolean | undefined
  message: string
  unit: string
}

/** 写控 ACK 分级（detailJson.ack；仅四档合法值，其余忽略） */
export function ackOf(row: OpsLogRow): WriteAckLevel | null {
  if (!row.detailJson) return null
  try {
    const ack = (JSON.parse(row.detailJson) as Record<string, unknown>).ack
    return ack === 'readback-verified' || ack === 'echo-ack' || ack === 'transport-ack' || ack === 'unverified' ? ack : null
  }
  catch {
    return null
  }
}

function numericValue(value: unknown): number | null {
  if (typeof value === 'string' && value.trim()) value = Number(value)
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** 写控行的结构化变更(detailJson.eng/prevValue;其余动作无 diff) */
export function diffOf(row: OpsLogRow): OperationDiff | null {
  if (!row.detailJson) return null
  try {
    const d = JSON.parse(row.detailJson) as Record<string, unknown>
    const next = numericValue(d.eng)
    const prev = numericValue(d.prevValue)
    if (next === null && prev === null && d.ok !== false) return null
    return {
      prev,
      next,
      unit: typeof d.unit === 'string' ? d.unit : '',
      ok: typeof d.ok === 'boolean' ? d.ok : undefined,
      message: String(d.message ?? ''),
    }
  }
  catch {
    return null
  }
}

export const operationKey = (r: OpsLogRow) => JSON.stringify([r.lineId, r.targetId, r.at, r.actor, r.action, r.summary])

export function useOperationsFeed() {
  const opsLog = useOpsLog()

  const q = reactive({ lineId: '', kind: '', actorKind: '', text: '', from: '', to: '' })
  // Editing a filter does not change the active snapshot or its live stream.
  const applied = ref({ ...q })
  const dirty = computed(() => Object.keys(q).some(key => q[key as keyof typeof q] !== applied.value[key as keyof typeof q]))
  const hasFilter = computed(() => Boolean(q.lineId || q.kind || q.actorKind || q.text.trim() || q.from || q.to))

  /** 统一流水(新→旧):REST 快照为底,WS 实时帧按当前筛选合并前插 */
  const rows = ref<OpsLogRow[]>([])
  const queryVersion = ref(0)
  let querySequence = 0
  let incoming: OpsLogRow[] | undefined
  let seen = new Set<string>()

  function reindex(): void {
    seen = new Set(rows.value.map(operationKey))
  }

  /** 实时帧入流水:过当前筛选;容量封顶防长跑膨胀 */
  function acceptFrame(r: OpsLogRow): void {
    // 产线操作流:只接收 scope=line 的产线域事件(登录/设置/备份不得进入)
    if (r.scope !== 'line' || !r.lineId) return
    const key = operationKey(r)
    if (seen.has(key)) return
    const q = applied.value
    if ((q.from && Date.parse(r.at) < Date.parse(q.from)) || (q.to && Date.parse(r.at) > Date.parse(q.to))) return
    if (q.lineId && r.lineId !== q.lineId) return
    if (q.kind && r.kind !== q.kind) return
    if (q.actorKind && r.actorKind !== q.actorKind) return
    const needle = q.text.trim().toLowerCase()
    if (needle && !`${r.summary} ${r.action} ${r.actorName}`.toLowerCase().includes(needle)) return
    seen.add(key)
    const index = rows.value.findIndex(row => Date.parse(row.at) < Date.parse(r.at))
    // 展开后补齐的审计详情仅属于当前页面，不能写回全局 WS 摘要。
    rows.value.splice(index < 0 ? rows.value.length : index, 0, { ...r })
    if (rows.value.length > 300) seen.delete(operationKey(rows.value.pop()!))
  }

  const pendingDetails = new WeakSet<OpsLogRow>()
  async function loadWriteDetail(row: OpsLogRow): Promise<void> {
    if (row.id !== 0 || row.scope !== 'line' || !row.lineId || !row.at || !row.action.startsWith('dcw.write.') || pendingDetails.has(row)) return
    const revision = sessionRevision()
    pendingDetails.add(row)
    try {
      const logs = await opsLog.queryLogs({ lineId: row.lineId, kind: row.kind, from: row.at, to: row.at, limit: 50 })
      if (revision !== sessionRevision() || logs.length >= 50) return
      const key = operationKey(row)
      const matches = logs.filter(r => r.scope === 'line' && operationKey(r) === key)
      const match = matches[0]
      if (matches.length === 1 && match?.detailJson) {
        row.id = match.id
        row.detailJson = match.detailJson
      }
    }
    catch {
      // 断网或授权变更时保留原始摘要，重新展开可重试。
    }
    finally {
      pendingDetails.delete(row)
    }
  }

  // A full ring still changes its head. Observe each push, including a synchronous burst.
  watch(() => opsLog.recent[0], (row) => {
    if (!row) return
    if (incoming) {
      incoming.push(row)
      if (incoming.length > 300) incoming.shift()
    }
    if (queryVersion.value) acceptFrame(row)
  }, { flush: 'sync' })

  async function runQuery(filters: typeof q): Promise<void> {
    const q = { ...filters }
    const sequence = ++querySequence
    incoming = []
    await opsLog.fetchLogs({
      from: q.from || undefined,
      to: q.to || undefined,
      lineId: q.lineId || undefined,
      kind: q.kind || undefined,
      actorKind: q.actorKind || undefined,
      q: q.text.trim() || undefined,
      limit: 200,
    })
    if (sequence !== querySequence) return
    const frames = incoming
    incoming = undefined
    if (opsLog.error.list) return
    applied.value = q
    rows.value.splice(0, rows.value.length, ...opsLog.results.filter(r => r.scope === 'line' && r.lineId))
    reindex()
    queryVersion.value++
    for (const row of frames) acceptFrame(row)
  }

  const doQuery = () => runQuery(q)
  const resync = () => runQuery(queryVersion.value ? applied.value : q)

  function resetFilters(): void {
    q.lineId = ''
    q.kind = ''
    q.actorKind = ''
    q.text = ''
    q.from = ''
    q.to = ''
    void doQuery()
  }

  /** 分类计数(当前流水;统计条用) */
  const stats = computed(() => {
    const out = {} as Record<OperationCategory, number>
    for (const r of rows.value) {
      const c = classifyOpsRow(r)
      out[c] = (out[c] ?? 0) + 1
    }
    return out
  })

  return { q, applied, dirty, hasFilter, rows, stats, queryVersion, doQuery, resync, resetFilters, acceptFrame, loadWriteDetail }
}
