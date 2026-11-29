/**
 * 根任务执行预算闸门（2026-11-29 实机缺陷修复）。
 *
 * 背景：预算此前只在 scheduler tick 里异步收尸；收尸被长监督回合拖慢时，
 * 过期根仍能派子任务、仍能写设备（实测 deadline 15:58:02 → 16:02:07 写 S1）。
 * 这里把预算变成租约不变量：任何持有 ExecutionScope 的派发/写入在 assertActive
 * 时同步解析根任务并检查 deadline，过期即 fail-closed。
 *
 * 语义：
 * - 只有根任务有 deadlineAt；子任务沿 parentId 上溯。
 * - 无 deadline / 非有限时间 / 找不到任务 → 不在此拦截（由 lease/状态守卫负责）。
 * - 环状 parentId 用 visited 防死循环。
 *
 * 2026-11-29 补：过期前的续期/宽限（P0-1 剩余）。
 * - 审批待批/刚批准：给人类思考与批后执行留出宽限窗，避免“刚批完就超时”。
 * - 健康长任务：树内近期有真实进度 → 自动续期一小段；总时长有硬上限，避免无限续命。
 * - 续期只放宽 deadline，不改变状态；过期仍由租约闸门 fail-closed。
 */

import type { WorkspaceTask } from '../../types/task'

const envMs = (name: string, fallback: number): number => {
  const raw = Number(process.env[name])
  return Number.isFinite(raw) && raw > 0 ? raw : fallback
}

/** 待批/批后宽限窗（默认 10 分钟；仅覆盖审批的人为等待与批后执行）。 */
export const ROOT_APPROVAL_GRACE_MS = envMs('AW_ROOT_APPROVAL_GRACE_MS', 10 * 60_000)
/** 有真实进度时单次续期时长（默认 15 分钟）。 */
export const ROOT_PROGRESS_RENEW_MS = envMs('AW_ROOT_PROGRESS_RENEW_MS', 15 * 60_000)
/** “近期有进度”的判定窗（默认 10 分钟）。 */
export const ROOT_PROGRESS_STALE_MS = envMs('AW_ROOT_PROGRESS_STALE_MS', 10 * 60_000)
/** 根预算总时长硬上限（默认 6 小时，从 createdAt 起算；防止健康任务无限续命）。 */
export const ROOT_BUDGET_MAX_MS = envMs('AW_ROOT_BUDGET_MAX_MS', 6 * 3_600_000)

/** 预算耗尽错误：上层可据此区分“租约失效”与“预算到期”，并给出可操作提示。 */
export class RootBudgetExhaustedError extends Error {
  readonly code = 'ROOT_BUDGET_EXHAUSTED'

  constructor(
    readonly rootTaskId: string,
    readonly deadlineAt: string,
    message: string,
  ) {
    super(message)
    this.name = 'RootBudgetExhaustedError'
  }
}

/** 沿 parentId 上溯到根任务；找不到/环状时返回当前可见节点。 */
export function resolveRootTask(
  get: (id: string) => WorkspaceTask | undefined,
  taskId: string,
): WorkspaceTask | undefined {
  let current = get(taskId)
  const visited = new Set<string>()
  while (current?.parentId && !visited.has(current.id)) {
    visited.add(current.id)
    const parent = get(current.parentId)
    if (!parent) break
    current = parent
  }
  return current
}

/** 返回预算耗尽的人话原因；null = 未耗尽/无预算/不可判定。 */
export function rootBudgetError(root: WorkspaceTask | undefined, now = Date.now()): string | null {
  if (!root?.deadlineAt) return null
  const deadline = Date.parse(root.deadlineAt)
  if (!Number.isFinite(deadline)) return null
  if (deadline > now) return null
  return `根任务 ${root.id} 执行预算已耗尽（deadline ${root.deadlineAt}）；已拒绝新的派发/写入。请延长预算后重试。`
}

/** 同步闸门：过期抛 RootBudgetExhaustedError；否则静默返回。 */
export function assertRootBudgetActive(
  get: (id: string) => WorkspaceTask | undefined,
  taskId: string,
  now = Date.now(),
): void {
  const root = resolveRootTask(get, taskId)
  const reason = rootBudgetError(root, now)
  if (!reason || !root?.deadlineAt) return
  throw new RootBudgetExhaustedError(root.id, root.deadlineAt, reason)
}

/**
 * 入场刷新用的根预算：优先保留创建时声明的预算（deadline - createdAt）。
 *
 * 2026-11-29 实机抓到：直接派给 worker 的 1min 预算根，入场时被 message.ts 按
 * 全局 root_timeout_ms 重置为 60min，`budget_minutes` 形同虚设。所有 root
 * （不只 project）只要有 deadline，就按创建时 delta 续；缺 deadline 才回落默认。
 */
