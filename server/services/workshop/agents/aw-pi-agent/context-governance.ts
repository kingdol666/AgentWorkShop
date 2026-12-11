/**
 * AwPiAgentImplContext —— 上下文治理（主动压缩 + 用量面 + 摘要落库）。
 *
 * 阈值语义与 omp 一致，复用 `ompSettings()` 的 compact_* 四项（不新增设置键）；
 * 每 agent 可用 `contextCompact` 覆盖（仅 aw-pi 读取，便于灰度与测试）。
 * 压缩发生在回合间隙（内核不流式时）；失败一律放行，不阻断业务回合。
 */
import type { AgentContextStats } from '../../types/task'
import { AppError } from '../../../../utils/errors'
import { renderPrompt } from '../../prompts/loader'
import { ompSettings } from '../../settings'
import { AwPiAgentImplPermission } from './permission'
import type { PiKernelUsage } from './types'

/** 压缩 LLM 调用的硬上限（毫秒）；测试可用 AW_PI_COMPACT_TIMEOUT_MS 缩短。 */
function compactTimeoutMs(): number {
  const v = Number(process.env.AW_PI_COMPACT_TIMEOUT_MS)
  return Number.isFinite(v) && v > 0 ? v : 90_000
}

interface CompactOverride {
  enabled?: boolean
  threshold?: number
  minIntervalMs?: number
}

export abstract class AwPiAgentImplContext extends AwPiAgentImplPermission {
  protected lastCompactAt = 0
  protected lastHarvestKey = ''
  protected lastHarvestAt = 0

  protected contextOverride(): CompactOverride {
    const raw = (this.config as { contextCompact?: unknown }).contextCompact
    return raw && typeof raw === 'object' ? raw as CompactOverride : {}
  }

  protected compactEnabled(): boolean {
    const o = this.contextOverride()
    if (typeof o.enabled === 'boolean') return o.enabled
    return ompSettings().compact_enabled !== false
  }

  protected compactThreshold(): number {
    const o = this.contextOverride()
    if (typeof o.threshold === 'number' && o.threshold > 0 && o.threshold <= 1) return o.threshold
    const v = Number(ompSettings().compact_threshold)
    return Number.isFinite(v) && v > 0 ? v : 0.7
  }

  protected compactMinIntervalMs(): number {
    const o = this.contextOverride()
    if (typeof o.minIntervalMs === 'number' && o.minIntervalMs >= 0) return o.minIntervalMs
    const v = Number(ompSettings().compact_min_interval_ms)
    return Number.isFinite(v) && v >= 0 ? v : 300_000
  }

  getContextStats(): AgentContextStats | null {
    const usage: PiKernelUsage | null = this.kernel?.getContextUsage() ?? this.lastUsage
    if (!usage) return null
    const used = typeof usage.tokens === 'number' ? usage.tokens : 0
    const window = usage.contextWindow
    return {
      usedTokens: used,
      contextWindow: window,
      percent: usage.percent ?? (window > 0 ? Math.min(1, used / window) : null),
      compacting: this.compacting,
    }
  }

  canCompactContext(): boolean {
    return this.compactEnabled()
  }

  async compactContext(): Promise<void> {
    if (!this.canCompactContext()) throw new AppError(409, 'CONTEXT_COMPACT_UNSUPPORTED', '当前引擎未启用手动压缩')
    const kernel = this.kernel
    if (!kernel) throw new AppError(409, 'CONTEXT_UNAVAILABLE', '引擎尚未建立会话')
    if (kernel.isStreaming || kernel.isCompacting || this.compacting) {
      throw new AppError(409, 'CONTEXT_BUSY', '引擎仍在执行或压缩')
    }
    try {
      const applied = await this.performCompaction(kernel, 'manual')
      if (!applied) throw new AppError(409, 'CONTEXT_COMPACT_NOOP', '引擎没有生成压缩结果')
    }
    catch (err) {
      if (err instanceof Error && /^(Already compacted|Nothing to compact)/i.test(err.message)) {
        throw new AppError(409, 'CONTEXT_COMPACT_NOOP', '会话已经压缩或内容不足')
      }
      throw err
    }
  }

  /** Automatic compaction applies thresholds and never fails the surrounding turn. */
  protected async contextGate(reason: string): Promise<void> {
    if (!this.compactEnabled() || this.compacting) return
    const kernel = this.kernel
    if (!kernel || kernel.isStreaming || kernel.isCompacting) return
    const usage = kernel.getContextUsage()
    const percent = usage?.percent ?? (usage && usage.contextWindow > 0 && typeof usage.tokens === 'number'
      ? Math.min(1, usage.tokens / usage.contextWindow)
      : null)
    if (percent === null || percent < this.compactThreshold()) return
    if (Date.now() - this.lastCompactAt < this.compactMinIntervalMs()) return
    try {
      await this.performCompaction(kernel, reason, usage?.tokens ?? undefined)
    }
    catch (err) {
      console.warn(`[aw-pi/${this.selfAgentId}] 上下文压缩失败(放行): ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  private async performCompaction(kernel: NonNullable<typeof this.kernel>, reason: string, tokensBefore?: number): Promise<boolean> {
    this.compacting = true
    let compactTimer: ReturnType<typeof setTimeout> | undefined
    try {
      // Bound the lock even if the upstream compaction call stops responding.
      const timeoutMs = compactTimeoutMs()
      const timeout = new Promise<never>((_, reject) => {
        compactTimer = setTimeout(() => {
          kernel.abortCompaction?.()
          reject(new AppError(504, 'CONTEXT_COMPACT_TIMEOUT', `压缩超过 ${timeoutMs}ms 未返回`))
        }, timeoutMs)
        compactTimer.unref?.()
      })
      const result = await Promise.race([kernel.compact(this.compactionHints()), timeout])
      if (result?.summary) {
        await this.harvestCompaction(result.summary, result.tokensBefore ?? tokensBefore, result.tokensAfter, reason)
      }
      return result !== null
    }
    finally {
      if (compactTimer) clearTimeout(compactTimer)
      this.compacting = false
      this.lastCompactAt = Date.now()
      this.lastUsage = kernel.getContextUsage() ?? this.lastUsage
    }
  }

  protected compactionHints(): string | undefined {
    try {
      return renderPrompt('compaction-hints') || undefined
    }
    catch {
      return undefined
    }
  }

  /** 摘要落平台记忆（与 omp 的 harvest 同一目的地；同 key 60s 去重） */
  protected async harvestCompaction(
    summary: string,
    tokensBefore?: number,
    tokensAfter?: number,
    reason?: string,
  ): Promise<void> {
    const text = summary.trim()
    if (!text) return
    const key = text.slice(0, 120)
    if (key === this.lastHarvestKey && Date.now() - this.lastHarvestAt < 60_000) return
    try {
      await this.workspace?.recordSessionMemory?.({
        summary: text,
        tokensBefore,
        tokensAfter,
        reason,
        sessionId: this.toolState.sessionId,
      })
      this.lastHarvestKey = key
      this.lastHarvestAt = Date.now()
    }
    catch (err) {
      console.warn(`[aw-pi/${this.selfAgentId}] 压缩摘要落库失败(放行): ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  /** 回合落定后的后台钩子（运行时仅在信箱为空时调用）；永不抛出 */
  async onTurnSettled(): Promise<void> {
    try {
      await this.contextGate('post-settle')
    }
    catch { /* 永不抛出 */ }
  }
}
