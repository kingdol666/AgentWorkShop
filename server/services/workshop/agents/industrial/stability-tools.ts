/**
 * daq_wait_stable —— 自适应稳定等待(只读)。
 *
 * R63 实机:工艺 Agent 用 sleep 300 + sleep 270 盲等 + 20 次 daq_query 轮询,
 * 实际 2–3 min 关键指标已稳定却保守等满 12 min。本工具在平台侧按滑动窗口
 * (前窗 vs 后窗均值相对差)等待全部目标节点稳定,无需盲 sleep / 反复查询。
 *
 * 口径(确定性,无 LLM):
 *  - 每个节点取最近 2×window_seconds 的 1s 桶序列,比较 [t-2w,t-w) 与 [t-w,t] 均值;
 *  - 相对差 = |mean2-mean1| / max(|mean1|,|mean2|,1e-9) × 100% ≤ tolerance_pct;
 *  - 两窗均需 ≥ min_samples 拍且最新样本不过期;全部节点同时稳定才计一次确认;
 *  - 连续 confirm_windows 次确认(默认 1 = 60s 稳定窗 + 60s 确认窗)才返回;
 *  - 下发后调用必须带 since(写入完成时间)或 min_wait_seconds: since 后强制凑满
 *    两个完整窗口才开始比较,避免拿写入前的两窗误判“已稳定”立即返回;
 *  - 超时如实返回未稳定节点与原因,不编造结论;只读,绝不写设备。
 */
import { getDaqController } from '../../daq/daq-controller'
import { getDaqNodeRepo } from '../../daq/daq-node.repo'
import { currentExecutionScope } from '../execution-scope'
import { daqTargetsOf, type DaqQueryExecutionScope } from './daq-tools'

export interface StabilitySamplePoint {
  at?: number
  value?: number
  avg?: number
}

export type StabilitySampler = (nodeId: string, opts: {
  fromMs: number
  toMs: number
  bucketMs: number
  limit: number
}) => Promise<StabilitySamplePoint[]>

export interface StabilityTarget {
  id: string
  name: string
}

export interface NodeWindowStat {
  nodeId: string
  nodeName: string
  stable: boolean
  reason?: string
  preMean: number | null
  postMean: number | null
  diffPct: number | null
  preSamples: number
  postSamples: number
  min: number | null
  max: number | null
  latestAgeSec: number | null
}

export interface StabilityWaitResult {
  stable: boolean
  aborted: boolean
  elapsedMs: number
  checks: number
  nodes: NodeWindowStat[]
  reason: string
}

export interface StabilityWaitOptions {
  windowSeconds: number
  confirmWindows: number
  tolerancePct: number
  timeoutSeconds: number
  pollIntervalSeconds: number
  minSamples: number
  /** 写后保护:至少等待秒数(缺省 0,由 since 或工具参数提供) */
  minWaitSeconds?: number
  /** 写后保护:写入完成时间(epoch ms);到期后还要凑满两个完整对比窗 */
  sinceMs?: number | null
}

function mean(values: number[]): number {
  return values.reduce((a, b) => a + b, 0) / values.length
}

export function computeNodeWindowStat(
  target: StabilityTarget,
  points: StabilitySamplePoint[],
  nowMs: number,
  windowMs: number,
  minSamples: number,
  tolerancePct: number,
  maxStaleSec: number,
): NodeWindowStat {
  const pre: number[] = []
  const post: number[] = []
  let latestAt: number | null = null
  for (const p of points) {
    const at = Number(p.at)
    const value = Number(p.value ?? p.avg)
    if (!Number.isFinite(at) || !Number.isFinite(value)) continue
    if (latestAt == null || at > latestAt) latestAt = at
    if (at >= nowMs - 2 * windowMs && at < nowMs - windowMs) pre.push(value)
    else if (at >= nowMs - windowMs && at <= nowMs) post.push(value)
  }
  const base = {
    nodeId: target.id,
    nodeName: target.name,
    preSamples: pre.length,
    postSamples: post.length,
    latestAgeSec: latestAt == null ? null : Math.max(0, (nowMs - latestAt) / 1000),
    min: pre.length + post.length > 0 ? Math.min(...pre, ...post) : null,
    max: pre.length + post.length > 0 ? Math.max(...pre, ...post) : null,
  }
  if (pre.length < minSamples || post.length < minSamples) {
    return {
      ...base,
      stable: false,
      reason: `样本不足(前窗 ${pre.length}/${minSamples} 拍，后窗 ${post.length}/${minSamples} 拍)`,
      preMean: pre.length > 0 ? mean(pre) : null,
      postMean: post.length > 0 ? mean(post) : null,
      diffPct: null,
    }
  }
  const preMean = mean(pre)
  const postMean = mean(post)
  const diffPct = Math.abs(postMean - preMean) / Math.max(Math.abs(preMean), Math.abs(postMean), 1e-9) * 100
  if (base.latestAgeSec != null && base.latestAgeSec > maxStaleSec) {
    return {
      ...base,
      stable: false,
      reason: `数据陈旧(最新样本 ${base.latestAgeSec.toFixed(1)}s 前，阈值 ${maxStaleSec}s)`,
      preMean,
      postMean,
      diffPct,
    }
  }
  if (diffPct > tolerancePct) {
    return {
      ...base,
      stable: false,
      reason: `两窗均值差 ${diffPct.toFixed(3)}% > 阈值 ${tolerancePct}%`,
      preMean,
      postMean,
      diffPct,
    }
  }
  return { ...base, stable: true, preMean, postMean, diffPct }
}

