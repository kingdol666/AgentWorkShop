/**
 * 工作区运行默认值（配置描述符、应用 schema、服务端运行时共用）。
 *
 * 2026-11-29 实机：15 分钟默认执行预算把一条多阶段、带 HITL 的产线调优链
 * 在 20 分钟处收口（预算 15min + 收尸延迟）。60 分钟是这类链路的现实下限；
 * per-task `budget_minutes` 可覆盖，总上限 6h。
 */
export const DEFAULT_ROOT_TIMEOUT_MS = 60 * 60_000
