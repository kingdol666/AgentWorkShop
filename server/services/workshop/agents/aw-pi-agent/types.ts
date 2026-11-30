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
import type { AgentInfo } from '../agent-interface'

/** 配置面：只被 aw-pi 读取；写/执行类原生工具在 v1 不可由配置开启（见 spec §5.14） */
export interface AwPiAgentConfig {
  provider?: string
  model?: string
  /** 统一 effort 入口；写入原生 thinkingLevel */
  effort?: string
  thinkingLevel?: string
  /** per-agent 模型密钥；缺失时不回落操作员密钥（自定义凭据存储切断） */
  apiKey?: string
  /** v1 只接受只读四件（read/grep/find/ls）的子集；写/执行类被忽略 */
  nativeTools?: string[]
  /** 仅当显式允许时才登记 HITL 审批；v1 恒按 'never' 处理（保留键，不做行为） */
  nativeApproval?: 'never' | 'writes' | 'always'
  promptTimeoutMs?: number
  /** 受管配置目录（<configRoot>/harness/aw-pi）；缺省由 kernel/paths 解析 */
  agentDir?: string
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

/** 内核回调宿主的面：工具执行、权限裁决与工作区根 */
export interface PiKernelHost {
  callTool(name: string, args: Record<string, unknown>): Promise<{ text: string, isError?: boolean }>
  authorizeToolCall(call: PiKernelToolCall): Promise<{ block: true, reason: string } | undefined>
  workspaceRoots(): string[]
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
}

/** pi 的 thinking 档位，作为 aw-pi 的 effort 取值 */
export const AWPI_EFFORT_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'] as const

export type AwPiIdentity = Pick<AgentInfo, 'id' | 'name' | 'role' | 'channelId'>
