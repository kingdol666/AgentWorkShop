/**
 * POST /api/workshop/agent-tools/approvals/:id/decide —— 批准/拒绝一次工具执行。
 * body: { approved: boolean, comment?: string }(备注随 tool result 返回给 Agent)
 *
 * v17 安全修复(主计划 §13.2):
 *  ① `approved` 必须是**显式布尔值**:旧实现 `body.approved !== false` 让字段缺失
 *     (=客户端漏传/构造请求)自动变成"批准" —— 高危数控下发的静默放行,现已 400 拒绝;
 *  ② 决策前先做 Channel 归属 + 可见性 + 审批资格校验(与列表端点同口径),
 *     越权/跨 Channel 一律 403;
 *  ③ decide() 的"审批不存在或已处理"从裸 Error(→500)映射为 **409 ALREADY_RESOLVED**,
 *     与 hitl/respond 的并发语义一致。
 */
import { readBody, getRouterParam } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { defineApiHandler } from '@/server/utils/response'
import { AppError } from '@/server/utils/errors'
import { getWorkshopManager } from '@/server/plugins/workshop'
import { getToolApprovals, normalizeRecipeProposeDecision } from '@/server/services/workshop/agents/tool-approvals'
import { assertCanDecideHitlChannel, snapshotOfRow } from '@/server/services/workshop/agents/hitl-decision'
import { audit } from '@/server/services/workshop/ops/ops'
import { decideOptimizerDispatch, isOptimizerDispatchCard } from '@/server/services/workshop/optimization/dispatch.service'
import { isProfileAdoptCard, decideProfileAdoption } from '@/server/services/workshop/optimization/profile-adopt.service'

