/**
 * 消息级停滞看门狗的纯判定(2026-11-16 复现回归的语义核心)。
 *
 * 历史缺陷:固定 600s 从 claim 起算、不区分活动、HITL 人工等待也算停滞——
 * 实测把 16 分钟的健康治理回合(含 4 分钟 HITL)连续 abort+重投 3 次直到 dead,
 * 同一 message_id 被整段重放三轮,还连坐取消了频道内其它 active 任务。
 *
 * 新语义(只回答"现在该不该 fire",进程/计时器归 AgentRuntime):
 *  1. 运行时已停止 → 永不 fire;
 *  2. 距最近一次 harness 活动(事件/流式 delta/工具调用)< stallMs → 不 fire;
 *  3. 本 agent 有挂起 HITL 审批 → 不 fire("有人在裁"是合法等待,不是停滞);
 *  4. 其余(真无活动超过阈值)→ fire。
 */
export interface MessageWatchdogSnapshot {
  /** 运行时状态(stopped 时整个看门狗应已随回合结束而清除) */
  state: string
  /** 最近一次 harness 活动(epoch ms;claim 时初始化) */
  lastActivityAt: number
  /** 当前时间(epoch ms) */
  now: number
  /** 无活动阈值 ms(来自 harness_stall_timeout_ms,下限 60s) */
  stallMs: number
  /** 本 agent 是否有挂起 HITL 审批 */
  hasPendingApprovals: boolean
}

/** Pending approval is a legal pause, not a fireable idle state. */
export function hasLegalMessageWatchdogPause(s: Pick<MessageWatchdogSnapshot, 'hasPendingApprovals'>): boolean {
  return s.hasPendingApprovals
}

export function shouldFireMessageWatchdog(s: MessageWatchdogSnapshot): boolean {
  if (s.state === 'stopped') return false
  if (hasLegalMessageWatchdogPause(s)) return false
  if (s.now - s.lastActivityAt < s.stallMs) return false
  return true
}

/** 看门狗巡检节奏( 每 tick 检查一次活动窗口;独立于 stallMs 本身) */
export const MESSAGE_WATCHDOG_TICK_MS = 30_000

/** 同步工具调用期间续活动心跳的宽限上限(ms):远大于正常同步工具,但缺失结束帧时不得无限续命 */
export const TOOL_HEARTBEAT_GRACE_MS = 15 * 60_000

/**
 * 工具开/合闸计数 + 心跳宽限(纯状态机,时钟由调用方注入)。
 * 同步工具执行期间 harness 可能零事件,回合本身健康,不应被停滞看门狗处决;
 * 但宽限只从「首个未收敛调用」起算一次,卡死的工具最终仍由看门狗收口。
 */
export function createToolCallHeartbeat(now: () => number = Date.now) {
  let open = 0
  let graceUntil = 0
  return {
    track(phases: Iterable<'start' | 'end'>): void {
      for (const phase of phases) {
        if (phase === 'start') {
          if (open === 0) graceUntil = now() + TOOL_HEARTBEAT_GRACE_MS
          open += 1
        }
        else open = Math.max(0, open - 1)
      }
    },
    due(): boolean {
      return open > 0 && now() < graceUntil
    },
  }
}
