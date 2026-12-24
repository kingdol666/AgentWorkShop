import { readBody, getRouterParam } from 'h3'
import { resolveUser, assertNotAgentToken } from '@/server/api/workshop/caller'
import { defineApiHandler } from '@/server/utils/response'
import { AppError } from '@/server/utils/errors'
import { decideHitlRequest } from '@/server/services/workshop/agents/hitl-decision'
import { sendHitlNote } from '@/server/services/workshop/runtime/platform-notice'

export default defineApiHandler(async (event) => {
  assertNotAgentToken(event)
  const user = resolveUser(event)
  const id = getRouterParam(event, 'id')!
  const body = await readBody<{ approved?: unknown, cancelled?: unknown, comment?: string, choice?: unknown }>(event) ?? {}
  if (typeof body.approved !== 'boolean') {
    throw new AppError(400, 'BAD_REQUEST', 'body.approved 必须是显式布尔值(true=批准 / false=拒绝);字段缺失不再默认为批准')
  }
  if (body.cancelled !== undefined && typeof body.cancelled !== 'boolean') {
    throw new AppError(400, 'BAD_REQUEST', 'body.cancelled 必须是布尔值')
  }

  const { approval, toolApproval } = await decideHitlRequest({
    kind: 'dcw-approval',
    id,
    user: { id: user.id, name: user.name, role: user.role },
    source: 'agent-tools/decide',
    decision: {
      confirmed: body.approved,
      cancelled: body.cancelled === true,
      comment: String(body.comment ?? ''),
      choice: Number.isInteger(body.choice) ? body.choice as number : undefined,
    },
  })

  if (toolApproval?.via === 'profile-adopt') return toolApproval
  if (toolApproval?.via === 'optimizer-dispatch') return { dispatch: toolApproval.result }
  if (toolApproval?.via === 'tool-approvals' && !toolApproval.deferred && toolApproval.approval.status === 'approved') {
    const { agentId, choice } = toolApproval.approval
    sendHitlNote({
      agentId,
      title: `HITL 审批 ${id} 已通过`,
      summary: `HITL 审批 ${id} 已通过${choice != null ? `(方案 #${choice})` : ''}。请继续原定动作并回读验证；若你之前的回合已中断，请基于最新设备/系统状态重新执行一次，不要重复提交相同提案。`,
    })
  }
  return { approval }
})
