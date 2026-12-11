/**
 * AwPiAgentImplSupervise —— lead 监督回合。
 *
 * 与 omp 同构：与普通回合共用同一内核会话；活动根任务由 activeRootTaskId 承载，
 * dispatch_task 只在监督回合放行；工具事件在监督回合写入根任务历史。
 * 决策来源两条：模型经 host tool 直接执行（返回空决策）或输出 JSON 数组（解析后执行）。
 */
import type {
  AgentEvent,
  AgentRunContext,
  SupervisionDecision,
  SupervisionOptions,
  SupervisionSnapshot,
} from '../agent-interface'
import { extractJsonArray } from '../prompt-builder'
import { TERMINAL_TASK_STATES } from '../../types/task'
import { AwPiAgentImplTurn } from './turn'

export abstract class AwPiAgentImplSupervise extends AwPiAgentImplTurn {
  override async supervise(
    snapshot: SupervisionSnapshot,
    ctx: AgentRunContext,
    opts?: SupervisionOptions,
  ): Promise<SupervisionDecision[]> {
    if (this.supervising || ctx.signal.aborted || opts?.signal?.aborted) return []
    this.supervising = true
    let scope: ReturnType<typeof this.beginTurnScope> | undefined
    try {
      scope = this.beginTurnScope(ctx)
      return await this.superviseTurn(snapshot, ctx, scope, opts)
    }
    catch (err) {
      if (scope) this.markTurnFailed(err)
      console.error(`[aw-pi/${this.agentName}/supervise] 决策回合失败(本轮按空决策处理):`, err instanceof Error ? err.message : err)
      return []
    }
    finally {
      this.activeRootTaskId = null
      if (scope) this.endTurnScope(scope)
      this.supervising = false
    }
  }

  private async superviseTurn(
    snapshot: SupervisionSnapshot,
    ctx: AgentRunContext,
    scope: NonNullable<ReturnType<typeof this.beginTurnScope>>,
    opts?: SupervisionOptions,
  ): Promise<SupervisionDecision[]> {
    const turnSignal = opts?.signal ? AbortSignal.any([scope.signal, opts.signal]) : scope.signal
    if (turnSignal.aborted) return []
    try {
      await this.ensureSession(ctx)
    }
    catch (err) {
      console.error(`[aw-pi/${this.agentName}/supervise] 内核不可用:`, err instanceof Error ? err.message : err)
      return []
    }
    if (!this.kernel) return []

    const rootTask = snapshot.tasks.find(task => task.id === snapshot.activeRootId)
    const rootActive = Boolean(rootTask && !TERMINAL_TASK_STATES[rootTask.state])
    this.activeRootTaskId = rootActive ? rootTask!.id : null
    if (turnSignal.aborted) return []

    const prompt = await this.supervisionPromptFor(snapshot, ctx)
    if (turnSignal.aborted) return []

    const policy = this.getSupervisionPolicy()
    let artifactText = ''
    let deltaText = ''
    for await (const event of this.runTurn(prompt, this.activeRootTaskId ?? undefined, turnSignal, policy.hardTimeoutMs)) {
      if (event.kind === 'artifact') artifactText += this.artifactText(event)
      else if (event.kind === 'delta') deltaText += event.delta.text
      else if (event.kind === 'error') {
        this.markTurnFailed(event.error.message)
        break
      }
      if (turnSignal.aborted) break
    }
    const text = artifactText.trim() || deltaText
    const parsed = extractJsonArray(text)
    return Array.isArray(parsed) && parsed.length > 0 ? parsed as SupervisionDecision[] : []
  }

  private artifactText(event: Extract<AgentEvent, { kind: 'artifact' }>): string {
    return event.artifact.parts.map(p => ('text' in p ? p.text : '')).join('')
  }
}
