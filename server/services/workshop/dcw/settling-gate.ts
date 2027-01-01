/** Operator policy only. Never accept an interval, a clock or a signal list from an Agent. */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { ensureDataDir } from '@/shared/config/home.mjs'
import { AppError, ErrorCodes } from '../../../utils/errors'
import { saveJsonFileAtomic } from '../json-store.mjs'
import { getSamplingLineRun } from './line-run'
import type { TuningRecordV1 } from './tuning-history/types'
import { isTuningHistoryDisabled, tuningDb } from './tuning-history'
import { checkSettlingData, liveSignalsOk, MAX_GAP_MS, type SettlingSignal } from './settling-data'

interface Policy {
  minIntervalSec: number
  windowSec: number
  signals: SettlingSignal[]
}
interface Decision { ok: boolean, reason: string }
const deny = (reason: string): Decision => ({ ok: false, reason })
const pass = (reason = ''): Decision => ({ ok: true, reason })
const invalid = '稳态策略缺失或格式错误，请联系管理员核对，禁止继续调参。'
const state = globalThis as typeof globalThis & { __awSettling?: { busy: Set<string>, failed: Set<string> } }
const { busy, failed } = state.__awSettling ??= { busy: new Set<string>(), failed: new Set<string>() }

function object(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}
function seconds(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
}
function signal(value: unknown): value is SettlingSignal {
  if (!object(value) || typeof value.nodeId !== 'string' || !value.nodeId.trim()) return false
  // 快采可以收紧缺采上限，不允许放宽默认的 3 秒上限或替代工艺约束。
  if ('maxGapMs' in value && (typeof value.maxGapMs !== 'number' || !Number.isInteger(value.maxGapMs)
    || value.maxGapMs < 500 || value.maxGapMs > MAX_GAP_MS)) return false
  const fields = Object.keys(value).filter(k => k !== 'nodeId' && k !== 'maxGapMs')
  if (fields.includes('allowedValues') && (!Array.isArray(value.allowedValues) || !value.allowedValues.length
    || value.allowedValues.length > 64 || !value.allowedValues.every(x => Number.isFinite(x)))) return false
  if (!fields.length || fields.filter(k => k !== 'allowedValues').some(k => !['min', 'max', 'maxRange', 'maxDrift'].includes(k) || !Number.isFinite(value[k]))) return false
  const { min, max, maxRange, maxDrift } = value as unknown as SettlingSignal
  return !(min != null && max != null && min > max) && (maxRange ?? 0) >= 0 && (maxDrift ?? 0) >= 0
}
function policy(lineId: string): Policy | null {
  const path = process.env.AW_LINE_SETTLING_FILE
  const inline = process.env.AW_LINE_SETTLING_POLICIES
  if (path === undefined && inline === undefined) return null
  if (path !== undefined && (!isAbsolute(path) || inline !== undefined)) throw new Error(invalid)
  const lines: unknown = JSON.parse(path === undefined ? inline! : readFileSync(path, 'utf8').replace(/^\uFEFF/, ''))
  if (!object(lines)) throw new Error(invalid)
  if (!Object.hasOwn(lines, lineId)) return null
  const cfg = lines[lineId]
  if (!object(cfg) || Object.keys(cfg).some(k => !['minIntervalSec', 'windowSec', 'signals'].includes(k))) throw new Error(invalid)
  const { minIntervalSec, windowSec, signals } = cfg
  if (!seconds(minIntervalSec, 30, 86400) || !seconds(windowSec, 30, 900)
    || !Array.isArray(signals) || !signals.length || signals.length > 12 || !signals.every(signal)
    || new Set(signals.map(s => s.nodeId)).size !== signals.length
    || !signals.some(s => s.maxRange != null || s.maxDrift != null)) throw new Error(invalid)
  return { minIntervalSec, windowSec, signals }
}

export function settlingEnabled(lineId: string): boolean {
  try {
    return policy(lineId) != null
  }
  catch {
    return true
  }
}
export function settlingBusy(lineId: string) {
  return busy.has(lineId)
}

