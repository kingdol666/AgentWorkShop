/**
 * R66-F1 回归：diag-bridge 异步回执必须携带发起回合的 sessionId。
 * 否则 platformNotice.deliver 跳过会话有效性校验、消息落 session_id=NULL 且 id 退化为随机值。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

const { buildNotice } = await import('../server/plugins-builtin/diag-bridge/host/receipt.mjs')

test('buildNotice 保留 run meta 的 sessionId', () => {
  const base = { line: 'ln-96a8453a', intent: 'quick-screen', agentId: 'ag-1', channelId: 'ch-1', sessionId: 'cs-1', status: 'completed', summary: 'ok', reportPath: 'report.md', score: 90, verdict: 'pass' }
  const done = buildNotice(base, 'run-1')
  if (done.sessionId !== 'cs-1') throw new Error('completed notice missing sessionId')
  const failed = buildNotice({ ...base, status: 'failed', error: 'boom' }, 'run-2')
  if (failed.sessionId !== 'cs-1') throw new Error('failed notice missing sessionId')
  const legacy = buildNotice({ ...base, sessionId: '' }, 'run-3')
  if ('sessionId' in legacy) throw new Error('empty sessionId should be omitted')
})

test('startDiagnosis 把 sessionId 写入 run meta', async () => {
  const kv = new Map<string, unknown>()
  const calls: Array<{ url: string }> = []
  const caps = { intents: [{ intent: 'quick-screen' }], harnesses: [{ id: 'omp', runs_capable: true, supported_intents: ['quick-screen'] }] }
  const ctx = {
    kv: {
      get: (k: string) => kv.get(k),
      set: (k: string, v: unknown) => { kv.set(k, v) },
      all: () => Object.fromEntries(kv.entries()),
    },
    config: { get: (k: string) => (k === 'plugins.diag-bridge.base_url' ? 'http://localhost:3210' : k === 'plugins.diag-bridge.contract' ? 'v1' : undefined) },
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    http: {
      get: async (url: string) => ({ ok: true, status: 200, json: async () => (url.endsWith('/capabilities') ? { success: true, data: caps } : { success: true }) }),
      post: async (url: string, body: unknown) => {
        calls.push({ url })
        return { ok: true, status: 202, json: async () => ({ data: { task_id: 'TASK-1', run_id: 'run-1', status: 'running', name: 'n1', body } }) }
      },
    },
  }
  const { startDiagnosis } = await import('../server/plugins-builtin/diag-bridge/host/diagnosis.mjs')
  const r = await startDiagnosis(ctx as never, {
    line: 'ln-96a8453a', lineScope: 'ln-96a8453a', question: 'q', scene: 's', source: 'agent',
    dataPaths: ['data/a.csv', 'data/b.csv'], harness: 'omp', agentId: 'ag-1', channelId: 'ch-1',
    sessionId: 'cs-1', analysisIntent: 'quick-screen',
  } as never)
  assert.equal(r.ok, true)
  assert.equal(calls.length, 1)
  const meta = kv.get('run:run-1') as { sessionId?: string }
  assert.equal(meta.sessionId, 'cs-1')
  const notice = buildNotice(meta as never, 'run-1')
  assert.equal(notice.sessionId, 'cs-1')
})
