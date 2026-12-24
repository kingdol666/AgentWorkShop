/** POST /api/workshop/dcw/exception-requests —— 人类 manually 发起超限例外申请（agent token 403）。 */
import { readBody } from 'h3'
import { resolveUser, assertNotAgentToken } from '@/server/api/workshop/caller'
import { defineApiHandler } from '@/server/utils/response'
import { AppError } from '@/server/utils/errors'
import { requireLineMode } from '@/server/services/workshop/permissions'
import { getDcwController } from '@/server/services/workshop/dcw/dcw-controller'
import { limitLayersOf } from '@/server/services/workshop/dcw/param-limits'
import { checkHardLimits } from '@/server/services/workshop/dcw/recipe-write-guard'
import { createExceptionRequest } from '@/server/services/workshop/dcw/recipe-exceptions'

export default defineApiHandler(async (event) => {
  assertNotAgentToken(event)
  const user = resolveUser(event)
  const body = await readBody<{ recipeId?: string, overrides?: Array<{ nodeId: string, value: number }>, reason?: string, risk?: string, ttlMs?: number }>(event) ?? {}
  const recipeId = String(body.recipeId ?? '')
  const c = getDcwController()
  const recipe = c.listRecipes().find(r => r.id === recipeId)
  if (!recipe) throw new AppError(404, 'NOT_FOUND', `Recipe 不存在: ${recipeId}`)
  requireLineMode(user, recipe.lineId, 'operate')
  const overrides = Array.isArray(body.overrides) ? body.overrides : []
  const effective = recipe.params.map((p) => {
    const o = overrides.find(x => x.nodeId === p.nodeId)
    return { nodeId: p.nodeId, value: o ? Number(o.value) : Number(p.value) }
  })
  if (overrides.some(o => !recipe.params.some(p => p.nodeId === o.nodeId))) throw new AppError(400, 'VALIDATION_ERROR', 'override 节点不在配方内')
  for (const p of effective) if (!Number.isFinite(p.value)) throw new AppError(400, 'VALIDATION_ERROR', `参数 ${p.nodeId} 值必须为有限数`)
  const limits: Record<string, unknown> = {}
  let anyViolation = false
  for (const p of effective) {
    const node = c.byId(p.nodeId)
    if (!node) throw new AppError(404, 'NOT_FOUND', `节点不存在: ${p.nodeId}`)
    const layers = limitLayersOf(node, { includeSoft: true, skipRecipe: false })
    const hardNormal = checkHardLimits(node, p.value, { skipRecipe: false, exceptionAllowed: false })
    const hardAbs = checkHardLimits(node, p.value, { exceptionAllowed: true })
    if (!hardAbs.ok && (hardAbs.code === 'ABSOLUTE_LIMIT' || hardAbs.code === 'REGISTER_RANGE')) {
      throw new AppError(400, hardAbs.code, `申请值超出不可放宽的绝对上限/寄存器物理范围：${hardAbs.message}`)
    }
    if (!hardNormal.ok) anyViolation = true
    limits[p.nodeId] = {
      requested: p.value, layers, absoluteMin: Math.max(node.min, Number(node.absoluteMin ?? node.min)), absoluteMax: Math.min(node.max, Number(node.absoluteMax ?? node.max)),
      violation: hardNormal.ok ? null : { code: hardNormal.code, message: hardNormal.message, details: hardNormal.details },
      unit: node.unit,
    }
  }
  if (!anyViolation) throw new AppError(400, 'VALIDATION_ERROR', '申请参数全部在界内，无需超限例外')
  const created = createExceptionRequest({
    recipeId: recipe.id, recipeVersion: recipe.version ?? 0, lineId: recipe.lineId,
    params: effective, limits, reason: String(body.reason ?? ''), risk: String(body.risk ?? ''),
    requestedBy: user.id, ttlMs: body.ttlMs,
  })
  return { request: created.request, token: created.token, note: 'token 仅本次响应明文返回，DB 仅存 SHA256；需人类 operate 审批后由申请人本人在 manual 路径执行' }
})
