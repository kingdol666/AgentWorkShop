/**
 * 定时任务工具族(schedule_create / schedule_list / schedule_update / schedule_pause /
 * schedule_resume / schedule_run_now / schedule_delete)—— R33 Stream D2。
 *
 * 授权模型(契约硬要求):
 * - 人类请求方一律由服务端从**本轮可信上下文**解析(execution scope → 发起回合的信箱
 *   消息 actor_user_id),绝不采信工具参数里的任何用户/owner 字段;
 * - 变更权与既有管理面完全同口径(requireOwned:channel 属主;admin 不越权),
 *   非属主得到解释性错误且零变更;
 * - scheduleId 必须属于当前频道(跨频道 id 一律拒绝);
 * - 创建、改写「跑什么 / 何时跑」与删除走人工审批(与 kb_agent 入库同源的审批服务):
 *   属主校验先于弹卡,超时或拒绝 = 零变更;暂停/恢复/立即执行/仅改名不改变已批准的定义,不设审批。
 *
 * 输出 WS-0 口径:首行 `status=…`,输出有界(列表 ≤ 20 行)。
 */
import { AppError } from '../../../../../utils/errors'
import { userRepository } from '../../../../../repositories/user.repository'
import { currentExecutionScope } from '../../execution-scope'
import { getToolApprovals } from '../../tool-approvals'
import { SCHEDULE_HITL_TITLES } from '../../hitl-registry'
import { validatePlanAndComputeFirstRun } from '../../../runtime/schedule-runtime'
import type { HostToolResult } from '../types'
import type { ActingUser, ScheduleView } from '../../../runtime/manager/types'
import type { AgentChannelManager } from '../../../runtime/manager'

/** 列表输出上限(工具结果有界;超出提示走控制台查看) */
const LIST_OUTPUT_CAP = 20

function managerOf(): AgentChannelManager {
  const manager = globalThis.__workshopManager
  if (!manager) throw new AppError(503, 'WORKSHOP_NOT_READY', 'workshop 尚未初始化')
  return manager
}

/**
 * 本轮人类请求方(execution scope → 源信箱消息 actor_user_id)。
 * 返回 null = 不可信来源(REST 直调/自动化回合无源消息):一律拒绝,不给任何授权面。
 */
function requesterFromTurn(): ActingUser | null {
  const sourceMessageId = currentExecutionScope()?.sourceMessageId
  if (!sourceMessageId) return null
  let actorUserId: string | null | undefined
  try {
    const row = managerOf().deps.db
      .prepare('SELECT actor_user_id AS actorUserId FROM messages WHERE id = ?')
      .get(sourceMessageId) as { actorUserId: string | null } | undefined
    actorUserId = row?.actorUserId ?? null
  }
  catch {
    return null
  }
  if (!actorUserId) return null
  // 角色只影响可见性口径(与管理面一致);授权本体是 requireOwned 的属主比对
  let role = 'user'
  try {
    role = userRepository.findById(actorUserId)?.role ?? 'user'
  }
  catch {
    // 测试脚手架无全局用户库 → 按 user 处理(最保守)
  }
  return { id: actorUserId, role }
}

/** 把 AppError/未知异常收敛为面向 Agent 的有界错误文本(status=error 首行) */
function toolError(err: unknown): HostToolResult {
  const message = err instanceof AppError
    ? `${err.message}(${err.code})`
    : err instanceof Error ? err.message : String(err)
  return { text: `status=error\n${message.slice(0, 400)}`, isError: true }
}

/** 当前频道 + 可信请求方三元组(全部工具共用的前置) */
function requireChannelContext(channelId: string): { manager: AgentChannelManager, requester: ActingUser } {
  const manager = managerOf()
  const requester = requesterFromTurn()
  if (!requester) {
    throw new AppError(403, 'REQUESTER_UNRESOLVED', '定时任务工具只能由人类在会话中发起:服务端无法从本轮上下文解析发起人,已拒绝执行')
  }
  if (!channelId) throw new AppError(400, 'BAD_REQUEST', '当前上下文缺少频道,无法定位定时任务面')
  return { manager, requester }
}

