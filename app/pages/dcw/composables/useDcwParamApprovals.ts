import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { apiErrorMessage } from '@/app/utils/api-error'
import { apiFetch } from '~/composables/workshop/apiClient'
import { useDcwStream } from '~/composables/workshop/useDcwStream'
import { useHitlStore } from '~/stores/workshop/hitl'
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
  dispatch?: { approved: boolean, comment: string, execution?: { status: string } }
}

const approvalsBase = '/api/workshop/agent-tools/approvals'

export function useDcwParamApprovals(scope: ReturnType<typeof useDcwDetailScope>) {
  const { t } = useI18n()
  const dcw = useDcwStream()
  const hitl = useHitlStore()
  const rows = ref<DcwApprovalRow[]>([])
  const comments = ref<Record<string, string>>({})
  const decidingId = ref('')
  const decisionError = ref('')
  const loadError = ref('')
  const nowMs = ref(Date.now())
  let loadSequence = 0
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
      rows.value = result.approvals ?? []
      loadError.value = ''
    }
    catch (err) {
      if (sequence === loadSequence) loadError.value = apiErrorMessage(err, t('dcwDetail.apLoadFail'))
    }
  }

  async function submitDecision(row: DcwApprovalRow, approved: boolean, choice?: number): Promise<void> {
    if (decidingId.value) return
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
      const result = await apiFetch<DecisionResult>({
        base: approvalsBase,
        path: `/${encodeURIComponent(row.id)}/decide`,
        init: { method: 'POST', body: JSON.stringify({ approved, comment, ...(approved && choice !== undefined ? { choice } : {}) }) },
      })
      const dispatch = result.dispatch
      const matched = dispatch ? dispatch.approved === approved : result.approval?.status === (approved ? 'approved' : 'denied')
      if (!matched) {
        decisionError.value = dispatch?.comment || t('dcwDetail.apDecideFail')
      }
      else if (dispatch?.execution?.status === 'failed' || dispatch?.execution?.status === 'unverified') {
        decisionError.value = t(dispatch.execution.status === 'failed' ? 'dcwDetail.apOptimizerFailed' : 'dcwDetail.apOptimizerUnverified')
      }
      else {
        Reflect.deleteProperty(comments.value, row.id)
      }
      rows.value = rows.value.filter(item => item.id !== row.id)
    }
    catch (err) {
      decisionError.value = apiErrorMessage(err, t('dcwDetail.apDecideFail'))
    }
    finally {
      await Promise.all([load(), hitl.loadSnapshot()])
      decidingId.value = ''
    }
  }

  async function decideApproval(id: string, approved: boolean): Promise<void> {
    const row = approvalItems.value.find(item => item.id === id)
    if (row) await submitDecision(row, approved)
  }

  // 同一审批可能在会话、页头待办或控制台裁决。轮询补偿 WS 断连或漏帧。
  const pendingHitlKey = computed(() => JSON.stringify(hitl.items.filter(item => item.kind === 'dcw-approval').map(item => item.id).sort()))
  watch(pendingHitlKey, () => {
    void load()
  })
  onMounted(() => {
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
