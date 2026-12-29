import type { RecipeRunView } from '../../../../../shared/dcw-protocol'
import { getDcwController } from '../../dcw/dcw-controller'
import { summarizeAck } from '../../dcw/dcw-controller/write-verify'

type Result = RecipeRunView['results'][number]

/** 明确的补验结论优先。旧记录仅有 ok 时不能认定回读一致。 */
export function verifiedWrite(row: Result): boolean {
  return row.ok && (row.verify ? row.verify.verdict === 'verified' : row.ack === 'readback-verified')
}

export function batchReceipt(run: Pick<RecipeRunView, 'results' | 'ackSummary'>) {
  const results = run.results ?? []
  const acks = summarizeAck(results.map((row) => {
    if (!row.ok && row.verify?.verdict === 'verified') return { ok: false }
    return !row.verify && verifiedWrite(row) ? { ok: true, verify: { verdict: 'verified' } } : row
  }))
  const declared = run.ackSummary
  const consistent = !declared || (declared.total === acks.total && declared.verified === acks.verified
    && declared.failed === acks.failed && declared.unverified === acks.unverified)
  const complete = consistent && acks.total > 0 && acks.verified === acks.total
  const simulationNote = complete && results.some(r => r.nodeId && getDcwController().byId(r.nodeId)?.driver === 'mock')
    ? '【模拟驱动仅验证模拟状态回读，未验证实体设备或工艺效果】'
    : ''
  return { acks, complete, simulationNote }
}
