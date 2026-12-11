/**
 * 原生派发器注册与默认派发
 * (由 server/services/workshop/agents/hitl-decision.ts 按职责拆出;内容逐行原文搬运)
 */
import type { AepHitlQuestion } from '../../../../../shared/workshop-protocol'
import type { HitlActingUser, HitlDecisionInput, HitlDecisionPayload } from './shared'
import { AppError } from '@/server/utils/errors'
import { encodeHitlAnswers, resolveHitlRuntime } from '../hitl-registry'
import { getToolApprovals, normalizeRecipeProposeDecision, type PersistToolApprovalDecision, type ToolApproval } from '../tool-approvals'
import { decideOptimizerDispatch, isOptimizerDispatchCard } from '../../optimization/dispatch.service'
import { resolveAnswers } from './answers'
import { respondTerminalUi } from '../harness-terminal'
import { isProfileAdoptCard, decideProfileAdoption } from '../../optimization/profile-adopt.service'

// ============================================================================
// 原生应答传导(可插拔:测试/嵌入场景替换;缺省走真实 adapter 面)
// ============================================================================

export interface HitlNativeDispatchContext {
  kind: string
  id: string
  requestType: 'question' | 'approval'
  channelId: string
  agentId: string
  /** 内存快照里的 pid(omp-dialog 终止对话框用) */
  pid?: number
  /** 问题列表(多问题答案按问题 id 对齐回传;来自持久化行,回落到内存快照) */
  questions: AepHitlQuestion[]
  decision: HitlDecisionPayload
  user: HitlActingUser
  source?: HitlDecisionInput['source']
  persistToolApproval?: PersistToolApprovalDecision
  failClosedReason?: string
}

type DispatchApprovalResult = Extract<Awaited<ReturnType<typeof decideOptimizerDispatch>>, { handled: true }>
type ProfileApprovalResult = Awaited<ReturnType<typeof decideProfileAdoption>>

export type ToolApprovalDispatchResult
  = { via: 'tool-approvals', approval: ToolApproval, deferred: boolean }
    | { via: 'optimizer-dispatch', result: Omit<DispatchApprovalResult, 'handled'> }
    | { via: 'profile-adopt', result: Omit<ProfileApprovalResult, 'handled'> }

export type HitlNativeDispatcher = (ctx: HitlNativeDispatchContext) => Promise<unknown> | unknown

export const nativeDispatchers = new Map<string, HitlNativeDispatcher>()

/** 注册/覆盖某 providerKind 的原生应答传导(测试与嵌入装配用) */
export function registerHitlNativeDispatcher(kind: string, fn: HitlNativeDispatcher | null): void {
  if (fn) nativeDispatchers.set(kind, fn)
  else nativeDispatchers.delete(kind)
}

/** 默认传导:omp 对话框写 stdin;dcw 走工具审批服务;其余走 manager→adapter */
export async function defaultDispatch(ctx: HitlNativeDispatchContext): Promise<unknown> {
  const manager = resolveHitlRuntime()
  const { decision } = ctx
  if (ctx.kind === 'omp-dialog') {
    // 保持既有 410 SESSION_GONE 语义:pid 缺失/进程已退出 = 会话不可用(确定性失败)
    if (!ctx.pid) throw new AppError(410, 'SESSION_GONE', '对话框缺少 pid(进程已退出?)')
    try {
      respondTerminalUi(ctx.pid, {
        id: ctx.id,
        // 提问型 UI 提交的是 answers[];omp terminal 只认 value。
        // 与 harness 路径同源编码:单答案 → 纯文本,多答案 → 信封。
        value: encodeHitlAnswers(resolveAnswers(ctx.questions, decision), decision.value ?? ''),
        confirmed: typeof decision.confirmed === 'boolean' ? decision.confirmed : undefined,
        cancelled: decision.cancelled === true,
      })
    }
    catch (err) {
      throw new AppError(410, 'SESSION_GONE', `omp 会话不可用: ${err instanceof Error ? err.message : String(err)}`)
    }
    return { via: 'omp-terminal' }
  }
  if (ctx.kind === 'dcw-approval') {
    const persistDecision = ctx.persistToolApproval
    if (!persistDecision) throw new AppError(503, 'HITL_DECISION_NOT_PERSISTED', '审批缺少持久化决策记录')
    const approvals = getToolApprovals()
    const pending = approvals.findPending(ctx.id)
    const normalized = normalizeRecipeProposeDecision(pending, {
      approved: decision.cancelled !== true && decision.confirmed === true,
      choice: decision.choice,
    })
    decision.confirmed = normalized.approved
    decision.choice = normalized.choice
    ctx.failClosedReason = normalized.rejectedReason
    const via = ctx.source ?? 'hitl/respond'
    const input = {
      cardId: ctx.id,
      approved: normalized.approved,
      comment: decision.comment ?? '',
      actingUser: { id: ctx.user.id, name: ctx.user.name ?? ctx.user.id },
      persistDecision,
    }

    let optimizer: ToolApprovalDispatchResult | undefined
    if (pending && isProfileAdoptCard(pending.nodeId)) {
      const { handled, ...result } = await decideProfileAdoption({
        ...input,
        nodeId: pending.nodeId,
        via: via === 'agent-tools/decide' ? 'decide-endpoint' : 'hitl/respond',
      })
      if (handled) optimizer = { via: 'profile-adopt', result }
    }
    else if (pending && isOptimizerDispatchCard(pending.nodeId)) {
      const result = await decideOptimizerDispatch({ ...input, choice: normalized.choice, via })
      if (result.handled) {
        optimizer = { via: 'optimizer-dispatch', result: { approved: result.approved, comment: result.comment, code: result.code, execution: result.execution } }
      }
    }
    if (optimizer && optimizer.via !== 'tool-approvals') {
      decision.confirmed = optimizer.result.approved
      decision.comment = optimizer.result.comment
      if (!optimizer.result.approved) decision.choice = undefined
      return optimizer
    }

    const approvalTaskId = approvals.taskIdOf(ctx.id)
    const deferred = approvals.isDeferred(ctx.id)
    const approval = approvals.decide(ctx.id, normalized.approved, input.comment, ctx.user.id, ctx.user.name ?? '', normalized.choice, persistDecision)
    if (approval.status === 'approved' && approvalTaskId) {
      try {
        manager?.grantRootBudgetGrace?.(approvalTaskId)
      }
      catch { /* 宽限失败不影响已生效的审批 */ }
    }
    return { via: 'tool-approvals', approval, deferred } satisfies ToolApprovalDispatchResult
  }
  if (!manager) throw new AppError(409, 'NOT_RESPONDABLE', 'Workshop 运行时未装配,无法应答该 harness 请求')
  await manager.respondHarnessHitl(ctx.agentId, ctx.kind, ctx.id, {
    confirmed: typeof decision.confirmed === 'boolean' ? decision.confirmed : undefined,
    cancelled: decision.cancelled === true,
    value: encodeHitlAnswers(resolveAnswers(ctx.questions, decision), decision.value),
    response: typeof decision.response === 'string' ? decision.response : undefined,
    comment: typeof decision.comment === 'string' ? decision.comment : undefined,
  })
  return { via: 'harness', harness: ctx.kind }
}
