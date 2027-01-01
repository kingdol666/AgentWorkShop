/**
 * AgentRuntimeMessage —— 单条消息处理(回合执行 / 事件流 / 交付兜底)与投影辅助
 * (拆分层,承 AgentRuntimeSupervise;方法体与原文件逐行一致)
 */
import { AgentRuntimeSupervise } from './supervise'
import type { A2AMessage } from '../../types/a2a'
import { withSessionAttachmentText } from '../../sessions/chat-attachments'
import { withSessionWorkspaceContextText, withSessionWorkspaceMentionsText } from '../../sessions/workspace-context'
import type { AgentContextStats, AgentStatusView, WorkspaceTask } from '../../types/task'
import { AppError } from '../../../../utils/errors'
import { extractTaskMode } from '../execution-mode'
import type { AgentEvent, AgentRunContext, AgentRunRequest } from '../../agents/agent-interface'
import { requiresManualRetry, TERMINAL_TASK_STATES } from '../../types/task'
import { log, partsToText } from './helpers'
import { classifyHarnessFailure, harnessBreakerActive, quotaFailure, quotaFailureFromError, recordHarnessFailure, HARNESS_FAIL_COOLDOWN_MS, HARNESS_FAIL_STREAK_LIMIT } from './harness-failure'
import { fenceFromMetadata } from '../task-engine/lease'
import type { ExecutionFence } from '../task-engine/lease'
import { isSubstantiveTaskArtifact } from '../task-engine/helpers'
import { harnessImplicitCompletionFallback } from '../../agents/registry'
import { assertRootBudgetActive, RootBudgetExhaustedError, rootEntryBudgetMs } from '../task-engine/root-budget'
import { DEFAULT_ROOT_TIMEOUT_MS } from '../../../../../shared/config/workshop-defaults'
import { randomUUID } from 'node:crypto'
import { ExecutionTurnSettled, type ExecutionScope } from '../../agents/execution-scope'
import { getToolApprovals } from '../../agents/tool-approvals'
import { agentBlocksFromParts, normalizeToolLine } from '../../../../../shared/agent-blocks'
import { createToolCallHeartbeat } from './message-watchdog'

/** 思考快照聚合节流窗(ms)与单段上限(字符) */
const THINKING_FLUSH_MS = 400
const THINKING_ACCUM_MAX = 16_000
/** 同步工具执行期间的活动心跳(ms):远小于 harness_stall_timeout_ms 下限 60s */
const TOOL_HEARTBEAT_MS = 20_000

/**
 * 纯标点/空白文本不能当回合回执:模型静默回合常吐 "." / "…" 单字增量,
 * 旧逻辑 `assistantFinalText || deltaText || replyText` 会让它盖过真正的 message 回复,
 * 时间线因此出现一个 "." 空消息(用户截图中的空行)。
 */
