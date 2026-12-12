/**
 * 决策主流程 / 一次性对账 / 问题解析 / 结果通知
 * (由 server/services/workshop/agents/hitl-decision.ts 按职责拆出;内容逐行原文搬运)
 */
import type { AepHitlQuestion } from '../../../../../shared/workshop-protocol'
import type { HitlActingUser, HitlDecisionInput, HitlDecisionPayload, HitlDecisionResult } from './shared'
import type { HitlKind, HitlRuntimePort } from '../hitl-registry'
import type { HitlNativeDispatchContext, ToolApprovalDispatchResult } from './dispatcher'
import type { HitlRequestRow } from '../../db/database'
import type { HitlStatus } from '../../db/hitl-request.repo'
import { AppError } from '@/server/utils/errors'
import { activeHitlDecisions, HitlRetryableError, isDefiniteNativeFailure, log } from './shared'
import { assertCanDecideHitlChannel, scheduleHitlPolicy, snapshotOfRow } from './visibility'
import { assertDecisionPayload, normalizeDecisionPayload, statusOfDecision } from './payload'
import { getToolApprovals } from '../tool-approvals'
import { audit } from '../../ops/ops'
import { defaultDispatch, nativeDispatchers } from './dispatcher'
import { g, reconcileHitlOnStartup } from './reconcile'
import { getHitlRegistry, requestTypeOf, resolveHitlRuntime } from '../hitl-registry'
import { randomUUID } from 'node:crypto'
import { resolveAnswers } from './answers'

// ============================================================================
// 决策主流程
// ============================================================================

export const safeRepo = (manager: HitlRuntimePort | null) => {
  if (!manager) return null
  try {
    return manager.groupChat?.hitl ?? null
  }
  catch {
    return null
  }
}

/**
 * 统一决策入口(所有 HITL 端点唯一调用点)。
 * 抛错语义:
 *  - 404 NOT_FOUND            持久化行不存在(且无内存快照)
 *  - 409 ALREADY_RESOLVED     未登记 / 抢占失败(附当前状态与处理人)
 *  - 403 *                    非成员 / 审批策略或资格不通过
 *  - 400 INVALID_RESPONSE     未知 response 枚举
 *  - 410 SESSION_GONE         omp 会话不可用(保持旧语义)
 *  - 409 NOT_RESPONDABLE      该 harness 不支持程序化应答
 *  - 502 DELIVERY_UNKNOWN     原生结果未知 → 已标记待核对(**不是成功**)
 */
