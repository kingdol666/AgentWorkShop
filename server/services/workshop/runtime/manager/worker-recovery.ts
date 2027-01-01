import type { DatabaseSync } from 'node:sqlite'
import type { ChannelAgentRow } from '../../db/database'
import { prefabAllowsTool, resolveRuntimeForMember } from '../../agent-prefabs/runtime'
import { agentPersonalizationToolGate } from '../../agents/personalization/resolve'
import { channelToolGate, getPolicySnapshot, isChannelToolEnabled } from '../../tools/policy'

/** 只诊断能力，不授予权限。执行仍经原生/MCP 共用的逐工具校验。 */
export function recoveryBlocker(db: DatabaseSync, lead: ChannelAgentRow): string | undefined {
  try {
    const policy = getPolicySnapshot(lead.channelId)
    if (!policy.stale) {
      const { resolution } = resolveRuntimeForMember(db, lead)
      const missing = ['dispatch_task', 'supersede_task'].filter(name =>
        !isChannelToolEnabled(policy, name) || channelToolGate(lead.channelId, name).blocked
        || !prefabAllowsTool(resolution, name) || agentPersonalizationToolGate(db, lead, name))
      if (!missing.length) return
      return `当前 Lead 缺少 ${missing.join('、')}。请管理员核对频道工具、成员和 AgentPrefab 权限。`
    }
  }
  catch { /* 能力不可判定时保留正常派发，不承诺自动恢复。 */ }
  return '无法核验 Lead 的失败恢复工具，请管理员核对频道工具策略。'
}

export const RECOVERY_BRIEF = '指定成员的子任务失败后，先核对文件及已执行的操作。需要补做时，在剩余预算内用 dispatch_task 向同一成员派发一份针对性修订。取得新任务 ID 后用 supersede_task(task_id=失败任务 ID, replacement_task_id=新任务 ID) 明确关联，再等新任务交付。不要改标题重复派工，私信不能替代正式交付。'
