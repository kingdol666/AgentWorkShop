/**
 * AwPiAgentImplLifecycle —— 内核会话的惰性创建与释放。
 *
 * 真内核（kernel/session.ts）只在首个回合按需加载：构造期不触碰 pi、文件或凭据，
 * 与 `harness-construction-contract` 的约束一致。测试注入 `deps.kernelFactory`。
 */
import type { AgentEvent, AgentRunContext } from '../agent-interface'
import { awPiAgentDir } from './kernel/paths'
import { AwPiAgentImplCore } from './core'
import type { PiKernelCreateInput, PiKernelHost } from './types'

export abstract class AwPiAgentImplLifecycle extends AwPiAgentImplCore {
  /** 内核宿主回调：Task 5 起由工具层覆盖；这里给出可失败的最小实现 */
  protected kernelHost(): PiKernelHost {
    return {
      callTool: async () => ({ text: 'Harness 回合未就绪，拒绝工具调用。', isError: true }),
      authorizeToolCall: async () => undefined,
      workspaceRoots: () => (this.config.cwd ? [this.config.cwd] : []),
    }
  }

  protected buildKernelInput(_ctx: AgentRunContext): PiKernelCreateInput {
    return {
      agentDir: awPiAgentDir(),
      cwd: this.config.cwd ?? process.cwd(),
      systemPrompt: '',
      hostTools: [],
      nativeToolNames: [],
      skills: [],
      model: this.config.model ? { provider: this.config.provider ?? '', id: this.config.model } : null,
      thinkingLevel: typeof this.config.thinkingLevel === 'string' && this.config.thinkingLevel ? this.config.thinkingLevel : null,
      apiKey: typeof this.config.apiKey === 'string' && this.config.apiKey ? this.config.apiKey : undefined,
      resumeFile: undefined,
      persist: true,
      host: this.kernelHost(),
    }
  }

  /** 首回合惰性创建；并发安全（同一实例只建一次） */
  protected async ensureSession(ctx: AgentRunContext): Promise<void> {
    if (!this.workspace) this.workspace = ctx.workspace
    if (this.kernel) return
    this.kernelStarting ??= this.startKernel(ctx).finally(() => {
      this.kernelStarting = null
    })
    await this.kernelStarting
  }

  private async startKernel(ctx: AgentRunContext): Promise<void> {
    const factory = this.deps.kernelFactory
      ?? (await import('./kernel/session')).createPiKernel
    const input = this.buildKernelInput(ctx)
    if (!this.deps.kernelFactory) {
      // 真内核：恢复上次会话；文件丢失/损坏时清指针并以新会话重试一次
      const store = await import('./kernel/session-store')
      input.resumeFile = store.currentSessionFileOf(this.selfAgentId)
      try {
        this.kernel = await factory(input)
      }
      catch (err) {
        if (!input.resumeFile) throw err
        store.clearCurrentSessionFile(this.selfAgentId)
        input.resumeFile = undefined
        this.kernel = await factory(input)
      }
      if (this.kernel.sessionFile) store.recordCurrentSessionFile(this.selfAgentId, this.kernel.sessionFile)
      return
    }
    this.kernel = await factory(input)
  }

  /** 内核创建失败 → 显式 error（依赖缺失时 HARNESS_NOT_CONFIGURED，与 claude 同口径） */
  protected kernelFailureEvent(err: unknown): AgentEvent {
    const code = typeof err === 'object' && err && 'code' in err && (err as { code?: string }).code === 'PI_NOT_INSTALLED'
      ? 'HARNESS_NOT_CONFIGURED'
      : 'AWPI_SESSION_FAILED'
    return {
      kind: 'error',
      error: { code, message: err instanceof Error ? err.message : String(err) },
    }
  }

  async dispose(): Promise<void> {
    const kernel = this.kernel
    this.kernel = null
    this.turnActive = false
    this.streaming = false
    if (!kernel) return
    try {
      kernel.dispose()
    }
    catch { /* 释放失败不阻塞停机 */ }
  }

  killProcess(): void {
    const kernel = this.kernel
    this.kernel = null
    if (!kernel) return
    void kernel.abort().catch(() => {})
    try {
      kernel.dispose()
    }
    catch { /* 同上 */ }
  }

  /** 插件工具热更：Task 5 接入工具层后覆盖 */
  refreshPluginTools(): void {}
}