/** 计划必须属于当前频道(跨频道 id 拒绝;不泄露他频道计划的存在性之外的任何信息) */
function requireScheduleInChannel(manager: AgentChannelManager, requester: ActingUser, channelId: string, scheduleId: string): ScheduleView {
  const view = manager.getScheduleForUser(scheduleId, requester)
  if (view.channelId !== channelId) {
    throw new AppError(403, 'SCHEDULE_CHANNEL_MISMATCH', `定时任务 ${scheduleId} 不属于当前频道,拒绝在其它频道操作`)
  }
  return view
}

function str(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined
  const s = String(v).trim()
  return s === '' ? undefined : s
}

/** 触发计划参数(工具参数 → 管理面输入;非法值当场报错,不静默丢弃) */
function planArgsOf(args: Record<string, unknown>): {
  mode?: 'interval' | 'daily' | 'once'
  intervalMs?: number
  dailyTime?: string
  runAt?: string
} {
  const mode = str(args.mode)
  const out: ReturnType<typeof planArgsOf> = {}
  if (mode !== undefined) {
    if (mode !== 'interval' && mode !== 'daily' && mode !== 'once') {
      throw new AppError(400, 'BAD_REQUEST', `mode 只支持 interval/daily/once(当前 ${mode})`)
    }
    out.mode = mode
  }
  if (args.intervalMs !== undefined && args.intervalMs !== null) {
    const n = Number(args.intervalMs)
    if (!Number.isFinite(n)) throw new AppError(400, 'BAD_REQUEST', 'intervalMs 须为毫秒数字')
    out.intervalMs = n
  }
  const dailyTime = str(args.dailyTime)
  if (dailyTime !== undefined) out.dailyTime = dailyTime
  const runAt = str(args.runAt)
  if (runAt !== undefined) {
    if (Number.isNaN(Date.parse(runAt))) throw new AppError(400, 'BAD_REQUEST', 'runAt 须为合法 ISO 时间戳')
    out.runAt = new Date(Date.parse(runAt)).toISOString()
  }
  return out
}

/** 计划行 → 有界单行(工具输出不 dump 全量字段) */
function scheduleLine(view: ScheduleView): string {
  const trigger = view.mode === 'once'
    ? `runAt=${view.runAt}`
    : view.mode === 'daily' ? `dailyTime=${view.dailyTime}` : `intervalMs=${view.intervalMs}`
  return `  ${view.id} (${view.name}, mode=${view.mode}, ${trigger}, enabled=${view.enabled}, state=${view.state}, nextRunAt=${view.nextRunAt ?? '-'}, lastRunAt=${view.lastRunAt ?? '-'})`
}

/** 触发方式的人话描述(审批卡与工具回执共用) */
function triggerText(plan: { mode: 'interval' | 'daily' | 'once', intervalMs?: number, dailyTime?: string, runAt?: string }): string {
  if (plan.mode === 'once') return `一次性,触发于 ${plan.runAt || '-'}`
  if (plan.mode === 'daily') return `每日 ${plan.dailyTime || '-'}`
  const intervalMs = plan.intervalMs ?? 0
  return intervalMs % 60_000 === 0 ? `每 ${intervalMs / 60_000} 分钟` : `每 ${intervalMs} 毫秒`
}

function scheduleDefinition(view: ScheduleView) {
  const { title, description, mode, intervalMs, dailyTime, runAt } = view
  return { title, description, mode, intervalMs, dailyTime, runAt }
}

function assertScheduleDefinitionUnchanged(before: ReturnType<typeof scheduleDefinition> & { name?: string }, latest: ScheduleView): void {
  // A scheduler tick may change runtime state while the owner reviews the request.
  if (Object.entries(before).some(([key, value]) => latest[key as keyof typeof before] !== value)) {
    throw new AppError(409, 'SCHEDULE_DEFINITION_CHANGED', '审批期间任务定义已变更,请重新发起审批')
  }
}