function isPunctuationOnly(text: string): boolean {
  const trimmed = text.trim()
  return trimmed === '' || /^[\s.。,…·、;；:：!?！？'"“”‘’`~\-—_/\\|*#()（）[\]【】<>《》]+$/u.test(trimmed)
}

function interruptedWithoutSettlement(signal: AbortSignal | null): boolean {
  if (!signal?.aborted) return false
  const reason = signal.reason
  const text = reason instanceof Error ? reason.message : String(reason ?? '')
  // user interrupt：人工中断同样属于「未落定中断」——settle 路径需要保存部分输出，
  // 而不是当作普通回合落定后静默丢弃。
  return /message watchdog|runtime stop|task abort|user interrupt/i.test(text)
}

export abstract class AgentRuntimeMessage extends AgentRuntimeSupervise {
  /**
   * 回合启动门(根预算)被拒后的收口。返回 true = 本回合不得开工。
   *
   * 2026-12-28 R67 实机:服务重启后断线续跑把一个 WORKING 任务重新投递,但它的执行预算
   * deadline 早已过期(恢复重投对 WORKING 任务不走入场刷新)→ 回合在启动前被
   * RootBudgetExhaustedError 拒绝。此前只 return:任务永远停在 WORKING(0%),恢复器重试到
   * 上限后既不转 FAILED 也不释放,会话里一直显示“执行中”。预算到期是永久性失败 → 走引擎
   * error 事件就地落 FAILED(原因入 history,人工可见可重派);租约类错误(他人持有/代次过期)
   * 仍只跳过,由现持有者收口。
   */
  protected settleExhaustedBeforeTurn(taskId: string, err: unknown, fence?: ExecutionFence): void {
    if (!(err instanceof RootBudgetExhaustedError)) return
    const current = this.deps.taskEngine.get(taskId)
    if (!current || current.state !== 'WORKING' || current.pausedAt) return
    this.deps.taskEngine.applyEvent(taskId, {
      kind: 'error',
      error: {
        code: err.code,
        message: `回合未能启动:${err.message}(断线续跑重投时预算已到期,需延长预算后重新派发)`,
      },
    }, fence)
  }

  protected async processMessage(msg: A2AMessage, claimToken: string): Promise<void> {
    const taskId = this.taskIdOf(msg)
    const taskKind = msg.metadata?.['x-aw-task-kind']
    const teamPeer = !taskKind && !!msg.metadata?.['x-aw-team-goal']
    if (this.deps.mailbox.deadLetterLegacyRecoveryClaim(msg.messageId, claimToken)) return
    if (!this.deps.mailbox.ownsClaim(msg.messageId, claimToken)) return
    if (this.deps.mailbox.isClaimBlocked?.(msg.messageId, claimToken)) {
      this.deps.mailbox.releaseClaim(msg.messageId, claimToken)
      return
    }
    if (taskId && typeof taskKind === 'string' && taskKind !== 'cancel') {
      try {
        if (this.deps.taskEngine.isLegacyRecoveryBlocked?.(taskId)) {
          this.deps.mailbox.releaseClaim(msg.messageId, claimToken)
          log.warn(`[AgentRuntime:${this.agentId}] 任务 ${taskId} 因历史恢复隔离暂不执行`)
          return
        }
      }
      catch (err) {
        this.deps.mailbox.releaseClaim(msg.messageId, claimToken)
        log.error(`[AgentRuntime:${this.agentId}] 历史任务恢复检查失败,暂不执行:`, err)
        return
      }
    }
    // §5.1 执行代次栅栏:任务消息携带 assignment generation + execution lease。
    // 运行中 reassign 之后,旧 worker 信箱里残留/被重投的 assign 与它会话中继续吐出的
    // 事件都带旧代次 —— 一律丢弃,绝不覆盖新执行结果。
    const fence = fenceFromMetadata(msg.metadata)
    // cancel 只是控制消息:它负责让已在运行的回合收口,本身不得再启动一次 worker turn。
    if (taskKind === 'cancel') {
      this.deps.mailbox.markConsumed(msg.messageId, claimToken)
      return
    }
    const taskSessionId = taskId ? this.deps.taskEngine.get(taskId)?.sessionId : undefined
    const messageSessionId = msg.metadata?.['x-aw-session-id']
    const trustedSessionId = this.deps.trustedSessionId
    if (teamPeer && !this.teamPeerActive(msg)) {
      this.deps.mailbox.markConsumed(msg.messageId, claimToken, true)
      return
    }
    if (trustedSessionId && taskSessionId && taskSessionId !== trustedSessionId) {
      this.deps.mailbox.markConsumed(msg.messageId, claimToken)
      log.warn(`[AgentRuntime:${this.agentId}] 拒绝与运行会话不一致的投递 task=${taskId ?? '-'}`)
      return
    }
    // 过期任务投递检查:任务已终态(cancel/reassign 后残留的旧 assign/child-completed)→ 跳过执行,
    // 否则 worker/lead 会对着已终态任务的旧投递真的再跑一轮 harness。
    const recoveryChildId = taskKind === 'assign' ? msg.metadata?.['x-aw-child-task-id'] : undefined
    const parentOpen = (task: WorkspaceTask) => {
      if (!task.parentId || !task.sessionId || task.source === 'project') return true
      const parent = this.deps.taskEngine.get(task.parentId)
      return !!parent && parent.channelId === this.channelId && parent.sessionId === task.sessionId
        && !parent.pausedAt && !parent.executionLeaseRevokedAt && !TERMINAL_TASK_STATES[parent.state]
    }
    const recoveryStillNeeded = () => {
      if (recoveryChildId === undefined) return true
      const root = taskId && this.deps.taskEngine.get(taskId)
      const child = typeof recoveryChildId === 'string' && this.deps.taskEngine.get(recoveryChildId)
      return !!root && !root.parentId && root.state === 'WORKING' && !!root.sessionId && root.sessionId === messageSessionId
        && !!child && child.parentId === root.id && child.channelId === root.channelId && child.sessionId === root.sessionId
        && child.state === 'FAILED' && !child.supersededByTaskId
    }
    if (taskKind === 'assign') {
      if (!recoveryStillNeeded()) {
        this.deps.mailbox.markConsumed(msg.messageId, claimToken)
        return
      }
      const task = taskId ? this.deps.taskEngine.get(taskId) : undefined
      if (!taskId || msg.contextId !== this.channelId || !task || task.channelId !== this.channelId
        || (msg.metadata?.['x-aw-task-continuation'] === 'dcw-receipt'
          && (task.state !== 'WORKING' || task.sessionId !== messageSessionId || task.supersededByTaskId))
        || task.assigneeId !== this.agentId || TERMINAL_TASK_STATES[task.state] || !parentOpen(task)
        || !Number.isSafeInteger(fence?.generation) || (fence?.generation ?? -1) < 0
        || !fence?.leaseId || task.assignmentGeneration !== fence.generation
        || task.executionLeaseId !== fence.leaseId || task.executionLeaseAgentId !== this.agentId
        || task.executionLeaseRevokedAt) {
        log.warn(`[AgentRuntime:${this.agentId}] 拒绝缺失或过期执行租约的任务投递:task=${taskId ?? '-'};请重新派发`)
        this.deps.mailbox.markConsumed(msg.messageId, claimToken)
        return
      }
    }
    else if (taskKind === 'child-completed') {
      const task = taskId && this.deps.taskEngine.get(taskId)
      const childId = msg.metadata?.['x-aw-child-task-id']
      const child = typeof childId === 'string' && this.deps.taskEngine.get(childId)
      if (!taskId || !task || !child || task.channelId !== this.channelId || msg.contextId !== this.channelId
        || child.parentId !== taskId || child.channelId !== task.channelId || child.sessionId !== task.sessionId
        || child.state !== 'COMPLETED' || task.assigneeId !== this.agentId
        || task.state !== 'WORKING' || !fence?.leaseId || !this.assignmentFenceOk(taskId, fence)) {
        this.deps.mailbox.markConsumed(msg.messageId, claimToken)
        return
      }
    }
    // 暂停叠加层门禁：任何与暂停任务相关的投递不得开工（消费掉，
    // 恢复时由 resume 重投新 assign）。
    if (taskId) {
      const pausedTask = this.deps.taskEngine.get(taskId)
      if (pausedTask?.pausedAt) {
        this.deps.mailbox.markConsumed(msg.messageId, claimToken)
        log.warn(`[AgentRuntime:${this.agentId}] 任务 ${taskId.slice(0, 8)} 已暂停，跳过回合开工`)
        return
      }
    }
    this.state = 'busy'
    this.currentTaskId = taskId ?? null
    this.currentTaskFence = taskKind === 'assign' || taskKind === 'child-completed' || teamPeer ? fence : undefined
    this.currentTurnMessageId = msg.messageId
    this.turnInterruptReason = null
    // 回合失败标记(须在 try 外声明,finally 依据它决定重投还是消费)
    let sawRunError = false
    let failedDuringErrorEvent = false
    /** C-P1-2:本回合是否产生过平台回执(决定人类调用作用域是否还需由 settle 兜底收口) */
    let repliedToRequester = false
    let archivePeer = false
    /** 失败原因(事件 error / 生成器抛错):写入任务 history,供事后诊断 */
    let runErrorMessage = ''
    let runErrorCode = ''
    let quotaError: ReturnType<typeof quotaFailure>
    const controller = new AbortController()
    this.abortController = controller
    const runSignal = controller.signal
    // 回复文本收集（在 try 外声明：finally 中断路径需要保存部分输出）
    let replyText = ''
    let deltaText = ''
    let assistantFinalText = ''
    try {
      this.deps.bus.notifyAgent({ agentId: this.agentId, state: 'busy', ...this.queueContext() })
      if (interruptedWithoutSettlement(runSignal)) return
      // 任务消息联动:assign → WORKING(自动接取;状态事件由 TaskEngine transition hooks 广播)
      // 仅 SUBMITTED/ASSIGNED 自动接取:WAITING(已有子任务)的任务由 SchedulerLoop/子任务汇总推进,
      // 此处不得把父任务从 WAITING 翻回 WORKING(否则父任务在子任务执行期间虚挂 WORKING,
      // 会被 stall 检测误判为停滞而 cancel)。
      if (msg.metadata?.['x-aw-task-kind'] === 'assign' && taskId) {
        const task = this.deps.taskEngine.get(taskId)
        if (task && (task.state === 'SUBMITTED' || task.state === 'ASSIGNED')) {
          await this.deps.taskEngine.transition(taskId, 'WORKING', this.agentId)
          // 入场即刷新执行预算(deadline=执行预算,从入场起算):消息路径入场曾缺这步,
          // 排队饿久了的根一入场就带着陈旧 deadline,几分钟内被 tick 过期收口处决
          // (实测:组合大考 lead 干到 12:36 阶段一过半,12:42 被 ROOT_TIMEOUT 处决)。
          // 与 scheduler-loop/execute.ts dispatch 的入场刷新同源同语义。
          if (!task.parentId) {
            const engine = this.deps.taskEngine as { refreshDeadline?: (id: string, iso: string) => unknown }
            const { workshopSettings } = await import('../../settings')
            // 项目 root 用创建时的显式预算（deadline-createdAt），队列等待不倒扣；
            // 普通 root 沿用 root_timeout_ms。
            const budgetMs = rootEntryBudgetMs(
              task,
              Math.max(10_000, Number(workshopSettings().root_timeout_ms ?? DEFAULT_ROOT_TIMEOUT_MS)),
            )
            engine.refreshDeadline?.(taskId, new Date(Date.now() + budgetMs).toISOString())
          }
        }
      }
      if (interruptedWithoutSettlement(runSignal)) return
      // §2.4/§6.2:worker 回合与 Lead supervise 共用同一 harness 进程/会话 ——
      // 回合起点观测租约(复用计数 / 重建归因)。
      this.noteHarnessUse()
      // 克隆身份优先；旧队列里的消息可能没有会话戳。基础实例保留任务与消息的会话语义。
      const sessionId = trustedSessionId || (typeof messageSessionId === 'string' && messageSessionId ? messageSessionId : taskSessionId)
      // 记忆召回(异常不阻塞):查询=消息原文(title 首词天然显著)+ 任务关联加权
      // sessionId 透传:当前会话作用域记忆在 auto 档获得排序加分(session 行更相关)
      let memoryBlock: string | undefined
      try {
        const recall = this.deps.memory?.recall(partsToText(msg.parts), {
          relatedTaskIds: this.relatedTaskIdsOf(taskId),
          sessionId,
          // 批次 H：注入留痕；任务终态按同一 taskId 归因
          trace: { taskId: taskId ?? null },
          signal: runSignal,
        })
        if (recall) {
          let onAbort!: () => void
          const aborted = new Promise<undefined>((resolve) => {
            onAbort = () => resolve(undefined)
            if (runSignal.aborted) onAbort()
            else runSignal.addEventListener('abort', onAbort, { once: true })
          })
          try {
            memoryBlock = (await Promise.race([recall, aborted])) ?? undefined
          }
          finally {
            runSignal.removeEventListener('abort', onAbort)
          }
        }
      }
      catch (err) {
        log.error(`[AgentRuntime:${this.agentId}] 记忆召回失败:`, err)
      }
      // 资料空间清单（R34）：有界注入（无生效空间 → 空串，零开销）；
      // 正文永不预注入，模型必须调用 kb_space_search 并带引用。
      try {
        const manifest = sessionId ? this.deps.spaceManifest?.(msg.contextId, sessionId) : ''
        if (manifest) memoryBlock = memoryBlock ? `${memoryBlock}\n\n${manifest}` : manifest
      }
      catch (err) {
        log.error(`[AgentRuntime:${this.agentId}] 资料空间清单注入失败:`, err)
      }
      const runtimeSession = sessionId ? { id: sessionId, block: this.getSessionContext(sessionId)?.block ?? '' } : undefined
      const request = this.toRequest(msg, memoryBlock, runtimeSession)
      const skillPrompt = await this.deps.sessionSkillPrompt?.(msg)
      if (skillPrompt) {
        request.message = { ...request.message, parts: [...request.message.parts, { text: skillPrompt }] }
      }
      if (interruptedWithoutSettlement(runSignal)) return
      const activeRunSignal = runSignal
      const generation = fence?.generation
      const leaseId = fence?.leaseId
      const executing = teamPeer || taskKind === 'assign' || (taskKind === 'child-completed' && !!taskSessionId && this.role === 'worker')
      const executionScope: ExecutionScope | undefined = executing && taskId && generation != null && leaseId
        ? {
            taskId,
            agentId: this.agentId,
            channelId: msg.contextId,
            assignmentGeneration: generation,
            executionLeaseId: leaseId,
            signal: activeRunSignal,
            assertActive: (opts?: { allowBudgetExhausted?: boolean }) => {
              if (activeRunSignal.aborted) throw new Error('task execution aborted')
              if (teamPeer && !this.teamPeerActive(msg)) throw new Error('stale team feedback turn')
              if (this.deps.taskEngine.isLegacyRecoveryBlocked?.(taskId)) throw new Error('task blocked by legacy recovery hold')
              const current = this.deps.taskEngine.get(taskId)
              if (!current || current.channelId !== this.channelId || TERMINAL_TASK_STATES[current.state] || current.pausedAt
                || (!teamPeer && (!parentOpen(current) || this.deps.runtimeCanStartDelivery?.() === false))
                || current.assigneeId !== this.agentId
                || current.assignmentGeneration !== generation
                || current.executionLeaseId !== leaseId
                || current.executionLeaseAgentId !== this.agentId
                || current.executionLeaseRevokedAt) {
                throw new Error('stale task execution lease')
              }
              // 根预算租约:过期后任何派发/写入都必须 fail-closed(2026-11-29 实测修复)。
              // complete_task 传 allowBudgetExhausted=true:完成是收口，不是新的派发/写入。
              if (!opts?.allowBudgetExhausted) assertRootBudgetActive(id => this.deps.taskEngine.get(id), taskId)
            },
          }
        : undefined
      const ctx: AgentRunContext = {
        agentId: this.agentId,
        channelId: msg.contextId,
        role: this.role,
        workspace: this.deps.workspace,
        signal: runSignal,
        ...(executionScope ? { executionScope } : {}),
        ...(runtimeSession ? { session: { id: runtimeSession.id, block: runtimeSession.block } } : {}),
      }
      if (interruptedWithoutSettlement(runSignal)) return
      if (this.deps.mailbox.isClaimBlocked?.(msg.messageId, claimToken)) return
      // 召回期间 Lead 或人工可能已派发替代分支或处置原失败。
      if (!recoveryStillNeeded()) return
      if (executionScope) {
        try {
          executionScope.assertActive()
        }
        catch (err) {
          log.warn(`[AgentRuntime:${this.agentId}] 回合启动前执行租约失效:`, err)
          archivePeer = teamPeer
          const scopedTaskId = executionScope.taskId
          if (scopedTaskId) this.settleExhaustedBeforeTurn(scopedTaskId, err, fence)
          return
        }
      }
      // 补入产出者 agentId(monitor 据此归属事件;不改原 msg,用浅拷贝)
      const enrichedSource = { ...msg, metadata: { ...msg.metadata, 'x-aw-producing-agent': this.agentId } }
      // 回复文本收集(V9:omp 不产 message 事件,聚合三类源——message 事件 / status.message / 终态 artifact 'output')
      // 纯文本回合留底:模型以最终输出作答时只有 delta 事件,回执代投从这里取
      const cap = (text: string): void => {
        // peerPrompt 整段回显不是回复(status/message 事件会携带),以签名开头即忽略
        if (text.startsWith('You are "')) return
        if (replyText.length < 400) replyText += text.slice(0, 400 - replyText.length)
      }
      // 同步工具执行期间 harness 可能长时间零事件(同步 MCP 调用等):未收敛的工具调用
      // 在宽限期内每 20s 记一次活动,回合不按"无活动"被看门狗处决;宽限有上限,
      // 丢失结束帧的卡死工具最终仍由停滞看门狗收口(计数/宽限判定见 message-watchdog.ts)。
      const toolHeartbeatState = createToolCallHeartbeat()
      const toolHeartbeat = setInterval(() => {
        if (toolHeartbeatState.due()) this.bumpMessageActivity()
      }, TOOL_HEARTBEAT_MS)
      ;(toolHeartbeat as unknown as { unref?: () => void }).unref?.()
      /** 工具开/合闸计数(结构化块优先;无结构化块的旧文本行按 🔧 签名兜底)。 */
      const trackToolCalls = (event: AgentEvent): void => {
        if (event.kind !== 'status' || !event.status.message) return
        let blocks = agentBlocksFromParts(event.status.message.parts)
        if (!blocks.length) {
          const line = event.status.message.parts
            .map(part => ('text' in part ? String(part.text ?? '') : ''))
            .find(text => text.trim().startsWith('🔧'))
          const derived = line ? normalizeToolLine(line.trim()) : null
          if (derived) blocks = [derived]
        }
        toolHeartbeatState.track(blocks.map(block => block.phase))
      }
      // 思考流合并:harness 的逐 token thinking_delta 不直接下发(会把事件窗口/落库刷满),
      // 按 ~400ms 聚合为累计快照;段结束(thinking end / 下一事件 / 回合收口)补一帧 done。
      // 快照语义让前端无需重排 chunk,历史回放也只占少量行。
      let thinkingText = ''
      let thinkingPublished = ''
      let thinkingTimer: ReturnType<typeof setTimeout> | null = null
      const publishThinking = (done: boolean): void => {
        if (!thinkingText.trim()) return
        if (!done && thinkingText === thinkingPublished) return
        thinkingPublished = thinkingText
        const thinkingEvent: AgentEvent = { kind: 'thinking', thinking: { text: thinkingText, ...(done ? { end: true } : {}) } }
        this.deps.bus.emit(thinkingEvent, enrichedSource)
      }
      const flushThinking = (done = true): void => {
        if (thinkingTimer) {
          clearTimeout(thinkingTimer)
          thinkingTimer = null
        }
        publishThinking(done)
        // 分段:后续思考另起一块,避免第二段快照重复携带上一段全文
        thinkingText = ''
        thinkingPublished = ''
      }
      try {
        // 内层 finally 只负责思考段落定;外层 catch 仍走原有的回合失败重投逻辑。
        try {
          for await (const event of this.impl.run(request, ctx)) {
            if (interruptedWithoutSettlement(runSignal) || this.deps.mailbox.isClaimBlocked?.(msg.messageId, claimToken)) break
            // 消息看门狗的活动上报:任何 harness 事件(delta/工具/状态)都证明回合活着,
            // 重置无活动窗口 —— 长治理回合(慢模型逐回合 40s-4min)不应被固定死线误杀。
            this.bumpMessageActivity()
            // 思考增量只进聚合器,不直接进事件流/任务引擎;其余事件前先落实思考段,
            // 保证时间线顺序(思考块 → 工具块)与思考段边界。
            if (event.kind === 'thinking') {
              if (event.thinking.text) {
                thinkingText += event.thinking.text
                if (thinkingText.length > THINKING_ACCUM_MAX) thinkingText = thinkingText.slice(0, THINKING_ACCUM_MAX)
                if (!thinkingTimer) {
                  thinkingTimer = setTimeout(() => {
                    thinkingTimer = null
                    publishThinking(false)
                  }, THINKING_FLUSH_MS)
                  ;(thinkingTimer as unknown as { unref?: () => void }).unref?.()
                }
              }
              if (event.thinking.end) flushThinking(true)
              continue
            }
            flushThinking(true)
            trackToolCalls(event)
            if (event.kind === 'error') {
              quotaError = quotaFailure(event.error.code, event.error.message)
              if (quotaError) break
            }
            this.deps.bus.emit(event, enrichedSource)
            // LLM 流式增量:只走事件流(AEP agent.delta),不进任务引擎/交付兜底管道;
            // 但要单独留底 —— 纯文本回合(模型以最终输出作答,不调工具)的回执全靠它
            if (event.kind === 'delta') {
              const t = event.delta?.text ?? ''
              if (deltaText.length < 8000 && t) deltaText += t
              continue
            }
            if (event.kind === 'error') {
              sawRunError = true
              if (!runErrorMessage) {
                runErrorCode = String(event.error.code ?? '')
                runErrorMessage = `${event.error.code}: ${event.error.message}`
              }
            }
            // 无原生工具面的 harness(codex/dsh 等)以 shell/文本方式作业:回合 error 收束
            // 但已有实质输出时,不落入 FAILED(交由回合结束后的交付兜底按最终输出隐式收口)——
            // 否则「工作已做完、流断在收尾」的任务全部 FAILED→重试→CANCELED(实测 dsh)。
            if (event.kind === 'error' && taskId && replyText.trim().length >= 40
              && harnessImplicitCompletionFallback(this.harnessId)) {
              const cur = this.deps.taskEngine.get(taskId)
              if (cur && cur.state === 'WORKING') continue
            }
            // 审查回合可通过带租约的工具提交进展。其文本、异常不自动替代原指派的交付或失败。
            if (taskId && !teamPeer) {
              const reportingError = event.kind === 'error' && !activeRunSignal.aborted
              await this.deps.taskEngine.applyEvent(taskId, event, fence)
              // Our own error may synchronously revoke the lease. Count it for
              // the harness breaker without classifying a user cancel as a fault.
              if (reportingError && activeRunSignal.aborted && this.deps.taskEngine.get(taskId)?.state === 'FAILED') {
                failedDuringErrorEvent = true
              }
            }
            if (event.kind === 'message') {
            // 只聚合 assistant/agent 输出:ROLE_USER 是 prompt 回显,聚进去会把整段
            // 提示词当成"回复"代投到时间线(实测回执变成 prompt 前缀)。
            // 注:原判定写的是小写 'user',与 A2AMessage.role 的 'ROLE_USER'|'ROLE_AGENT'
            // 永不相交 → 该护栏从未生效(v17 类型收敛时修正)。
              if (event.message.role === 'ROLE_USER') deltaText = ''
              else cap(partsToText(event.message.parts))
            }
            else if (event.kind === 'status' && event.status.message) {
              const { message, runId, messageId } = event.status
              const text = partsToText(message.parts)
              // 工具行进回执会变成「🔧 read 🔧 read ✅ 完成 + 真正回复」的脏文本;
              // 纯标点/内部注入同理。只有真正的助手散文才可进入回执聚合。
              const head = text.trimStart()
              if (!head.startsWith('🔧') && !isPunctuationOnly(text)
                && !head.startsWith('[Session 上下文已注入]') && !head.startsWith('[场景系统提示已注入]')) {
                cap(text)
              }
              if (runId && messageId && message.role === 'ROLE_AGENT'
                && message.metadata?.['x-aw-assistant-final'] === 'true') {
                const finalText = text.trim()
                if (finalText && !finalText.startsWith('You are "')) assistantFinalText = finalText
              }
            }
            else if (event.kind === 'artifact' && event.artifact.name === 'output') cap(partsToText(event.artifact.parts))
          }
        }
        finally {
          // 回合收口:分段中/未发完的思考以 done 快照落定(定时器若仍在,先取消);
          // 工具心跳随回合结束停止。
          if (toolHeartbeat) clearInterval(toolHeartbeat)
          flushThinking(true)
        }
      }
      catch (err) {
        // run 生成器抛错(如 omp 子进程 spawn 失败):按回合失败走重投,不外抛断循环
        sawRunError = true
        runErrorCode = 'RUN_ERROR'
        quotaError ??= quotaFailureFromError(err)
        if (!quotaError) {
          runErrorMessage = err instanceof Error ? err.message : typeof err === 'string' ? err : 'harness 回合异常'
          this.pendingHarnessFailure = 'RPC_BROKEN'
          log.error(`[AgentRuntime:${this.agentId}] harness 回合异常`)
        }
      }
      if (this.deps.mailbox.isClaimBlocked?.(msg.messageId, claimToken)) return
      // 统一处理流式 error 和异常退出。先记录真实原因，避免空输出兜底或隐式完成覆盖。
      if (quotaError && !interruptedWithoutSettlement(runSignal)) {
        sawRunError = true
        runErrorCode = quotaError.code
        runErrorMessage = quotaError.message
        const failure = { kind: 'error' as const, error: quotaError }
        this.deps.bus.emit(failure, enrichedSource)
        if (taskId && executionScope && (taskKind === 'assign' || taskKind === 'child-completed')) {
          let authorized = true
          try {
            executionScope.assertActive({ allowBudgetExhausted: true })
          }
          catch {
            authorized = false
          }
          const current = authorized && this.deps.taskEngine.get(taskId)
          if (current && !getToolApprovals().hasUnsettledDcwForTask(current)) {
            if (current.state === 'WORKING') this.deps.taskEngine.applyEvent(taskId, failure, fence)
            else if (current.state === 'WAITING' && !current.parentId) {
              // 保留并行分支和子任务的正式回调，不能因 Lead 额度耗尽再次派工。
              this.deps.taskEngine.applyEvent(taskId, {
                kind: 'status',
                status: {
                  state: 'WAITING', timestamp: new Date().toISOString(),
                  message: {
                    messageId: randomUUID(), contextId: this.channelId, role: 'ROLE_AGENT',
                    parts: [{ text: quotaError.message + ' 已派发的子任务继续执行，请勿重复派发。' }],
                    metadata: { 'x-aw-system': 'task-waiting', 'x-aw-error-code': quotaError.code },
                  },
                },
              }, fence)
            }
          }
        }
      }
      // 人类 requireReply 的平台兜底回执:实测部分引擎/模型不遵从 send_message_to_agent
      // (回合只产 artifact 文本),请求方将收不到任何应答。平台把回合聚合文本代投回
      // 时间线(in_reply_to 关联 + x-aw-relayed 标记),保证"要求回复"必有确定应答;
      // 模型已自行回执时时间线会出现两条,属可接受的冗余(宁多勿丢)。
      // 纯文本回合(replyText 空、只有 delta)同样代投 —— 否则模型按提示"以最终输出
      // 作答"的回执被结构性丢弃(实测 omp lead 回执不落时间线)。
      // A keyed assistant final can revise the preview; older adapters keep the delta-first fallback.
      const deltaRelay = isPunctuationOnly(deltaText) ? '' : deltaText.trim()
      // 达到输出上限时只回执明确原因，避免把未完成的流式片段当作最终答案。
      let relayText = requiresManualRetry(runErrorCode)
        ? runErrorMessage
        : assistantFinalText || deltaRelay || replyText.trim()
      // 内容级去污:部分引擎的事件流会把 prompt 原文(整段或前缀)混进文本事件,
      // 角色字段拦不住 —— 此时文本**以 prompt 原文开头**,切除前言、保留其后的真正回复。
      //
      // 判据必须限定为「开头」(startsWith),不能是「包含就切到最后一处」(includes +
      // split().pop())。原因(实测):Agent 的正当回复**可以引用问题原文**,例如
      // mock 替身与不少真实模型的回执形如
      //   `@bob 已处理「[群聊] bob 提问:@demo-worker 请报告A线温度」;source=xxxx`
      // 用 includes 判据时,这条正当回复命中"引用了 prompt",于是被切到最后一个匹配之后,
      // 正文只剩 `」;source=xxxx` —— 回复内容被自己的去污逻辑销毁(群聊里看到空回复)。
      // 泄露的 prompt 一定出现在输出**最前面**,引用则出现在回复内容之中,故用前缀判定。
      // 另:清洗后为空则保留原文,绝不把回复变成空串。
      const promptEcho = partsToText(msg.parts).trim().slice(0, 80)
      if (promptEcho && relayText.startsWith(promptEcho)) {
        const remainder = relayText.slice(promptEcho.length).trim()
        if (remainder) relayText = remainder
      }
      relayText = relayText.trim().slice(0, 4000)
      if (!interruptedWithoutSettlement(runSignal)
        && msg.metadata?.['x-aw-require-reply'] === 'true'
        && typeof msg.metadata?.['x-aw-from-label'] === 'string'
        && relayText) {
        const relayMeta = {
          'x-aw-in-reply-to': msg.messageId,
          'x-aw-to-label': String(msg.metadata['x-aw-from-label']),
          'x-aw-relayed': 'true',
        }
        this.emitExternal({
          kind: 'message',
          message: {
            messageId: randomUUID(),
            contextId: this.channelId,
            role: 'ROLE_AGENT',
            parts: [{ text: relayText }],
            metadata: relayMeta,
          },
        })
        // 落时间线:emitExternal 只广播不持久化,回执必须可回溯(时间线 API 可查)
        // v17:全链路关联 ID 原样回传(sourceChatMessageId/requesterUserId/replyToId),
        // 由 platformReply 适配层写入群聊事实表并自动 @提问者 —— 绝不使用"最近发言者"推断。
        this.deps.platformReply?.({
          text: relayText,
          inReplyTo: msg.messageId,
          toLabel: String(msg.metadata['x-aw-from-label']),
          agentId: this.agentId,
          agentName: this.name,
          channelId: this.channelId,
          sourceChatMessageId: typeof msg.metadata['x-aw-source-chat-message-id'] === 'string'
            ? msg.metadata['x-aw-source-chat-message-id']
            : undefined,
          requesterUserId: typeof msg.metadata['x-aw-requester-user-id'] === 'string'
            ? msg.metadata['x-aw-requester-user-id']
            : (typeof msg.metadata['x-aw-from-user-id'] === 'string' ? msg.metadata['x-aw-from-user-id'] : undefined),
          replyToId: typeof msg.metadata['x-aw-reply-to'] === 'string' ? msg.metadata['x-aw-reply-to'] : undefined,
          deliveryId: typeof msg.metadata['x-aw-delivery-id'] === 'string' ? msg.metadata['x-aw-delivery-id'] : undefined,
          ...(sessionId ? { sessionId } : {}),
        })
        repliedToRequester = true
      }
      // 交付兜底(harness 回合结束 ≠ 任务完成):
      //  - 回合产出过实质交付 artifact(排除 input/output/goal-summary 等框架过程工件;
      //    LLM 完成了工作但跳过 complete_task 工具)→ 隐式完成,平台代为收口(进度 100)。
      //  - 无实质 artifact 时:只有显式声明 implicitCompletionFallback 的 harness
      //    (codex/dsh 的 MCP 桥未就绪/未被模型使用)允许用回合最终文本代录交付物;
      //    aw-pi/omp 等工具面可靠的引擎即使输出了文本也只保留 WORKING,等待显式
      //    complete_task 或后续回合收口（中间状态说明不是交付物,R63-3 实机缺陷）。
      //  - 两者皆无(LLM 空转)→ FAILED 交给调度器 retry/reassign。
      // 仅 worker 的 assign 执行消息生效:lead 由 supervise 协调;WAITING 父任务不属此列。
      if (!quotaError && !interruptedWithoutSettlement(runSignal)
        && taskId && this.role === 'worker' && taskKind === 'assign'
        && this.assignmentFenceOk(taskId, fence)) {
        const after = this.deps.taskEngine.get(taskId)
        // 异步数控工具可能等待审批或执行回执。此时文本不能代替交付，空回复也不代表失败。
        if (after && after.assigneeId === this.agentId && after.state === 'WORKING'
          && !getToolApprovals().hasUnsettledDcwForTask(after)) {
          const deliverable = after.artifacts.find(isSubstantiveTaskArtifact)
          // 工具面可靠的 harness 不把最终文本当交付物；只有显式声明兜底能力的引擎
          // （codex/dsh 的 MCP 桥不稳）才允许最终文本代录交付物。
          const fallbackText = !deliverable && harnessImplicitCompletionFallback(this.harnessId)
            ? replyText.trim()
            : ''
          if (deliverable || fallbackText) {
            // 取消/超时可能在 harness 收尾期间先把任务推进到终态;终态任务不得隐式完成。
            const current = this.deps.taskEngine.get(taskId)
            if (current && current.assigneeId === this.agentId && current.state === 'WORKING') {
              // A file-gated attempt must not persist fallback text before verification.
              // For existing tasks retain the normal artifact event and its progress notification.
              const checkFiles = extractTaskMode(current)?.config.deliveryFiles
              const fallback = deliverable
                ? undefined
                : {
                    artifactId: randomUUID(),
                    name: 'deliverable',
                    parts: [{ text: fallbackText.slice(0, 20_000) }],
                  }
              if (fallback && !checkFiles) {
                this.deps.taskEngine.applyEvent(taskId, { kind: 'artifact', artifact: fallback, lastChunk: true, totalChunks: 1 }, fence)
              }
              let completed: WorkspaceTask | undefined
              try {
                const latest = this.deps.taskEngine.get(taskId)
                if (latest?.state === 'WORKING' && latest.assigneeId === this.agentId && this.assignmentFenceOk(taskId, fence)) {
                  completed = this.deps.taskEngine.complete(taskId, checkFiles && fallback ? [fallback] : undefined)
                }
              }
              catch (err) {
                if (!(err instanceof AppError) || !checkFiles) throw err
                const event = { kind: 'error' as const, error: { code: err.code, message: err.message } }
                this.deps.taskEngine.applyEvent(taskId, event, fence)
                this.emitExternal(event)
              }
              if (completed) {
                this.emitExternal({
                  kind: 'status',
                  status: {
                    state: 'COMPLETED',
                    message: {
                      messageId: randomUUID(),
                      contextId: this.channelId,
                      role: 'ROLE_AGENT',
                      parts: [{ text: `任务 ${taskId} 回合已产出交付物但未调用完成工具,平台隐式收口为 COMPLETED${deliverable ? '' : '(交付物取自回合最终输出)'}` }],
                    },
                    timestamp: new Date().toISOString(),
                  },
                })
                // 子任务隐式完成 → 通知父任务(lead 汇总/WAITING→WORKING 接续):
                // 与 manager.completeTask 的显式收口同构,否则父任务 WAITING 永挂
                // (无 child-completed 事件、父任务不翻转,lead 无感知)。
                if (completed.parentId) {
                  const parent = this.deps.taskEngine.get(completed.parentId)
                  if (parent && !TERMINAL_TASK_STATES[parent.state]) {
                    this.deps.taskEngine.onChildCompleted(completed)
                    const updatedParent = this.deps.taskEngine.get(completed.parentId)
                    if (updatedParent && !TERMINAL_TASK_STATES[updatedParent.state]) this.deps.bus.wakeScheduler()
                  }
                }
              }
            }
          }
          else if (!replyText.trim()) {
            const current = this.deps.taskEngine.get(taskId)
            if (current && current.assigneeId === this.agentId && current.state === 'WORKING') {
              const at = new Date().toISOString()
              const reason = runErrorMessage ? `: ${runErrorMessage.slice(0, 1000)}` : ''
              const failureMessage = {
                messageId: randomUUID(),
                contextId: this.channelId,
                role: 'ROLE_AGENT' as const,
                parts: [{ text: `任务 ${taskId} 执行结束但无交付(harness 回合结束未产出)${reason},标记 FAILED 待重试` }],
                metadata: { 'x-aw-system': 'task-failure' },
              }
              // 失败原因先入 history(status 事件只追加历史、不迁移状态),再迁移 FAILED
              this.deps.taskEngine.applyEvent(taskId, {
                kind: 'status',
                status: { state: 'FAILED', message: failureMessage, timestamp: at },
              }, fence)
              this.deps.taskEngine.transition(taskId, 'FAILED', this.agentId)
              this.emitExternal({
                kind: 'status',
                status: {
                  state: 'FAILED',
                  message: failureMessage,
                  timestamp: at,
                },
              })
            }
          }
        }
      }

      // 记忆沉淀:终态任务 harvest;无 taskId 的点对点消息记协作(异常不阻塞)
      if (!interruptedWithoutSettlement(runSignal) && this.deps.memory) {
        try {
          // 批次 J：每回合落定写 runtime working memory（24h TTL）
          this.deps.memory.recordWorkingTurn?.({
            taskId: taskId ?? null,
            sessionId,
            text: relayText.trim() || replyText,
          })
          const task = taskId ? this.deps.taskEngine.get(taskId) : undefined
          if (task && TERMINAL_TASK_STATES[task.state]) {
            await this.deps.memory.recordTaskOutcome(task)
          }
          else if (!taskId && !requiresManualRetry(runErrorCode)) {
            const fromAgentId = (msg.metadata?.['x-aw-from-agent'] as string | undefined) ?? null
            const fromUserId = (msg.metadata?.['x-aw-from-user-id'] as string | undefined) ?? null
            const systemNotice = Boolean(msg.metadata?.['x-aw-system'])
            if (fromAgentId) {
              await this.deps.memory.recordPeerExchange(msg, replyText, sessionId)
            }
            else if (fromUserId && !systemNotice && msg.role === 'ROLE_USER') {
              // 批次 B(W1c)：人类↔Agent 对话回合沉淀（会话域、零 LLM、30 天过期、不自动注入）
              await this.deps.memory.recordDialog(msg, relayText.trim() || replyText, sessionId)
            }
          }
        }
        catch (err) {
          log.error(`[AgentRuntime:${this.agentId}] 记忆写入失败:`, err)
        }
      }
    }
    finally {
      const interrupted = interruptedWithoutSettlement(runSignal)
      if (!runSignal.aborted) {
        controller.abort(sawRunError ? new Error('turn failed') : new ExecutionTurnSettled('turn settled'))
      }
      this.abortController = null
      this.currentTaskId = null
      this.currentTaskFence = undefined
      // C-P1-2:回合落定即通知 manager。回执成功时 manager 已在 platformReply 里按
      // invocationId 精确清除;失败/无回执路径必须由这里兜底清除,否则 scope 永久驻留。
      if (this.deps.onInvocationSettled) {
        try {
          this.deps.onInvocationSettled({
            agentId: this.agentId,
            deliveryId: typeof msg.metadata?.['x-aw-delivery-id'] === 'string' ? msg.metadata['x-aw-delivery-id'] : null,
            replied: repliedToRequester,
          })
        }
        catch (err) {
          log.error(`[AgentRuntime:${this.agentId}] 调用作用域收口回调失败:`, err)
        }
      }
      if (this.state === 'busy') {
        this.state = 'idle'
        this.deps.bus.notifyAgent({ agentId: this.agentId, state: 'idle', ...this.queueContext() })
      }
      // 回合失败(harness 错误/停滞看门狗中止/子进程异常):重投消息而非静默消费,
      // 内容不丢,重试回合(通常已是全新子进程)再处理;每消息最多重投 2 次防毒消息死循环。
      // 任务已终态(取消/收口后 abort 让回合报错)则不再重投 —— 消息依任务终态
      // 由调度器 reassign/新 assign 驱动,重投只会空转(启动即被终态检查消费)。
      if (interrupted && taskId && fence?.generation != null && fence.leaseId) {
        try {
          getToolApprovals().cancelPendingForTask(taskId, '任务执行已中止,审批失效,指令未执行', {
            agentId: this.agentId,
            assignmentGeneration: fence.generation,
            executionLeaseId: fence.leaseId,
          })
        }
        catch { /* 审批面未装配时仍保留中止语义 */ }
      }
      const taskNow = taskId ? this.deps.taskEngine.get(taskId) : undefined
      const taskDone = (!!taskNow && TERMINAL_TASK_STATES[taskNow.state]) || (teamPeer && !this.teamPeerActive(msg))
      // ── 缺陷2修复:harness 回合失败分类熔断(2026-10-30)──
      // 预算/凭据/模型缺失这类"重试不可能成功"的失败,连续达阈值即:
      // 当前 WORKING 任务按 HARNESS_UNAVAILABLE_* 收口(原因入 history)+ 停止重投,
      // 防"任务假活 + 无意义重试打供应商"。冷却窗(5min)后半开:放行探测回合,
      // 成功整串复位;再失败立即重新熔断。network 等可重试类别不参与熔断。
      let stopRetry = requiresManualRetry(runErrorCode)
      if (!quotaError && sawRunError && (!interrupted || failedDuringErrorEvent)) {
        const cls = classifyHarnessFailure(runErrorCode, runErrorMessage)
        const streak = recordHarnessFailure(this.harnessFailStreak, cls)
        this.harnessFailStreak = streak
        if (harnessBreakerActive(streak)) {
          stopRetry = true
          if (taskNow && taskNow.state === 'WORKING' && taskId && !teamPeer) {
            this.deps.taskEngine.applyEvent(taskId, {
              kind: 'error',
              error: {
                code: `HARNESS_UNAVAILABLE_${cls.toUpperCase()}`,
                message: `harness 连续 ${streak.count} 次 ${cls} 类失败(${String(runErrorMessage ?? '').slice(0, 200)})——熔断收口:停止自动重试;排除预算/凭据/模型问题后重新派发即可恢复`,
              },
            }, fence)
          }
          if (streak.count === HARNESS_FAIL_STREAK_LIMIT) {
            log.error(`[AgentRuntime:${this.agentId}] harness 失败熔断(${cls} ×${streak.count}):任务按失败收口并停止重投;${Math.round(HARNESS_FAIL_COOLDOWN_MS / 60_000)} 分钟后半开探测`)
          }
        }
      }
      else {
        this.harnessFailStreak = null
      }
      // A hold introduced during recall or execution must retain the exact claim without retry loss.
      const recoveryBlocked = this.deps.mailbox.isClaimBlocked?.(msg.messageId, claimToken) ?? false
      if (recoveryBlocked) {
        this.deps.mailbox.releaseClaim(msg.messageId, claimToken)
      }
      else if (archivePeer) {
        this.runErrorRetries.delete(msg.messageId)
        this.deps.mailbox.markConsumed(msg.messageId, claimToken, true)
      }
      else if (interrupted) {
        const reason = runSignal.reason instanceof Error ? runSignal.reason.message : String(runSignal.reason ?? '')
        if (this.turnInterruptReason) {
          // 人工中断：保存部分输出 + 写 resume-of 关联 + 发 agent.interrupted。
          // 原消息照常消费（不重投）；续跑必须由用户点「继续」发新消息。
          const partial = (deltaText || replyText).trim()
          const turnSessionId = this.deps.trustedSessionId
            ?? (msg.metadata?.['x-aw-session-id'] as string | undefined)
            ?? (taskId ? this.deps.taskEngine.get(taskId)?.sessionId : undefined)
            ?? null
          let resumeOfMessageId: string | null = null
          try {
            resumeOfMessageId = this.deps.persistInterruptedTurn?.({
              agentId: this.agentId,
              channelId: this.channelId,
              sessionId: turnSessionId,
              taskId: taskId ?? null,
              messageId: msg.messageId,
              partialText: partial,
              reason: this.turnInterruptReason,
            }) ?? null
          }
          catch (err) {
            log.error(`[AgentRuntime:${this.agentId}] 中断部分输出持久化失败:`, err)
          }
          this.emitExternal({
            kind: 'interrupted',
            interrupted: {
              messageId: msg.messageId,
              reason: this.turnInterruptReason,
              partialText: partial || undefined,
              resumeOfMessageId,
              taskId: taskId ?? null,
            },
          })
          this.deps.mailbox.markConsumed(msg.messageId, claimToken)
          this.turnInterruptReason = null
        }
        else if (reason === 'message watchdog' && !taskDone) {
          if (this.deps.mailbox.requeue(msg.messageId, claimToken)) this.deps.mailbox.wake()
        }
        else if (reason === 'runtime stop' && !taskDone) {
          this.deps.mailbox.releaseClaim(msg.messageId, claimToken)
        }
        else {
          this.deps.mailbox.markConsumed(msg.messageId, claimToken)
        }
      }
      else if (sawRunError && !taskDone && !stopRetry && (this.runErrorRetries.get(msg.messageId) ?? 0) < 2
        && this.deps.mailbox.requeue(msg.messageId, claimToken)) {
        const attempt = (this.runErrorRetries.get(msg.messageId) ?? 0) + 1
        this.runErrorRetries.set(msg.messageId, attempt)
        this.emitExternal({
          kind: 'status',
          status: {
            state: 'WORKING',
            message: {
              messageId: randomUUID(),
              contextId: this.channelId,
              role: 'ROLE_AGENT',
              parts: [{ text: `消息 ${msg.messageId.slice(0, 8)} 回合失败,已重投信箱待重试(第 ${attempt} 次)` }],
            },
            timestamp: new Date().toISOString(),
          },
        })
      }
      else {
        this.runErrorRetries.delete(msg.messageId)
        this.deps.mailbox.markConsumed(msg.messageId, claimToken)
      }
      this.currentTurnMessageId = null
      this.turnInterruptReason = null
      // 回合落定:信箱空 → 后台压缩检查(post-settle 路径;impl 自守卫不阻塞)
      if (!archivePeer) this.maybePostSettle()
    }
  }

  /**
   * §5.1 执行代次栅栏校验(带能力探测)。
   *
   * 生产装配下 `deps.taskEngine` 恒为 TaskEngine(必带 assertAssignmentFence);
   * 但测试替身/极简构造点可能只实现 run 路径所需的最小子集 —— 缺方法时按
   * 「无栅栏能力」放行,而不是在消费循环里抛 TypeError 把整条消息链打断。
   */
  protected assignmentFenceOk(taskId: string, fence?: ExecutionFence): boolean {
    const engine = this.deps.taskEngine as { assertAssignmentFence?: (id: string, f?: ExecutionFence) => boolean }
    if (typeof engine.assertAssignmentFence !== 'function') return true
    return engine.assertAssignmentFence(taskId, fence)
  }

  /** 状态通知的队列上下文(实时:当前任务/待执行数/已完成数/harness 上下文用量/监督/连续性) */
  protected queueContext(): Pick<AgentStatusView, 'currentTaskId' | 'currentTaskTitle' | 'currentTaskProgress' | 'queuedCount' | 'completedCount' | 'supervision' | 'continuity' | 'sessionId'> & { context?: AgentContextStats | null } {
    const status = this.getStatus()
    return {
      currentTaskId: status.currentTaskId,
      currentTaskTitle: status.currentTaskTitle,
      currentTaskProgress: status.currentTaskProgress,
      queuedCount: status.queuedCount,
      completedCount: status.completedCount,
      context: status.context ?? null,
      supervision: status.supervision,
      continuity: status.continuity,
      sessionId: status.sessionId ?? null,
    }
  }

  /**
   * 任务关联集(自身+父+兄弟,≤20):related-task boost 数据源。
   * 同父兄弟任务的记忆(前几个子任务做了什么)在引子中必然置顶——
   * 纯内存 id 判断,零检索开销。
   */
  protected relatedTaskIdsOf(taskId: string | undefined): string[] | undefined {
    if (!taskId) return undefined
    const task = this.deps.taskEngine.get(taskId)
    if (!task) return undefined
    const ids = new Set<string>([taskId])
    if (task.parentId) {
      ids.add(task.parentId)
      for (const t of this.deps.taskEngine.list(this.channelId)) {
        if (t.parentId === task.parentId) ids.add(t.id)
        if (ids.size >= 20) break
      }
    }
    return [...ids]
  }

  /**
   * post-settle 压缩检查:仅信箱无排队消息时触发(排队消息的 pre-prompt gate 兜底)。
   * impl 自守卫(回合间隙才压缩、异常不抛出);本方法自身也不阻塞消费循环。
   */
  protected maybePostSettle(): void {
    if (!this.impl.onTurnSettled) return
    const settle = this.deps.mailbox.peek(1)
      .then((pending) => {
        if (pending.length > 0) return undefined
        return this.impl.onTurnSettled?.()
      })
    // 生命周期屏障：stop() 必须等待这类异步 harness/DB 收尾，避免 manager
    // 关闭数据库后，悬空 promise 再访问已 finalize 的 prepared statement。
    const current = (this.postSettlePromise ?? Promise.resolve())
      .then(() => settle)
      .catch(() => {})
    this.postSettlePromise = current
    void current.then(() => {
      if (this.postSettlePromise === current) this.postSettlePromise = null
    })
  }

  protected toRequest(msg: A2AMessage, memory?: string, session?: { id: string, block: string }): AgentRunRequest {
    const attachmentSession = session?.id === this.deps.trustedSessionId ? session?.id : undefined
    return {
      message: withSessionWorkspaceMentionsText(withSessionWorkspaceContextText(withSessionAttachmentText(msg, this.channelId, attachmentSession), this.channelId, attachmentSession), this.channelId, attachmentSession),
      taskId: msg.taskId,
      contextId: msg.contextId,
      fromAgentId: (msg.metadata?.['x-aw-from-agent'] as string | undefined) ?? null,
      toAgentId: this.agentId,
      memory,
      ...(session ? { session } : {}),
    }
  }

  protected taskIdOf(msg: A2AMessage): string | undefined {
    return msg.taskId ?? (msg.metadata?.['x-aw-task-id'] as string | undefined)
  }
}