// A per-line marker is durable before the first device call. If interrupted, require
// operator recovery. A successful operator action can replace the marker.
function pathFor(lineId: string) {
  const hash = createHash('sha256').update(lineId).digest('hex')
  return join(ensureDataDir(), 'settling', hash + '.json')
}
interface Anchor {
  last: number
  inFlight: boolean
  trialId?: string
}
function readAnchor(lineId: string): Anchor {
  let text: string
  try {
    text = readFileSync(pathFor(lineId), 'utf8')
  }
  catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { last: 0, inFlight: false }
    throw err
  }
  const x: unknown = JSON.parse(text)
  if (!object(x) || x.lineId !== lineId || typeof x.last !== 'number' || !Number.isSafeInteger(x.last)
    || x.last < 0 || typeof x.inFlight !== 'boolean') throw new Error('invalid settling marker')
  if (x.trialId !== undefined && (typeof x.trialId !== 'string' || !x.trialId)) throw new Error('invalid trial')
  return { last: x.last, inFlight: x.inFlight, trialId: x.trialId }
}
function persist(lineId: string, a: Anchor) {
  try {
    saveJsonFileAtomic(pathFor(lineId), { ...a, lineId })
    failed.delete(lineId)
  }
  catch {
    failed.add(lineId)
    console.error('[settling] 无法持久化调节时间，已阻止自动调参')
  }
}
export function beginSettlingDispatch(lineId: string): () => void {
  if (busy.has(lineId)) throw new AppError(429, ErrorCodes.WRITE_FREQUENT, '稳态保护：同产线已有下发执行中。')
  if (!settlingEnabled(lineId)) return () => {}
  try {
    const previous = readAnchor(lineId)
    if (previous.inFlight) failed.add(lineId)
    else if (!failed.has(lineId)) persist(lineId, { ...previous, inFlight: true })
  }
  catch { failed.add(lineId) }
  busy.add(lineId)
  return () => {
    if (!busy.delete(lineId) || failed.has(lineId)) return
    try {
      const x = readAnchor(lineId)
      if (x.inFlight) persist(lineId, { ...x, inFlight: false })
    }
    catch { failed.add(lineId) }
  }
}

export function recordSettlingAction(lineId: string, trialId: string | undefined, verified: boolean, scope: 'single' | 'batch' = 'batch') {
  if (!busy.has(lineId) && !settlingEnabled(lineId)) return
  // One independent point cannot attest to all writes in an earlier batch.
  if (scope === 'single') {
    try {
      const prior = readAnchor(lineId)
      trialId = prior.trialId
      verified = verified && !failed.has(lineId) && (busy.has(lineId) || !prior.inFlight)
    }
    catch { verified = false }
  }
  // A partial/unknown driver outcome is never proof of recovery. Retain the
  // hard stop across a restart until an independently verified action.
  persist(lineId, { last: Date.now(), inFlight: !verified, trialId })
  if (!verified) failed.add(lineId)
}

function anchor(lineId: string) {
  const a = readAnchor(lineId)
  if (failed.has(lineId) || (a.inFlight && !busy.has(lineId)) || a.last > Date.now()) throw new Error('unverified dispatch')
  return a.last
}
function interval(cfg: Policy, last: number): Decision {
  const wait = Math.ceil((last + cfg.minIntervalSec * 1000 - Date.now()) / 1000)
  return wait > 0
    ? deny(`稳态保护：调节间隔至少 ${cfg.minIntervalSec}s，还需等待 ${wait}s。到时须重新检查稳态，不要连续提交。`)
    : pass()
}
// A missing/ambiguous write receipt cannot prove that a cached sample is post-write.
export function settlingObservationStart(lineId: string, startedAt: string): number {
  try {
    if (busy.has(lineId)) return Number.POSITIVE_INFINITY
    return Math.max(Date.parse(startedAt), anchor(lineId)) + 1
  }
  catch { return Number.POSITIVE_INFINITY }
}

export function checkSettlingInterval(lineId: string): Decision {
  try {
    const cfg = policy(lineId)
    return cfg ? interval(cfg, anchor(lineId)) : pass()
  }
  catch { return deny(invalid + ' 请复核上轮写入及持久化状态。') }
}

