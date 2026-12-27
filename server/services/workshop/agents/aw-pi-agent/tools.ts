/**
 * AwPiAgentImplTools —— 平台工具进入内核的桥。
 *
 * 与 omp 的差异：进程内可以精确知道调用属于哪个回合，因此不需要每回合别名；
 * 其余守卫逐条对齐 omp handleHostTool：无回合作用域拒绝、迟到调用拒绝、审计故障
 * fail-closed、dispatch_task 仅 lead + 活动根任务。工具失败一律转成 {isError}，
 * 不让异常穿透到内核（dispatchHostTool 的门控与部分处理器会原样上抛）。
 */
import { realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, resolve } from 'node:path'
import { hostToolsForAgent } from '../host-tool-bridge/per-agent'
import { onPluginToolsChange } from '../plugin-tools'
import { ompAgentTeamAuditFailure } from '../omp-agent/agentteam-audit'
import { channelModeOf } from '../../channel-mode'
import { AwPiAgentImplLifecycle } from './lifecycle'
import type { AgentRunContext } from '../agent-interface'
import type { PiKernelCreateInput, PiKernelHost, PiKernelHostToolDef, PiKernelToolCall } from './types'
import { awPiAgentDir, awPiSessionDirFor } from './kernel/paths'

export const NATIVE_READ_TOOLS = ['read', 'grep', 'find', 'ls'] as const
export const NATIVE_WRITE_EXEC_TOOLS = ['bash', 'powershell', 'write', 'edit'] as const
export const NATIVE_ALL_TOOLS = ['read', 'grep', 'find', 'ls', 'edit', 'write', 'bash', 'powershell'] as const

export function isWriteOrExecTool(name: string): boolean {
  return (NATIVE_WRITE_EXEC_TOOLS as readonly string[]).includes(name)
}

export function isNativeTool(name: string): boolean {
  return (NATIVE_ALL_TOOLS as readonly string[]).includes(name)
}

/** 当前平台可用的原生工具全集（powershell 仅 Windows 原生进程暴露） */
export function nativeToolUniverse(platform: NodeJS.Platform = process.platform): string[] {
  return [...NATIVE_READ_TOOLS, ...NATIVE_WRITE_EXEC_TOOLS.filter(name => name !== 'powershell' || platform === 'win32')]
}

/**
 * 原生工具白名单：
 *  - 无工作区 → 不暴露任何原生工具（fail-closed）；
 *  - nativeTools 缺省/null → 完整工具集（读写/编辑/检索/bash，Windows 含 powershell）；
 *  - 显式数组 → 仅保留已知且平台可用的工具（[] = 显式关闭原生工具）；
 *  - 非数组/未知名称 → 忽略（fail-closed）。
 */
export function resolveNativeToolNames(
  config: { nativeTools?: unknown, cwd?: unknown },
  platform: NodeJS.Platform = process.platform,
): string[] {
  if (!config.cwd) return []
  const allowed = nativeToolUniverse(platform)
  if (config.nativeTools === undefined || config.nativeTools === null) return allowed
  if (!Array.isArray(config.nativeTools)) return []
  const requested = config.nativeTools.filter((x): x is string => typeof x === 'string')
  return [...new Set(requested.filter(name => allowed.includes(name)))]
}

export function buildHostToolDefs(agentId: string, role: 'lead' | 'worker', channelId?: string): PiKernelHostToolDef[] {
  const defs = hostToolsForAgent(agentId, role, channelId)
  return defs.map(def => ({
    name: def.name,
    label: def.label ?? def.name,
    description: def.description,
    parameters: def.parameters,
  }))
}

/** 目标路径是否位于任一允许根内（Windows 大小写不敏感；符号链接按解析后路径判断）。
 * 相对目标按首个允许根解析 —— 与内核原生工具以 cwd=input.cwd 解析的语义一致，
 * 不能落到进程 cwd（config.cwd ≠ 进程 cwd 时会算错基准）。 */
export function isPathInside(roots: string[], target: string): boolean {
  if (!target) return false
  const norm = (p: string): string => {
    const r = resolve(p)
    return process.platform === 'win32' ? r.toLowerCase() : r
  }
  const base = roots[0] ? resolve(roots[0]) : process.cwd()
  const t = norm(isAbsolute(target) ? target : resolve(base, target))
  return roots.some((root) => {
    const r = norm(root)
    if (!r) return false
    return t === r || t.startsWith(r.endsWith('\\') || r.endsWith('/') ? r : r + (process.platform === 'win32' ? '\\' : '/'))
  })
}