/**
 * 属主前置校验:授权在先、人工审批在后。非属主(含仅可见的成员与 admin)在弹卡之前就被拒绝,
 * 不能凭一句对话占用属主的一次人工审批;变更权口径与管理面完全一致(requireOwned)。
 */
function requireOwnerBeforeApproval(manager: AgentChannelManager, requester: ActingUser, channelId: string, scheduleId?: string): void {
  const channel = manager.getChannelForUser(channelId, requester.id)
  manager.requireOwned(channel.ownerUserId, requester.id, 'channel')
  if (scheduleId) manager.requireOwned(manager.getScheduleForUser(scheduleId, requester).ownerUserId, requester.id, '定时任务')
}

// HITL detail 可滚动显示全文。超出审阅上限或不可安全显示的说明不弹卡。
const APPROVAL_DESCRIPTION_MAX = 4000
const APPROVAL_TITLE_MAX = 4000

function isReviewableText(text: string, max: number): boolean {
  return text.length <= max && text.isWellFormed()
    // 保留换行和缩进,拒绝不可见控制字符(包括 NUL 和改变视觉顺序的双向控制符)。
    && !/[\p{Cc}\p{Bidi_Control}]/u.test(text.replace(/[\t\r\n]/g, ''))
}

function isReviewableDescription(text: string): boolean {
  return isReviewableText(text, APPROVAL_DESCRIPTION_MAX)
}

function approvalDescription(text: string): string {
  if (!isReviewableDescription(text)) {
    throw new AppError(400, 'SCHEDULE_DESCRIPTION_UNREVIEWABLE', `任务说明无法完整审阅,请提供不超过 ${APPROVAL_DESCRIPTION_MAX} 字符且无不可见控制符的说明后重试`)
  }
  // 管理面原样保存说明;不得只在审批卡上 trim 或截断。
  return text || '(空)'
}

function approvalTitle(text: string): string {
  if (!text.trim() || !isReviewableText(text, APPROVAL_TITLE_MAX)) {
    throw new AppError(400, 'SCHEDULE_TITLE_UNREVIEWABLE', `任务标题无法完整审阅,请提供不超过 ${APPROVAL_TITLE_MAX} 字符且无不可见控制符的标题后重试`)
  }
  // 标题是到点实际提交给 Channel 的首行;审批卡必须显示同一完整文本。
  return text
}

/**
 * 「跑什么 / 何时跑」的变更须经属主批准(与 kb_agent 入库同源的审批服务;超时或拒绝 = 零变更)。
 * 定时任务会让 Agent 在无人值守时按计划反复执行;经对话内容(可能夹带注入)触发的创建与
 * 改写必须有人类显式同意。暂停/恢复/立即执行/仅改名不改变已批准的定义,不设审批。
 */
async function approveScheduleChange(
  agentId: string,
  requester: ActingUser,
  channelId: string,
  change: 'create' | 'update',
  detail: string,
  payload: Record<string, unknown>,
): Promise<void> {
  const decision = await getToolApprovals().request(agentId, '', 'kb', detail, {
    title: SCHEDULE_HITL_TITLES[change],
    scheduleChannelId: channelId,
    payload: { tool: `schedule_${change}`, requesterUserId: requester.id, ...payload },
  })
  if (!decision.approved) {
    throw new AppError(403, 'SCHEDULE_CHANGE_DENIED', `未获批准(审批 ${decision.id}:${decision.comment || '超时或人工拒绝'}),未做任何更改`)
  }
}

