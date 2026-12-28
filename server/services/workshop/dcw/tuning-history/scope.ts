/**
 * 调控历史读授权解析（REST/工具共用口径）。
 *
 * 规则：
 * - 每个调用都从服务端 principal/可信 session scope 重新计算，不缓存授权；
 * - 不完整/无绑定/跨产品/跨环境一律 fail-closed；
 * - Agent 返回同一授权频道、线、产品、环境、配方，并对混合节点权限记录整条隐藏；
 * - 人类凭产线 readonly 可查看该线该产品配方历史（含无频道归档）。
 */
import { AppError, ErrorCodes } from '../../../../utils/errors'
import { isPrivilegedRole, requireLineMode } from '../../permissions'
import { getDcwProductRepo } from '../dcw-product.repo'
import { getDcwRecipeRepo } from '../dcw-recipe.repo'
import { getDcwLineRepo } from '../dcw-line.repo'
import { getAmlRuntime } from '../../aml/runtime'
import { createMemoryRepo } from '../../db/memory.repo'
import { channelIdOfAgent } from '../../agents/industrial/ops-tools'
import { resolveRefFaces } from '../../agents/industrial/tool-verify'
import { environmentFromLine } from './assemble'
import type { TuningReadScope } from './store'
import type { TuningEnvironment } from './types'

export interface TuningSelection {
  lineId: string
  productId: string
  recipeId: string
  environment?: TuningEnvironment
  channelId?: string
}

export interface ResolvedTuningScope {
  scope: TuningReadScope
  lineId: string
  productId: string
  recipeId: string
  environment: TuningEnvironment
}

function requireBasicSelection(selection: TuningSelection): void {
  if (!selection.lineId || !selection.productId || !selection.recipeId) {
    throw new AppError(400, ErrorCodes.VALIDATION_ERROR, '查询调控历史必须同时指定 lineId、productId、recipeId')
  }
}

function validateEnvironment(value: unknown): TuningEnvironment | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const v = String(value).trim()
  if (v === 'sil' || v === 'production' || v === 'unknown') return v
  throw new AppError(400, ErrorCodes.VALIDATION_ERROR, 'environment 仅支持 sil / production / unknown')
}

/** 人类 REST 读权限（admin/线授权）；返回的作用域只覆盖本次请求的线/产品/配方/环境。 */
export function resolveUserTuningScope(
  user: { id: string, role: string },
  selection: TuningSelection,
  need: 'readonly' | 'operate' = 'readonly',
): ResolvedTuningScope {
  requireBasicSelection(selection)
  const requestedEnv = validateEnvironment(selection.environment)
  requireLineMode(user, selection.lineId, need)
  const product = getDcwProductRepo().byId(selection.productId)
  if (product && product.lineId !== selection.lineId) {
    throw new AppError(403, 'SCOPE_VIOLATION', '产品不属于所选产线')
  }
  if (!product && !isPrivilegedRole(user)) {
    throw new AppError(404, ErrorCodes.NOT_FOUND, '产品不存在或不可见')
  }
  const recipe = getDcwRecipeRepo().byId(selection.recipeId)
  if (recipe) {
    if (recipe.lineId !== selection.lineId || recipe.productId !== selection.productId) {
      throw new AppError(403, 'SCOPE_VIOLATION', '配方不属于所选产线/产品')
    }
  }
  else if (!isPrivilegedRole(user)) {
    throw new AppError(404, ErrorCodes.NOT_FOUND, '配方不存在或不可见')
  }
  const line = getDcwLineRepo().byId(selection.lineId)
  if (!line && !isPrivilegedRole(user)) {
    throw new AppError(404, ErrorCodes.NOT_FOUND, '产线不存在或不可见')
  }
  const derivedEnv = environmentFromLine(line)
  const environment = requestedEnv ?? derivedEnv
  if (environment === 'unknown' && !isPrivilegedRole(user)) {
    throw new AppError(403, 'SCOPE_VIOLATION', '无法确认产线环境，不能读取调控历史')
  }
  if (requestedEnv && derivedEnv !== 'unknown' && requestedEnv !== derivedEnv) {
    throw new AppError(403, 'SCOPE_VIOLATION', '请求环境与产线接入环境不一致')
  }
  const scope: TuningReadScope = {
    unrestricted: isPrivilegedRole(user),
    lineIds: [selection.lineId],
    productIds: [selection.productId],
    recipeIds: [selection.recipeId],
    environments: environment === 'unknown' ? undefined : [environment],
    ...(selection.channelId ? { channelId: selection.channelId, allowEmptyChannel: true } : { allowEmptyChannel: true }),
  }
  return {
    scope,
    lineId: selection.lineId,
    productId: selection.productId,
    recipeId: selection.recipeId,
    environment,
  }
}