function normForCompare(p: string): string {
  const r = resolve(p)
  return process.platform === 'win32' ? r.toLowerCase() : r
}

/** 解析最近存在祖先的真实路径，再接回不存在的尾段（写新文件时目标尚不存在） */
function realPathOf(path: string): string {
  const abs = resolve(path)
  let current = abs
  const tail: string[] = []
  for (let i = 0; i < 64; i += 1) {
    try {
      const real = realpathSync.native(current)
      return tail.length > 0 ? resolve(real, ...tail.reverse()) : real
    }
    catch {
      const parent = dirname(current)
      if (parent === current) return abs
      tail.push(basename(current))
      current = parent
    }
  }
  return abs
}

/**
 * 真实路径越界检查：先做词法检查，再用 realpath（最近存在祖先）拦住符号链接/junction 逃逸。
 * 相对目标仍按首个 root 解析（与 pi 原生工具 cwd 语义一致）。
 */
export function isPathInsideReal(roots: string[], target: string): boolean {
  if (!target || !isPathInside(roots, target)) return false
  const base = roots[0] ? resolve(roots[0]) : process.cwd()
  const absTarget = isAbsolute(target) ? target : resolve(base, target)
  const t = normForCompare(realPathOf(absTarget))
  return roots.some((root) => {
    const r = normForCompare(realPathOf(root))
    if (!r) return false
    return t === r || t.startsWith(r.endsWith('\\') || r.endsWith('/') ? r : r + (process.platform === 'win32' ? '\\' : '/'))
  })
}

/** 在跑实例表：插件工具热更的目标集（与 omp 的 liveAgents 同思路） */
interface LiveAwPiAgent { refreshPluginTools(): void }
const gLive = globalThis as typeof globalThis & { __awPiLiveAgents?: Set<LiveAwPiAgent> }
export function liveAwPiAgents(): Set<LiveAwPiAgent> {
  gLive.__awPiLiveAgents ??= new Set()
  return gLive.__awPiLiveAgents
}
onPluginToolsChange(() => {
  for (const agent of liveAwPiAgents()) agent.refreshPluginTools()
})

export abstract class AwPiAgentImplTools extends AwPiAgentImplLifecycle {
  /** 监督回合的活动根任务（Task 8 设置；非监督回合为 null） */
  protected activeRootTaskId: string | null = null

  protected workspaceRoots(): string[] {
    const roots: string[] = []
    if (typeof this.config.cwd === 'string' && this.config.cwd) roots.push(this.config.cwd)
    return roots
  }

  /** 只读根：工作区 + 已解析的技能目录（技能目录仅允许 read/grep/find/ls） */
  protected readableRoots(): string[] {
    return [...new Set([...this.workspaceRoots(), ...this.kernelSkillRoots])]
  }

  /** 工具面装配（测试可覆盖以避免 DB/插件全局依赖） */
  protected hostToolDefs(): PiKernelHostToolDef[] {
    return buildHostToolDefs(this.selfAgentId, this.identityRole(), this.channelId)
  }

  /**
   * 装配失败降级：hostToolsForAgent 可能抛业务错（如 AML_NOT_READY/DB 未就绪）。
   * 回合不应因此失败 —— 工具面降级为空，模型仍可对话，工具调用会在 dispatch 层 fail-closed。
   */
  protected safeHostToolDefs(): PiKernelHostToolDef[] {
    try {
      return this.hostToolDefs()
    }
    catch (err) {
      console.warn(`[aw-pi/${this.selfAgentId}] 工具面装配失败，本回合降级为空工具面: ${err instanceof Error ? err.message : String(err)}`)
      return []
    }
  }

  /**
   * 宿主重启后插件工具可能晚于内核创建：比较期望工具面与内核实际持有的
   * hostTools，发现新增/移除就重建内核（会话文件保留，下一回合继续）。
   * 只改 setActiveTools 不会把新工具定义送进内核，模型侧会得到 "not found"。
   */
  protected override async afterSessionEnsured(ctx: AgentRunContext): Promise<void> {
    if (!this.kernel) return
    const desired = new Set(this.safeHostToolDefs().map(def => def.name))
    const actual = this.kernelHostToolNames
    const same = desired.size === actual.size && [...desired].every(name => actual.has(name))
    if (same) return
    console.warn(`[aw-pi/${this.selfAgentId}] host 工具面变化，重建内核（${actual.size} → ${desired.size}）`)
    const kernel = this.kernel
    this.kernel = null
    this.kernelHostToolNames = new Set()
    this.syncingKernelTools = true
    try {
      kernel.dispose()
    }
    catch { /* 已释放的内核不影响重建 */ }
    try {
      await this.ensureSession(ctx)
    }
    finally {
      this.syncingKernelTools = false
    }
  }