export function rootEntryBudgetMs(
  task: Pick<WorkspaceTask, 'deadlineAt' | 'createdAt'>,
  fallbackMs: number,
  maxBudgetMs = ROOT_BUDGET_MAX_MS,
): number {
  const deadline = Date.parse(task.deadlineAt ?? '')
  const created = Date.parse(task.createdAt ?? '')
  if (Number.isFinite(deadline) && Number.isFinite(created)) {
    const declared = deadline - created
    // 1min 预算的实际 delta 可能因两次 Date.now() 变成 59_999ms —— 阈值不能卡 60_000。
    if (Number.isFinite(declared) && declared >= 30_000) {
      return Math.max(60_000, Math.min(declared, maxBudgetMs))
    }
  }
  return Math.max(10_000, fallbackMs)
}

/**
 * 创建期声明的根预算(ms)：budget_minutes > 0 才有效,统一封顶 ROOT_BUDGET_MAX_MS。
 * 返回 null = 未声明(调用方按 mode 语义决定给不给 deadline/用全局默认)。
 *
 * 2026-11-30 评审:mode 根(goal/loop/pipeline)此前创建时无条件不给 deadline,
 * 界面 composer 永远带 mode → budget_minutes 算完即丢,输入形同虚设。
 */
export function declaredRootBudgetMs(budgetMinutes: unknown, maxBudgetMs = ROOT_BUDGET_MAX_MS): number | null {
  if (typeof budgetMinutes !== 'number' || !Number.isFinite(budgetMinutes) || budgetMinutes <= 0) return null
  return Math.max(10_000, Math.min(budgetMinutes * 60_000, maxBudgetMs))
}

export interface RootBudgetRenewal {
  deadlineAt: string
  reason: 'approval' | 'progress'
  detail: string
}

/**
 * 计算一次过期前的续期；null = 不续期（无 deadline/未临近/无进度/已到硬上限）。
 *
 * - approval: 本频道有本树相关待批（或刚批准）→ 给审批宽限窗；
 * - progress: 树内（除根自身）近期有更新 → 按进度续期。
 *
 * 只续期一次“当前到期点之后”的窗口：若 deadline 仍远于 now+窗口，不重复续。
 * 上限 = createdAt + ROOT_BUDGET_MAX_MS（deadline 已超过上限时不续，避免无限续命）。
 */
export function rootBudgetRenewal(input: {
  root: WorkspaceTask
  tasks: WorkspaceTask[]
  now?: number
  hasPendingApproval?: boolean
  approvalGraceMs?: number
  progressRenewMs?: number
  progressStaleMs?: number
  maxBudgetMs?: number
}): RootBudgetRenewal | null {
  const { root } = input
  if (!root.deadlineAt) return null
  const now = input.now ?? Date.now()
  const deadline = Date.parse(root.deadlineAt)
  if (!Number.isFinite(deadline)) return null
  const approvalGraceMs = input.approvalGraceMs ?? ROOT_APPROVAL_GRACE_MS
  const progressRenewMs = input.progressRenewMs ?? ROOT_PROGRESS_RENEW_MS
  const progressStaleMs = input.progressStaleMs ?? ROOT_PROGRESS_STALE_MS
  const maxBudgetMs = input.maxBudgetMs ?? ROOT_BUDGET_MAX_MS
  const created = Date.parse(root.createdAt)
  const cap = Number.isFinite(created) ? Math.max(created + maxBudgetMs, deadline) : Number.POSITIVE_INFINITY
  const targetFor = (windowMs: number): string | null => {
    const target = Math.min(cap, now + windowMs)
    if (target <= deadline) return null
    return new Date(target).toISOString()
  }

  if (input.hasPendingApproval) {
    const deadlineAt = targetFor(approvalGraceMs)
    return deadlineAt
      ? { deadlineAt, reason: 'approval', detail: `审批宽限 ${Math.round(approvalGraceMs / 60_000)}min（待批/刚批准）` }
      : null
  }

  const staleAt = now - progressStaleMs
  const byId = new Map(input.tasks.map(task => [task.id, task]))
  /** 只认同树的更新：同频道其他根的进度不得给本根续命。 */
  const belongsToRoot = (taskId: string): boolean => {
    let current = byId.get(taskId)
    const visited = new Set<string>()
    while (current) {
      if (current.id === root.id) return true
      if (!current.parentId || visited.has(current.id)) return false
      visited.add(current.id)
      current = byId.get(current.parentId)
    }
    return false
  }
  const recent = input.tasks.some((task) => {
    const updated = Date.parse(task.updatedAt ?? '')
    if (!Number.isFinite(updated) || updated < staleAt) return false
    if (task.id !== root.id) {
      // 子任务/后代更新：只要属于本树就算真实进度（终态也算“刚完成”）。
      return belongsToRoot(task.id)
    }
    // 直派 worker 的根没有子任务，进度就在根自身。排除“仅创建/仅 deadline 刷新”
    // 的假进度：必须有 history / progress，或 updatedAt 明显晚于 createdAt。
    const created = Date.parse(task.createdAt ?? '')
    return task.progress > 0
      || (task.history?.length ?? 0) > 0
      || (Number.isFinite(created) && updated - created >= 5_000)
  })
  if (!recent) return null
  const deadlineAt = targetFor(progressRenewMs)
  return deadlineAt
    ? { deadlineAt, reason: 'progress', detail: `按进度续期 ${Math.round(progressRenewMs / 60_000)}min（树内近 ${Math.round(progressStaleMs / 60_000)}min 有更新）` }
    : null
}