/** 创建前先按管理面同一规则校验计划:非法计划直接报错,不占用一次人工审批 */
function validatedCreatePlan(input: { mode: 'interval' | 'daily' | 'once', intervalMs?: number, dailyTime?: string, runAt?: string }): string | null {
  try {
    return validatePlanAndComputeFirstRun(input, new Date()).nextRunAt
  }
  catch (err) {
    throw new AppError(400, 'BAD_REQUEST', err instanceof Error ? err.message : '计划参数不合法')
  }
}

export async function handleScheduleCreate(args: Record<string, unknown>, channelId: string, agentId: string): Promise<HostToolResult> {
  try {
    const { manager, requester } = requireChannelContext(channelId)
    const name = str(args.name)
    const rawTitle = str(args.title)
    if (!name) throw new AppError(400, 'BAD_REQUEST', 'name 必填(计划名)')
    if (!rawTitle) throw new AppError(400, 'BAD_REQUEST', 'title 必填(到点提交的任务标题)')
    const title = approvalTitle(rawTitle)
    const parsed = planArgsOf(args)
    if (!parsed.mode) throw new AppError(400, 'BAD_REQUEST', 'mode 必填(interval/daily/once)')
    // 归一为「mode 已确定」的计划对象:校验、审批卡与创建共用同一份
    const plan = { mode: parsed.mode, intervalMs: parsed.intervalMs, dailyTime: parsed.dailyTime, runAt: parsed.runAt }
    const firstRunAt = validatedCreatePlan(plan)
    requireOwnerBeforeApproval(manager, requester, channelId)
    const description = str(args.description) ?? ''
    await approveScheduleChange(agentId, requester, channelId, 'create',
      `创建定时任务审批(schedule_create):\n计划「${name}」 · ${triggerText(plan)}${firstRunAt ? `\n首次触发:${firstRunAt}` : ''}\n任务标题:${title}\n任务说明:\n${approvalDescription(description)}\n频道:${channelId}\n请求方:${requester.id}`,
      { name, title, description, ...plan, channelId })
    const view = manager.createSchedule(requester, {
      channelId,
      name,
      title,
      description,
      ...plan,
    })
    const when = view.mode === 'once'
      ? `将于 ${view.runAt} 触发一次`
      : `下次触发 ${view.nextRunAt ?? '-'}`
    return {
      text: `status=ok schedule=${view.id} next_run_at=${view.nextRunAt ?? ''}\n已创建${view.mode === 'once' ? '一次性' : ''}计划「${view.name}」(频道内,已经属主批准),${when}。可用 schedule_list 查看,schedule_run_now 可立即执行。`,
    }
  }
  catch (err) {
    return toolError(err)
  }
}

export async function handleScheduleList(_args: Record<string, unknown>, channelId: string): Promise<HostToolResult> {
  try {
    const { manager, requester } = requireChannelContext(channelId)
    // 可见口径与控制台一致(listSchedulesForUser),再收敛到当前频道
    const rows = manager.listSchedulesForUser(requester)
      .filter(v => v.channelId === channelId)
    if (rows.length === 0) return { text: 'status=ok count=0\n当前频道没有定时计划。' }
    const lines = rows.slice(0, LIST_OUTPUT_CAP).map(scheduleLine)
    const more = rows.length > LIST_OUTPUT_CAP ? `\n(其余 ${rows.length - LIST_OUTPUT_CAP} 条略;完整列表请用控制台定时任务页)` : ''
    return { text: `status=ok count=${rows.length}\n当前频道定时计划:\n${lines.join('\n')}${more}` }
  }
  catch (err) {
    return toolError(err)
  }
}

