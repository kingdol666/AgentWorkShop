import { computed } from 'vue'
import { z } from 'zod'
import type { DcwApprovalRow, useDcwParamApprovals } from './useDcwParamApprovals'
import type { useDcwDetailScope } from './useDcwDetailScope'

const recipeScope = z.object({
  lineId: z.string().optional(),
  context: z.object({ lineId: z.string().optional() }).optional(),
})

const recipeDispatchParam = z.object({
  nodeId: z.string().min(1),
  paramName: z.string(),
  from: z.union([z.number(), z.string(), z.null()]),
  to: z.union([z.number(), z.string()]),
  unit: z.string().optional(),
  basis: z.string(),
  exp_ref: z.string(),
  preflight: z.object({ ok: z.boolean(), reason: z.string().optional() }),
})

const recipeProposePayload = z.object({
  schemaVersion: z.literal(1),
  recipeId: z.string().min(1),
  lineId: z.string().min(1),
  packages: z.array(z.object({
    name: z.string(),
    rationale: z.string(),
    params: z.array(recipeDispatchParam),
  })).min(1).max(3),
  confidence: z.enum(['low', 'normal']).optional(),
  amlActive: z.boolean().optional(),
  recommendationId: z.string().min(1).optional(),
})

const recipeGatePayload = z.object({
  schemaVersion: z.literal(1),
  kind: z.literal('recipe-gate'),
  op: z.string(),
  recipeName: z.string(),
  reason: z.string(),
  params: z.array(z.object({
    nodeId: z.string(),
    name: z.string(),
    from: z.number().nullable(),
    to: z.number(),
    unit: z.string().optional(),
  })).optional(),
  runId: z.string().optional(),
  emergency: z.boolean().optional(),
})

export type RecipeProposePayload = z.infer<typeof recipeProposePayload>
export type RecipeDispatchApprovalRow = DcwApprovalRow & { proposal?: RecipeProposePayload, optimizer: boolean }
export type RecipeGateApprovalRow = DcwApprovalRow & { gate?: z.infer<typeof recipeGatePayload> }

export function isApprovablePackage(pkg: RecipeProposePayload['packages'][number] | undefined): boolean {
  return pkg?.params.some(param => param.preflight.ok) ?? false
}

/** 配方审批按当前产线的配方与载荷归属过滤，复用产线详情页的审批队列和裁决流程。 */
export function useRecipeDispatchApprovals(scope: ReturnType<typeof useDcwDetailScope>, approvals: ReturnType<typeof useDcwParamApprovals>) {
  const lineRecipeIds = computed(() => new Set(scope.lineRecipesAll.value.map(recipe => recipe.id)))

  function isPendingOnLine(approval: DcwApprovalRow, prefix: string): boolean {
    const lineId = scope.lineId.value
    if (!lineId || approval.kind !== 'dcw' || approval.status !== 'pending' || !approval.nodeId.startsWith(prefix)) return false
    const payloadScope = recipeScope.safeParse(approval.payload ?? {})
    if (!payloadScope.success) return false
    const { lineId: targetLineId, context } = payloadScope.data
    if ([targetLineId, context?.lineId].some(target => target && target !== lineId)) return false
    const target = approval.nodeId.slice(prefix.length)
    return lineRecipeIds.value.has(target) || (prefix === 'recipe:' && (targetLineId ?? context?.lineId) === lineId && target === `new-${lineId}`)
  }

  const items = computed<RecipeDispatchApprovalRow[]>(() => approvals.rows.value.flatMap((row) => {
    const optimizer = row.nodeId.startsWith('optimizer-recipe:')
    const prefix = optimizer ? 'optimizer-recipe:' : 'recipe-propose:'
    if (!isPendingOnLine(row, prefix)) return []
    const parsed = recipeProposePayload.safeParse(row.payload)
    const proposal = parsed.success && parsed.data.recipeId === row.nodeId.slice(prefix.length) ? parsed.data : undefined
    if (optimizer) {
      // 优化器裁决会使用建议 ID 和唯一候选包，载荷不完整的建议不进入可操作列表。
      if (!proposal?.recommendationId || proposal.lineId !== scope.lineId.value || proposal.packages.length !== 1) return []
      const params = proposal.packages[0]?.params ?? []
      if (!params.length || params.some(param => typeof param.to !== 'number' || !param.preflight.ok)
        || new Set(params.map(param => param.nodeId)).size !== params.length) return []
    }
    return [{ ...row, proposal, optimizer }]
  }))

  const gateItems = computed<RecipeGateApprovalRow[]>(() => approvals.rows.value
    .filter(row => isPendingOnLine(row, 'recipe:'))
    .map((row) => {
      const parsed = recipeGatePayload.safeParse(row.payload)
      return { ...row, gate: parsed.success ? parsed.data : undefined }
    }))

  async function decide(id: string, approved: boolean, choice?: number): Promise<void> {
    const row = items.value.find(item => item.id === id)
    if (!row || (approved && (choice === undefined || !isApprovablePackage(row.proposal?.packages[choice])))) return
    await approvals.submitDecision(row, approved, () => items.value, choice)
  }

  async function decideGate(id: string, approved: boolean): Promise<void> {
    const row = gateItems.value.find(item => item.id === id)
    if (row) await approvals.submitDecision(row, approved, () => gateItems.value)
  }

  return { items, gateItems, decide, decideGate }
}