export async function waitForStability(input: {
  targets: StabilityTarget[]
  options: StabilityWaitOptions
  sample: StabilitySampler
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  isAborted?: () => string | null
}): Promise<StabilityWaitResult> {
  const { targets, options: opts, sample } = input
  const now = input.now ?? (() => Date.now())
  const sleep = input.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)))
  const windowMs = Math.round(opts.windowSeconds * 1000)
  const pollIntervalMs = Math.round(opts.pollIntervalSeconds * 1000)
  const maxStaleSec = Math.max(15, opts.pollIntervalSeconds * 3)
  const startedAt = now()
  const deadline = startedAt + opts.timeoutSeconds * 1000
  const minWaitMs = Math.max(0, Math.round((opts.minWaitSeconds ?? 0) * 1000))
  const sinceMs = typeof opts.sinceMs === 'number' && Number.isFinite(opts.sinceMs) ? opts.sinceMs : null
  const guardUntilMs = Math.max(startedAt + minWaitMs, sinceMs != null ? sinceMs + 2 * windowMs : 0)
  let checks = 0
  let stableStreak = 0
  let nodes: NodeWindowStat[] = []

  for (;;) {
    const aborted = input.isAborted?.() ?? null
    if (aborted) {
      return { stable: false, aborted: true, elapsedMs: Math.max(0, now() - startedAt), checks, nodes, reason: aborted }
    }
    const t = now()
    if (t < guardUntilMs) {
      await sleep(Math.min(Math.max(1000, pollIntervalMs), guardUntilMs - t))
      continue
    }
    checks += 1
    nodes = []
    for (const target of targets) {
      let points: StabilitySamplePoint[] = []
      let readError = ''
      try {
        points = await sample(target.id, {
          fromMs: t - 2 * windowMs,
          toMs: t,
          bucketMs: 1000,
          limit: Math.min(5000, Math.max(20, Math.ceil(opts.windowSeconds * 2) + 20)),
        })
      }
      catch (err) {
        readError = err instanceof Error ? err.message : String(err)
      }
      if (readError) {
        nodes.push({
          nodeId: target.id, nodeName: target.name, stable: false, reason: `读取失败:${readError.slice(0, 120)}`,
          preMean: null, postMean: null, diffPct: null, preSamples: 0, postSamples: 0, min: null, max: null, latestAgeSec: null,
        })
        continue
      }
      nodes.push(computeNodeWindowStat(target, points, t, windowMs, opts.minSamples, opts.tolerancePct, maxStaleSec))
    }
    const allStable = nodes.length > 0 && nodes.every(n => n.stable)
    stableStreak = allStable ? stableStreak + 1 : 0
    if (allStable && stableStreak >= opts.confirmWindows) {
      return { stable: true, aborted: false, elapsedMs: Math.max(0, now() - startedAt), checks, nodes, reason: '全部目标节点稳定' }
    }
    const t2 = now()
    if (t2 >= deadline) {
      const unstable = nodes.filter(n => !n.stable).map(n => `${n.nodeName || n.nodeId}: ${n.reason ?? '未稳定'}`).join('；')
      return {
        stable: false,
        aborted: false,
        elapsedMs: Math.max(0, t2 - startedAt),
        checks,
        nodes,
        reason: `等待超时(${opts.timeoutSeconds}s)，未稳定节点：${unstable || '无'}`,
      }
    }
    const elapsed = t2 - startedAt
    const untilFullWindow = Math.max(0, 2 * windowMs - elapsed)
    const waitMs = Math.min(Math.max(pollIntervalMs, untilFullWindow), Math.max(1, deadline - t2))
    await sleep(waitMs)
  }
}

