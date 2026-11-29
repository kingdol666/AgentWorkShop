/**
 * 原生派发器注册与默认派发
 * (由 server/services/workshop/agents/hitl-decision.ts 按职责拆出;内容逐行原文搬运)
 */
import type { AepHitlQuestion } from '../../../../../shared/workshop-protocol'
import type { HitlActingUser, HitlDecisionPayload } from './shared'
import { AppError } from '@/server/utils/errors'
import { encodeHitlAnswers, resolveHitlRuntime } from '../hitl-registry'
import { getToolApprovals, normalizeRecipeProposeDecision } from '../tool-approvals'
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
}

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
    // dcw 工具审批:与 hitl/respond 同语义(缺省视为拒绝,approved 必须显式 confirmed===true)。
    // 产线 Co-Pilot P2:结构化审批单(recipe-propose,payload.schemaVersion=1)先经 fail-closed
    // 归一 —— 无有效 choice 的「批准」一律按拒绝收敛;legacy 审批单(无 payload)完全不干预。
    const pending = getToolApprovals().listPending().find(a => a.id === ctx.id)
    const normalized = normalizeRecipeProposeDecision(pending, {
      approved: decision.confirmed === true,
      choice: decision.choice,
    })
    if (decision.confirmed === true && !normalized.approved) {
      // fail-closed 降级:把有效裁决回写进决策载荷,使 hitl 行终态/审计/落定通知
      // 与实际裁决(拒绝)一致,不留「已批准但未执行」的假态
      decision.confirmed = false
    }
    // SW5/D13 单一咽喉:optimizer-recipe:* 卡一律走 dispatch 链(八项重验→抢占→写→回读→审计);
    // 业务拒绝在咽喉内 decide() 落定,hitl 行终态与实际裁决一致
    // OW-adopt 单一咽喉:optimizer-profile:* 卡 → 采纳裁决(批准=发布+重绑)
    if (pending && isProfileAdoptCard(pending.nodeId)) {
      const result = await decideProfileAdoption({
        cardId: ctx.id,
        nodeId: pending.nodeId,
        approved: normalized.approved,
        comment: String(decision.comment ?? ''),
        actingUser: { id: ctx.user.id, name: ctx.user.name ?? ctx.user.id },
        via: 'hitl/respond',
      })
      if (result.handled) {
        return { via: 'profile-adopt', result: { approved: result.approved, comment: result.comment, code: result.code, published: result.published } }
      }
    }
    if (pending && isOptimizerDispatchCard(pending.nodeId)) {
      const result = await decideOptimizerDispatch({
        cardId: ctx.id,
        approved: normalized.approved,
        comment: String(decision.comment ?? ''),
        choice: normalized.choice,
        actingUser: { id: ctx.user.id, name: ctx.user.name ?? ctx.user.id },
        via: 'hitl/respond',
      })
      if (result.handled) {
        return { via: 'optimizer-dispatch', result: { approved: result.approved, comment: result.comment, code: result.code, execution: result.execution } }
      }
    }
    const approval = getToolApprovals().decide(
      ctx.id,
      normalized.approved,
      String(decision.comment ?? ''),
      ctx.user.id,
      ctx.user.name ?? '',
      normalized.choice,
    )
    // 批准后的根预算宽限(2026-11-30 评审):与 agent-tools/decide 同口径 ——
    // 统一 HITL 收件箱入口此前拿不到宽限,批完即撞过期闸门。
    if (normalized.approved) {
      try {
        const approvalTaskId = getToolApprovals().taskIdOf(ctx.id)
        if (approvalTaskId) manager?.grantRootBudgetGrace?.(approvalTaskId)
      }
      catch { /* 宽限失败不影响已生效的审批 */ }
    }
    return { via: 'tool-approvals', approval }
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
