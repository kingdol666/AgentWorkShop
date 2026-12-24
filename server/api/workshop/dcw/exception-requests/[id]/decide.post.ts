/** POST /api/workshop/dcw/exception-requests/:id/decide —— 仅人类 operate 可批准/拒绝。 */
import { getRouterParam, readBody } from 'h3'
import { resolveUser, assertNotAgentToken } from '@/server/api/workshop/caller'
import { defineApiHandler } from '@/server/utils/response'
import { AppError } from '@/server/utils/errors'
import { requireLineMode } from '@/server/services/workshop/permissions'
import { getExceptionRequest, decideExceptionRequest } from '@/server/services/workshop/dcw/recipe-exceptions'
import { recordOps } from '@/server/services/workshop/ops/ops'

export default defineApiHandler(async (event) => {
  assertNotAgentToken(event)
  const user = resolveUser(event)
  const id = getRouterParam(event, 'id') ?? ''
  const row = getExceptionRequest(id)
  if (!row) throw new AppError(404, 'NOT_FOUND', `例外申请不存在: ${id}`)
  requireLineMode(user, row.lineId, 'operate') // 人类 + operate 资格
  const body = await readBody<{ approved?: unknown, comment?: string }>(event) ?? {}
  if (typeof body.approved !== 'boolean') throw new AppError(400, 'BAD_REQUEST', 'body.approved 必须是显式布尔值')
  const r = decideExceptionRequest(id, { approved: body.approved, decidedBy: user.id, comment: String(body.comment ?? '') })
  if (!r.ok) throw new AppError(r.code === 'NOT_FOUND' ? 404 : 409, r.code, r.message)
  recordOps({
    actor: user.id, actorName: user.name, actorKind: 'user', action: 'recipe.exception.decide', kind: 'write',
    targetKind: 'recipe', targetId: row.recipeId, lineId: row.lineId, summary: `${body.approved ? '批准' : '拒绝'}超限例外 ${id}`,
    detail: { exceptionId: id, approved: body.approved, comment: body.comment ?? '', status: r.request.status },
  })
  return { request: r.request }
})
