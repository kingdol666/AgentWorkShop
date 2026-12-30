import { getDaqNodeRepo } from '../daq/daq-node.repo'
import type { TsdbPoint } from '../daq/storage/tsdb-port'
import { getSamplingLineRun } from './line-run'

export type SettlingSignal = {
  nodeId: string
  min?: number
  max?: number
  maxRange?: number
  maxDrift?: number
  maxGapMs?: number
  allowedValues?: number[]
}

// queryTagged 的 limit 按全部节点总量计算。多取一条探测截断，不能用半份历史解除联锁。
const MAX_ROWS = 120_000
export const MAX_GAP_MS = 3000

function gapLimit(signal: SettlingSignal): number {
  return signal.maxGapMs ?? MAX_GAP_MS
}

function allowed(signal: SettlingSignal, value: number): boolean {
  return Number.isFinite(value)
    && (signal.min == null || value >= signal.min)
    && (signal.max == null || value <= signal.max)
    && (signal.allowedValues === undefined || signal.allowedValues.includes(value))
}

/** 查询期间和实际下发前都要重验实时值，不能用先前已通过的历史窗口代替。 */
export function liveSignalsOk(lineId: string, signals: SettlingSignal[]): boolean {
  const repo = getDaqNodeRepo()
  const now = Date.now()
  return !!lineId.trim() && signals.length > 0 && signals.every((signal) => {
    const node = repo.byId(signal.nodeId)
    if (!signal.nodeId.trim() || !node?.enabled || node.lineId !== lineId || node.quality !== 'good'
      || (node.state !== 'ok' && node.state !== 'warn') || node.value == null || !node.lastAt) return false
    const age = now - Date.parse(node.lastAt)
    return age >= 0 && age <= gapLimit(signal) && allowed(signal, node.value)
  })
}

// 仅补偿相减时的浮点边界误差（如 25.1 - 24.9），状态字和绝对限值仍严格比较。
function exceedsDelta(a: number, b: number, limit: number): boolean {
  const tolerance = limit === 0 ? 0 : 2 * Number.EPSILON * Math.max(Math.abs(a), Math.abs(b))
  return Math.abs(a - b) > limit + tolerance
}

function signalProblem(signal: SettlingSignal, points: TsdbPoint[], from: number, to: number): string | null {
  const gap = gapLimit(signal)
  if (!points.length || points[0]!.at - from > Math.min(2000, gap) || to - points.at(-1)!.at > gap)
    return `窗口首尾缺少新鲜样本（首段上限 ${Math.min(2000, gap)}ms，末段上限 ${gap}ms）`
  let previous = from
  let covered = 0
  let lastBucket = -1
  let low = Infinity
  let high = -Infinity
  let earlyMean = 0
  let lateMean = 0
  let nEarly = 0
  let nLate = 0
  const middle = (from + to) / 2
  // (from, to]，每秒去重计覆盖率。质量、限值和极差按原始点检查，防止秒均值掩盖短时尖峰。
  for (const { at, value, state, quality } of points) {
    if (!Number.isSafeInteger(at) || at <= previous || at > to) return '采样时间异常'
    if (at - previous > gap) return `连续缺采，间隔 ${at - previous}ms 超过 ${gap}ms`
    if (typeof value !== 'number' || !Number.isFinite(value) || quality !== 'good' || (state !== 'ok' && state !== 'warn'))
      return '窗口内出现报警或不可信样本'
    if (!allowed(signal, value)) return '窗口内有样本超出允许值或工艺限值'
    const bucket = Math.floor((at - from - 1) / 1000)
    if (bucket !== lastBucket) covered++
    lastBucket = bucket
    previous = at
    low = Math.min(low, value)
    high = Math.max(high, value)
    // 增量均值避免两半窗样本数不同时，恒定小数读数因累加误差而触发零漂移限制。
    if (at <= middle) earlyMean += (value - earlyMean) / ++nEarly
    else lateMean += (value - lateMean) / ++nLate
  }
  if (covered < Math.ceil((to - from) / 1000 * 0.8)) return '秒级采样覆盖不足 80%'
  if (signal.maxRange != null && exceedsDelta(high, low, signal.maxRange)) return '全窗极差超限'
  if (!Number.isFinite(earlyMean - lateMean) || (signal.maxDrift != null && exceedsDelta(earlyMean, lateMean, signal.maxDrift)))
    return '前后半窗均值漂移超限'
  return null
}

/** 仅用本次实际开线批次的完整原始窗口判稳。错误信息可回传 Agent，不透出未授权的传感器读数。 */
export async function checkSettlingData(
  lineId: string,
  recipeId: string,
  windowSec: number,
  signals: SettlingSignal[],
  sinceMs: number,
): Promise<{ ok: boolean, reason: string, freshUntilMs?: number }> {
  const reject = (reason: string) => ({ ok: false, reason })
  try {
    if (!Number.isInteger(windowSec) || windowSec < 30 || windowSec > 900 || !Number.isSafeInteger(sinceMs) || sinceMs < 0
      || !signals.length || signals.length > 12) return reject('稳态窗口配置无效')
    const run = getSamplingLineRun(lineId)
    if (!run || !lineId.trim() || run.lineId !== lineId || !recipeId.trim() || run.recipeId !== recipeId
      || !run.productId?.trim() || !run.runId?.trim()) return reject('缺少匹配当前产线、产品和配方的活动批次')
    const { productId, runId, startedAt } = run
    const to = Date.now()
    const from = to - windowSec * 1000
    const start = Math.max(Date.parse(startedAt), sinceMs)
    if (!Number.isFinite(start) || start > from) return reject('开线或上次动作之后尚未采满稳态窗口')

    if (!liveSignalsOk(lineId, signals)) return reject('稳态节点归属、实时读数、质量或时效不符合要求')
    const nodeIds = signals.map(s => s.nodeId)
    const { getTsdb, waitForTsdb } = await import('../daq/storage')
    await waitForTsdb()
    const tsdb = getTsdb()
    const rows = await tsdb.queryTagged({
      lineId, recipeId, productId, runId, nodeIds,
      fromMs: from + 1, toMs: to, limit: MAX_ROWS + 1,
    })
    if (getTsdb() !== tsdb || run !== getSamplingLineRun(lineId) || run.runId !== runId
      || run.productId !== productId || run.recipeId !== recipeId || run.startedAt !== startedAt)
      return reject('取证期间活动批次或数据源变化')
    if (Array.from(rows.values()).reduce((n, list) => n + list.length, 0) > MAX_ROWS)
      return reject('原始采样量过大，无法验证完整窗口')
    let freshUntilMs = to + MAX_GAP_MS
    for (const [index, signal] of signals.entries()) {
      const points = rows.get(signal.nodeId) ?? []
      const problem = signalProblem(signal, points, from, to)
      if (problem) return reject(`稳态信号 #${index + 1}：${problem}`)
      // 不同节点有不同的时效上限，最新取样的快速节点也可能最先过期。
      freshUntilMs = Math.min(freshUntilMs, points.at(-1)!.at + gapLimit(signal))
    }
    const now = Date.now()
    if (now < to || now > freshUntilMs) return reject('取证超时或系统时钟变化，请重新检查稳态')
    if (!liveSignalsOk(lineId, signals)) return reject('取证期间节点归属或实时信号变化，请重新检查稳态')
    return { ok: true, reason: '稳态窗口满足已配置约束', freshUntilMs }
  }
  catch {
    return reject('稳态数据读取失败，需重新取证')
  }
}
