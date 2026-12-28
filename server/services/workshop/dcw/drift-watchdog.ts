/**
 * R70 · R67-D4 设备设定漂移看门狗（只读，不自动写 PLC、不创建可执行审批卡）。
 *
 * - 基准：活动运行窗冻结的配方版本参数（或旧数据同版本配方定义）；无可靠基准 → unknown。
 * - 实际值：优先独立新鲜回读；离线/陈旧/无读数 → unknown，不把缓存伪装成同步。
 * - 活动优化/试验的已知受控偏移单独标记 controlled；活动不确定时保持 unknown。
 * - 去重告警：仅状态签名变化时通知与审计；恢复 in_sync 时记录 cleared。
 */
import { getDcwLineRepo } from './dcw-line.repo'
import { getDcwRecipeRepo } from './dcw-recipe.repo'
import { getActiveLineRun, getAllActiveLineRuns } from './line-run'
import { writeTolerance } from './dcw-runtime'
import { getRecipeRollBackManager } from './recipe-rollback-manager'
import { recordOps } from '../ops/ops'
import { notifyLineOperators } from '../runtime/line-notify'
import type { RecipeParam } from '@/shared/dcw-protocol'

export type DriftStatus = 'in_sync' | 'drifted' | 'unknown'

export interface DriftNodeIssue {
  nodeId: string
  nodeName: string
  expected: number
  actual: number | null
  delta: number | null
  tolerance: number
  source?: 'readback' | 'cached'
  reason?: string
}

export interface LineDriftState {
  lineId: string
  status: DriftStatus
  checkedAt: string
  recipeId?: string
  recipeVersion?: number | null
  runId?: string | null
  reason?: string
  drifted: DriftNodeIssue[]
  unknown: DriftNodeIssue[]
  controlled: DriftNodeIssue[]
}

export interface DriftControllerPort {
  byId(id: string): { id: string, name: string, lineId?: string, enabled?: boolean, value?: number | null, readValue?: number | null, lastReadAt?: string | null, decimals?: number, tolerance?: number, state?: string, holdBlocked?: boolean } | undefined
  readNow(id: string): Promise<{ ok: boolean, value: number | null, message: string }>
}

const STATES = new Map<string, LineDriftState>()
const ALERT_SIG = new Map<string, string>()
let pollInFlight: Promise<void> | null = null

export function getLineDriftState(lineId: string): LineDriftState | null {
  return STATES.get(lineId) ?? null
}

export function getAllLineDriftStates(): Record<string, LineDriftState> {
  return Object.fromEntries(STATES.entries())
}

/** 停线、换窗或测试清理时丢弃旧检查结果；迟到读数不得重新发布。 */
export function clearDriftState(lineId?: string): void {
  if (lineId) {
    STATES.delete(lineId)
    ALERT_SIG.delete(lineId)
  }
  else {
    STATES.clear()
    ALERT_SIG.clear()
  }
}

function sameRun(
  active: ReturnType<typeof getActiveLineRun>,
  expected: NonNullable<ReturnType<typeof getActiveLineRun>>,
): boolean {
  return Boolean(active
    && active.lineId === expected.lineId
    && active.runId === expected.runId
    && active.recipeId === expected.recipeId
    && (active.recipeVersion ?? null) === (expected.recipeVersion ?? null)
    && active.startedAt === expected.startedAt)
}

function toleranceOf(node: { decimals?: number } & Record<string, unknown>): number {
  try {
    return Number(writeTolerance(node as never))
  }
  catch {
    return Math.max(0, 10 ** -(Number(node.decimals ?? 0) || 0))
  }
}

/**
 * 检查单条产线（只读）。`read` 为 false 时只看新鲜缓存（测试/降频场景可用）。
 */
