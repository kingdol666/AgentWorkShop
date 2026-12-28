/**
 * GET /api/workshop/dcw/tuning-history —— 调控历史列表（只读、授权作用域内）。
 * 必选范围：lineId/productId/recipeId；可选 environment/nodeId/conditionKey/kind/outcome/from/to/limit/cursor。
 * 人类走产线 readonly grant；Agent token 只可读本频道绑定作用域。
 */
import { getQuery } from 'h3'
import { AppError, ErrorCodes } from '@/server/utils/errors'
import { defineApiHandler } from '@/server/utils/response'
import { resolveCallerOrNull, resolveUser } from '@/server/api/workshop/caller'
import { getAmlRuntime } from '@/server/services/workshop/aml/runtime'
import { assertTuningHistoryEnabled, queryTuningHistory } from '@/server/services/workshop/dcw/tuning-history/store'
import { resolveAgentTuningScope, resolveUserTuningScope } from '@/server/services/workshop/dcw/tuning-history/scope'
import { getWorkshopManager } from '@/server/plugins/workshop'
import type { ChannelSessionExecutionScope } from '@/server/services/workshop/agents/host-tool-bridge/types'
import type { TuningEnvironment, TuningKind, TuningOutcome } from '@/server/services/workshop/dcw/tuning-history/types'

function trustedAgentSessionScope(caller: { id: string, channelId: string }): ChannelSessionExecutionScope | null {
  try {
    const mgr = getWorkshopManager() as unknown as {
      channelSessionScopeOfAgent?: (channelId: string, agentId: string) => ChannelSessionExecutionScope | null
    }
    return mgr.channelSessionScopeOfAgent?.(caller.channelId, caller.id) ?? null
  }
  catch {
    return null
  }
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined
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

export default defineApiHandler(async (event) => {
  assertTuningHistoryEnabled()
  const q = getQuery(event)
  const who = principalOf(event)
  const lineId = str(q.lineId) ?? str(q.line_id) ?? ''
  const productId = str(q.productId) ?? str(q.product_id) ?? ''
  const recipeId = str(q.recipeId) ?? str(q.recipe_id) ?? ''
  if (!lineId || !productId || !recipeId) {
    throw new AppError(400, ErrorCodes.VALIDATION_ERROR, '查询调控历史必须同时提供 lineId、productId、recipeId')
  }
  const environment = str(q.environment)
  const channelId = str(q.channelId) ?? str(q.channel_id)
  const nodeId = str(q.nodeId) ?? str(q.node_id)
  const conditionKey = str(q.conditionKey) ?? str(q.condition_key)
  const kind = str(q.kind)
  const outcome = str(q.outcome)
  const from = str(q.from) ?? str(q.since)
  const to = str(q.to)
  const cursor = str(q.cursor)
  const limitRaw = q.limit === undefined ? undefined : String(q.limit).trim()
  const limit = limitRaw === undefined ? undefined : Number(limitRaw)
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 100)) {
    throw new AppError(400, ErrorCodes.VALIDATION_ERROR, 'limit 必须为 1–100 的整数')
  }
  const includeOther = q.includeOtherConditions ?? q.include_other_conditions
  const includeOtherConditions = !(String(includeOther) === 'false' || String(includeOther) === '0')

  const db = getAmlRuntime().db
  let resolved
  if (who.kind === 'user') {
    resolved = resolveUserTuningScope(who.user, {
      lineId,
      productId,
      recipeId,
      ...(environment ? { environment: environment as TuningEnvironment } : {}),
      ...(channelId ? { channelId } : {}),
    })
  }
  else {
    if (channelId && channelId !== who.caller.channelId) {
      throw new AppError(403, 'SCOPE_VIOLATION', 'Agent 只能读本频道绑定作用域的调控历史')
    }
    const scopeRes = resolveAgentTuningScope(who.caller.id, {
      line_id: lineId,
      product_id: productId,
      recipe_id: recipeId,
      ...(environment ? { environment } : {}),
    }, { channelId: who.caller.channelId, sessionScope: trustedAgentSessionScope(who.caller) })
    if (!scopeRes.ok) {
      throw new AppError(403, 'SCOPE_VIOLATION', scopeRes.text)
    }
    resolved = scopeRes.resolved
  }
  const page = queryTuningHistory(db, resolved.scope, {
    lineId: resolved.lineId,
    productId: resolved.productId,
    recipeId: resolved.recipeId,
    environment: resolved.environment,
    ...(channelId ? { channelId } : {}),
    ...(nodeId ? { nodeId } : {}),
    ...(conditionKey ? { conditionKey } : {}),
    includeOtherConditions,
    ...(conditionKey ? { currentConditionKey: conditionKey } : {}),
    ...(kind ? { kind: kind as TuningKind } : {}),
    ...(outcome ? { outcome: outcome as TuningOutcome } : {}),
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
    ...(limit !== undefined ? { limit } : {}),
    ...(cursor ? { cursor } : {}),
  })
  return page
})
