/**
 * 启动对账(恢复悬挂的待审批)
 * (由 server/services/workshop/agents/hitl-decision.ts 按职责拆出;内容逐行原文搬运)
 */
import { activeHitlDecisions, log } from './shared'
import { getHitlRegistry, resolveHitlRuntime } from '../hitl-registry'
import { sendHitlNote } from '../../runtime/platform-notice'
import { getOps } from '../../ops/ops'
import { getAmlRuntime } from '../../aml/runtime'
import { reconcileOpenWriteAttempts } from '../../dcw/write-attempt-ledger'

// ============================================================================
// 启动对账(重启不自动批准)
// ============================================================================

export const g = globalThis as typeof globalThis & { __hitlReconciledAt?: string }

/**
 * 本进程启动水位:启动对账只处理**早于本进程**创建的条目。
 * 理由:原生会话随进程消亡,只有上一进程遗留的待办才"必然不可应答";
 * 本进程内新建的 pending 是 live 条目,绝不能被一次惰性对账误杀。
 */
export const PROCESS_STARTED_AT = new Date(Date.now() - process.uptime() * 1000).toISOString()

const executionMayBeUnknown = (status: string) => status === 'resolving' || status === 'delivery_unknown' || status === 'reconciling'
const unknownExecutionMessage = '执行结果未知,请先人工核对实际状态,不会自动重放'

/**
 * 启动对账:把随上一进程消亡的原生会话条目(非终态)全部置 failed,**绝不自动批准**。
 * - 默认只处理 `createdAt < PROCESS_STARTED_AT` 的条目(重启遗留);`force` 则处理全部非终态
 *   (运维/测试显式语义:视同重启);
 * - 逐条置 failed,保留上次裁决是否已进入执行的不确定性;本进程 live 条目保持原样;
 * - 幂等:同进程只跑一次(force 可重跑);无持久化层 → 返回空清单(纯内存脚手架)。
 */
