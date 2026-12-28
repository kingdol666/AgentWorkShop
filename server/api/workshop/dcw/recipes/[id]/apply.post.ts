/**
 * POST /api/workshop/dcw/recipes/:id/apply —— 一键下发配方(创建批次 + 逐参数写)。
 * R3:admin/editor 才可执行;approvalGate 开启时走双人复核(首次 202 返回待审 id,
 * 另一 admin 批准后申请人携 approvalId 重放放行)。
 */
import { getRouterParam, readBody, setResponseStatus } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { requireLineMode } from '@/server/services/workshop/permissions'
import { defineApiHandler } from '@/server/utils/response'
import { gateDangerous } from '@/server/utils/approval-gate'
import { bindDcwBroadcast, getDcwController } from '@/server/services/workshop/dcw/dcw-controller'
import { broadcastSceneEvent } from '@/server/services/workshop/scene-events'
import { recordOps } from '@/server/services/workshop/ops/ops'
import { AppError } from '@/server/utils/errors'
import { getActiveLineRun } from '@/server/services/workshop/dcw/line-run'
import { detectLineDrift, getLineDriftState } from '@/server/services/workshop/dcw/drift-watchdog'

function driftFingerprint(state: NonNullable<ReturnType<typeof getLineDriftState>>): string {
  return JSON.stringify({
    runId: state.runId ?? null,
    recipeVersion: state.recipeVersion ?? null,
    status: state.status,
    drifted: state.drifted.map(x => [x.nodeId, x.expected, x.actual, x.tolerance]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
  })
}

export default defineApiHandler(async (event) => {
  const user = resolveUser(event)
  bindDcwBroadcast(broadcastSceneEvent)
  const id = getRouterParam(event, 'id') ?? ''
  // 权限模型 v3:线域操作切 grant 制 —— 对该配方产线要求 operate(admin 天然放行)
  const recipe = getDcwController().listRecipes().find(r => r.id === id)
  requireLineMode(user, recipe?.lineId, 'operate')
  const body = await readBody<{ approvalId?: string, reason?: string, recovery?: boolean, runId?: string, expectedCheckedAt?: string }>(event) ?? {}
  const recovery = body.recovery === true
  let recoveryPlan: { runId: string, recipeVersion: number | null, overrides: Array<{ nodeId: string, value: number }>, fingerprint: string } | null = null
  if (recovery) {
    if (!recipe) throw new AppError(404, 'NOT_FOUND', '配方不存在')
    const active = getActiveLineRun(recipe.lineId!)
    if (!active || active.recipeId !== id) {
      throw new AppError(409, 'DRIFT_RECOVERY_STALE', '产线活动批次已变化，请刷新漂移状态后重新确认')
    }
    if (body.runId && body.runId !== active.runId) {
      throw new AppError(409, 'DRIFT_RECOVERY_STALE', '活动批次与确认时不一致，请刷新后重新确认')
    }
    const drift = getLineDriftState(recipe.lineId!)
    if (!drift || drift.status !== 'drifted' || drift.runId !== active.runId) {
      throw new AppError(409, 'DRIFT_RECOVERY_STALE', '当前漂移状态或批次已变化，请刷新后重新确认')
    }
    if (body.expectedCheckedAt && drift.checkedAt !== body.expectedCheckedAt) {
      throw new AppError(409, 'DRIFT_RECOVERY_STALE', '漂移证据快照已更新，请刷新后重新确认')
    }
    const history = (recipe.paramsHistory ?? []).find(h => h.version === active.recipeVersion)
    if (!history?.params?.length) {
      throw new AppError(409, 'DRIFT_BASELINE_MISSING', '活动批次冻结配方快照不可用，停在此处请人工核对')
    }
    const overrides = history.params
      .filter(p => recipe.params.some(x => x.nodeId === p.nodeId))
      .map(p => ({ nodeId: p.nodeId, value: Number(p.value) }))
    if (overrides.length !== history.params.length) {
      throw new AppError(409, 'DRIFT_BASELINE_MISSING', '活动批次基线参数已不在当前配方定义内，停在此处请人工核对')
    }
    recoveryPlan = { runId: active.runId, recipeVersion: active.recipeVersion ?? null, overrides, fingerprint: driftFingerprint(drift) }
  }
  const baseSnapshot = JSON.stringify({ version: recipe?.version ?? 1, params: recipe?.params ?? [], lineId: recipe?.lineId ?? '', productId: recipe?.productId ?? '' })
  const snapshot = recoveryPlan
    ? JSON.stringify({ baseSnapshot, recovery: recoveryPlan })
    : baseSnapshot
  const gate = gateDangerous(useRuntimeConfig(event).approvalGate === true, user, { action: 'recipe.apply', targetId: id, summary: recovery ? `人工确认恢复漂移配方 ${id}` : `一键下发配方 ${id}`, payload: snapshot }, body.approvalId)
  if (gate.pending) {
    setResponseStatus(event, 202)
    return { pending: true, requestId: gate.requestId }
  }
  if (recovery && recoveryPlan) {
    // 审批/等待结束后再次用独立回读核对：换批次、读数变化或漂移消失都使旧确认失效。
    const active = getActiveLineRun(recipe!.lineId!)
    if (!active || active.recipeId !== id || active.runId !== recoveryPlan.runId) {
      throw new AppError(409, 'DRIFT_RECOVERY_STALE', '活动批次已变化，旧恢复确认已失效')
    }
    const fresh = await detectLineDrift(recipe!.lineId!, getDcwController() as never)
    if (fresh.status !== 'drifted' || fresh.runId !== recoveryPlan.runId || driftFingerprint(fresh) !== recoveryPlan.fingerprint) {
      throw new AppError(409, 'DRIFT_RECOVERY_STALE', '确认后设备读数或漂移证据已变化，请重新核对后确认')
    }
  }
  const reason = String(body.reason ?? '').trim() || (recovery ? '操作员人工确认恢复设备设定' : '人工一键下发活动配方')
  const run = await getDcwController().applyRecipe(id, {
    ...(recoveryPlan ? { overrides: recoveryPlan.overrides } : {}),
    humanMeta: { actor: user.id, actorName: user.name, hypothesis: recovery ? '人工确认恢复活动配方基线' : undefined },
    tuningMeta: {
      rationale: reason,
      origin: recovery ? 'recovery' : 'normal',
      ...(recoveryPlan ? { baselineVersion: recoveryPlan.recipeVersion } : {}),
    },
  })
  // R1:配方一键下发 = 批量写命令,留痕 + 实时事件
  recordOps({
    actor: user.id,
    actorName: user.name,
    actorKind: 'user',
    action: 'recipe.apply',
    kind: 'recipe',
    targetKind: 'recipe',
    targetId: id,
    summary: `${recovery ? '人工确认恢复' : '一键下发'}配方批次 ${((run as { id?: string }).id ?? '')},逐参数写命令已执行`,
    lineId: recipe?.lineId ?? '',
    productId: (run as { productId?: string }).productId ?? recipe?.productId ?? '',
    recipeId: id,
    detail: { runId: (run as { id?: string }).id, ...(recoveryPlan ? { recovery: true, runBefore: recoveryPlan.runId } : {}) },
  })
  return { run }
})