function parseNum(raw: unknown, label: string, min: number, max: number, fallback: number, integer = false): number | string {
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback
  const n = Number(raw)
  if (!Number.isFinite(n) || n < min || n > max || (integer && !Number.isInteger(n))) {
    return `${label} 必须是 ${min}–${max} 之间的${integer ? '整数' : '数字'}(收到 ${String(raw)})`
  }
  return n
}

function fmtNum(v: number | null): string {
  return v == null ? 'n/a' : String(Number(v.toPrecision(6)))
}

function renderWaitResult(result: StabilityWaitResult, opts: StabilityWaitOptions): string {
  const guard = [
    opts.sinceMs != null ? `since ${new Date(opts.sinceMs).toISOString()} 后强制满 2 窗` : '',
    opts.minWaitSeconds ? `至少等待 ${opts.minWaitSeconds}s` : '',
  ].filter(Boolean).join('，')
  const lines = [
    `${result.stable ? '稳定等待完成' : '稳定等待未通过'}（用时 ${(result.elapsedMs / 1000).toFixed(1)}s，检查 ${result.checks} 次；窗口 ${opts.windowSeconds}s×2，阈值 ${opts.tolerancePct}%，确认 ${opts.confirmWindows} 次${guard ? `；写后保护：${guard}` : ''}）:`,
  ]
  for (const n of result.nodes) {
    const diff = n.diffPct == null ? 'n/a' : `${n.diffPct.toFixed(3)}%`
    lines.push(`- ${n.nodeName || n.nodeId}(${n.nodeId}): ${fmtNum(n.preMean)} → ${fmtNum(n.postMean)}(Δ ${diff})，范围 [${fmtNum(n.min)}, ${fmtNum(n.max)}]，样本 ${n.preSamples}/${n.postSamples}，最新 ${n.latestAgeSec == null ? 'n/a' : `${n.latestAgeSec.toFixed(1)}s`}前 ${n.stable ? '✅ 稳定' : `❌ ${n.reason ?? '未稳定'}`}`)
  }
  lines.push(`结论: ${result.reason}。本工具只读，不写设备。`)
  return lines.join('\n')
}

function parseSinceMs(raw: unknown): { value: number | null, error?: string } {
  if (raw === undefined || raw === null || String(raw).trim() === '') return { value: null }
  const text = String(raw).trim()
  const numeric = Number(text)
  let ms: number
  if (text !== '' && Number.isFinite(numeric)) ms = numeric < 1e11 ? numeric * 1000 : numeric
  else ms = Date.parse(text)
  if (!Number.isFinite(ms)) return { value: null, error: `since 无法解析为 ISO 8601 时间或 epoch 毫秒(收到 ${text.slice(0, 60)})` }
  if (ms > Date.now() + 5000) return { value: null, error: 'since 晚于当前时间超过 5 秒，拒绝等待(请传写入完成时间)' }
  return { value: Math.round(ms) }
}

