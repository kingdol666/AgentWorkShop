/**
 * GET /api/workshop/dcw/tuning-history/:id —— 调控历史详情。
 * 未授权与不存在统一 404，避免通过 ID 探测其他产线/产品/频道档案。
 */
import { getRouterParam } from 'h3'
import { AppError, ErrorCodes } from '@/server/utils/errors'
import { defineApiHandler } from '@/server/utils/response'
import { resolveCallerOrNull, resolveUser } from '@/server/api/workshop/caller'
import { getAmlRuntime } from '@/server/services/workshop/aml/runtime'
import { assertTuningHistoryEnabled, getRecordById, getTuningRecordScoped } from '@/server/services/workshop/dcw/tuning-history/store'
import { resolveAgentTuningScope, resolveUserTuningScope } from '@/server/services/workshop/dcw/tuning-history/scope'
import { getWorkshopManager } from '@/server/plugins/workshop'
import type { ChannelSessionExecutionScope } from '@/server/services/workshop/agents/host-tool-bridge/types'
import type { TuningEnvironment } from '@/server/services/workshop/dcw/tuning-history/types'

function trustedAgentSessionScope(caller: { id: string, channelId: string }): ChannelSessionExecutionScope | null {
  try {
    const mgr = getWorkshopManager() as unknown as {
      channelSessionScopeOfAgent?: (channelId: string, agentId: string) => ChannelSessionExecutionScope | null
    }
    return mgr.channelSessionScopeOfAgent?.(caller.channelId, caller.id) ?? null
  }
  catch { return null }
}

function principalOf(event: Parameters<typeof resolveUser>[0]) {
  try {
    return { kind: 'user' as const, user: resolveUser(event) }
  }
  catch {
    const caller = resolveCallerOrNull(event)
    if (caller) return { kind: 'agent' as const, caller }
    throw new AppError(401, 'UNAUTHORIZED', '需要有效的用户会话或 Bearer token')
  }
}

function notFound(): never {
  throw new AppError(404, ErrorCodes.NOT_FOUND, '调控历史记录不存在或不可见')
}

export default defineApiHandler(async (event) => {
  assertTuningHistoryEnabled()
  const id = String(getRouterParam(event, 'id') ?? '').trim()
  if (!id) notFound()
  const who = principalOf(event)
  const db = getAmlRuntime().db
  const record = getRecordById(db, id)
  if (!record) notFound()

  let scope
  if (who.kind === 'user') {
    try {
      scope = resolveUserTuningScope(who.user, {
        lineId: record.lineId,
        productId: record.productId,
        recipeId: record.recipeId,
        environment: record.environment as TuningEnvironment,
        ...(record.channelId ? { channelId: record.channelId } : {}),
      }).scope
    }
    catch {
      notFound()
    }
  }
  else {
    const scopeRes = resolveAgentTuningScope(who.caller.id, {
      line_id: record.lineId,
      product_id: record.productId,
      recipe_id: record.recipeId,
      environment: record.environment,
    }, { channelId: who.caller.channelId, sessionScope: trustedAgentSessionScope(who.caller) })
    if (!scopeRes.ok) notFound()
    scope = scopeRes.resolved.scope
  }
  const item = getTuningRecordScoped(db, scope, id)
  if (!item) notFound()
  return { item }
})