export function reconcileHitlOnStartup(opts: { force?: boolean, error?: string, before?: string } = {}): {
  failed: number
  entries: Array<{ kind: string, id: string, status: string, channelId: string, nativeConfirmed: boolean }>
} {
  const manager = resolveHitlRuntime()
  const repo = manager?.groupChat?.hitl
  if (!manager || !repo) return { failed: 0, entries: [] }
  if (g.__hitlReconciledAt && !opts.force && !opts.before) {
    return { failed: 0, entries: [] }
  }
  g.__hitlReconciledAt = new Date().toISOString()
  try {
    const all = repo.listNonTerminal()
    const watermark = opts.before ?? PROCESS_STARTED_AT
    const stale = opts.force ? all : all.filter(r => r.createdAt < watermark)
    // Reconcile ambiguous writes even when every approval has already reached a decision.
    try {
      const report = reconcileOpenWriteAttempts(getAmlRuntime().db)
      if (report.notSent.length > 0 || report.unknown.length > 0) {
        log.warn(`[dcw] 写尝试对账:not_sent=${report.notSent.length} unknown=${report.unknown.length}(不自动重发)`)
      }
    }
    catch { /* 无治理库(纯内存脚手架)时跳过 */ }
    if (stale.length === 0) return { failed: 0, entries: [] }
    const sample = stale.slice(0, 10).map(r => `${r.kind}:${r.id}`).join(', ')
    const error = opts.error
      ?? `服务重启:原生会话已随上一进程失效,待办不可再应答(未自动批准);受影响 ${stale.length} 条:${sample}`
    const unknownIds = new Set(stale.filter(r => executionMayBeUnknown(r.status)).map(r => r.id))
    const errorFor = (id: string) => unknownIds.has(id) ? `${unknownExecutionMessage}。${error}` : error
    const resolved = stale.filter(r => repo.finalize(r.id, 'failed', { nativeConfirmed: false, error: errorFor(r.id) }))
    const failed = resolved.length
    log.warn(`[hitl] 启动对账:${failed} 条非终态待办置 failed(绝不自动批准)`)
    // 审批历史同步收敛:request 即落库的 pending 行(tool-approvals 出生留痕)随对账
    // 一并置 failed——重启后"审批历史"与"HITL 待办面"口径一致, forensic 不留半态。
    try {
      const hist = getOps()?.approvalHistory
      if (hist) {
        const now = new Date().toISOString()
        for (const row of hist.list(500)) {
          if (row.status !== 'pending' || row.createdAt >= watermark) continue
          hist.upsert({
            id: row.id,
            agentId: row.agentId,
            nodeId: row.nodeId,
            kind: row.kind,
            detail: row.detail,
            status: 'failed',
            comment: errorFor(row.id),
            decidedAt: now,
            createdAt: row.createdAt,
            payloadJson: row.payloadJson ?? '',
            choice: row.choice ?? null,
          })
        }
      }
    }
    catch { /* 历史同步失败不影响对账主流程 */ }
    // Agent 下次装配即从信箱看到重启对账结果及人工核对要求。
    try {
      const notices = new Map<string, { agentId: string, channelId?: string, sessionId?: string, pending: string[], unknown: string[] }>()
      for (const r of resolved) {
        if (!r.agentId) continue
        const channelId = r.channelId || undefined
        const sessionId = r.kind === 'dcw-approval' ? r.platformSessionId ?? undefined : undefined
        const key = sessionId ? JSON.stringify([r.agentId, channelId, sessionId]) : r.agentId
        const agg = notices.get(key) ?? { agentId: r.agentId, channelId, sessionId, pending: [], unknown: [] }
        const titles = unknownIds.has(r.id) ? agg.unknown : agg.pending
        titles.push(r.title ? `${r.kind}:${r.id} ${r.title}` : `${r.kind}:${r.id}`)
        notices.set(key, agg)
      }
      for (const agg of notices.values()) {
        const summary: string[] = []
        if (agg.pending.length) summary.push(`以下待裁决审批已失效,未自动批准。\n- ${agg.pending.join('\n- ')}`)
        if (agg.unknown.length) summary.push(`${unknownExecutionMessage}。\n- ${agg.unknown.join('\n- ')}`)
        else summary.push('如仍需执行请重新发起审批。')
        sendHitlNote({
          agentId: agg.agentId,
          channelId: agg.channelId,
          sessionId: agg.sessionId,
          title: '服务重启,挂起审批已失效',
          summary: summary.join('\n'),
        })
      }
    }
    catch (err) {
      log.warn(`[hitl] 启动对账补送失败(不影响对账结果): ${err instanceof Error ? err.message : err}`)
    }
    return {
      failed,
      entries: resolved.map(r => ({ kind: r.kind, id: r.id, status: r.status, channelId: r.channelId, nativeConfirmed: false })),
    }
  }
  catch (err) {
    log.error('[hitl] 启动对账失败:', err instanceof Error ? err.message : err)
    return { failed: 0, entries: [] }
  }
}

// ============================================================================
// 幻影清账(2026-10-04 实测:崩溃-重启窗后 DB 残留 9 行 pending,内存 registry
// 无对应条目 —— /hitl/pending 只读内存快照,这些行既不可见也不可裁,永世悬挂)
// ============================================================================

/**
 * 以**内存 registry 为本进程 live 权威**:DB 非终态行若不在 registry 中
 * (崩溃窗/对账遗漏/历史残留),一律 finalize('failed'),绝不自动批准。
 * 幂等且廉价:清干净后每次调用都是一次 listNonTerminal 零匹配扫描。
 * 供 /hitl/pending 等触碰面在 ensureHitlReconciled 之后调用。
 */
export function sweepPhantomHitl(): number {
  try {
    const manager = resolveHitlRuntime()
    const repo = manager?.groupChat?.hitl
    if (!manager || !repo) return 0
    const live = new Set(getHitlRegistry().snapshot().map(i => `${i.kind}:${i.id}`))
    let failed = 0
    const reason = '幻影清账:本进程内存面无此待办(崩溃窗残留),不可应答;按 fail-closed 置失败(未自动批准)'
    for (const r of repo.listNonTerminal()) {
      const key = `${r.kind}:${r.id}`
      if (live.has(key) || activeHitlDecisions.has(key)) continue
      const error = executionMayBeUnknown(r.status) ? `${unknownExecutionMessage}。${reason}` : reason
      if (repo.finalize(r.id, 'failed', { nativeConfirmed: false, error })) failed += 1
    }
    if (failed > 0) log.warn(`[hitl] 幻影清账:${failed} 条 DB 残留非终态待办置 failed(内存面无对应)`)
    return failed
  }
  catch (err) {
    log.warn('[hitl] 幻影清账失败(不影响主流程):', err instanceof Error ? err.message : err)
    return 0
  }
}
