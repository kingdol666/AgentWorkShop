export type DaqQuality = 'good' | 'uncertain' | 'bad' | 'stale' | 'offline'

export interface QualityInput {
  enabled: boolean
  value: number | null
  state: string
  driverOk: boolean
  ageMs: number
  staleMs?: number
}

export function qualityFromReading(input: QualityInput): DaqQuality {
  if (!input.enabled) return 'offline'
  if (!input.driverOk) return 'bad'
  if (input.value == null || !Number.isFinite(input.value)) return 'uncertain'
  if (input.staleMs != null && input.staleMs > 0 && input.ageMs > input.staleMs) return 'stale'
  return 'good'
}

/**
 * 质量等级 → 人读 plausibility 说明(AW-07):bad/uncertain/stale/offline 读数不可直接
 * 用于因果判读;工具面随质量一并透出,避免把异常/陈旧读数当作当前工况下结论。
 */
export function qualityPlausibility(quality: DaqQuality): string {
  switch (quality) {
    case 'good': return '读数可信,可用于判读'
    case 'uncertain': return '读数缺失/不可解析,暂不可信,不要据此下结论'
    case 'bad': return '驱动回读异常,读数不可信(plausibility 低);判读须标注并核实链路'
    case 'stale': return '读数已超陈旧窗,时效不足,不要当作当前工况'
    case 'offline': return '节点离线/未启用,无有效读数'
    default: return '质量未知'
  }
}