export async function handleScheduleUpdate(args: Record<string, unknown>, channelId: string, agentId: string): Promise<HostToolResult> {
  try {
    const { manager, requester } = requireChannelContext(channelId)
    const scheduleId = str(args.scheduleId)
    if (!scheduleId) throw new AppError(400, 'BAD_REQUEST', 'scheduleId 必填')
    const before = requireScheduleInChannel(manager, requester, channelId, scheduleId)
    const patch: Record<string, unknown> = {}
    const name = str(args.name)
    const title = str(args.title)
    const description = args.description === undefined ? undefined : String(args.description ?? '')
    if (name !== undefined) patch.name = name
    if (title !== undefined) patch.title = title
    if (description !== undefined) patch.description = description
    Object.assign(patch, planArgsOf(args))
    if (Object.keys(patch).length === 0) throw new AppError(400, 'BAD_REQUEST', '未提供任何要修改的字段')
    // 改写「跑什么 / 何时跑」= 新定义,须重新批准;仅改名/启停不动已批准的定义
    const redefines = ['title', 'description', 'mode', 'intervalMs', 'dailyTime', 'runAt'].some(key => key in patch)
    if (redefines) {
      const nextPlan = {
        mode: (patch.mode as ScheduleView['mode'] | undefined) ?? before.mode,
        intervalMs: (patch.intervalMs as number | undefined) ?? before.intervalMs,
        dailyTime: (patch.dailyTime as string | undefined) ?? before.dailyTime,
        runAt: (patch.runAt as string | undefined) ?? before.runAt,
      }
      if (patch.mode !== undefined || patch.intervalMs !== undefined || patch.dailyTime !== undefined || patch.runAt !== undefined) {
        validatedCreatePlan(nextPlan)
      }
      requireOwnerBeforeApproval(manager, requester, channelId, scheduleId)
      const beforeDefinition = scheduleDefinition(before)
      const nextTitle = title ?? beforeDefinition.title
      const nextDescription = description ?? beforeDefinition.description
      const reviewedTitle = approvalTitle(nextTitle)
      const nextDescriptionText = approvalDescription(nextDescription)
      // 旧说明/标题过长不妨碍替换,但实际将执行的定义必须全文显示(即使只改触发)。
      const titleLines = title === undefined
        ? [`任务标题(保留):${reviewedTitle}`]
        : [`任务标题:${isReviewableText(before.title, APPROVAL_TITLE_MAX) ? approvalTitle(before.title) : '(旧标题无法完整显示)'} → ${reviewedTitle}`]
      const descriptionLines = description === undefined
        ? ['任务说明(保留):', nextDescriptionText]
        : ['任务说明(原):', isReviewableDescription(before.description) ? approvalDescription(before.description) : '(旧说明无法完整显示)', '任务说明(新):', nextDescriptionText]
      await approveScheduleChange(agentId, requester, channelId, 'update',
        [
          '修改定时任务审批(schedule_update):',
          `计划「${before.name}」`,
          ...titleLines,
          ...descriptionLines,
          `触发:${triggerText(before)} → ${triggerText(nextPlan)}`,
          `频道:${channelId}`,
          `请求方:${requester.id}`,
        ].join('\n'),
        {
          scheduleId,
          name: before.name,
          before: beforeDefinition,
          after: { title: nextTitle, description: nextDescription, ...nextPlan },
        })
      const latest = requireScheduleInChannel(manager, requester, channelId, scheduleId)
      assertScheduleDefinitionUnchanged(beforeDefinition, latest)
    }
    const view = manager.updateSchedule(scheduleId, requester, patch)
    return {
      text: `status=ok schedule=${view.id} next_run_at=${view.nextRunAt ?? ''}\n已更新计划「${view.name}」(mode=${view.mode}, enabled=${view.enabled}, state=${view.state})${redefines ? ',新定义已经属主批准' : ''}。`,
    }
  }
  catch (err) {
    return toolError(err)
  }
}

export async function handleSchedulePause(args: Record<string, unknown>, channelId: string): Promise<HostToolResult> {
  try {
    const { manager, requester } = requireChannelContext(channelId)
    const scheduleId = str(args.scheduleId)
    if (!scheduleId) throw new AppError(400, 'BAD_REQUEST', 'scheduleId 必填')
    const before = requireScheduleInChannel(manager, requester, channelId, scheduleId)
    const view = manager.updateSchedule(scheduleId, requester, { enabled: 0 })
    return {
      text: `status=ok schedule=${view.id} enabled=${view.enabled} state=${view.state}\n已暂停计划「${view.name}」${before.state === 'running' ? '(本轮在途 run 不中断,按实际结果收口)' : ''}。`,
    }
  }
  catch (err) {
    return toolError(err)
  }
}

