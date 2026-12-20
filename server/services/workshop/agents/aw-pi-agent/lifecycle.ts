/**
 * AwPiAgentImplLifecycle —— 内核会话的惰性创建与释放。
 *
 * 真内核（kernel/session.ts）只在首个回合按需加载：构造期不触碰 pi、文件或凭据，
 * 与 `harness-construction-contract` 的约束一致。测试注入 `deps.kernelFactory`。
 */
import type { AgentEvent, AgentRunContext } from '../agent-interface'
import { awPiAgentDir } from './kernel/paths'
import { AwPiAgentImplCore } from './core'
import type { PiKernelCreateInput, PiKernelHost, PiKernelSkill } from './types'

export abstract class AwPiAgentImplLifecycle extends AwPiAgentImplCore {
  /** 内核创建时实际下发的 host tool 名字集合（用于检测插件工具面变化后重建内核） */
  protected kernelHostToolNames: Set<string> = new Set()
  protected syncingKernelTools = false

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
    if (!this.kernel) {
      this.kernelStarting ??= this.startKernel(ctx).finally(() => {
        this.kernelStarting = null
      })
      await this.kernelStarting
    }
    // 插件工具在宿主机重启后可能晚于内核就绪；工具层在此处检测并重建内核，
    // 否则模型只能看到创建瞬间的 hostTools，插件工具会以 "not found" 失败。
    if (!this.syncingKernelTools) await this.afterSessionEnsured(ctx)
  }

  /** 工具层覆盖：内核已就绪后同步 host tool 面（缺省无操作） */
  protected async afterSessionEnsured(_ctx: AgentRunContext): Promise<void> {}

  /** 技能解析：失败只降级为空技能；测试注入 kernelFactory 且无 skillResolver 时不触碰文件系统 */
  private async resolveSkills(): Promise<{ skills: PiKernelSkill[], roots: string[] }> {
    const resolver = this.deps.skillResolver
      ?? (this.deps.kernelFactory
        ? null
        : async () => {
          const mod = await import('./skills')
          return mod.resolveAwPiSkillsForAgent(this.selfAgentId)
        })
    if (!resolver) return { skills: [], roots: [] }
    try {
      const resolved = await resolver()
      return {
        skills: Array.isArray(resolved?.skills) ? resolved.skills : [],
        roots: Array.isArray(resolved?.roots) ? resolved.roots : [],
      }
    }
    catch (err) {
      console.warn(`[aw-pi/${this.selfAgentId}] 技能解析失败(降级为空技能): ${err instanceof Error ? err.message : String(err)}`)
      return { skills: [], roots: [] }
    }
  }

  private async startKernel(ctx: AgentRunContext): Promise<void> {
    const factory = this.deps.kernelFactory
      ?? (await import('./kernel/session')).createPiKernel
    const input = this.buildKernelInput(ctx)
    const resolvedSkills = await this.resolveSkills()
    this.kernelSkillRoots = resolvedSkills.roots
    input.skills = resolvedSkills.skills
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
      this.kernelHostToolNames = new Set(input.hostTools.map(def => def.name))
      if (this.kernel.sessionFile) store.recordCurrentSessionFile(this.selfAgentId, this.kernel.sessionFile)
      return
    }
    this.kernel = await factory(input)
    this.kernelHostToolNames = new Set(input.hostTools.map(def => def.name))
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
    const interrupted = this.toolCallsInFlight > 0
    const kernel = this.kernel
    this.kernel = null
    this.kernelSkillRoots = []
    this.turnActive = false
    this.streaming = false
    this.toolCallsInFlight = 0
    if (interrupted) this.clearInterruptedSession()
    if (!kernel) return
    try {
      kernel.dispose()
    }
    catch { /* 释放失败不阻塞停机 */ }
  }

  killProcess(): void {
    const interrupted = this.toolCallsInFlight > 0
    const kernel = this.kernel
    this.kernel = null
    this.toolCallsInFlight = 0
    if (!kernel) return
    void kernel.abort().catch(() => {})
    try {
      kernel.dispose()
    }
    catch { /* 同上 */ }
    if (interrupted) this.clearInterruptedSession()
  }

  /**
   * 回合在工具调用执行中被强杀（stall/进程重建）时，会话文件里会留下没有
   * toolResult 的 toolCall；pi 下一次恢复会伪造 "No result provided" 给模型，
   * 让模型误判工具失败。清掉当前会话指针，让下一回合以干净上下文重建
   * （工具可能已部分执行，模型应重新读状态而不是假设成功/失败）。
   */
  protected clearInterruptedSession(): void {
    void import('./kernel/session-store')
      .then(store => store.clearCurrentSessionFile(this.selfAgentId))
      .catch(() => {})
  }

  /** 插件工具热更：Task 5 接入工具层后覆盖 */
  refreshPluginTools(): void {}
}
