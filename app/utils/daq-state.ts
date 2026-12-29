import type { DaqNodeView } from '#shared/daq-protocol'

export const daqStateLabel = {
  ok: 'daq.k41k5c062',
  warn: 'daq.k49z8v063',
  alarm: 'daq.k3xmid064',
  offline: 'daq.k44c2n065',
  stale: 'daq.qualityStale',
  uncertain: 'daq.qualityUncertain',
  bad: 'daq.qualityBad',
  idle: 'daq.k3ozyqz117',
  disabled: 'daq.k1disabl130',
  unassigned: 'daq.k3ootr6053',
  unknown: 'daq.stateUnknown',
} as const

export type RowState = keyof typeof daqStateLabel
type Reading = Pick<DaqNodeView, 'enabled' | 'lineId' | 'intervalMs' | 'lastAt' | 'state' | 'quality' | 'value' | 'lastError'>

export function isLiveReading(state: RowState): state is 'ok' | 'warn' | 'alarm' {
  return state === 'ok' || state === 'warn' || state === 'alarm'
}

/** Enabling a node alone does not mean its line is sampling. */
export function readingState(
  n: Reading,
  lineActive: boolean | undefined,
  controller: { running: boolean, defaultIntervalMs: number },
  now: number,
): RowState {
  if (!n.enabled) return 'disabled'
  if (!n.lineId) return 'unassigned'
  if (lineActive === undefined) return 'unknown'
  if (!lineActive) return 'idle'
  if (!controller.running) return 'offline'
  if (n.quality === 'bad' || n.quality === 'uncertain') return n.quality
  if (n.lastError && n.quality !== 'stale') return 'bad'
  const at = Date.parse(n.lastAt ?? '')
  const ttl = Math.max((n.intervalMs ?? controller.defaultIntervalMs) * 4, 12_000)
  if (n.quality === 'stale' || now - at > ttl) return 'stale'
  if (!Number.isFinite(at) || !Number.isFinite(n.value) || n.quality === 'offline') return 'offline'
  return n.state
}
