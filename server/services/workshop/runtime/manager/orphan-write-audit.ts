/**
 * 超时树的孤儿写对账（只读）：最近写尝试 → task.orphan_write 审计事件，不重发、不改账本。
 * manager 独立收尸与 scheduler tick 的 timeoutTree 共用（2026-11-30 评审：
 * 此前只有 manager 路径会计账，正常 tick 收口不留对账，P0-1 承诺在对账面上是空转的）。
 */
import { audit } from '../../ops/ops'

export function recordOrphanWriteAudit(
  root: { id: string, deadlineAt?: string | null },
  closed: Array<{ id: string }>,
): void {
  const taskIds = [root.id, ...closed.map(t => t.id)]
  const deadline = Date.parse(root.deadlineAt ?? '')
  const since = new Date((Number.isFinite(deadline) ? deadline : Date.now()) - 5 * 60_000).toISOString()
  void (async () => {
    try {
      const { getAmlRuntime } = await import('../../aml/runtime')
      const { recentWriteAttemptsForTasks } = await import('../../dcw/write-attempt-ledger')
      const db = getAmlRuntime()?.db
      if (!db) return
      const attempts = recentWriteAttemptsForTasks(db, taskIds, since)
      if (attempts.length === 0) return
      const latest = attempts[0]
      audit({
        actor: 'system',
        actorName: 'root-timeout',
        actorKind: 'system',
        action: 'task.orphan_write',
        kind: 'write',
        level: 'warn',
        targetKind: 'workspace-task',
        targetId: root.id,
        lineId: latest?.lineId ?? '',
        summary: `超时树 ${root.id.slice(0, 8)} 发现 ${attempts.length} 条写尝试（最近 ${latest?.nodeId ?? '-'} ${latest?.state ?? '-'} @ ${latest?.createdAt ?? '-'}），请人工核对设备状态`,
        detail: {
          rootId: root.id,
          taskIds,
          attempts: attempts.slice(0, 10).map(a => ({ id: a.id, nodeId: a.nodeId, state: a.state, at: a.createdAt })),
        },
      })
    }
    catch { /* 对账失败不阻断收尸 */ }
  })()
}
