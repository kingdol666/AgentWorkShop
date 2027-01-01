/**
 * Host 工具分类的单一声明源(纯常量、零依赖)。
 * 权限面(permission-scope)与测试需在 nitro 之外导入本模块 ——
 * host-tool-bridge/catalog 从此处 re-export,保持既有导入路径兼容。
 */

/** 仅 lead 可见的工具名(dispatch/调度/团队管理面 + AML 模型治理面;worker 注册时剔除,压缩工具上下文) */
export const LEAD_ONLY_TOOL_NAMES = new Set([
  'submit_task',
  'dispatch_task',
  'supersede_task',
  'get_queue_overview',
  'read_channel_mail',
  'reassign_task',
  'update_task',
  'create_team_agent',
  'update_team_agent',
  'remove_team_agent',
  'aml_model_promote',
  'team_grant_nodes',
  'team_revoke_nodes',
])

/** 会话 Lead 克隆在频道内仍是 worker。仅会话内的任务编排和信箱按会话身份授权。 */
const SESSION_LEAD_TOOLS = new Set([
  'submit_task', 'dispatch_task', 'supersede_task', 'reassign_task', 'update_task', 'read_channel_mail',
])

export function memberToolRole(
  member: { role: string, sessionId?: string | null, sessionRole?: 'lead' | 'worker' | null },
  toolName: string,
): 'lead' | 'worker' {
  if (member.sessionId && member.sessionRole && SESSION_LEAD_TOOLS.has(toolName)) return member.sessionRole
  return member.role === 'lead' ? 'lead' : 'worker'
}

/** Hybrid Twin 的直接写入工具:权限面(permission-scope)与目录注入面(host-tool-bridge/catalog)fail-closed 同源于本集合;dispatch 分发层的同款守卫为并行在飞改动,待其收敛后接入(勿在此重复第三份清单)。 */
export const HYBRID_TWIN_DIRECT_WRITE_TOOL_NAMES = new Set([
  'dcw_control',
  'param_control',
  'dcw_rollback',
  'recipe_create',
  'recipe_update',
  'recipe_rollback',
  'recipe_trial',
  'recipe_apply',
])

/**
 * 观察模式(executionMode=observe)的拒绝面 = 8 个直写族 ∪ 治理写 ∪ 整包方案 ∪ 启停线。
 * 由 HYBRID_TWIN_DIRECT_WRITE_TOOL_NAMES 派生,不再各层手抄(历史上有过注入/执行分裂)。
 */
export const OBSERVE_BLOCKED_TOOL_NAMES: ReadonlySet<string> = new Set([
  ...HYBRID_TWIN_DIRECT_WRITE_TOOL_NAMES,
  'optimization_explore',
  'recipe_propose',
  'line_start',
  'line_stop',
  'team_grant_nodes',
])

// Agent tokens cannot prove task ownership in this turn or authorize membership and node grants.
const TOKEN_PROVENANCE_AUTHORIZATION_TOOLS: ReadonlySet<string> = new Set([
  'report_progress',
  'complete_task',
  'team_grant_nodes',
  'team_revoke_nodes',
  'dispatch_task',
  'supersede_task',
  'create_team_agent',
  'update_team_agent',
  'remove_team_agent',
])

/** Agent tokens identify an agent, not an authorized turn; built-ins take precedence over plugins. */
export function allowedWithoutTurnProvenance(name: string, isBuiltin: boolean, plugin?: { riskClass?: unknown }): boolean {
  if (OBSERVE_BLOCKED_TOOL_NAMES.has(name) || TOKEN_PROVENANCE_AUTHORIZATION_TOOLS.has(name)) return false
  return isBuiltin || !plugin || plugin.riskClass === 'read'
}

/** MES 数据集工具(只读面:点位目录/历史取数/数据集读取与清单)。
 *  不落 HIGH_RISK、不写 PLC —— fetch 只写 CSV 数据集文件(护栏在 mes-controller 代码级:
 *  绑线授权/窗口≤7天/行数≤5000/频次限流);权限面与目录注入面可同源引用本集合。 */
export const MES_READ_TOOL_NAMES = new Set([
  'mes_catalog',
  'mes_fetch',
  'mes_export',
  'mes_dataset_read',
  'mes_datasets',
])

/** 定时任务变更族(R33 Stream D2;schedule_list 只读不入此集)。
 *  非产线物理写,但属「改动频道自治行为」的变更面:工具策略降级(WP7)时与写族同口径
 *  fail-closed(策略不可判定即拒绝),删除另需 HITL 审批。 */
export const SCHEDULE_MUTATION_TOOL_NAMES: ReadonlySet<string> = new Set([
  'schedule_create',
  'schedule_update',
  'schedule_pause',
  'schedule_resume',
  'schedule_run_now',
  'schedule_delete',
])
