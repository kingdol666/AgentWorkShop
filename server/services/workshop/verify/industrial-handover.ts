import { z } from 'zod'
import { summarizeTrialArchive, trialArchiveSchema } from '../dcw/tuning-history/trial-archive'
import type { A2AArtifact } from '../types/a2a'

/** Explicit observation target. Neither an authorization to write nor a substitute for goal verification. */
export const handoverSchema = z.object({
  nodeId: z.string().trim().min(1).max(128).regex(/^[\w.:-]+$/),
  target: z.number().finite(),
  tolerance: z.number().finite().positive(),
  archive: trialArchiveSchema.optional(),
}).strict()
export type IndustrialHandover = z.infer<typeof handoverSchema>

export function handoverInstructions(spec: IndustrialHandover): string {
  return [
    `交班测点 ${spec.nodeId}，目标 ${spec.target}，允许绝对偏差小于 ${spec.tolerance}。交班前再查询本批次最新读数，列出采样时间。不要把历史均值、写入回执或单点入带当作当前稳态。`,
    '按台账引用来源，区分申请、批准人身份、写入、复测和部署。交付时平台独立复核，未证实时只建议观察或人工复核。',
    ...(spec.archive ? [summarizeTrialArchive(spec.archive)] : []),
  ].join('\n')
}

export interface LiveObservation {
  value: number | null
  at: number
  good: boolean
  unit: string
}
export function assessHandover(spec: IndustrialHandover, reading: LiveObservation, checkedAt: number,
  observedSince: number, gate: { ok: boolean, reason: string }) {
  const age = checkedAt - reading.at
  const fresh = reading.good && Number.isFinite(reading.value) && Number.isFinite(age)
    && age >= 0 && age <= 3000 && reading.at >= observedSince
  const inside = fresh && reading.value! > spec.target - spec.tolerance && reading.value! < spec.target + spec.tolerance
  const band = !fresh ? 'unknown' : inside ? 'inside' : 'outside'
  // Stability policy can cover different signals. It never proves sustained conformance of this target.
  const stable = fresh && gate.ok
  const next = !fresh
    ? '重新采样并检查质量，暂缓调参'
    : !stable
        ? '等待复测，暂缓调参'
        : band === 'inside'
          ? '维持设定，继续核实完整窗口'
          : '复核偏差、历史和联锁，再由操作员审核下一步'
  return {
    checkedAt: new Date(checkedAt).toISOString(),
    nodeId: spec.nodeId,
    target: spec.target,
    tolerance: spec.tolerance,
    value: fresh ? reading.value : null,
    unit: reading.unit,
    sampledAt: Number.isFinite(reading.at) ? new Date(reading.at).toISOString() : null,
    ageMs: Number.isFinite(age) ? age : null,
    band,
    policyPassed: stable,
    reason: gate.reason,
    next,
  }
}

export type HandoverEvidence = ReturnType<typeof assessHandover>
export function formatHandover(e: HandoverEvidence, spec: IndustrialHandover): string {
  const live = e.band === 'unknown'
    ? '未证实（质量、时间或写后样本不足）'
    : `${e.value} ${e.unit}，瞬时${e.band === 'inside' ? '入带' : '越带'}`
  return [
    `平台交班核验 · ${e.checkedAt} · ${e.nodeId} 目标 ${e.target}，容差 <${e.tolerance}`,
    `当前读数：${live}。采样 ${e.sampledAt ?? '未知'}，数据年龄 ${e.ageMs ?? '未知'} ms。`,
    `稳态策略：${e.policyPassed ? '通过' : '未确认'}。规范依据：${e.reason}`,
    `建议：${e.next}。单次观测不能证明持续达标或配方已固化。`,
    ...(spec.archive ? [summarizeTrialArchive(spec.archive)] : []),
  ].join('\n')
}

// Only this process can bind a receipt to this exact artifact and task. JSON copies cannot forge it.
const signed = new WeakMap<A2AArtifact, string>()
export function markHandover(taskId: string, artifact: A2AArtifact) {
  signed.set(artifact, taskId)
  return artifact
}
export function hasHandover(taskId: string, artifacts?: A2AArtifact[]) {
  return artifacts?.some(artifact => signed.get(artifact) === taskId) ?? false
}