export async function handleScheduleResume(args: Record<string, unknown>, channelId: string): Promise<HostToolResult> {
  try {
    const { manager, requester } = requireChannelContext(channelId)
    const scheduleId = str(args.scheduleId)
    if (!scheduleId) throw new AppError(400, 'BAD_REQUEST', 'scheduleId 必填')
    requireScheduleInChannel(manager, requester, channelId, scheduleId)
    const view = manager.updateSchedule(scheduleId, requester, { enabled: 1 })
    return {
      text: `status=ok schedule=${view.id} enabled=${view.enabled} state=${view.state} next_run_at=${view.nextRunAt ?? ''}\n已恢复计划「${view.name}」,下次触发 ${view.nextRunAt ?? '-'}.`,
    }
  }
  catch (err) {
    return toolError(err)
  }
}

export async function handleScheduleRunNow(args: Record<string, unknown>, channelId: string): Promise<HostToolResult> {
  try {
    const { manager, requester } = requireChannelContext(channelId)
    const scheduleId = str(args.scheduleId)
    if (!scheduleId) throw new AppError(400, 'BAD_REQUEST', 'scheduleId 必填')
    requireScheduleInChannel(manager, requester, channelId, scheduleId)
    const result = await manager.runScheduleNow(scheduleId, requester)
    return {
      text: `status=ok schedule=${scheduleId} run=${result.runId}${result.taskId ? ` task=${result.taskId}` : ''}\n已触发一次执行(与周期触发同链路;结果会以应用内通知送达)。`,
    }
  }
  catch (err) {
    return toolError(err)
  }
}

/**
 * 删除计划:显式 HITL 审批(kb_agent 入库同源审批服务;超时 = 拒绝)。
 * 拒绝/超时不删除任何数据 —— 拒绝结果如实回给 Agent。
 */
export async function handleScheduleDelete(args: Record<string, unknown>, channelId: string, agentId: string): Promise<HostToolResult> {
  try {
    const { manager, requester } = requireChannelContext(channelId)
    const scheduleId = str(args.scheduleId)
    if (!scheduleId) throw new AppError(400, 'BAD_REQUEST', 'scheduleId 必填')
    const view = requireScheduleInChannel(manager, requester, channelId, scheduleId)
    requireOwnerBeforeApproval(manager, requester, channelId, scheduleId)
    const reviewed = { ...scheduleDefinition(view), name: view.name }
    const detail = `删除定时任务审批(schedule_delete):\n计划「${view.name}」(mode=${view.mode}, 已触发 ${view.runCount} 次)\n频道:${channelId}\n请求方:${requester.id}`
    const decision = await getToolApprovals().request(agentId, '', 'kb', detail, {
      title: SCHEDULE_HITL_TITLES.delete,
      scheduleChannelId: channelId,
      payload: {
        tool: 'schedule_delete',
        scheduleId: view.id,
        scheduleName: view.name,
        channelId,
        requesterUserId: requester.id,
      },
    })
    if (!decision.approved) {
      return {
        text: `status=error\n删除未获批准(审批 ${decision.id}:${decision.comment || '超时或人工拒绝'}),计划「${view.name}」未被删除、保持原状。`,
        isError: true,
      }
    }
    assertScheduleDefinitionUnchanged(reviewed, requireScheduleInChannel(manager, requester, channelId, scheduleId))
    manager.removeSchedule(scheduleId, requester)
    manager.scheduleTickSoon()
    return { text: `status=ok schedule=${scheduleId}\n已删除计划「${view.name}」(人工审批 ${decision.id} 已通过)。` }
  }
  catch (err) {
    return toolError(err)
  }
}