export async function detectLineDrift(
  lineId: string,
  port: DriftControllerPort,
  opts: { now?: number, read?: boolean, staleMs?: number } = {},
): Promise<LineDriftState> {
  const now = opts.now ?? Date.now()
  const checkedAt = new Date(now).toISOString()
  const active = getActiveLineRun(lineId)
  if (!active) {
    clearDriftState(lineId)
    return { lineId, status: 'unknown', checkedAt, reason: 'no_active_run', drifted: [], unknown: [], controlled: [] }
  }
  const recipe = getDcwRecipeRepo().byId(active.recipeId)
  if (!recipe) {
    const out = { lineId, status: 'unknown' as const, checkedAt, runId: active.runId, recipeId: active.recipeId, reason: 'recipe_missing', drifted: [], unknown: [], controlled: [] }
    STATES.set(lineId, out)
    return out
  }
  const history = (recipe.paramsHistory ?? []).find(h => h.version === active.recipeVersion)
  const expectedParams = history?.params?.length
    ? history.params
    : (active.recipeVersion == null || active.recipeVersion === recipe.version ? recipe.params : null)
  if (!expectedParams || expectedParams.length === 0) {
    const out = { lineId, status: 'unknown' as const, checkedAt, runId: active.runId, recipeId: active.recipeId, recipeVersion: active.recipeVersion ?? null, reason: 'baseline_missing', drifted: [], unknown: [], controlled: [] }
    STATES.set(lineId, out)
    return out
  }
  const openTargets = new Map<string, number>()
  try {
    const open = getRecipeRollBackManager().records({ lineId, recipeId: active.recipeId, status: 'open', limit: 100 })
    for (const o of open) {
      const target = o.params?.[0]?.to
      if (typeof target === 'number' && Number.isFinite(target)) openTargets.set(o.nodeId, target)
    }
  }
  catch { /* open record availability is optional; absence must not create false sync */ }

  const drifted: DriftNodeIssue[] = []
  const unknown: DriftNodeIssue[] = []
  const controlled: DriftNodeIssue[] = []
  for (const p of expectedParams as RecipeParam[]) {
    // 每次 await 前都确认检查仍属于同一活动窗口；旧窗口的迟到读不得发布状态。
    if (!sameRun(getActiveLineRun(lineId), active)) {
      const late = { lineId, status: 'unknown' as const, checkedAt, reason: 'run_changed', drifted: [], unknown: [], controlled: [] }
      return late
    }
    const node = port.byId(p.nodeId)
    if (!node) {
      unknown.push({ nodeId: p.nodeId, nodeName: p.nodeId, expected: p.value, actual: null, delta: null, tolerance: 0, reason: 'node_missing' })
      continue
    }
    if (node.enabled === false) {
      unknown.push({ nodeId: node.id, nodeName: node.name, expected: p.value, actual: null, delta: null, tolerance: 0, reason: 'node_disabled' })
      continue
    }
    if (node.lineId && node.lineId !== lineId) {
      unknown.push({ nodeId: node.id, nodeName: node.name, expected: p.value, actual: null, delta: null, tolerance: 0, reason: 'node_line_mismatch' })
      continue
    }
    if (node.holdBlocked === true || node.state === 'writing') {
      unknown.push({ nodeId: node.id, nodeName: node.name, expected: p.value, actual: null, delta: null, tolerance: 0, reason: 'write_in_flight' })
      continue
    }
    const tolerance = toleranceOf(node as never)
    let actual: number | null = null
    let readReason = ''
    if (opts.read !== false) {
      try {
        const r = await port.readNow(node.id)
        if (!sameRun(getActiveLineRun(lineId), active)) {
          return { lineId, status: 'unknown', checkedAt, reason: 'run_changed', drifted: [], unknown: [], controlled: [] }
        }
        if (r.ok && r.value != null && Number.isFinite(Number(r.value))) {
          actual = Number(r.value)
        }
        else readReason = r.message || 'readback_failed'
      }
      catch (err) {
        readReason = err instanceof Error ? err.message : String(err)
      }
    }
    else {
      readReason = 'readback_disabled'
    }
    // 缓存/旧 readValue 只是诊断快照，不能替代本次独立回读证明同步或漂移。
    if (actual == null) {
      unknown.push({ nodeId: node.id, nodeName: node.name, expected: p.value, actual: null, delta: null, tolerance, reason: (readReason || 'no_fresh_readback').slice(0, 160) })
      continue
    }
    const delta = Number((actual - p.value).toFixed(6))
    if (Math.abs(actual - p.value) <= tolerance) continue
    const openTarget = openTargets.get(node.id)
    if (openTarget != null && Math.abs(actual - openTarget) <= tolerance) {
      controlled.push({ nodeId: node.id, nodeName: node.name, expected: p.value, actual, delta, tolerance, source: 'readback', reason: 'active_optimization_offset' })
      continue
    }
    drifted.push({ nodeId: node.id, nodeName: node.name, expected: p.value, actual, delta, tolerance, source: 'readback' })
  }
  if (!sameRun(getActiveLineRun(lineId), active)) {
    return { lineId, status: 'unknown', checkedAt, reason: 'run_changed', drifted: [], unknown: [], controlled: [] }
  }
  const status: DriftStatus = drifted.length > 0 ? 'drifted' : unknown.length > 0 ? 'unknown' : controlled.length > 0 ? 'unknown' : 'in_sync'
  const out: LineDriftState = {
    lineId, status, checkedAt, recipeId: active.recipeId, recipeVersion: active.recipeVersion ?? null, runId: active.runId,
    ...(status === 'unknown' && drifted.length === 0 && unknown.length === 0 && controlled.length > 0 ? { reason: 'active_operation' } : {}),
    drifted, unknown, controlled,
  }
  STATES.set(lineId, out)
  return out
}

