import type { DatabaseSync } from 'node:sqlite'
import type { ChannelAgentRow } from '../../db/database'
import { agentPersonalizationOf, managerDbOrNull, personalizationInstructionsBlock } from './resolve'

/**
 * Per-agent personalization at wiring time (R33 agent settings).
 *
 * - agentInstructionsConfig: prompt config keys for `wireMember` (empty = nothing to append).
 *   低信任附加段：只追加，绝不替换 system/工业/项目 prompt 分节；异常由
 *   personalization-context.ts 兜底（按无指令继续装配）。
 * - withAgentMemoryPolicy: wraps the memory repo so the access mode reflects the agent's memory switch.
 *   关闭时恒为 disabled（不读不写，行保留）；开启/默认时原 repo 直通（零行为变化）。
 */

export function agentInstructionsConfig(db: DatabaseSync, member: ChannelAgentRow): Record<string, unknown> {
  const personalization = agentPersonalizationOf(db, member)
  if (!personalization.customInstructions.enabled) return {}
  const block = personalizationInstructionsBlock(personalization.customInstructions.text)
  return block ? { agentInstructions: block } : {}
}

export function withAgentMemoryPolicy<T extends object>(repo: T, member: ChannelAgentRow, db?: DatabaseSync | null): T {
  // 会话 clone 需要上溯基础成员的个性化：优先用装配链路注入的库（wireMember → personalizedMemoryRepo），
  // 未注入时按 per-agent.ts / dispatch.ts 的既有 globalThis 单例口径兜底。库不可用时按默认（memory 开启）处理。
  const personalization = agentPersonalizationOf(db ?? managerDbOrNull(), member)
  if (personalization.memory !== false) return repo
  return new Proxy(repo, {
    get(target, prop) {
      if (prop === 'memoryAccessMode') return () => 'disabled' as const
      const value = Reflect.get(target, prop, target)
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value
    },
  })
}