export async function decideHitlRequest(input: HitlDecisionInput): Promise<HitlDecisionResult> {
  ensureReconciledOnce()
  const { kind, id, user, source } = input
  const decision: HitlDecisionPayload = { ...input.decision }
  assertDecisionPayload(kind, decision)

  const manager = resolveHitlRuntime()
  const repo = safeRepo(manager)
  const registry = getHitlRegistry()
  const item = registry.find(kind as HitlKind, id)
  const row = repo?.find(kind, id)
  const approvals = kind === 'dcw-approval' ? getToolApprovals() : undefined
  const pending = approvals?.findPending(id)

  if (!item && !row && !(source && pending)) {
    // 保持旧语义:未登记/已落定 → 409(respond.post 也依赖该口径)
    throw new AppError(409, 'ALREADY_RESOLVED', `待办已处理或不存在: ${id}`)
  }

  const agentId = row?.agentId || item?.agentId || pending?.agentId || ''
  const channelId = row?.channelId || item?.channelId || ''
  const authChannelId = source ? manager?.findChannelAgentById(agentId)?.channelId ?? '' : channelId
  const requestType = requestTypeOf({
    kind,
    requestType: (row?.requestType as 'question' | 'approval' | undefined) ?? item?.requestType,
    method: item?.method,
  })

  normalizeDecisionPayload(kind, requestType, decision)
  // ② 审批资格(创建时资格 ∩ 当前资格)
  if (!row && !source && (!manager || !authChannelId)) {
    throw new AppError(503, 'HITL_AUTH_UNAVAILABLE', '待办无持久化授权快照且当前 Channel 授权不可用,已拒绝决策')
  }
  const schedulePolicy = scheduleHitlPolicy(kind, row, item)
  if (schedulePolicy && (!channelId || channelId !== authChannelId)) {
    throw new AppError(403, 'APPROVAL_FORBIDDEN', '定时任务审批所属频道无法确认')
  }
  assertCanDecideHitlChannel(authChannelId, user, {
    policy: schedulePolicy ?? row?.policy,
    snapshot: row ? snapshotOfRow(row) : undefined,
    // session-scoped 待办须可读该平台会话(条目携带;仅持久化行时按 agent clone 行推导)
    platformSessionId: item?.platformSessionId
      ?? (manager && authChannelId && agentId ? manager.sessionIdOfAgent?.(authChannelId, agentId) ?? null : null),
  })

  const decisionId = randomUUID()
  const key = `${kind}:${id}`
  if (approvals?.expireIfDue(id)) {
    throw new AppError(409, 'ALREADY_RESOLVED', `该待办已超时(当前状态=expired): ${id}`)
  }
  if (!row && activeHitlDecisions.has(key)) {
    throw new AppError(409, 'ALREADY_RESOLVED', `该待办正由他人处理(当前状态=resolving): ${id}`)
  }

  // ③ 原子抢占:并发审批只允许一个成功
  if (row && repo && !repo.claimPending(row.id, decisionId, user.id)) {
    if (!approvals?.expireIfDue(id) && repo.expirePending(row.id)) {
      registry.settle(kind as HitlKind, id, { outcome: 'expired', status: 'expired', nativeConfirmed: false, channelId, agentId })
    }
    const cur = repo.findById(row.id)
    const responder = cur?.responderUserId ? `,处理人=${cur.responderUserId}` : ''
    throw new AppError(
      409,
      'ALREADY_RESOLVED',
      `该待办无法裁决(当前状态=${cur?.status ?? 'unknown'}${responder}),请刷新后重试`,
    )
  }

  const questions = row?.questionsJson && row.questionsJson !== '[]'
    ? safeParseQuestions(row.questionsJson)
    : (item?.questions ?? [])
  const custom = nativeDispatchers.get(kind)
  const localToolDecision = !custom && kind === 'dcw-approval'
  const decisionRecord = (effective: HitlDecisionPayload) => ({
    decisionId,
    via: source ?? 'hitl/respond',
    by: user.id,
    byName: user.name ?? '',
    requestType,
    ...(kind === 'dcw-approval' ? { approved: effective.confirmed === true } : {}),
    confirmed: effective.confirmed,
    cancelled: effective.cancelled,
    response: effective.response,
    value: effective.value,
    choice: effective.choice,
    answers: resolveAnswers(questions, effective),
    comment: effective.comment,
  })
  const ctx: HitlNativeDispatchContext = {
    kind,
    id,
    requestType,
    channelId,
    agentId,
    pid: item?.pid,
    decision,
    user,
    questions,
    source,
    persistToolApproval: localToolDecision && row && repo
      ? ({ approved, comment, choice }) => {
          const effective = { ...decision, confirmed: approved, comment, choice }
          const { status } = statusOfDecision(requestType, effective)
          try {
            if (repo.finalize(row.id, status, { decisionId, decision: decisionRecord(effective), nativeConfirmed: true })) return
          }
          catch (err) {
            log.warn(`[hitl] 审批落库失败(${kind}:${id}):`, err instanceof Error ? err.message : String(err))
          }
          throw new AppError(503, 'HITL_DECISION_NOT_PERSISTED', '审批决策未能持久化,审批未放行')
        }
      : undefined,
  }

  activeHitlDecisions.add(key)
  registry.beginDecision(kind as HitlKind, id)
  try {
    // ④ 传导原生应答
    const native = custom ? await custom(ctx) : await defaultDispatch(ctx)
    const toolApproval = localToolDecision ? native as ToolApprovalDispatchResult : undefined

    const { status, outcome } = statusOfDecision(requestType, decision)
    if (localToolDecision) {
      // Re-read after dispatch so a rolled-back optimizer transaction cannot look committed.
      const durable = row && repo?.findById(row.id)
      if (durable?.decisionId !== decisionId || durable.status !== status || durable.nativeConfirmed !== 1) {
        throw new Error('审批结果与持久化决策记录不一致')
      }
    }
    else if (row && repo) {
      // ⑤ 引擎确认成功才落终态(§8 步骤 7)
      repo.finalize(row.id, status, { decision: decisionRecord(decision), nativeConfirmed: true })
    }
    getHitlRegistry().settle(kind as HitlKind, id, { outcome, by: user.id, status, nativeConfirmed: true, channelId, agentId })
    const approval = (native as { approval?: unknown } | undefined)?.approval
    // 审计:操作者 / 策略 / 原生请求 ID / 原始决策 / 引擎确认结果(§8 审计要求)
    audit({
      actor: user.id,
      actorName: user.name ?? '',
      actorKind: 'user',
      action: status === 'approved' ? 'approval.approve' : status === 'rejected' ? 'approval.reject' : 'hitl.respond',
      targetKind: source ? 'tool-approval' : kind,
      targetId: id,
      detail: {
        decisionId,
        via: source && toolApproval?.via === 'optimizer-dispatch' ? `${source}:optimizer-dispatch` : source ?? 'hitl/respond',
        channelId: channelId || authChannelId,
        agentId,
        requestType,
        comment: decision.comment,
        choice: decision.choice,
        failClosedReason: ctx.failClosedReason,
        ...(toolApproval?.via === 'optimizer-dispatch' ? { dispatchCode: toolApproval.result.code, execution: toolApproval.result.execution } : {}),
        policy: row?.policy,
        approvalPolicyVersion: row?.policyVersion,
        nativeRequestId: row?.nativeRequestId ?? '',
        status,
        nativeConfirmed: true,
        cancelled: decision.cancelled === true,
        confirmed: decision.confirmed === true,
        response: decision.response,
      },
    })
    notifyResolved(manager, kind, id, channelId, row, status, user, true, decisionId)
    return {
      kind,
      id,
      status,
      outcome,
      nativeConfirmed: true,
      persisted: !!row,
      decisionId,
      approval,
      toolApproval,
    }
  }
  catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (localToolDecision && err instanceof AppError && err.code === 'HITL_DECISION_NOT_PERSISTED') {
      // Persistence runs before local release or execution. Only this claim may return to pending.
      try {
        if (row && repo) repo.releaseClaim(row.id, msg, decisionId)
      }
      catch (releaseError) {
        log.warn(`[hitl] 无法释放审批抢占(${kind}:${id}):`, releaseError instanceof Error ? releaseError.message : String(releaseError))
      }
      audit({ actor: user.id, actorName: user.name ?? '', actorKind: 'user', action: 'hitl.respond', targetKind: kind, targetId: id, detail: { decisionId, channelId, agentId, result: 'not_persisted', error: msg } })
      throw err
    }
    if (err instanceof AppError && err.code === 'ALREADY_RESOLVED' && approvals) {
      const status = row && repo?.findById(row.id)?.status
      // System expiry/cancellation already persisted and announced its terminal state.
      if (status === 'expired' || status === 'cancelled' || !row) throw err
    }
    // 持久化层可用但行缺失(降级登记的旧条目)时不得写状态机,故统一判 row && repo
    if (err instanceof HitlRetryableError) {
      // ⑥ 明确失败且条目仍在引擎侧 pending → 让出抢占(可重试)
      if (row && repo) repo.releaseClaim(row.id, msg)
      audit({ actor: user.id, actorName: user.name ?? '', actorKind: 'user', action: 'hitl.respond', targetKind: kind, targetId: id, detail: { decisionId, channelId, agentId, result: 'retryable', error: msg } })
      throw err
    }
    if (isDefiniteNativeFailure(err)) {
      // ⑥ 确定性失败:条目不可再应答 → failed(nativeConfirmed=false)
      if (row && repo) repo.finalize(row.id, 'failed', { decision: { decisionId, by: user.id }, nativeConfirmed: false, error: msg })
      getHitlRegistry().settle(kind as HitlKind, id, { outcome: 'cancelled', by: user.id, status: 'failed', nativeConfirmed: false, channelId, agentId })
      notifyResolved(manager, kind, id, channelId, row, 'failed', user, false, decisionId)
      audit({ actor: user.id, actorName: user.name ?? '', actorKind: 'user', action: 'hitl.respond', targetKind: kind, targetId: id, detail: { decisionId, channelId, agentId, result: 'failed', error: msg } })
      if (err instanceof AppError) throw err
      throw new AppError(409, 'NATIVE_REJECTED', `原生应答失败(条目已置 failed):${msg}`)
    }
    // ⑦ 结果未知:绝不重试、绝不标记成功(§13.4 delivery_unknown)
    if (row && repo) repo.markDeliveryUnknown(row.id, msg)
    // outcome 只是三值旧投影(answered/cancelled/expired);真实状态在 status 字段
    getHitlRegistry().settle(kind as HitlKind, id, { outcome: 'cancelled', by: user.id, status: 'delivery_unknown', nativeConfirmed: false, channelId, agentId })
    notifyResolved(manager, kind, id, channelId, row, 'delivery_unknown', user, false, decisionId)
    audit({ actor: user.id, actorName: user.name ?? '', actorKind: 'user', action: 'hitl.respond', targetKind: kind, targetId: id, detail: { decisionId, channelId, agentId, result: 'delivery_unknown', error: msg } })
    log.error(`[hitl] 原生应答结果未知(${kind}:${id}):`, msg)
    throw new AppError(502, 'DELIVERY_UNKNOWN', `引擎应答结果未知,已标记待人工核对(不会重试、不视为成功):${msg}`)
  }
  finally {
    // 决策上下文必须退出:否则后续同 id 的适配器 resolve() 会被静默吞掉广播
    registry.endDecision(kind as HitlKind, id)
    activeHitlDecisions.delete(key)
  }
}