  protected override buildKernelInput(ctx: AgentRunContext): PiKernelCreateInput {
    const base = super.buildKernelInput(ctx)
    return {
      ...base,
      hostTools: this.safeHostToolDefs(),
      nativeToolNames: resolveNativeToolNames(this.config),
      host: this.kernelHost(),
      // agentDir 恒为受管目录（§5.6 隔离）：不开放 config.agentDir 覆盖，
      // 成员配置不能把内核重定向到受管布局之外。
      agentDir: awPiAgentDir(),
      sessionDir: awPiSessionDirFor(this.selfAgentId),
    }
  }

  protected override kernelHost(): PiKernelHost {
    return {
      callTool: (name, args) => this.callHostTool(name, args),
      authorizeToolCall: (call: PiKernelToolCall) => this.authorizeToolCall(call),
      workspaceRoots: () => this.workspaceRoots(),
      readableRoots: () => this.readableRoots(),
    }
  }

  /** 工具权限门（Task 6 覆盖）；缺省放行非 host 工具 */
  protected async authorizeToolCall(_call: PiKernelToolCall): Promise<{ block: true, reason: string } | undefined> {
    return undefined
  }

  protected async callHostTool(toolName: string, args: Record<string, unknown>): Promise<{ text: string, isError?: boolean }> {
    const scope = this.currentTurnScope
    if (!scope) return { text: 'Harness 回合已结束，拒绝迟到的工具调用。', isError: true }
    if (!this.turnActive || scope !== this.currentTurnScope || scope.signal.aborted) {
      return { text: 'Harness 回合已结束，拒绝迟到的工具调用。', isError: true }
    }
    const auditFailure = ompAgentTeamAuditFailure()
    if (auditFailure) {
      return { text: `AgentTeam 工具事件采集失败，已阻止后续工具分发: ${auditFailure}`, isError: true }
    }
    if (toolName === 'dispatch_task' && this.identityRole() !== 'lead') {
      return { text: '拒绝:dispatch_task 仅对 lead 开放。', isError: true }
    }
    // R67 修复（与 omp-agent tools-steer 同口径）：lead 在普通任务回合中持有已验证的
    // currentTaskId（该任务即派发父任务），此前只认监督回合的 activeRootTaskId，导致
    // lead 处理任务时 dispatch_task 被「需要已验证的活动根任务」误拒，只能退回私信派工。
    const rootTaskId = this.activeRootTaskId ?? this.toolState.currentTaskId ?? undefined
    if (this.identityRole() === 'lead' && toolName === 'dispatch_task' && !rootTaskId) {
      return { text: '拒绝:dispatch_task 需要已验证的活动根任务；请在监督回合内派发。', isError: true }
    }
    try {
      return await this.dispatchTurnHostTool(toolName, args, scope, rootTaskId)
    }
    catch (err) {
      return { text: `工具执行异常(${toolName}): ${err instanceof Error ? err.message : String(err)}`, isError: true }
    }
  }

  /** 每回合开始前重建工具面（与 omp 的 per-turn 登记对齐；插件工具热更同路径） */
  protected prepareTurnTools(): void {
    const kernel = this.kernel
    if (!kernel) return
    const defs = this.safeHostToolDefs()
    // 内核只认识创建时下发的 hostTools；插件工具晚到时应由 afterSessionEnsured
    // 重建内核。重建前不要把未知工具名塞进 activeTools，否则模型会看到
    // "Tool ... not found" 而不是等下一回合拿到完整工具面。
    const known = this.kernelHostToolNames
    const names = [...defs.map(def => def.name).filter(name => known.has(name)), ...resolveNativeToolNames(this.config)]
    kernel.setActiveTools(names)
  }

  protected clearTurnTools(): void {
    /* 进程内不需要清理：作用域守卫已拒绝迟到的调用 */
  }

  override refreshPluginTools(): void {
    this.prepareTurnTools()
  }

  protected observeChannelMode(): ReturnType<typeof channelModeOf> {
    return channelModeOf(this.channelId)
  }
}