export async function toolDaqWaitStable(agentId: string, args: {
  node_id?: string
  node_ids?: string | string[]
  line_id?: string
  window_seconds?: number | string
  confirm_windows?: number | string
  tolerance_pct?: number | string
  timeout_seconds?: number | string
  poll_interval_seconds?: number | string
  min_samples?: number | string
  since?: string | number
  min_wait_seconds?: number | string
}, scope?: DaqQueryExecutionScope): Promise<{ text: string, isError?: boolean }> {
  const provided = (v: unknown): boolean => v !== undefined && v !== null && String(v).trim() !== ''
  const trustedScope = scope
    ? {
        sessionId: String(scope.sessionId ?? '').trim(),
        productId: String(scope.productId ?? '').trim(),
        lineId: String(scope.lineId ?? '').trim(),
        recipes: scope.recipes,
      }
    : undefined
  if (trustedScope && (!trustedScope.sessionId || !trustedScope.productId || !trustedScope.lineId || !Array.isArray(trustedScope.recipes))) {
    return { text: '会话产品作用域缺少可信 sessionId/productId/lineId，拒绝等待。', isError: true }
  }
  if (trustedScope && provided(args.line_id) && String(args.line_id).trim() !== trustedScope.lineId) {
    return { text: `line_id ${String(args.line_id).trim()} 与会话固定产线 ${trustedScope.lineId} 不一致，拒绝等待。`, isError: true }
  }
  const windowSeconds = parseNum(args.window_seconds, 'window_seconds', 10, 300, 60)
  const confirmWindows = parseNum(args.confirm_windows, 'confirm_windows', 1, 5, 1, true)
  const tolerancePct = parseNum(args.tolerance_pct, 'tolerance_pct', 0, 100, 0.5)
  const timeoutSeconds = parseNum(args.timeout_seconds, 'timeout_seconds', 10, 900, 300)
  const pollIntervalSeconds = parseNum(args.poll_interval_seconds, 'poll_interval_seconds', 2, 60, 10)
  const minSamples = parseNum(args.min_samples, 'min_samples', 2, 120, 8, true)
  const minWaitSeconds = parseNum(args.min_wait_seconds, 'min_wait_seconds', 0, 900, 0)
  for (const v of [windowSeconds, confirmWindows, tolerancePct, timeoutSeconds, pollIntervalSeconds, minSamples, minWaitSeconds]) {
    if (typeof v === 'string') return { text: v, isError: true }
  }
  const sinceParsed = parseSinceMs(args.since)
  if (sinceParsed.error) return { text: sinceParsed.error, isError: true }
  const opts: StabilityWaitOptions = {
    windowSeconds: windowSeconds as number,
    confirmWindows: confirmWindows as number,
    tolerancePct: tolerancePct as number,
    timeoutSeconds: timeoutSeconds as number,
    pollIntervalSeconds: pollIntervalSeconds as number,
    minSamples: minSamples as number,
    minWaitSeconds: minWaitSeconds as number,
    sinceMs: sinceParsed.value,
  }
  if (opts.timeoutSeconds * 1000 < 2 * opts.windowSeconds * 1000) {
    return { text: `timeout_seconds(${opts.timeoutSeconds}s) 必须至少是 2×window_seconds(${opts.windowSeconds}s × 2)，否则永远凑不齐对比窗口。`, isError: true }
  }
  if (sinceParsed.value == null && (minWaitSeconds as number) <= 0) {
    return { text: '写后稳定等待必须提供 since(写入完成时间，ISO 8601 或 epoch ms)或 min_wait_seconds>0，避免拿写入前的两窗误判“已稳定”立即返回。', isError: true }
  }
  if (minWaitSeconds as number > opts.timeoutSeconds) {
    return { text: `min_wait_seconds(${minWaitSeconds}s) 不能大于 timeout_seconds(${opts.timeoutSeconds}s)。`, isError: true }
  }
  if (sinceParsed.value != null) {
    const neededMs = Math.max(0, sinceParsed.value + 2 * opts.windowSeconds * 1000 - Date.now())
    if (neededMs > opts.timeoutSeconds * 1000 + 1000) {
      return { text: `timeout_seconds(${opts.timeoutSeconds}s) 不足以覆盖 since 之后两个完整对比窗(还需约 ${Math.ceil(neededMs / 1000)}s)，请增大 timeout_seconds。`, isError: true }
    }
  }
  const auth = daqTargetsOf(agentId, args.node_ids ?? args.node_id, trustedScope?.lineId ?? args.line_id)
  if ('error' in auth) return auth.error
  const { targets } = auth
  if (targets.length === 0) return { text: '没有可等待的数采节点。', isError: true }
  if (trustedScope) {
    const wrongLine = targets.filter((id) => {
      const nodeLine = getDaqNodeRepo().byId(id)?.lineId ?? ''
      return nodeLine !== trustedScope.lineId
    })
    if (wrongLine.length > 0) {
      return { text: `节点 ${wrongLine.join(', ')} 不属于会话固定产线 ${trustedScope.lineId}，拒绝等待。`, isError: true }
    }
  }
  const namedTargets: StabilityTarget[] = targets.map(id => ({
    id,
    name: getDaqNodeRepo().byId(id)?.name ?? id,
  }))
  const isAborted = (): string | null => {
    const exec = currentExecutionScope()
    if (!exec) return null
    if (exec.signal?.aborted) return '等待被中止(任务租约/回合已结束)'
    try {
      exec.assertActive()
    }
    catch (err) {
      return `等待被中止:${err instanceof Error ? err.message : String(err)}`
    }
    return null
  }
  const result = await waitForStability({
    targets: namedTargets,
    options: opts,
    sample: (nodeId, sampleOpts) => getDaqController().samples(nodeId, sampleOpts) as Promise<StabilitySamplePoint[]>,
    isAborted,
  })
  return { text: renderWaitResult(result, opts), ...(result.aborted ? { isError: true } : {}) }
}