/** 首次决策/首次快照前执行一次启动对账(重启不自动批准) */
export function ensureReconciledOnce(): void {
  if (g.__hitlReconciledAt) return
  reconcileHitlOnStartup()
}

/**
 * 惰性启动对账入口(供 HITL 端点调用):
 * 进程重启后第一次触碰 HITL 面(pending 快照 / 决策)即收敛上一进程遗留的待办,
 * 无需依赖插件改动(插件若调用 `reconcileHitlOnStartup()` 更早,也完全等价,幂等)。
 */
export function ensureHitlReconciled(): void {
  ensureReconciledOnce()
}

export function safeParseQuestions(json: string): AepHitlQuestion[] {
  try {
    const raw = JSON.parse(json) as unknown
    return Array.isArray(raw) ? raw as AepHitlQuestion[] : []
  }
  catch {
    return []
  }
}

/** 落定通知:定向给处理人 + 当前 active 成员(退出者不再打扰;eventId 幂等) */
export function notifyResolved(
  manager: HitlRuntimePort | null,
  kind: string,
  id: string,
  channelId: string,
  row: HitlRequestRow | undefined,
  status: HitlStatus,
  user: HitlActingUser,
  nativeConfirmed: boolean,
  decisionId: string,
): void {
  if (!manager || !channelId) return
  try {
    const recipients = new Set<string>([user.id])
    if (row?.responderUserId) recipients.add(row.responderUserId)
    for (const m of manager.groupChat.members.listActiveByChannel(channelId)) recipients.add(m.userId)
    for (const recipientUserId of recipients) {
      manager.notifyUser({
        recipientUserId,
        channelId,
        type: 'hitl_resolved',
        eventId: `hitl_resolved:${kind}:${id}`,
        title: status === 'approved' ? '审批已通过' : status === 'rejected' ? '审批已拒绝' : '待办已处理',
        body: `处理人=${user.name || user.id};状态=${status}`,
        hitlKind: kind,
        hitlId: id,
        payload: { status, nativeConfirmed, by: user.id, decisionId },
      })
    }
  }
  catch (err) {
    log.warn('[hitl] 落定通知投递失败(不影响决策):', err instanceof Error ? err.message : err)
  }
}
