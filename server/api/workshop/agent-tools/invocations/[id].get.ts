/**
 * GET /api/workshop/agent-tools/invocations/:id —— 异步工具调用结果轮询。
 *
 * 鉴权与 POST /agent-tools/invoke 同口径：
 *  - agent token：必须属于该 invocation 的 agentId；
 *  - 用户 Bearer：必须是 admin 或该 agent 所属 Channel 的 owner。
 * 运行中同时附带该 agent 的待处理审批摘要（供调用方引导人工处理 / 观察超时取消）。
 */
import { getHeader, getRouterParam } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { defineApiHandler } from '@/server/utils/response'
import { AppError } from '@/server/utils/errors'
import { getWorkshopManager } from '@/server/plugins/workshop'
import { getToolApprovals } from '@/server/services/workshop/agents/tool-approvals'
import { getAsyncInvocation } from '@/server/services/workshop/agents/tool-invocation-store'

export default defineApiHandler(async (event) => {
  const id = String(getRouterParam(event, 'id') ?? '').trim()
  if (!id) throw new AppError(400, 'VALIDATION_ERROR', 'invocation id required')
  const invocation = getAsyncInvocation(id)
  if (!invocation) throw new AppError(404, 'NOT_FOUND', `异步调用不存在或已过期: ${id}`)

  const agentToken = getHeader(event, 'x-aw-agent-token')
  if (agentToken) {
    const manager = getWorkshopManager()
    const resolved = manager.resolveAgentByToken(String(agentToken))
    if (!resolved || resolved.agentId !== invocation.agentId) {
      throw new AppError(401, 'UNAUTHORIZED', 'agent token 校验失败(与调用不匹配)')
    }
  }
  else {
    const user = resolveUser(event)
    if (user.role !== 'admin') {
      const manager = getWorkshopManager()
      const row = manager.deps.repos.channelAgents.findById(invocation.agentId)
      const channel = row ? manager.deps.repos.channels.findById(row.channelId) : undefined
      if (!channel || channel.ownerUserId !== user.id) {
        throw new AppError(403, 'SCOPE_VIOLATION', '该调用不属于当前用户,无权查看结果')
      }
    }
  }

  const approvals = invocation.status === 'running'
    ? getToolApprovals().listPending(invocation.agentId).map(a => ({
        id: a.id,
        nodeId: a.nodeId,
        detail: a.detail.slice(0, 300),
        createdAt: a.createdAt,
        expiresAt: a.expiresAt,
      }))
    : undefined
  return {
    invocation: {
      id: invocation.id,
      agentId: invocation.agentId,
      tool: invocation.tool,
      status: invocation.status,
      createdAt: invocation.createdAt,
      ...(invocation.finishedAt ? { finishedAt: invocation.finishedAt } : {}),
      ...(invocation.result ? { result: invocation.result } : {}),
      ...(invocation.error ? { error: invocation.error } : {}),
      ...(approvals && approvals.length > 0 ? { pendingApprovals: approvals } : {}),
    },
  }
})
