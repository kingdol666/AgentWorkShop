import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { apiErrorMessage } from '@/app/utils/api-error'
import { ApiError, apiFetch } from '~/composables/workshop/apiClient'
import { useDcwStream } from '~/composables/workshop/useDcwStream'
import { useHitlStore } from '~/stores/workshop/hitl'
import { useWorkshopWs } from '~/composables/workshop/useWorkshopWs'
import type { RecipeRunView } from '#shared/dcw-protocol'
import type { WriteEvidence } from './writeReceipt'
import type { useDcwDetailScope } from './useDcwDetailScope'

/** 产线详情页的共享审批队列。工具审批接口提供结构化载荷，HITL 待办变化触发刷新。 */
export interface DcwApprovalRow {
  id: string
  agentId: string
  kind: string
  nodeId: string
  detail: string
  expiresAt: string
  status: string
  payload?: unknown
}

interface DecisionResult {
  approval?: { status: string }
  dispatch?: {
    approved: boolean
    comment: string
    execution?: {
      status: string
      message?: string
      runId?: string
      acks?: RecipeRunView['ackSummary']
      results?: (WriteEvidence & { nodeId: string | null, message: string })[]
    }
  }
}

const approvalsBase = '/api/workshop/agent-tools/approvals'

export function useDcwParamApprovals(scope: ReturnType<typeof useDcwDetailScope>) {
  const { t } = useI18n()
  const dcw = useDcwStream()
  const hitl = useHitlStore()
  const ws = useWorkshopWs()
  const rows = ref<DcwApprovalRow[]>([])
  const comments = ref<Record<string, string>>({})
  const decidingId = ref('')
  const decisionError = ref('')
  const decisions = ref<Array<{ id: string, label: string, status: string, simulated: boolean, execution?: NonNullable<DecisionResult['dispatch']>['execution'] }>>([])
  const uncertain = ref(new Set<string>())
  const loadError = ref('')
  const nowMs = ref(Date.now())
  let loadSequence = 0
  const syncing = ref(false)
  const reviewRequired = ref(false)
  const canApprove = computed(() => dcw.snapshotFresh && !!scope.line.value
    && ws.conn.state === 'open' && !loadError.value && !syncing.value && !reviewRequired.value)
  watch(scope.lineId, () => {
    comments.value = {}
    decisions.value = []
    decisionError.value = ''
    reviewRequired.value = false
  })
  watch(() => scope.ls.value.runId, (current, previous) => {
    if (previous !== current && rows.value.length && !syncing.value) reviewRequired.value = true
  })
  let timer: ReturnType<typeof setInterval> | undefined

  function lineOperation(row: DcwApprovalRow): 'start' | 'stop' | undefined {
    const lineId = scope.lineId.value
    if (!lineId) return
    if (row.nodeId === `line-start:${lineId}`) return 'start'
    if (row.nodeId === `line-stop:${lineId}`) return 'stop'
  }

  const approvalItems = computed(() => {
    const nodeIds = new Set(scope.lineNodes.value.map(node => node.id))
    return rows.value.filter((row) => {
      if (!scope.lineId.value || row.kind !== 'dcw' || row.status !== 'pending') return false
      if (row.nodeId.startsWith('line-start:') || row.nodeId.startsWith('line-stop:')) return !!lineOperation(row)
      return nodeIds.has(row.nodeId)
    })
  })

  function approvalAgentName(row: DcwApprovalRow): string {
    return hitl.byKey('dcw-approval', row.id)?.agentName ?? row.agentId
  }

  function approvalNodeName(row: DcwApprovalRow): string {
    const operation = lineOperation(row)
    if (operation === 'start') return t('dcwDetail.apLineStart')
    if (operation === 'stop') return t('dcwDetail.apLineStop')
    return dcw.nodeById(row.nodeId)?.name ?? row.nodeId.slice(0, 8)
  }

  function approvalRemainingSec(row: DcwApprovalRow): number {
    const expiresAt = Date.parse(row.expiresAt)
    if (!Number.isFinite(expiresAt)) return Number.POSITIVE_INFINITY
    return Math.max(0, Math.ceil((expiresAt - nowMs.value) / 1000))
  }

  async function load(): Promise<void> {
    const sequence = ++loadSequence
    try {
      const result = await apiFetch<{ approvals?: DcwApprovalRow[] }>({ base: approvalsBase, path: '?scope=pending' })
      if (sequence !== loadSequence) return
      rows.value = (result.approvals ?? []).filter(row => !decisions.value.some(d => d.id === row.id))
      loadError.value = ''
    }
    catch (err) {
      if (sequence === loadSequence) loadError.value = apiErrorMessage(err, t('dcwDetail.apLoadFail'))
    }
  }

  async function recheck(): Promise<void> {
    if (syncing.value || decidingId.value) return
    syncing.value = true
    try {
      await Promise.all([dcw.load(), load(), hitl.loadSnapshot()])
      if (dcw.snapshotFresh && !loadError.value && ws.conn.state === 'open') {
        reviewRequired.value = false
        for (const id of uncertain.value) {
          if (!rows.value.some(row => row.id === id)) uncertain.value.delete(id)
        }
        if (!uncertain.value.size) decisionError.value = ''
      }
    }
    finally {
      syncing.value = false
    }
  }

  async function submitDecision(row: DcwApprovalRow, approved: boolean, currentRows: () => DcwApprovalRow[], choice?: number): Promise<void> {
    if (decidingId.value || uncertain.value.has(row.id) || decisions.value.some(d => d.id === row.id)) return
    if (approved && !canApprove.value) {
      decisionError.value = t('dcwDetail.checkContext')
      return
    }
    const lineId = scope.lineId.value
    const simulated = scope.line.value?.simulated === true
    const runId = scope.ls.value.runId
    const recipeId = scope.ls.value.recipeId
    const label = lineOperation(row) ? approvalNodeName(row) : dcw.nodeById(row.nodeId)?.name ?? row.nodeId
    nowMs.value = Date.now()
    if (approvalRemainingSec(row) === 0) {
      decisionError.value = t('dcwDetail.recipeGateExpired')
      void load()
      return
    }

    decidingId.value = row.id
    decisionError.value = ''
    const comment = comments.value[row.id] ?? ''
    try {
      if (approved) {
        // The operator may have left this proposal open while another station changed the batch.
        const original = dcw.nodeById(row.nodeId)
        const originalValue = original?.value
        const originalLine = original?.lineId
        await Promise.all([dcw.load(), load()])
        if (scope.lineId.value !== lineId) return
        const refreshed = currentRows().find(candidate => candidate.id === row.id)
        const node = dcw.nodeById(row.nodeId)
        const nodeChanged = originalLine !== node?.lineId || originalValue !== node?.value
        if (nodeChanged || !canApprove.value || runId !== scope.ls.value.runId || recipeId !== scope.ls.value.recipeId
          || simulated !== (scope.line.value?.simulated === true) || !refreshed || refreshed.nodeId !== row.nodeId
          || refreshed.status !== 'pending' || refreshed.expiresAt !== row.expiresAt || Date.parse(refreshed.expiresAt) <= Date.now()
          || JSON.stringify(refreshed.payload) !== JSON.stringify(row.payload)) {
          reviewRequired.value = true
          decisionError.value = t('dcwDetail.checkContext')
          return
        }
      }
      const result = await apiFetch<DecisionResult>({
        base: approvalsBase,
        path: `/${encodeURIComponent(row.id)}/decide`,
        init: { method: 'POST', body: JSON.stringify({ approved, comment, ...(approved && choice !== undefined ? { choice } : {}) }) },
      })
      if (lineId !== scope.lineId.value) return
      const dispatch = result.dispatch
      const matched = dispatch ? dispatch.approved === approved : result.approval?.status === (approved ? 'approved' : 'denied')
      if (!matched) {
        decisionError.value = dispatch?.comment || t('dcwDetail.apDecideFail')
      }
      else {
        const execution = dispatch?.execution
        const status = !approved
          ? 'dcwDetail.decisionRejected'
          : !dispatch
              ? 'dcwDetail.approvedWaiting'
              : execution?.status === 'failed'
                ? 'dcwDetail.apOptimizerFailed'
                : execution?.status === 'verified'
                  ? 'dcwDetail.apOptimizerVerified'
                  : execution?.status === 'unverified'
                    ? 'dcwDetail.apOptimizerUnverified'
                    : 'dcwDetail.apOptimizerPending'
        decisions.value.unshift({ id: row.id, label, status, simulated, execution })
        Reflect.deleteProperty(comments.value, row.id)
      }
      rows.value = rows.value.filter(item => item.id !== row.id)
    }
    catch (err) {
      if (lineId !== scope.lineId.value) return
      if (err instanceof ApiError && (!err.status || err.status >= 500)) {
        uncertain.value.add(row.id)
        decisionError.value = t('dcwDetail.approvalUnknown')
      }
      else decisionError.value = apiErrorMessage(err, t('dcwDetail.apDecideFail'))
    }
    finally {
      await Promise.allSettled([load(), hitl.loadSnapshot()])
      decidingId.value = ''
    }
  }

  async function decideApproval(id: string, approved: boolean): Promise<void> {
    const row = approvalItems.value.find(item => item.id === id)
    if (row) await submitDecision(row, approved, () => approvalItems.value)
  }

  // 同一审批可能在会话、页头待办或控制台裁决。轮询补偿 WS 断连或漏帧。
  const pendingHitlKey = computed(() => JSON.stringify(hitl.items.filter(item => item.kind === 'dcw-approval').map(item => item.id).sort()))
  watch(pendingHitlKey, () => {
    void load()
  })
  watch(() => ws.conn.state, (state) => {
    if (state === 'open') void recheck()
    else reviewRequired.value = true
  })
  onMounted(() => {
    ws.ensureConnected()
    void load()
    void hitl.loadSnapshot()
    let ticks = 0
    timer = setInterval(() => {
      nowMs.value = Date.now()
      if (++ticks % 30 === 0) void load()
    }, 1000)
  })
  onUnmounted(() => clearInterval(timer))

  return {
    rows,
    decisions,
    uncertain,
    canApprove,
    recheck,
    approvalItems,
    approvalComments: comments,
    approvalDecidingId: decidingId,
    approvalRemainingSec,
    approvalAgentName,
    approvalNodeName,
    loadError,
    decisionError,
    decideApproval,
    submitDecision,
  }
}
