import type { WriteAckLevel } from '#shared/dcw-protocol'

export interface WriteEvidence {
  ok?: boolean
  ack?: WriteAckLevel
  verify?: { verdict: string }
}

export type WriteReceipt = WriteAckLevel | 'pending' | 'failed'

/** Only the write's own evidence can establish readback. Legacy success flags cannot. */
export function receiptOf(write: WriteEvidence): WriteReceipt {
  if (write.ok === false || write.verify?.verdict === 'failed') return 'failed'
  if (write.verify?.verdict === 'verified') return 'readback-verified'
  switch (write.ack) {
    case 'readback-verified': return write.verify?.verdict === 'unverified' ? 'unverified' : write.ack
    case 'transport-ack':
    case 'echo-ack':
    case 'unverified': return write.ack
    default: return 'pending'
  }
}

export function countReceipts(results: WriteEvidence[]) {
  const verified = results.filter(r => receiptOf(r) === 'readback-verified').length
  const failed = results.filter(r => receiptOf(r) === 'failed').length
  return { verified, failed, unverified: results.length - verified - failed, total: results.length }
}

export function approvalLabel(optimizer: boolean, simulated?: boolean): string {
  if (!optimizer) return 'dcwDetail.approveContinue'
  if (typeof simulated !== 'boolean') return 'dcwDetail.checkChanges'
  return simulated ? 'dcwDetail.approveSim' : 'dcwDetail.approveReal'
}
