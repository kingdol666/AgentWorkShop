import type { TuningExpected } from '../../dcw/tuning-history/types'

export interface TrialBand {
  metric: string
  direction: 'band'
  targetValue: number
  tolerance: number
  op: 'eq'
}

export function registeredBand(expected: TuningExpected | null | undefined, supplied: TrialBand | undefined, metric: string) {
  if (expected?.targetNodeId && metric !== expected.targetNodeId)
    throw new Error('指标与写入前登记的目标节点不一致')
  if (expected?.direction !== 'band') {
    if (supplied && (expected?.direction || expected?.lower != null || expected?.upper != null))
      throw new Error('不能把已登记的判据改为目标区间')
    return supplied
  }
  const { lower, upper } = expected
  if (!expected.targetNodeId || typeof lower !== 'number' || typeof upper !== 'number'
    || !Number.isFinite(lower) || !Number.isFinite(upper) || !(upper > lower))
    throw new Error('原目标区间缺少有效上下限或目标节点')
  const targetValue = lower / 2 + upper / 2
  const tolerance = upper / 2 - lower / 2
  if (!Number.isFinite(targetValue) || !(tolerance > 0))
    throw new Error('目标区间数值无效')
  if (supplied && (supplied.targetValue - supplied.tolerance !== lower
    || supplied.targetValue + supplied.tolerance !== upper))
    throw new Error('不能在判读时修改写入前登记的目标区间')
  return { metric, direction: 'band', op: 'eq', targetValue, tolerance } as const
}

// 判读基于 1s 桶。头尾各允许两个桶的采样或落库延迟，内部最多连续缺两个桶。
export function windowCovered(times: number[], from: number, to: number): boolean {
  if (times.length < Math.max(8, Math.ceil((to - from) / 1000 * 0.8))) return false
  if (times[0]! - from > 2000 || to - times[times.length - 1]! > 3000) return false
  return times.every((t, i) => Number.isFinite(t) && t >= from - 999 && t <= to
    && (!i || (t > times[i - 1]! && t - times[i - 1]! <= 3000)))
}