function awaitingReview(lineId: string): boolean {
  const { trialId } = readAnchor(lineId)
  if (!trialId) return false
  const row = tuningDb().prepare(`SELECT record_json FROM tuning_records
    WHERE id = ? AND line_id = ? AND kind = 'trial'`).get(trialId, lineId)
  if (typeof row?.record_json !== 'string') return true
  const action = JSON.parse(row.record_json) as TuningRecordV1
  const dispatch = action.dispatch
  if (!action.lineRunId || action.id !== trialId || !dispatch || !action.dispatchedAt || action.executionStatus !== 'accepted'
    || action.verificationStatus !== 'verified' || !dispatch.total || dispatch.perNode.length !== dispatch.total) return true
  // A read-only online takeover can change the active run. Judge the durable
  // action itself, then require new samples from the current run separately.
  const judged = new Map(action.judgments.map(j => [j.nodeId, j.verdict]))
  return dispatch.perNode.some(p => !p.ok || !p.nodeId || !['keep', 'rollback'].includes(judged.get(p.nodeId) ?? ''))
}

interface Receipt {
  lineId: string
  recipeId: string
  runId: string
  policy: string
  at: number
  checked: number
  until: number
}
const approvals = new WeakMap<Decision, Receipt>()

export function validateSettlingDecision(lineId: string, recipeId: string, decision: Decision): boolean {
  if (!decision.ok) return false
  try {
    const cfg = policy(lineId)
    const r = approvals.get(decision)
    if (!cfg || !r) return !cfg && !r
    const now = Date.now()
    const active = getSamplingLineRun(lineId)
    return r.lineId === lineId && r.recipeId === recipeId && active?.recipeId === recipeId
      && r.runId === active.runId && r.policy === JSON.stringify(cfg)
      && r.at === anchor(lineId) && now >= r.checked && now <= r.until
      && liveSignalsOk(lineId, cfg.signals)
  }
  catch { return false }
}

export async function checkSettlingGate(lineId: string, recipeId: string): Promise<Decision> {
  let cfg
  try {
    cfg = policy(lineId)
  }
  catch { return deny(invalid) }
  if (!cfg) return pass()
  try {
    const run = getSamplingLineRun(lineId)
    if (!run || run.recipeId !== recipeId || !Number.isFinite(Date.parse(run.startedAt))) return deny('稳态保护：需要当前产线和配方的有效采集批次。')
    const at = anchor(lineId)
    const since = Math.max(at, Date.parse(run.startedAt))
    const timer = interval(cfg, since)
    if (!timer.ok) return timer
    if (isTuningHistoryDisabled() || awaitingReview(lineId)) return deny('稳态保护：先完成上轮试调复测与判定，再查询调控历史。')
    const evidence = await checkSettlingData(lineId, recipeId, cfg.windowSec, cfg.signals, since)
    if (!evidence.ok) return deny('稳态保护：' + evidence.reason)
    if (at !== anchor(lineId) || getSamplingLineRun(lineId)?.runId !== run.runId
      || JSON.stringify(cfg) !== JSON.stringify(policy(lineId))) return deny('稳态保护：检查期间工况或策略改变，请重新评估。')
    const decision = pass(`最近 ${cfg.windowSec}s 稳态条件通过，仍需核对操作权限和工艺约束。`)
    const checked = Date.now()
    approvals.set(decision, {
      lineId, recipeId, runId: run.runId, policy: JSON.stringify(cfg), at, checked,
      until: evidence.freshUntilMs ?? checked,
    })
    return decision
  }
  catch { return deny('稳态保护：无法核实调节记录或采集窗口，请复核上轮写入、数据源和持久化状态。') }
}

export async function describeSettlingGate(lineId: string, recipeId: string): Promise<string> {
  try {
    const cfg = policy(lineId)
    if (!cfg) return '未配置额外稳态策略。按试验节拍及配方频控执行，复测、总结后再调节。'
    const message = busy.has(lineId) ? '同线执行中' : (await checkSettlingGate(lineId, recipeId)).reason
    return `调节间隔 ≥${cfg.minIntervalSec}s，连续观察 ${cfg.windowSec}s，检查 ${cfg.signals.length} 项。当前：${message}`
  }
  catch { return invalid }
}
