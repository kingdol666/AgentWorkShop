/**
 * dcw_judge 目标指标统计判读(只计算,不写判断):
 * 输入干预前窗与稳定后的后窗序列,复用可辨识性引擎的计算口径(effect/CI/MDE/verdict)。
 * 样本不足时 fail-closed 返回 ok=false,调用方保持粗粒度判定,不编造参数经验。
 */
import { assessIdentifiability, type IdentifiabilityVerdict } from '../../aml/identifiability'
import { verdictCodeOf, type InterventionVerdict } from '../../aml/intervention-ledger'

export interface JudgeWindowAssessment {
  ok: boolean
  reason: string
  verdict?: IdentifiabilityVerdict
  code?: Exclude<InterventionVerdict, 'pending'>
}

export function assessJudgeWindows(pre: number[], post: number[], opts?: { beatMs?: number, alpha?: number, seed?: number }): JudgeWindowAssessment {
  if (pre.length < 8 || post.length < 8) {
    return { ok: false, reason: `DAQ 前后窗样本不足(前窗 ${pre.length} 拍/后窗 ${post.length} 拍，至少各需 8 拍)` }
  }
  const verdict = assessIdentifiability({
    pre,
    post,
    beatMs: opts?.beatMs ?? 1000,
    ...(opts?.alpha != null ? { alpha: opts.alpha } : {}),
    ...(opts?.seed != null ? { seed: opts.seed } : {}),
  })
  const code = verdictCodeOf(verdict)
  if (code === 'unassessed') {
    return { ok: false, reason: `引擎未给出可分辨判定(${verdict.reasons.join('；') || verdict.verdict})` }
  }
  return { ok: true, reason: `${verdict.verdict}${verdict.significant ? '(显著)' : ''}`, verdict, code }
}

export function formatJudgeStats(preMean: number | null, postMean: number | null, effect: number | null, ciLow: number | null, ciHigh: number | null, mde: number | null, code: string): string {
  const fmt = (v: number | null): string => (v == null || !Number.isFinite(v) ? '?' : String(Number(v.toPrecision(6))))
  return `前窗均值 ${fmt(preMean)} → 后窗均值 ${fmt(postMean)}；effect=${fmt(effect)}，CI[${fmt(ciLow)}, ${fmt(ciHigh)}]，MDE=${fmt(mde)}，verdict=${code}`
}
