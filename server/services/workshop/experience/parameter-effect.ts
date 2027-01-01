import type { InterventionFact } from '../runtime/memory/reflector'
import type { ParameterClaim } from './types'

export interface Judgment {
  judgeVerdict?: 'keep' | 'rollback' | 'uncertain' | null
  criterion?: Record<string, unknown> | null
  assessment?: {
    windowSeconds: number
    preMean: number
    postMean: number
    preSampleCount: number
    postSampleCount: number
  } | null
  invalidAssessment?: boolean
}

function objectOf(json: unknown): Record<string, unknown> | null {
  try {
    const value = typeof json === 'string' ? JSON.parse(json) : json
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null
  }
  catch { return null }
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/** 判读窗仅取台账自己的统计输入。操作附近的 DAQ 快照即便有更多样本也不能代替。 */
export function judgmentOf(verdictJson: unknown, criterionJson: unknown, targetNodeId?: string | null): Judgment {
  const detail = objectOf(verdictJson)
  const judge = detail?.judgeVerdict
  const judgeVerdict = judge === 'keep' || judge === 'rollback' || judge === 'uncertain' ? judge : null
  const criterion = objectOf(detail?.criterion ?? criterionJson)
  const invalid = (!!verdictJson && !detail) || (judge != null && !judgeVerdict)
  if (detail?.via !== 'dcw-judge-stat') return { judgeVerdict, criterion, invalidAssessment: invalid }

  const { windowSeconds, postMean, preSampleCount, postSampleCount } = detail
  const preMean = detail.preMean ?? detail.baselineMean
  const assessment = finite(windowSeconds) && windowSeconds > 0 && finite(preMean) && finite(postMean)
    && finite(preSampleCount) && Number.isInteger(preSampleCount) && preSampleCount > 0
    && finite(postSampleCount) && Number.isInteger(postSampleCount) && postSampleCount > 0
    ? { windowSeconds, preMean, postMean, preSampleCount, postSampleCount }
    : null
  const mismatch = !targetNodeId || detail.targetMetric !== targetNodeId
    || ((detail.criterion != null || criterion?.direction === 'band') && criterion?.metric !== targetNodeId)
  return {
    judgeVerdict, criterion, assessment: mismatch ? null : assessment,
    invalidAssessment: invalid || !judgeVerdict || !assessment || mismatch || detail.dataQuality === 'insufficient',
  }
}

export function directionOf(from?: number | null, to?: number | null): ParameterClaim['direction'] {
  if (!finite(from) || !finite(to)) return 'unknown'
  return to > from ? 'increase' : to < from ? 'decrease' : 'stable'
}

export function targetDirectionOf(criterion: Judgment['criterion']): ParameterClaim['targetDirection'] {
  const dir = criterion?.direction
  if (dir === 'max' || dir === 'increase') return 'increase'
  if (dir === 'min' || dir === 'decrease') return 'decrease'
  if (dir === 'band') return 'band'
  if (dir) return 'unknown'
  const op = criterion?.op
  if (op === 'gt' || op === 'ge' || op === '>' || op === '>=') return 'increase'
  if (op === 'lt' || op === 'le' || op === '<' || op === '<=') return 'decrease'
  return 'unknown'
}

/** 可辨识只说明发生了变化。业务判定、设定步幅、统计方向和工艺目标须分开核验。 */
export function parameterPolarity(f: Judgment & {
  verdict: string
  effect?: number | null
  ciLow?: number | null
  ciHigh?: number | null
  fromValue?: number | null
  toValue?: number | null
  actualValue?: number | null
  ack?: string | null
}): ParameterClaim['polarity'] {
  if (f.judgeVerdict === 'uncertain') return 'unknown'
  if (f.verdict === 'no_resolvable_effect') return 'refute'
  if (f.verdict !== 'identifiable_effect') return 'unknown'
  if (f.judgeVerdict === 'rollback') return 'refute'
  const { effect, ciLow, ciHigh, assessment, criterion } = f
  if (f.invalidAssessment || !finite(effect) || !finite(ciLow) || !finite(ciHigh)
    || ciLow > ciHigh || !((effect > 0 && ciLow > 0) || (effect < 0 && ciHigh < 0))) return 'unknown'
  if (assessment && Math.abs(assessment.postMean - assessment.preMean - effect) > 1e-8 * Math.max(1, Math.abs(effect))) return 'unknown'
  const direction = directionOf(f.fromValue, f.toValue)
  if (direction === 'unknown' || direction === 'stable' || (f.ack && f.ack !== 'readback-verified')) return 'unknown'
  if (f.ack === 'readback-verified' && directionOf(f.fromValue, f.actualValue) !== direction) return 'unknown'
  switch (targetDirectionOf(criterion)) {
    case 'increase': return effect > 0 ? 'support' : 'refute'
    case 'decrease': return effect < 0 ? 'support' : 'refute'
    case 'band': {
      const target = criterion?.targetValue
      const tolerance = criterion?.tolerance
      if (!assessment || !finite(target) || !finite(tolerance) || tolerance <= 0) return 'unknown'
      const before = Math.abs(assessment.preMean - target)
      const after = Math.abs(assessment.postMean - target)
      if (after >= before) return 'refute'
      return assessment.postMean > target - tolerance && assessment.postMean < target + tolerance ? 'support' : 'unknown'
    }
    default: return 'unknown'
  }
}

/** 直接生成固化候选还需要明确 keep 和设备回读。 */
export function canProposeRecipe(fact: InterventionFact): boolean {
  return fact.judgeVerdict === 'keep' && fact.ack === 'readback-verified' && finite(fact.actualValue)
    && parameterPolarity(fact) === 'support'
}