export interface AgentTuningScopeArgs {
  line_id?: string
  product_id?: string
  recipe_id?: string
  environment?: string
}

export interface AgentTuningScopeContext {
  channelId?: string
  sessionScope?: {
    sessionId?: string
    lineId?: string
    productId?: string
    recipes?: Array<{ id: string }>
  } | null
}

/** Agent 工具作用域：只消费可信 session scope / 成员绑定，不接受模型自报身份。 */
export function resolveAgentTuningScope(
  agentId: string,
  args: AgentTuningScopeArgs,
  ctx: AgentTuningScopeContext = {},
  opts: { requireRecipe?: boolean } = {},
): { ok: true, resolved: ResolvedTuningScope } | { ok: false, status: 'scope_unavailable' | 'forbidden', text: string } {
  try {
    const ownChannelId = String(ctx.channelId || channelIdOfAgent(agentId) || '').trim()
    if (!ownChannelId) return { ok: false, status: 'scope_unavailable', text: '当前没有可信频道上下文，无法读取调控历史。' }
    const db = getAmlRuntime().db
    const faces = resolveRefFaces(agentId)
    const bindings = createMemoryRepo(db).contextFor(ownChannelId)
    const session = ctx.sessionScope
    const lineIds = new Set<string>([...faces.readableLines, ...bindings.lineIds])
    if (session?.lineId) lineIds.add(session.lineId)
    const productIds = new Set<string>([...bindings.productIds])
    if (session?.productId) productIds.add(session.productId)
    for (const rid of faces.boundRecipes) {
      const r = getDcwRecipeRepo().byId(rid)
      if (r?.productId) productIds.add(r.productId)
    }
    if (lineIds.size === 0 || productIds.size === 0) {
      return { ok: false, status: 'scope_unavailable', text: '当前没有可读的产线/产品绑定，调控历史查询被拒绝。' }
    }
    const requestedLine = String(args.line_id ?? '').trim() || String(session?.lineId ?? '').trim()
    const requestedProduct = String(args.product_id ?? '').trim() || String(session?.productId ?? '').trim()
    if (session?.lineId && requestedLine && requestedLine !== session.lineId) {
      return { ok: false, status: 'forbidden', text: 'line_id 与当前会话固定产线不一致，拒绝查询。' }
    }
    if (session?.productId && requestedProduct && requestedProduct !== session.productId) {
      return { ok: false, status: 'forbidden', text: 'product_id 与当前会话固定产品不一致，拒绝查询。' }
    }
    const lineId = requestedLine || (lineIds.size === 1 ? [...lineIds][0]! : '')
    if (!lineId || !lineIds.has(lineId)) {
      if (requestedLine) return { ok: false, status: 'forbidden', text: '产线不在当前 Agent 的可读绑定范围，拒绝查询。' }
      return { ok: false, status: 'scope_unavailable', text: '存在多条可读产线，请显式指定已授权的 line_id；无法确定当前工况。' }
    }
    const productId = requestedProduct || (productIds.size === 1 ? [...productIds][0]! : '')
    if (!productId || !productIds.has(productId)) {
      if (requestedProduct) return { ok: false, status: 'forbidden', text: '产品不在当前授权频道/会话绑定范围，拒绝查询。' }
      return { ok: false, status: 'scope_unavailable', text: '存在多个可读产品，请显式指定已授权的 product_id；无法确定当前工况。' }
    }
    const line = getDcwLineRepo().byId(lineId)
    const derivedEnv = environmentFromLine(line)
    const requestedEnv = validateEnvironment(args.environment)
    if (derivedEnv === 'unknown') return { ok: false, status: 'scope_unavailable', text: '无法确认产线接入环境，不能读取调控历史。' }
    if (requestedEnv && requestedEnv !== derivedEnv) {
      return { ok: false, status: 'forbidden', text: 'environment 与产线实际接入环境不一致，拒绝查询。' }
    }
    const recipeId = String(args.recipe_id ?? '').trim()
    const allowedRecipes = new Set<string>([...faces.boundRecipes])
    for (const r of session?.recipes ?? []) allowedRecipes.add(r.id)
    if (faces.managedLines.has(lineId)) {
      for (const r of getDcwRecipeRepo().list()) if (r.lineId === lineId) allowedRecipes.add(r.id)
    }
    if (opts.requireRecipe !== false && !recipeId) {
      if (allowedRecipes.size === 1) {
        // 唯一可读配方可推断，但随后仍按 line/product 交叉核验
      }
      else {
        return { ok: false, status: 'scope_unavailable', text: '查询调控历史必须指定可信作用域内的 recipe_id。' }
      }
    }
    const effectiveRecipeId = recipeId || (allowedRecipes.size === 1 ? [...allowedRecipes][0]! : '')
    if (!effectiveRecipeId) return { ok: false, status: 'scope_unavailable', text: '无法确定当前配方，拒绝查询调控历史。' }
    if (!allowedRecipes.has(effectiveRecipeId)) {
      return { ok: false, status: 'forbidden', text: '配方不在当前 Agent 的绑定/会话作用域，拒绝查询。' }
    }
    const recipe = getDcwRecipeRepo().byId(effectiveRecipeId)
    if (recipe && (recipe.lineId !== lineId || recipe.productId !== productId)) {
      return { ok: false, status: 'forbidden', text: '配方与当前线/产品作用域不一致，拒绝查询。' }
    }
    const readableNodes = new Set<string>([...faces.boundNodes, ...faces.channelLineNodes])
    for (const r of session?.recipes ?? []) {
      const rec = getDcwRecipeRepo().byId(r.id)
      if (rec) for (const p of rec.params) readableNodes.add(p.nodeId)
    }
    if (readableNodes.size === 0) {
      return { ok: false, status: 'scope_unavailable', text: '当前没有可读控制节点绑定，不能读取含参数细节的调控历史。' }
    }
    const scope: TuningReadScope = {
      channelId: ownChannelId,
      lineIds: [lineId],
      productIds: [productId],
      environments: [derivedEnv],
      recipeIds: [effectiveRecipeId],
      nodeIds: [...readableNodes],
    }
    return {
      ok: true,
      resolved: { scope, lineId, productId, recipeId: effectiveRecipeId, environment: derivedEnv },
    }
  }
  catch (err) {
    return {
      ok: false,
      status: 'scope_unavailable',
      text: `调控历史作用域解析失败:${err instanceof Error ? err.message : String(err)}`,
    }
  }
}

export function tuningScopeFingerprint(resolved: ResolvedTuningScope, agentId?: string): string {
  return JSON.stringify({
    a: agentId ?? '',
    c: resolved.scope.channelId ?? '',
    l: resolved.lineId,
    p: resolved.productId,
    r: resolved.recipeId,
    e: resolved.environment,
    n: resolved.scope.nodeIds ? [...resolved.scope.nodeIds].sort() : null,
  })
}
