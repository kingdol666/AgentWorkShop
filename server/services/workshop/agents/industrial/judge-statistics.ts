/**
 * dcw_judge 目标指标统计判读(只计算,不写判断):
 * 输入干预前后的固定窗序列,复用可辨识性引擎的计算口径(effect/CI/MDE/verdict)。
 * 样本不足时 fail-closed 返回 ok=false,调用方保持粗粒度判定,不编造参数经验。
 */
import { assessIdentifiability, type IdentifiabilityVerdict } from '../../aml/identifiability'
import { verdictCodeOf, type InterventionVerdict } from '../../aml/intervention-ledger'
import type { TsdbPoint } from '../../daq/storage/tsdb-port'
import { type TrialBand, windowCovered } from './trial-objective'

/** SQL 桶没有质量字段。先检查原始点，再以窗口起点为原点按秒聚合，避免跨写入时刻的半桶。 */
export function judgeWindow(points: TsdbPoint[], startMs: number, endMs: number, band?: TrialBand) {
  const times: number[] = []
  const values: number[] = []
  let bucketCount = 0
  let invalidCount = 0
  let count = 0
  let mae = 0
  let inBandCount = 0
  let previous = startMs - 1
  for (const { at, value, quality, state } of points) {
    if (!Number.isSafeInteger(at) || at <= previous || at >= endMs
      || quality !== 'good' || (state !== 'ok' && state !== 'warn') || typeof value !== 'number' || !Number.isFinite(value)) {
      invalidCount++
      continue
    }
    previous = at
    count++
    const bucket = startMs + Math.floor((at - startMs) / 1000) * 1000
    if (bucket !== times.at(-1)) {
      times.push(bucket)
      values.push(value)
      bucketCount = 1
    }
    else {
      const last = values.length - 1
      values[last] = values[last]! + (value - values[last]!) / ++bucketCount
    }
    if (band) {
      // MAE 取原始读数，不能让同一秒内的正负偏差先相互抵消。
      mae += (Math.abs(value - band.targetValue) - mae) / count
      if (value > band.targetValue - band.tolerance && value < band.targetValue + band.tolerance) inBandCount++
    }
  }
  const mean = values.length ? values.reduce((avg, v, i) => avg + (v - avg) / (i + 1), 0) : null
  const covered = !invalidCount && Number.isFinite(mean) && Number.isFinite(mae) && windowCovered(times, startMs, endMs)
  return { startMs, endMs, values, mean, covered, invalidCount, count, mae: band && count ? mae : null, inBandCount }
}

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

const fmt = (v: number | null): string => (v == null || !Number.isFinite(v) ? '?' : String(Number(v.toPrecision(12))))

export function formatJudgeStats(v: IdentifiabilityVerdict, code: string): string {
  return `effect=${fmt(v.effect)}，CI[${fmt(v.ciLow)}, ${fmt(v.ciHigh)}]，MDE=${fmt(v.mde)}，verdict=${code}`
}

export function describeJudgeWindows(pre: ReturnType<typeof judgeWindow>, post: ReturnType<typeof judgeWindow>, band?: TrialBand, overlap = false) {
  const range = (w: typeof pre) => `[${new Date(w.startMs).toISOString()}, ${new Date(w.endMs).toISOString()}) ${w.values.length} 桶`
  const windows = `固定前窗 ${range(pre)}，写后窗 ${range(post)}`
  if (overlap) return { text: `${windows}；判读窗内有其他干预，不能单独归因`, detail: null }
  if (!pre.covered || !post.covered || pre.mean == null || post.mean == null)
    return { text: `${windows}；前后窗覆盖不足、断采或含不可信读数（无效 ${pre.invalidCount + post.invalidCount} 个）`, detail: null }
  const direction = post.mean > pre.mean ? 'increase' : post.mean < pre.mean ? 'decrease' : 'stable'
  const change = { increase: '上升', decrease: '下降', stable: '持平' }[direction]
  const means = `${windows}；前窗均值 ${fmt(pre.mean)} → 后窗均值 ${fmt(post.mean)}（${change}）`
  if (!band) return { text: means, detail: { direction } }
  const lower = band.targetValue - band.tolerance
  const upper = band.targetValue + band.tolerance
  const postMeanInBand = post.mean > lower && post.mean < upper
  const before = Math.abs(pre.mean - band.targetValue)
  const after = Math.abs(post.mean - band.targetValue)
  return {
    text: `${means}；目标 ${fmt(band.targetValue)}±${fmt(band.tolerance)}，严格区间 (${fmt(lower)}, ${fmt(upper)})，后窗均值${postMeanInBand ? '带内' : '带外'}，后窗原始点带内 ${post.inBandCount}/${post.count}；均值绝对偏差 ${fmt(before)} → ${fmt(after)}，原始点 MAE ${fmt(pre.mae)} → ${fmt(post.mae)}`,
    detail: {
      direction, lower, upper, postMeanInBand, preMeanAbsError: before, postMeanAbsError: after,
      preMae: pre.mae, postMae: post.mae, preRawCount: pre.count, postRawCount: post.count, postInBandCount: post.inBandCount,
    },
  }
}
