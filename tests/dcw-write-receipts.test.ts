import { test } from 'node:test'
import assert from 'node:assert/strict'
import { useTownBus } from '../app/composables/workshop/useTownBus'
import { useDcwStream } from '../app/composables/workshop/useDcwStream'
import { countReceipts, receiptOf } from '../app/pages/dcw/composables/writeReceipt'
import { ackOf, diffOf, useOperationsFeed } from '../app/pages/operations/composables/useOperationsFeed'
import { useOpsLog, type OpsLogRow } from '../app/composables/workshop/useOpsLog'
import type { AepEnvelope } from '../shared/workshop-protocol'

const row = (detail: unknown) => ({ detailJson: JSON.stringify(detail), kind: 'write', action: 'dcw.write.manual' } as OpsLogRow)
const levels = ['readback-verified', 'echo-ack', 'transport-ack', 'unverified'] as const

test('only finite settings are displayed and zero is preserved on either side', () => {
  for (const prevValue of [null, undefined, false, '', '  ', [], {}, 'not a number']) {
    const diff = diffOf(row({ prevValue, eng: 0 }))
    assert.equal(diff?.prev, null)
    assert.equal(diff?.next, 0)
  }
  assert.equal(diffOf(row({ prevValue: 0, eng: null }))?.prev, 0)
  assert.equal(diffOf(row({ prevValue: 1, eng: null }))?.next, null)
  assert.equal(diffOf(row({ prevValue: '0', eng: '2.5' }))?.prev, 0)
  assert.equal(diffOf(row({ prevValue: null, eng: null })), null)
  assert.equal(diffOf(row(null)), null)
})

test('write evidence distinguishes all four levels, missing evidence and failed execution', () => {
  for (const ack of levels) {
    assert.equal(ackOf(row({ ack })), ack)
    assert.equal(receiptOf({ ok: true, ack }), ack)
  }
  assert.equal(ackOf(row({ ack: ['readback-verified'] })), null)
  assert.equal(receiptOf({ ok: true }), 'pending')
  assert.equal(receiptOf({ ok: false, ack: 'readback-verified' }), 'failed')
  assert.equal(receiptOf({ ok: true, ack: 'echo-ack', verify: { verdict: 'verified' } }), 'readback-verified')
  assert.deepEqual(countReceipts([{ ok: true }, { ok: true, ack: 'readback-verified' }, { ok: false }]),
    { verified: 1, failed: 1, unverified: 1, total: 3 })
})

test('a slow snapshot and duplicate push cannot drop or double-count write evidence', async (t) => {
  const dcw = useDcwStream()
  const bus = useTownBus()
  const unsub = dcw.ensureWsFeed()
  t.after(unsub)
  const at = '2026-01-01T00:00:00.000Z'
  const node = { id: 'n', lineId: 'line', value: 10, readValue: 7, name: 'Node' }
  const snapshot = { nodes: [node], controller: {}, history: [] }
  const write = { nodeId: 'n', lineId: 'line', at, templateRef: 'setpoint', ok: true, ack: 'transport-ack', value: 12, recipeRunId: 'run' }
  const emit = (payload: object) => bus.emit({ type: 'dcw.written', payload } as AepEnvelope)
  let finish!: (res: Response) => void
  t.mock.method(globalThis, 'fetch', async () => new Promise<Response>((resolve) => {
    finish = resolve
  }))
  const request = dcw.load()
  emit(write)
  finish(Response.json({ code: 0, data: snapshot }))
  await request
  emit(write)
  assert.equal(dcw.history.length, 1)
  assert.equal(dcw.history[0]?.ack, 'transport-ack')
  assert.equal(dcw.nodeById('n')?.readValue, 7)
  emit({ ...write, at: '2026-01-01T00:01:00.000Z', value: 15, ok: false, ack: 'unverified' })
  assert.equal(dcw.nodeById('n')?.value, 12)
  assert.equal(dcw.history[0]?.eng, 15)
  const refresh = dcw.load()
  emit(write)
  finish(Response.json({ code: 0, data: { ...snapshot, history: [{ ...write, id: 'authoritative', eng: 12, ack: undefined }] } }))
  await refresh
  assert.equal(dcw.history[0]?.id, 'authoritative')
  assert.equal(dcw.history[0]?.ack, 'transport-ack')
})

test('operations keep arrivals beyond the live ring size and across a slow REST query', async (t) => {
  const logs = useOpsLog()
  const feed = useOperationsFeed()
  let finish!: () => void
  t.mock.method(logs, 'fetchLogs', () => new Promise<void>((resolve) => {
    finish = resolve
  }))
  const request = feed.doQuery()
  for (let i = 0; i < 100; i++) {
    logs.recent.unshift({ ...row({ ack: 'echo-ack' }), lineId: 'l', scope: 'line', targetId: String(i), at: new Date(i).toISOString() })
    if (logs.recent.length > 40) logs.recent.pop()
  }
  finish()
  await request
  assert.equal(feed.rows.value.length, 100)
  assert.equal(feed.rows.value[0]?.targetId, '99')
  assert.equal(feed.rows.value.at(-1)?.targetId, '0')
})

test('expanding a live write loads only its unique authorised audit row without replacing the feed', async (t) => {
  const logs = useOpsLog()
  const feed = useOperationsFeed()
  const live = {
    ...row({ ack: 'readback-verified' }), id: 0, lineId: 'L', scope: 'line' as const, targetId: 'speed',
    actor: 'operator', at: '2026-01-01T00:00:00.012Z', summary: 'speed set',
  }
  const stored = { ...live, id: 41, detailJson: JSON.stringify({ ack: 'readback-verified', prevValue: 300.8, eng: 301.8 }) }
  const snapshots = logs.results.slice()
  const responses = [
    Response.json({ code: 'FORBIDDEN' }, { status: 403 }),
    Response.json({ code: 0, data: { logs: [stored, { ...stored, id: 42 }] } }),
    Response.json({ code: 0, data: { logs: [{ ...stored, targetId: 'other' }, { ...stored, lineId: 'other' }, stored] } }),
  ]
  const requests: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    requests.push(url)
    return responses.shift()
  })
  feed.acceptFrame(live)
  const current = feed.rows.value[0]!
  await feed.loadWriteDetail({ ...live, scope: 'system' })
  await feed.loadWriteDetail(stored)
  assert.equal(requests.length, 0)
  await feed.loadWriteDetail(current)
  assert.equal(diffOf(current), null)
  await feed.loadWriteDetail(current)
  assert.equal(diffOf(current), null)
  await Promise.all([feed.loadWriteDetail(current), feed.loadWriteDetail(current)])
  await feed.loadWriteDetail(current)
  assert.equal(requests.length, 3)
  const query = new URL(requests[0]!, 'http://localhost').searchParams
  assert.equal(query.get('lineId'), 'L')
  assert.equal(query.get('from'), current.at)
  assert.equal(query.get('to'), current.at)
  assert.equal(diffOf(current)?.prev, 300.8)
  assert.equal(diffOf(current)?.next, 301.8)
  assert.equal(ackOf(current), 'readback-verified')
  assert.equal(diffOf(live), null)
  assert.deepEqual(logs.results, snapshots)
  feed.acceptFrame(live)
  assert.equal(feed.rows.value.length, 1)
})
