/**
 * aw-pi 适配器的类型面。
 *
 * 原则：适配器只依赖本文件的窄接口 `PiKernelPort`，对 pi 的所有 import 收敛在
 * `kernel/`；因此单测用 `createFakePiKernel()` 驱动，真内核只在 kernel/ 与 e2e 里出现。
 *
 * `PiKernelEvent` 刻意复用 omp 适配器的事件形状：工具审计与监督历史两个纯函数
 * 读取的字段（toolCallId/toolName/args/result/isError）与 pi 1.7.0 的同名，
 * 复用即可，无需为 aw-pi 另造一套。
 */
import type { AgentSessionEvent } from '../adapters/omp-rpc-client/types'

/** 配置面：只被 aw-pi 读取；原生工具受工作区根与密钥净化约束 */
export interface AwPiAgentConfig {
  provider?: string
  model?: string
  /** 统一 effort 入口；写入原生 thinkingLevel */
  effort?: string
  thinkingLevel?: string
  /** per-agent 模型密钥；缺失时不回落操作员密钥（自定义凭据存储切断） */
  apiKey?: string
  /**
   * 原生工具白名单。缺省 = 完整工具集（read/grep/find/ls/edit/write/bash，Windows 含 powershell）；
   * 显式 [] = 关闭原生工具；未知/不可用名称一律忽略（fail-closed）。
   */
  nativeTools?: string[]
  /** 原生审批策略：缺省 'never'（工作区内原生写/执行直接放行）；当前版本保留键，不登记 HITL */
  nativeApproval?: 'never' | 'writes' | 'always'
  promptTimeoutMs?: number
  superviseTimeoutMs?: number
  superviseWatchdogMs?: number
  superviseHardTimeoutMs?: number
  systemPromptPrefix?: string
  scenarioPrompt?: string
  prefabPrompt?: string
  runtimePrompt?: string
  cwd?: string
  agentId?: string
  name?: string
  role?: 'lead' | 'worker'
  channelId?: string
  token?: string
  [key: string]: unknown
}

export type PiKernelEvent = AgentSessionEvent

export interface PiKernelHostToolDef {
  name: string
  label?: string
  description: string
  parameters: Record<string, unknown>
}

export interface PiKernelSkill {
  name: string
  description: string
  filePath: string
  baseDir: string
  /** 用于检测同名同路径的技能正文变更，不下发给模型。 */
  contentHash?: string
  /** 技能来源（builtin/managed/global/configured）；仅用于 pi sourceInfo 诊断 */
  source?: 'builtin' | 'managed' | 'global' | 'configured'
}

export interface PiKernelUsage {
  tokens: number | null
  contextWindow: number
  percent: number | null
}

export interface PiKernelAssistant {
  text: string
  stopReason?: string
  errorMessage?: string
  errorStatus?: number
}

export interface PiKernelCompaction {
  summary?: string
  tokensBefore?: number
  tokensAfter?: number
}

export interface PiKernelToolCall {
  toolName: string
  input: Record<string, unknown>
}

/** 内核回调宿主的面：工具执行、权限裁决、工作区根与只读根（工作区 + 技能目录） */
export interface PiKernelHost {
  callTool(name: string, args: Record<string, unknown>): Promise<{ text: string, isError?: boolean }>
  authorizeToolCall(call: PiKernelToolCall): Promise<{ block: true, reason: string } | undefined>
  workspaceRoots(): string[]
  /** 只读允许根（原生 read/grep/find/ls 可访问）；缺省回落到 workspaceRoots */
  readableRoots?(): string[]
}

export interface PiKernelCreateInput {
  agentDir: string
  cwd: string
  systemPrompt: string
  hostTools: PiKernelHostToolDef[]
  nativeToolNames: string[]
  skills: PiKernelSkill[]
  model: { provider: string, id: string } | null
  thinkingLevel: string | null
  apiKey?: string
  resumeFile?: string
  /** 持久化时的会话目录（Task 12 由 paths 解析；缺省随 agentDir） */
  sessionDir?: string
  persist: boolean
  host: PiKernelHost
}

/** 适配器唯一依赖的内核面（真实现见 kernel/session.ts） */
export interface PiKernelPort {
  readonly sessionId: string
  readonly sessionFile: string | undefined
  readonly isStreaming: boolean
  readonly isCompacting?: boolean
  abortCompaction?(): void
  subscribe(listener: (event: PiKernelEvent) => void): () => void
  prompt(text: string, signal?: AbortSignal): Promise<void>
  steer(text: string): Promise<'queued' | 'handled'>
  abort(): Promise<void>
  setActiveTools(names: string[]): void
  getActiveToolNames(): string[]
  getContextUsage(): PiKernelUsage | null
  compact(hints?: string): Promise<PiKernelCompaction | null>
  lastAssistant(): PiKernelAssistant | null
  dispose(): void
}

export type PiKernelFactory = (input: PiKernelCreateInput) => Promise<PiKernelPort>

/** 测试注入点：缺省时生命周期层用 kernel/session.ts 的真工厂 */
export interface AwPiAgentDeps {
  kernelFactory?: PiKernelFactory
  /** 技能解析注入点（测试用）；缺省走平台技能目录（受控 + 受管/内置/全局门控） */
  skillResolver?: () => Promise<{ skills: PiKernelSkill[], roots: string[] }>
}

/** pi 的 thinking 档位，作为 aw-pi 的 effort 取值 */
export const AWPI_EFFORT_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'] as const
