import assert from 'node:assert/strict'
import { test } from 'node:test'
import { effectScope } from 'vue'
import { isLiveReading, readingState } from '../app/utils/daq-state'
import { useOpsLog, type OpsLogRow } from '../app/composables/workshop/useOpsLog'
import { useOperationsFeed } from '../app/pages/operations/composables/useOperationsFeed'

const controller = { running: true, defaultIntervalMs: 5000 }
const sample = {
  enabled: true, lineId: 'a', intervalMs: null,
  lastAt: new Date(0).toISOString(), state: 'ok', quality: 'good', value: 0, lastError: null,
} as const

test('configured, idle and stale readings are distinct from live zero and alarm values', () => {
  const state = (patch: Partial<Parameters<typeof readingState>[0]>) => readingState({ ...sample, ...patch }, true, controller, 12001)
  assert.equal(state({ enabled: false }), 'disabled')
  assert.equal(state({ lineId: '' }), 'unassigned')
  assert.equal(readingState(sample, false, controller, 60000), 'idle')
  assert.equal(readingState(sample, undefined, controller, 0), 'unknown')
  assert.equal(readingState(sample, true, { ...controller, running: false }, 1000), 'offline')
  assert.equal(state({ lastAt: 'invalid' }), 'offline')
  assert.equal(state({ value: null }), 'offline')
  assert.equal(state({ lastError: 'timeout' }), 'bad')
  assert.equal(state({ quality: 'uncertain' }), 'uncertain')
  assert.equal(state({ quality: 'stale' }), 'stale')
  assert.equal(state({ intervalMs: 1000 }), 'stale')
  assert.equal(readingState(sample, true, controller, 20000), 'ok')
  assert.equal(readingState(sample, true, controller, 20001), 'stale')
  assert.equal(isLiveReading(state({})), true)
  assert.equal(isLiveReading(state({ state: 'alarm' })), true)
  assert.equal(isLiveReading(state({ quality: 'stale' })), false)
})

test('editing filters or reconnecting does not mix streams across lines', async (t) => {
  const logs = useOpsLog()
  const scope = effectScope()
  t.after(() => scope.stop())
  const feed = scope.run(() => useOperationsFeed())!
  const queries: string[] = []
  t.mock.method(logs, 'fetchLogs', async ({ lineId }: { lineId: string }) => {
    queries.push(lineId)
    logs.results.length = 0
  })
  feed.q.lineId = 'a'
  await feed.doQuery()
  feed.q.lineId = 'b'
  assert.equal(feed.dirty.value, true)
  await feed.resync()
  function send(lineId: string) {
    logs.recent.unshift({ scope: 'line', lineId, at: '2026-01-01T00:00:00Z', action: 'daq.test' } as OpsLogRow)
  }
  send('a')
  send('b')
  assert.deepEqual(feed.rows.value.map(row => row.lineId), ['a'])
  const next = feed.doQuery()
  feed.q.lineId = 'c'
  send('a')
  send('b')
  send('c')
  await next
  assert.deepEqual(queries, ['a', 'a', 'b'])
  assert.deepEqual(feed.rows.value.map(row => row.lineId), ['b'])
  assert.equal(feed.dirty.value, true)
})
