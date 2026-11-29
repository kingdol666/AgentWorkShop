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
 */

import type { WorkspaceTask } from '../../types/task'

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
