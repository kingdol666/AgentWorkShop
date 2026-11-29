/**
 * 参数读数口径（2026-11-29 实机修复）。
 *
 * `value` 是平台下发设定值，不是 PLC 回读；只有新鲜的 `readValue + lastReadAt`
 * 才能叫「PLC 回读」。与 verify/blind-verifier 的口径保持一致：
 * 写回执不是独立回读。
 */

/** 独立回读新鲜度（60s；与 blind-verifier 的默认证据窗同量级）。 */
export const READBACK_FRESH_MS = 60_000

export interface DcwReadingLike {
  value?: number | null
  readValue?: number | null
  lastReadAt?: string | null
  unit?: string | null
  decimals?: number
}

/**
 * 人话读数：
 * - 新鲜独立回读 → `PLC 回读 X（Ns 前）`
 * - 只有设定值 → `下发值 X（无独立回读[；独立回读已过期]）`
 * - 都不可用 → `PLC 回读不可用（原因）`
 */
export function describeDcwReading(node: DcwReadingLike | undefined, now = Date.now()): string {
  if (!node) return 'PLC 回读不可用（节点不存在）'
  const unit = node.unit ?? ''
  const fmt = (v: number): string => String(Number(v.toFixed(Math.min(Math.max(node.decimals ?? 2, 0), 6))))
  const hasRead = typeof node.readValue === 'number' && Number.isFinite(node.readValue)
  const at = node.lastReadAt ? Date.parse(node.lastReadAt) : Number.NaN
  const ageMs = Number.isFinite(at) ? Math.max(0, now - at) : Number.POSITIVE_INFINITY
  if (hasRead && ageMs <= READBACK_FRESH_MS) {
    return `PLC 回读 ${fmt(node.readValue!)}${unit}（${Math.round(ageMs / 1000)}s 前）`
  }
  if (node.value != null) {
    const staleNote = hasRead ? '；独立回读已过期' : ''
    return `下发值 ${fmt(Number(node.value))}${unit}（无独立回读${staleNote}）`
  }
  if (hasRead) return `PLC 回读不可用（读数已过期 ${Math.round(ageMs / 1000)}s）`
  return 'PLC 回读不可用（无回读通道/未采集）'
}