function signatureOf(state: LineDriftState): string {
  // 只按逻辑状态去重；读数抖动（52→53）不应每轮触发新告警。
  return JSON.stringify({
    s: state.status,
    v: state.recipeVersion ?? null,
    r: state.runId ?? null,
    d: state.drifted.map(x => x.nodeId).sort(),
    u: state.unknown.map(x => [x.nodeId, x.reason ?? '']).sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    c: state.controlled.map(x => x.nodeId).sort(),
  })
}

function alertChanged(lineId: string, state: LineDriftState): void {
  const prevSig = ALERT_SIG.get(lineId) ?? ''
  const nextSig = signatureOf(state)
  const prev = STATES.get(lineId)
  // detectLineDrift 已写入 STATES；这里用 ALERT_SIG 记录上次已告警签名
  if (nextSig === prevSig) return
  ALERT_SIG.set(lineId, nextSig)
  if (state.status === 'drifted') {
    const summary = state.drifted.map(x => `${x.nodeName} ${x.expected}→${x.actual ?? '?'}`).join('; ').slice(0, 240)
    try {
      recordOps({
        actor: 'system', actorName: '设备漂移看门狗', actorKind: 'system',
        action: 'recipe.drift.detected', kind: 'recipe', targetKind: 'line', targetId: lineId,
        level: 'warn', lineId, recipeId: state.recipeId ?? '',
        summary: `检测到设备设定漂移 ${state.drifted.length} 项（只读告警，不自动写）:${summary}`,
        detail: { runId: state.runId ?? null, recipeVersion: state.recipeVersion ?? null, drifted: state.drifted, unknown: state.unknown, controlled: state.controlled },
      })
    }
    catch { /* audit failure must not turn into write */ }
    try {
      notifyLineOperators(lineId, {
        eventId: `recipe_drift:${lineId}:${nextSig}`.slice(0, 120),
        title: '⚠️ 设备设定与活动配方不一致（需人工确认恢复）',
        body: `产线 ${lineId} 检测到 ${state.drifted.length} 项漂移（只读检测，未自动下发/未创建可执行审批）:${summary}。请在产线页核对后由操作员确认既有恢复路径。`,
        payload: { lineId, runId: state.runId ?? null, recipeVersion: state.recipeVersion ?? null, drifted: state.drifted, unknown: state.unknown },
      })
    }
    catch { /* notify failure must not affect detection */ }
  }
  else if (prev && prev.status === 'drifted' && state.status === 'in_sync') {
    try {
      recordOps({
        actor: 'system', actorName: '设备漂移看门狗', actorKind: 'system',
        action: 'recipe.drift.cleared', kind: 'recipe', targetKind: 'line', targetId: lineId,
        level: 'info', lineId, recipeId: state.recipeId ?? '',
        summary: '设备设定已与活动配方一致（独立新鲜回读/受控偏移核对通过）',
        detail: { runId: state.runId ?? null, recipeVersion: state.recipeVersion ?? null },
      })
    }
    catch { /* ignore */ }
  }
}

/** 周期入口（每 30 s 由 DCW 控制器 sweep 触发）；无并发重入，不写设备。 */
export async function pollDriftWatchdog(port: DriftControllerPort, now = Date.now()): Promise<void> {
  if (pollInFlight) return pollInFlight
  pollInFlight = (async () => {
    try {
      const lines = new Set<string>()
      for (const line of getDcwLineRepo().all()) lines.add(line.id)
      for (const run of getAllActiveLineRuns()) lines.add(run.lineId)
      for (const lineId of lines) {
        try {
          // detectLineDrift 内部会更新 STATES；为保留旧状态用于 cleared 判断，先取快照。
          const previous = STATES.get(lineId)
          const state = await detectLineDrift(lineId, port, { now })
          if (previous && previous.status === state.status && signatureOf(previous) === signatureOf(state)) {
            // 状态未变也要更新 checkedAt 供 UI 显示
            STATES.set(lineId, state)
            continue
          }
          // detect 已覆盖 STATES；alertChanged 用 ALERT_SIG 自己判断签名变化
          const before = ALERT_SIG.get(lineId) ?? ''
          const after = signatureOf(state)
          if (before !== after) {
            STATES.set(lineId, previous ?? state)
            alertChanged(lineId, state)
            STATES.set(lineId, state)
          }
          else STATES.set(lineId, state)
        }
        catch { /* one line failure must not stop others */ }
      }
    }
    finally {
      pollInFlight = null
    }
  })()
  return pollInFlight
}
