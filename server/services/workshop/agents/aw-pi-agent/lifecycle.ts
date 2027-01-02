/**
 * AwPiAgentImplLifecycle —— 内核会话的惰性创建与释放。
 *
 * 真内核（kernel/session.ts）只在首个回合按需加载：构造期不触碰 pi、文件或凭据，
 * 与 `harness-construction-contract` 的约束一致。测试注入 `deps.kernelFactory`。
 */
import { isDeepStrictEqual } from 'node:util'
import type { AgentEvent, AgentRunContext } from '../agent-interface'
import { awPiAgentDir } from './kernel/paths'
import { AwPiAgentImplCore } from './core'
import type { PiKernelCreateInput, PiKernelHost, PiKernelSkill } from './types'

export abstract class AwPiAgentImplLifecycle extends AwPiAgentImplCore {
  /** 内核创建时实际下发的 host tool 名字集合（用于检测插件工具面变化后重建内核） */
  protected kernelHostToolNames: Set<string> = new Set()
  protected kernelSkills: PiKernelSkill[] = []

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

  /** 同一实例只装配一次；后续回合重新核对权限和技能版本。 */
  protected async ensureSession(ctx: AgentRunContext): Promise<void> {
    if (!this.workspace) this.workspace = ctx.workspace
    this.kernelStarting ??= this.syncKernel(ctx).finally(() => {
      this.kernelStarting = null
    })
    await this.kernelStarting
  }

  /** 技能解析：失败只降级为空技能；测试注入 kernelFactory 且无 skillResolver 时不触碰文件系统 */
  protected async resolveSkills(): Promise<{ skills: PiKernelSkill[], roots: string[] }> {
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

  private async syncKernel(ctx: AgentRunContext): Promise<void> {
    const resolvedSkills = await this.resolveSkills()
    const input = this.buildKernelInput(ctx)
    const names = new Set(input.hostTools.map(def => def.name))
    if (this.kernel) {
      // setActiveTools 只能切换已有工具。新插件或技能列表变化时必须用当前会话文件重建。
      if (names.size === this.kernelHostToolNames.size && [...names].every(name => this.kernelHostToolNames.has(name))
        && isDeepStrictEqual(this.kernelSkills, resolvedSkills.skills)
        && isDeepStrictEqual(this.kernelSkillRoots, resolvedSkills.roots)) return
      try {
        this.kernel.dispose()
      }
      catch { /* 已释放的内核不影响重建 */ }
      this.kernel = null
    }
    const factory = this.deps.kernelFactory
      ?? (await import('./kernel/session')).createPiKernel
    this.kernelSkills = resolvedSkills.skills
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
      if (this.kernel.sessionFile) store.recordCurrentSessionFile(this.selfAgentId, this.kernel.sessionFile)
    }
    else this.kernel = await factory(input)
    this.kernelHostToolNames = names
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
    this.kernelSkills = []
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
    this.kernelSkillRoots = []
    this.kernelSkills = []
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
