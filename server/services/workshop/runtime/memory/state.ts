/**
 * AgentMemoryState —— 构造与向量索引 / 作用域判定
 * (拆分层,承 AgentMemoryContracts;方法体与原文件逐行一致)
 */
import { AgentMemoryContracts } from './contracts'
import type { AgentMemoryOptions, MemoryAccessMode, MemoryScope, ScopeContext } from './types'
import type { EmbeddingProvider } from '../embedding-provider'
import { getEmbeddingProvider } from '../embedding-provider'
import type { MemoryRepo } from '../../db/memory.repo'
import type { MemoryRow } from '../../db/database'
import { TEAM_AGENT_ID } from '../../db/memory.repo'

export abstract class AgentMemoryState extends AgentMemoryContracts {
  /** 显式注入的 provider（测试/特殊实例）；未注入时按进程级配置动态解析 */
  private embedderOverride: EmbeddingProvider | null
  /** 向量层一次性禁用（维度冲突/建表失败），避免每次调用都重试 */
  private vectorDisabled = false

  /**
   * 当前生效的向量 provider。
   *
   * 必须是动态解析（2026-11-28）：记忆中心"下载→启用"本地模型是 live 操作，而
   * AgentMemory 实例随 runtime 常驻。构造期快照会让已装配的 agent 永远持有旧
   * provider（实测：模型启用、回填成功，但召回仍纯 FTS）。
   */
  protected get embedder(): EmbeddingProvider | null {
    if (this.vectorDisabled) return null
    return this.embedderOverride ?? getEmbeddingProvider()
  }

  protected trustedScopeContext: ScopeContext

  constructor(
    protected repo: MemoryRepo,
    protected opts: AgentMemoryOptions,
  ) {
    super()
    this.embedderOverride = opts.embedder ?? null
    const channelScope = repo.channelScope(opts.channelId)
    this.trustedScopeContext = {
      lineId: opts.lineId ?? channelScope.lineId,
      productId: opts.productId ?? channelScope.productId,
    }
  }

  /** 向量层惰性初始化(vecReady 后 no-op;建表失败一次性禁用) */
  protected ensureVec(): void {
    if (this.repo.vecReady) return
    const dims = this.embedder?.dims()
    if (dims && !this.repo.vecInit(dims)) this.vectorDisabled = true
  }

  /**
   * scope 过滤：private 仅本人行；shared 仅本 channel 的 team 行；session 仅当前会话行；auto 双域。
   *
   * 说明（2026-11-26）：`memory-scopes.ts` 的规则表 + 双编译器是**新增档位（workspace/line/product/all）**
   * 与管理面列表的唯一口径；本方法保留原有四档的逐条语义（差分测试覆盖二者在四档上的等价性）。
   * 之所以不直接把此处换成表驱动：`private` 档历史上还要包含"可信 product/line 经验"
   * （见 tests/memory-private-channel-isolation），而表中该档限定 scopeKind=session|channel。
   */
  protected inScope(row: MemoryRow, scope: MemoryScope, sessionId?: string | null, scopeContext?: ScopeContext, automatic = false, asOf?: string | null, resolvedAccessMode?: MemoryAccessMode): boolean {
    // RSI(WP-A3):retired 经验不参与任何档位检索/注入(过期或劣化回滚后的行只保留审计价值)
    if (row.status === 'retired') return false
    // 批次 K：时序有效性（失效不删除；默认排除失效，asOf 回看历史）
    const at = asOf ? Date.parse(asOf) : Date.now()
    if (row.validFrom && Date.parse(row.validFrom) > at) return false
    if (row.validTo && Date.parse(row.validTo) <= at) return false
    // Memory Fabric 策略（批次 I）：disabled 不读；isolated 不读 workspace/line/product
    // resolvedAccessMode 由单次检索在循环外解析（2026-12-01）：旧实现每个候选行都重新
    // prepare+执行两条 SELECT，一次 recall 可放大到数百次查询；档位在一次检索内不会变。
    const accessMode = resolvedAccessMode ?? this.repo.memoryAccessMode(this.opts.channelId, sessionId === undefined ? this.opts.sessionId : sessionId)
    if (accessMode === 'disabled') return false
    if (accessMode === 'isolated' && row.scopeKind && ['line', 'product', 'global'].includes(row.scopeKind)) return false
    // 软删行：检索/注入/统计一律不可见（FTS 触发器对任意 UPDATE 都会重建索引，
    // 因此删除不能依赖物理清理，必须由读侧统一过滤）
    if (row.deletedAt) return false
    // Task 4:自动注入只认 validated + 已获准部署(canary/active)。candidate、shadow、
    // legacy-unverified(旧行回填)一律不进提示,堵住「未验证内容有资格入词」。
    if (automatic && row.kind === 'experience') {
      if (row.status !== 'validated') return false
      const deployment = this.repo.experienceDeployment(row.id)
      if (deployment !== 'active' && deployment !== 'canary') return false
    }
    if (row.kind === 'experience' && this.opts.industrialScopeEnabled !== true
      && (row.scopeKind === 'line' || row.scopeKind === 'product' || row.scopeKind === 'global')) return false
    if (row.kind === 'experience' && (row.scopeKind === 'line' || row.scopeKind === 'product')) {
      const trustedId = row.scopeKind === 'line' ? this.opts.lineId : this.opts.productId
      if (!trustedId || row.scopeKey !== trustedId) return false
      if (!automatic) {
        const requestedId = row.scopeKind === 'line' ? scopeContext?.lineId : scopeContext?.productId
        if (requestedId && requestedId !== trustedId) return false
      }
    }
    const isTeam = row.agentId === TEAM_AGENT_ID
    if (row.channelId !== this.opts.channelId) return false
    if (scope === 'session') {
      if (!sessionId) return false
      if (row.sessionId !== sessionId) return false
      return isTeam || row.agentId === this.opts.agentId
    }
    // An explicitly scoped search must not use another session's private rows.
    // null is a channel-only request; undefined preserves unscoped inspection.
    if (!automatic && !isTeam && row.sessionId && sessionId !== undefined && row.sessionId !== sessionId) return false
    // 批次 A：自动注入按会话隔离（当前会话 + 无会话归属的频道级行）
    if (automatic && scope === 'auto') {
      const sid = row.sessionId ?? ''
      if (sessionId ? (sid !== sessionId && sid !== '') : sid !== '') return false
    }
    return scope === 'auto'
      ? (isTeam || row.agentId === this.opts.agentId)
      : scope === 'shared'
        ? isTeam
        : row.agentId === this.opts.agentId
  }
}
