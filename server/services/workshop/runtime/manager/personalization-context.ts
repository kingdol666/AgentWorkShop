/**
 * 个性化层装配入口：工作区自定义指令 + Agent 自定义指令，以及 Agent 记忆开关。
 *
 * 两类指令都是**低信任附加段**（用户偏好，不得覆盖系统规则、安全策略与授权边界），
 * 在会话级 runtime 覆盖之后最后追加；任一来源解析异常都不阻断成员装配。
 */
import type { DatabaseSync } from 'node:sqlite'
import type { ChannelAgentRow } from '../../db/database'
import { workspaceInstructionsConfig } from '../../sessions/workspace-instructions'
import { agentInstructionsConfig, withAgentMemoryPolicy } from '../../agents/personalization/runtime'
import { log } from './helpers'

export function resolvePersonalizationContext(
  db: DatabaseSync,
  member: ChannelAgentRow,
  session: { id: string, workspaceId?: string | null } | null | undefined,
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  try {
    Object.assign(out, workspaceInstructionsConfig(db, session))
  }
  catch (err) {
    log.warn(`工作区指令解析失败（按无指令继续）: ${err instanceof Error ? err.message : String(err)}`)
  }
  try {
    Object.assign(out, agentInstructionsConfig(db, member))
  }
  catch (err) {
    log.warn(`Agent 自定义指令解析失败（按无指令继续）: ${err instanceof Error ? err.message : String(err)}`)
  }
  return out
}

/** Agent 记忆开关在装配期生效：关闭时该实例的访问策略恒为 disabled（不读不写）。 */
export function personalizedMemoryRepo<T extends object>(repo: T, member: ChannelAgentRow, db: DatabaseSync): T {
  return withAgentMemoryPolicy(repo, member, db)
}
