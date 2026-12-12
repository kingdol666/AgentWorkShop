/**
 * AgentRuntime —— 组合各分层后的最终类(可见性/继承/实现接口与拆分前一致)
 * + 原文件类体之后引用本类的模块级代码(单例/工厂/广播装配)。
 */
import { AppError } from '../../../../utils/errors'
import { HARNESS_REGISTRY } from '../../agents/registry'
import { AgentRuntimeMessage } from './message'

export class AgentRuntime extends AgentRuntimeMessage {
  getContextSnapshot(sessionId: string) {
    if (this.deps.trustedSessionId !== sessionId || this.getState() === 'stopped') return null
    const harness = this.continuity.harness
    return {
      agentId: this.agentId,
      harness,
      capabilities: {
        contextStats: HARNESS_REGISTRY[harness]?.capabilities.contextStats ?? false,
        compact: Boolean(this.impl.compactContext && (this.impl.canCompactContext?.() ?? true)),
      },
      context: this.impl.getContextStats?.() ?? null,
    }
  }

  hasActiveExecution(): boolean {
    return this.execLockDepth > 0 || this.getState() === 'busy'
  }

  async compactSessionContext(sessionId: string) {
    // Reject active turns synchronously, then reserve the shared lock before yielding.
    if (this.hasActiveExecution()) {
      throw new AppError(409, 'CONTEXT_BUSY', '运行实例仍在执行或压缩，请稍后重试')
    }
    return this.withExecLock(async () => {
      // A settle hook belongs to the previous turn; drain it without reversing lock order.
      await this.awaitPostSettle()
      const before = this.getContextSnapshot(sessionId)
      if (!before || this.deps.runtimeReloadRequested?.()) {
        throw new AppError(409, 'CONTEXT_UNAVAILABLE', '当前会话运行实例不可用或等待重建')
      }
      if (!before.capabilities.compact || !this.impl.compactContext) {
        throw new AppError(409, 'CONTEXT_COMPACT_UNSUPPORTED', '当前引擎不支持或未启用手动压缩')
      }
      try {
        await this.impl.compactContext()
      }
      catch (error) {
        if (error instanceof AppError) throw error
        console.warn(`[context:${this.agentId}] manual compaction failed`, error)
        throw new AppError(502, 'CONTEXT_COMPACT_FAILED', '引擎未能完成上下文压缩')
      }
      return this.getContextSnapshot(sessionId) ?? { ...before, context: null }
    })
  }
}
