/**
 * AwPiAgentImplCore —— 字段、身份与公共能力面（harnessId / configRecord / session id）。
 *
 * 与 omp 适配器同构：身份在构造期注入（factory 传 agentId/name/role/channelId），
 * init() 不是运行时必经路径。内核在首个回合惰性创建（构造期零副作用）。
 */
import { BaseAgentImpl, type BaseAgentConfigView, type BaseAgentIdentity } from '../base-agent'
import type { AgentInfo } from '../agent-interface'
import { createRosterCache } from '../prompt-builder'
import type { AwPiAgentConfig, AwPiAgentDeps, PiKernelPort, PiKernelUsage } from './types'

export interface AwPiCoreFields {
  kernel: PiKernelPort | null
  kernelStarting: Promise<void> | null
  turnActive: boolean
  streaming: boolean
  harnessRestartReason: string | null
  lastUsage: PiKernelUsage | null
  compacting: boolean
}

export abstract class AwPiAgentImplCore extends BaseAgentImpl {
  protected readonly config: AwPiAgentConfig
  protected readonly deps: AwPiAgentDeps

  protected kernel: PiKernelPort | null = null
  protected kernelStarting: Promise<void> | null = null
  /** 当前内核解析到的技能只读根（供权限门放行 read/grep/find/ls） */
  protected kernelSkillRoots: string[] = []
  protected turnActive = false
  protected streaming = false
  /** 当前回合中尚未收到 tool_execution_end 的工具调用数（异常重建时用于清理断尾调用） */
  protected toolCallsInFlight = 0
  protected harnessRestartReason: string | null = null
  protected lastUsage: PiKernelUsage | null = null
  protected compacting = false

  protected constructor(config: Record<string, unknown> = {}, deps: AwPiAgentDeps = {}) {
    super({
      agentId: typeof config.agentId === 'string' ? config.agentId : '',
      name: typeof config.name === 'string' ? config.name : undefined,
      role: config.role === 'lead' ? 'lead' : 'worker',
      sessionRole: config.sessionRole === 'lead' ? 'lead' : config.sessionRole === 'worker' ? 'worker' : null,
      channelId: typeof config.channelId === 'string' ? config.channelId : '',
    } satisfies BaseAgentIdentity)
    this.config = config as AwPiAgentConfig
    this.deps = deps
    // effort 统一入口（频道默认 LLM 注入 config.effort）→ pi 原生 thinkingLevel
    if (!this.config.thinkingLevel && typeof config.effort === 'string' && config.effort) {
      this.config.thinkingLevel = config.effort
    }
    this.selfAgentId = this.config.agentId ?? ''
    this.agentName = this.config.name ?? 'agent'
    this.agentRole = this.config.role ?? 'worker'
    this.channelId = this.config.channelId ?? ''
    this.bridgeCtx.identity = {
      agentId: this.selfAgentId,
      channelId: this.channelId,
      role: this.agentRole,
      name: this.agentName,
      harness: this.harnessId,
    }
    this.roster = createRosterCache({
      selfAgentId: this.selfAgentId,
      listAgents: () => this.workspace!.listAgents(),
    })
  }

  protected get harnessId(): string {
    return 'aw-pi'
  }

  protected configRecord(): BaseAgentConfigView {
    return this.config
  }

  override async init(input: { agent: AgentInfo, channelId: string }): Promise<void> {
    this.channelId = input.channelId
    this.agentName = input.agent.name
    this.agentRole = input.agent.role
    this.selfAgentId = input.agent.id
    this.bridgeCtx.identity = {
      agentId: this.selfAgentId,
      channelId: this.channelId,
      role: this.agentRole,
      name: this.agentName,
      harness: this.harnessId,
    }
    this.roster = createRosterCache({
      selfAgentId: this.selfAgentId,
      listAgents: () => this.workspace!.listAgents(),
    })
  }

  getSessionId(): string | null {
    return this.kernel?.sessionId ?? null
  }

  getProcessInfo(): null {
    return null
  }

  takeHarnessRestartReason(): string | null {
    const reason = this.harnessRestartReason
    this.harnessRestartReason = null
    return reason
  }

  /** 进程内引擎无 OS 级进程可校准（内核会话由回合停滞看门狗负责重建） */
  reconcileProcess(): void {}
}
