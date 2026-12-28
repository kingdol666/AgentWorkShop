/**
 * POST /api/workshop/dcw/tuning-history/:id/notes —— 人类运营备注（追加式，非控制）。
 * 权限：产线 operate（owner/admin 按既有 grant 口径）；Agent token 不可调用。
 */
import { getRouterParam, readBody } from 'h3'
import { AppError, ErrorCodes } from '@/server/utils/errors'
import { defineApiHandler } from '@/server/utils/response'
import { assertNotAgentToken, resolveUser } from '@/server/api/workshop/caller'
import { getAmlRuntime } from '@/server/services/workshop/aml/runtime'
import { assertTuningHistoryEnabled, getRecordById, recordTuningNote } from '@/server/services/workshop/dcw/tuning-history/store'
import { resolveUserTuningScope } from '@/server/services/workshop/dcw/tuning-history/scope'
import { lineMode } from '@/server/services/workshop/permissions'
import { recordOps } from '@/server/services/workshop/ops/ops'
import type { TuningEnvironment } from '@/server/services/workshop/dcw/tuning-history/types'

export default defineApiHandler(async (event) => {
  assertTuningHistoryEnabled()
  assertNotAgentToken(event)
  const user = resolveUser(event)
  const id = String(getRouterParam(event, 'id') ?? '').trim()
  if (!id) throw new AppError(404, ErrorCodes.NOT_FOUND, '调控历史记录不存在或不可见')
  const body = await readBody<{ text?: unknown, clientRequestId?: unknown }>(event).catch(() => null)
  if (!body || typeof body !== 'object') throw new AppError(400, ErrorCodes.VALIDATION_ERROR, '请求体必须是 JSON 对象')
  const text = typeof body.text === 'string' ? body.text.trim() : ''
  if (!text || [...text].length > 500) throw new AppError(400, ErrorCodes.VALIDATION_ERROR, '备注需为 1–500 个字符')
  const clientRequestId = body.clientRequestId === undefined ? undefined : String(body.clientRequestId ?? '').trim()
  if (clientRequestId !== undefined && (!clientRequestId || clientRequestId.length > 120)) {
    throw new AppError(400, ErrorCodes.VALIDATION_ERROR, 'clientRequestId 需为 1–120 个字符')
  }
  const db = getAmlRuntime().db
  const record = getRecordById(db, id)
  if (!record) throw new AppError(404, ErrorCodes.NOT_FOUND, '调控历史记录不存在或不可见')
  // 无任何产线访问权与不存在同等 404，避免通过备注 POST 探测记录存在性。
  if (lineMode(user, record.lineId) === 'none') {
    throw new AppError(404, ErrorCodes.NOT_FOUND, '调控历史记录不存在或不可见')
  }
  resolveUserTuningScope(user, {
    lineId: record.lineId,
    productId: record.productId,
    recipeId: record.recipeId,
    environment: record.environment as TuningEnvironment,
    ...(record.channelId ? { channelId: record.channelId } : {}),
  }, 'operate')
  const result = recordTuningNote(db, id, {
    text,
    by: 'user',
    actor: user.id,
    ...(clientRequestId ? { clientRequestId } : {}),
  })
  if (!result) throw new AppError(404, ErrorCodes.NOT_FOUND, '调控历史记录不存在或不可见')
  try {
    recordOps({
      actor: user.id,
      actorName: user.name,
      actorKind: 'user',
      action: 'tuning.record.note',
      kind: 'system',
      targetKind: 'tuning-record',
      targetId: id,
      summary: `调控历史备注（${result.inserted ? '追加' : '幂等重放'}）:${text.slice(0, 80)}`,
      lineId: record.lineId,
      productId: record.productId,
      recipeId: record.recipeId,
      detail: { recordId: id, clientRequestId: clientRequestId ?? null, inserted: result.inserted },
    })
  }
  catch { /* audit failure must not rollback an accepted note? note is already appended; surface via logs only */ }
  return { item: result.record }
})
