/**
 * REST 作业面共享认证 — Bearer token → caller Agent。
 * 与 MCP 工具同一语义(manager.findByToken):Agent 经 REST 调用时,
 * 所有查询/通信按 caller 的 channelId 作用域过滤(跨 channel 一律 SCOPE_VIOLATION)。
 * v10:用户面透传 role,提供 admin 守卫与模板归属名注入(权限系统)。
 */
import { getRequestHeader, type H3Event } from 'h3'
import { AppError } from '../../utils/errors'
import { getWorkshopManager } from '../../plugins/workshop'
import { resolveUserByToken } from '../../services/user.service'
import { resolveBrowserSessionFromEvent } from '../../services/auth/browser-session'
import { userRepository } from '../../repositories/user.repository'
import type { AgentInfo } from '../../services/workshop/agents/agent-interface'

/** 从 Authorization: Bearer <token> 解析 caller;缺失/无效 → 401 */
export function resolveCaller(event: H3Event): AgentInfo {
  const auth = getRequestHeader(event, 'authorization')
  const token = auth?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim()
  const caller = token ? getWorkshopManager().findByToken(token) : undefined
  if (!caller) {
    throw new AppError(401, 'UNAUTHORIZED', '需要有效的 Agent token(Authorization: Bearer <token>)')
  }
  return caller
}

/** 可选 caller:有有效 token 则返回,否则 undefined(管理面路径用) */
export function resolveCallerOrNull(event: H3Event): AgentInfo | null {
  try {
    return resolveCaller(event)
  }
  catch {
    return null
  }
}

/** R42：Agent token 访问人类专属治理端点时返回 403 HUMAN_REQUIRED（未认证仍由 resolveUser 返回 401）。 */
export function assertNotAgentToken(event: H3Event): void {
  const auth = getRequestHeader(event, 'authorization')
  const token = auth?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim()
  if (!token) return
  let agent: unknown
  try {
    agent = getWorkshopManager().findByToken(token)
  }
  catch { agent = null }
  if (agent) throw new AppError(403, 'HUMAN_REQUIRED', '该治理操作仅允许人类会话（manual/operate）；Agent token 不可发起、裁决或执行例外/审批')
}

/**
 * 双域鉴权主体:Agent 实例 token(本 channel 成员语义)或用户 token(owner 语义)。
 * 记忆观察/策展等"agent 作业面 + 人类控制台"共用端点的统一入口:
 * 用户路径的 channel 可见性/所有权由调用方经 getChannelForUser/requireOwned 校验。
 */
export type ResolvedPrincipal
  = | { kind: 'agent', caller: AgentInfo }
    | { kind: 'user', user: ResolvedUser }

export function resolveAgentOrUser(event: H3Event): ResolvedPrincipal {
  const auth = getRequestHeader(event, 'authorization')
  const token = auth?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim()
  if (!token) throw new AppError(401, 'UNAUTHORIZED', '需要 Agent token 或用户 token(Authorization: Bearer)')
  const agent = getWorkshopManager().findByToken(token)
  if (agent) return { kind: 'agent', caller: agent }
  const user = resolveUserByToken(token)
  if (user) return { kind: 'user', user }
  throw new AppError(401, 'UNAUTHORIZED', 'token 无效(Agent 实例 token 或用户 token)')
}

/** 用户面认证解析结果（全局用户档案子集,供所有权/统计/权限消费） */
export interface ResolvedUser {
  id: string
  name: string
  /** 全局角色:'admin' | 'editor' | 'user'(权限系统;admin 拥有最高管理权限) */
  role: string
  createdAt: string
}

/**
 * 用户面认证 — Bearer <用户 token> → 全局用户（data/users.sqlite 的 user_tokens）。
 * 管理面(channels/agents/teams/tasks/messages/workspaces)强制用户身份:
 * Agent 实例 token 与用户 token 分属两个域,互不通用。
 * 每用户多 token 均有效;token 经 /api/users/register|/login|/tokens 签发。
 */
export function resolveUser(event: H3Event): ResolvedUser {
  const auth = getRequestHeader(event, 'authorization')
  const token = auth?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim()
  const user = token ? resolveUserByToken(token) : resolveBrowserSessionFromEvent(event)
  if (!user) {
    throw new AppError(401, 'USER_UNAUTHORIZED', '需要有效的用户会话或 Bearer token')
  }
  return { id: user.id, name: user.name, role: user.role, createdAt: user.createdAt }
}

/** admin 守卫:非 admin → 403(用户管理/越权管理面) */
export function requireAdmin(event: H3Event): ResolvedUser {
  const user = resolveUser(event)
  if (user.role !== 'admin' && user.role !== 'super_admin') {
    throw new AppError(403, 'ADMIN_REQUIRED', '该操作需要管理员权限')
  }
  return user
}

/** 角色 守卫(R3):高危控制面操作(产线/节点创建删除/配方应用/网关启停)仅 admin 可执行;
 *  editor 已收紧为普通角色(线域操作走 requireLineMode 的产线 grant 制,不再天然全权) */
export function requireRole(event: H3Event, roles: string[] = ['admin']): ResolvedUser {
  const user = resolveUser(event)
  if (!roles.includes(user.role) && !(user.role === 'super_admin' && roles.includes('admin'))) {
    throw new AppError(403, 'FORBIDDEN_ROLE', `该操作需要 ${roles.join('/')} 权限(当前角色 ${user.role})`)
  }
  return user
}

/** admin 判定(仅角色检查,不做认证;认证由 resolveUser 先行) */
export function isAdmin(user: { role: string }): boolean {
  return user.role === 'admin' || user.role === 'super_admin'
}

/** 模板/资源列表归属名注入:ownerUserId → ownerName(内置 NULL → 'system');就地补齐供前端呈现创建者 */
export function withOwnerNames<T extends { ownerUserId: string | null, isBuiltin?: boolean }>(items: T[]): Array<T & { ownerName: string | null }> {
  const cache = new Map<string, string | null>()
  const resolveOne = (id: string): string | null => {
    if (!cache.has(id)) {
      cache.set(id, resolveUserNameById(id))
    }
    return cache.get(id) ?? null
  }
  return items.map((item) => {
    const ownerName = item.ownerUserId === null
      ? 'system'
      : resolveOne(item.ownerUserId)
    return { ...item, ownerName }
  })
}

/** 按用户 id 解析用户名(60s 轻量缓存;users.sqlite 查询,解析失败回 null) */
const nameCache = new Map<string, { name: string | null, at: number }>()
function resolveUserNameById(userId: string): string | null {
  const hit = nameCache.get(userId)
  if (hit && Date.now() - hit.at < 60_000) return hit.name
  let name: string | null
  try {
    name = userRepository.findById(userId)?.name ?? null
  }
  catch {
    name = null
  }
  nameCache.set(userId, { name, at: Date.now() })
  return name
}

/** 从事件提取用户 token(WS sub 等非 header 场景共用) */
export function extractUserToken(event: H3Event): string | null {
  const auth = getRequestHeader(event, 'authorization')
  return auth?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim() ?? null
}
