/**
 * 调度决策形状守卫（R21 实机回归）。
 *
 * 2026-12-10 实测：qwen-flash 监督回合输出了 `[12,14]`，`extractJsonArray` 直接
 * `as SupervisionDecision[]`，execute 里 `'taskId' in 12` 抛 TypeError —— 该轮调度被
 * 跳过并刷错误日志。模型输出是不可信边界：只接受带非空 `kind` 的对象，其余元素
 * 丢弃（保留合法决策，不因一个坏元素丢弃整轮）。
 */

/** 决策对象的最小形状：非数组对象 + 非空 string kind */
export function isDecisionObject(value: unknown): value is { kind: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const kind = (value as { kind?: unknown }).kind
  return typeof kind === 'string' && kind.trim().length > 0
}

/** 过滤未知数组，保留合法决策对象（类型由调用方收窄） */
export function filterDecisionObjects<T extends { kind: string }>(values: readonly unknown[]): T[] {
  return values.filter(isDecisionObject) as T[]
}
