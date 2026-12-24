/** POST /api/workshop/dcw/exception-requests/:id/execute —— 申请人本人在人类 manual 路径执行已批准例外（单次消费）。 */
import { getRouterParam } from 'h3'
import { resolveUser, assertNotAgentToken } from '@/server/api/workshop/caller'
import { defineApiHandler } from '@/server/utils/response'
import { AppError } from '@/server/utils/errors'
import { requireLineMode } from '@/server/services/workshop/permissions'
import { getDcwController } from '@/server/services/workshop/dcw/dcw-controller'
import { getExceptionRequest, validateExceptionBatch } from '@/server/services/workshop/dcw/recipe-exceptions'
import { recordOps } from '@/server/services/workshop/ops/ops'

export default defineApiHandler(async (event) => {
  assertNotAgentToken(event)
  const user = resolveUser(event)
  const id = getRouterParam(event, 'id') ?? ''
  const row = getExceptionRequest(id)
  if (!row) throw new AppError(404, 'NOT_FOUND', `例外申请不存在: ${id}`)
  requireLineMode(user, row.lineId, 'operate')
  const recipe = getDcwController().listRecipes().find(r => r.id === row.recipeId)
  if (!recipe) throw new AppError(404, 'NOT_FOUND', `Recipe 不存在: ${row.recipeId}`)
  const params = row.params.map(p => ({ nodeId: p.nodeId, value: Number(p.value) }))
  const check = validateExceptionBatch({ exceptionId: id, actor: user.id, recipeId: recipe.id, recipeVersion: recipe.version ?? 0, params, nodes: params })
  if (!check.ok) throw new AppError(400, 'EXCEPTION_INVALID', check.message)
  const run = await getDcwController().applyRecipe(recipe.id, {
    overrides: params,
    exception: { id, actor: user.id, params },
  })
  recordOps({
    actor: user.id, actorName: user.name, actorKind: 'user', action: 'recipe.exception.execute', kind: 'write',
    targetKind: 'recipe', targetId: recipe.id, lineId: row.lineId, productId: recipe.productId ?? '',
    summary: `执行人类已批准超限例外 ${id}（配方 ${recipe.name} v${recipe.version ?? 0}）`,
    detail: { exceptionId: id, runId: (run as { id?: string }).id, params },
  })
  return { request: getExceptionRequest(id), run }
})