export default defineApiHandler(async (event) => {
  const user = resolveUser(event)
  const id = getRouterParam(event, 'id')!
  const body = await readBody<{ approved?: unknown, comment?: string, choice?: unknown }>(event) ?? {}

  // ① 显式布尔:禁止"缺省即批准"
  if (typeof body.approved !== 'boolean') {
    throw new AppError(400, 'BAD_REQUEST', 'body.approved 必须是显式布尔值(true=批准 / false=拒绝);字段缺失不再默认为批准')
  }
  const approved = body.approved
  const comment = String(body.comment ?? '')
  // ④ 多方案裁决序号(产线 Co-Pilot P2):仅接受整数(结构化审批单「批准此方案」);
  //    其余输入一律按未携带处理,由 fail-closed 归一收敛为拒绝(不做静默取整/默认包)
  const choice = Number.isInteger(body.choice) ? (body.choice as number) : undefined

  const manager = getWorkshopManager()
  const acting = { id: user.id, name: user.name, role: user.role }
  const row = manager.groupChat.hitl.findById(id)
  const pending = getToolApprovals().listPending().find(a => a.id === id)
  // 批准后给该任务所在根预算一个宽限窗（P0-1 剩余）；必须在 decide() 消费前取。
  const approvalTaskId = getToolApprovals().taskIdOf(id)
  const agentId = row?.agentId || pending?.agentId || ''

  if (agentId) {
    const channelId = manager.findChannelAgentById(agentId)?.channelId
    if (channelId) {
      // ② 与列表端点同口径:可见性 + 审批策略 + 创建时资格快照
      assertCanDecideHitlChannel(channelId, acting, row ? { policy: row.policy, snapshot: snapshotOfRow(row) } : {})
    }
    else if (user.role !== 'admin') {
      // 归属无法解析(Agent 已删除/未落库):非管理员不放行
      throw new AppError(403, 'SCOPE_VIOLATION', '该审批的 Agent 已不属于任何 Channel,仅管理员可处理')
    }
  }
  else if (pending && user.role !== 'admin') {
    throw new AppError(403, 'SCOPE_VIOLATION', '无法确定审批归属的 Channel,仅管理员可处理')
  }

  // 产线 Co-Pilot P2:结构化审批单(recipe-propose,payload.schemaVersion=1)先经 fail-closed
  // 归一 —— 无有效 choice 的「批准」一律按拒绝收敛;legacy 审批单(无 payload)完全不干预。
  // (pending 即上方归属判定用的同一条 listPending 查询)
  const normalized = normalizeRecipeProposeDecision(pending, { approved, choice })

  // SW5/D13 单一咽喉:optimizer-recipe:* 卡一律走 dispatch 链(八项重验→抢占→写→回读→审计)。
  // 业务拒绝 {approved:false,code,comment} 在咽喉内已 decide() 落定;此处不再走通用 decide。
  // OW-adopt 单一咽喉:optimizer-profile:* 卡 → 采纳裁决(批准=发布+重绑)
  if (pending && isProfileAdoptCard(pending.nodeId)) {
    const result = await decideProfileAdoption({
      cardId: id,
      nodeId: pending.nodeId,
      approved: normalized.approved,
      comment,
      actingUser: user ? { id: user.id, name: user.name ?? user.id } : { id: 'system' },
      via: 'decide-endpoint',
    })
    if (result.handled) {
      return { via: 'profile-adopt', result: { approved: result.approved, comment: result.comment, code: result.code, published: result.published } }
    }
  }

  if (pending && isOptimizerDispatchCard(pending.nodeId)) {
    const result = await decideOptimizerDispatch({
      cardId: id,
      approved: normalized.approved,
      comment,
      choice: normalized.choice,
      actingUser: { id: user.id, name: user.name },
      via: 'agent-tools/decide',
    })
    if (result.handled) {
      audit({
        actor: user.id,
        actorName: user.name,
        actorKind: 'user',
        action: result.approved ? 'approval.approve' : 'approval.reject',
        targetKind: 'tool-approval',
        targetId: id,
        detail: {
          comment,
          choice: normalized.choice,
          dispatchCode: result.code,
          execution: result.execution,
          via: 'agent-tools/decide:optimizer-dispatch',
          agentId,
          channelId: manager.findChannelAgentById(agentId)?.channelId ?? '',
        },
      })
      return { dispatch: { approved: result.approved, comment: result.comment, code: result.code, execution: result.execution } }
    }
  }

  // 通用审批消费前再次读取当前资格；此段无 await，避免资格检查与内存消费之间形成可交错窗口。
  if (agentId) {
    const currentChannelId = manager.findChannelAgentById(agentId)?.channelId
    if (currentChannelId) {
      assertCanDecideHitlChannel(currentChannelId, acting, row ? { policy: row.policy, snapshot: snapshotOfRow(row) } : {})
    }
    else if (user.role !== 'admin') {
      throw new AppError(403, 'SCOPE_VIOLATION', '审批 Agent 已脱离 Channel,仅管理员可处理')
    }
  }
  let approval
  try {
    approval = getToolApprovals().decide(id, normalized.approved, comment, user.id, user.name, normalized.choice)
  }
  catch (err) {
    // ③ 非 pending(已被他人处理/超时/被取消)→ 409(不再 500)
    throw new AppError(409, 'ALREADY_RESOLVED', err instanceof Error ? err.message : String(err))
  }

  // 持久化收口(2026-11-10):本入口直接走 tool-approvals.decide(只 resolve 内存),
  // 不经过 hitl-decision/decide → hitl_requests 行会停在 pending,随后被幻影清账置
  // failed。这里补 finalize,让"解析后留行"在两条入口都成立(decision_json 记 via)。
  try {
    manager.groupChat.hitl.finalize(id, normalized.approved ? 'approved' : 'rejected', {
      decision: { via: 'agent-tools/decide', approved: normalized.approved, comment, choice: normalized.choice ?? null },
      nativeConfirmed: true,
    })
  }
  catch { /* 持久化失败不影响已生效的审批(内存态已 resolve) */ }

  // 批准后的根预算宽限：批完如果 deadline 已过/临近，动作还需执行时间。
  if (normalized.approved && approvalTaskId) {
    try {
      manager.grantRootBudgetGrace(approvalTaskId)
    }
    catch { /* 宽限失败不影响已生效的审批；过期仍由租约闸门 fail-closed */ }
  }

  // R1:HITL 裁决审计(闭环中的人为决策留痕;choice 与 fail-closed 收敛随行落审计)
  audit({
    actor: user.id,
    actorName: user.name,
    actorKind: 'user',
    action: normalized.approved ? 'approval.approve' : 'approval.reject',
    targetKind: 'tool-approval',
    targetId: id,
    detail: {
      comment,
      choice: normalized.choice,
      ...(normalized.rejectedReason ? { failClosedReason: normalized.rejectedReason } : {}),
      via: 'agent-tools/decide',
      agentId,
      channelId: manager.findChannelAgentById(agentId)?.channelId ?? '',
    },
  })

  // 批准后的持久化续作:内存里的等待 Promise 会随 sidecar 重启消失(原回合被杀),
  // 只 resolve 内存会让「已批准但没执行」永久卡住。这里追加一条幂等的群聊续作消息:
  // 消息与 mailbox 投递都落库,重启后仍可被 Agent 消费;文本要求先核对已执行状态,
  // 避免与原回合的继续执行重复下发。clientMessageId 保证重复 decide 不重复触发。
  if (normalized.approved && agentId) {
    const member = manager.findChannelAgentById(agentId)
    const info = member ? manager.getChannelAgent(agentId) : undefined
    if (member && info) {
      try {
        manager.sendChatMessage(member.channelId, acting, {
          text: `@${info.name} HITL 审批 ${id} 已通过${normalized.choice != null ? `(方案 #${normalized.choice})` : ''}。请继续原定动作并回读验证；若你之前的回合已中断，请基于最新设备/系统状态重新执行一次，不要重复提交相同提案。`,
          mentions: [{ type: 'agent', id: agentId, label: info.name }],
          clientMessageId: `hitl-resume-${id}`,
        })
      }
      catch {
        // 频道聊天被关闭/成员刚被移除时续作消息不可达；审批本身已生效,不回滚。
      }
    }
  }
  return { approval }
})
