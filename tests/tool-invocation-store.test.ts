import { test } from 'node:test'
import assert from 'node:assert/strict'

const { startAsyncInvocation, getAsyncInvocation } = await import('../server/services/workshop/agents/tool-invocation-store')

test('async tool invocation returns immediately, records result, and is pollable by id', async () => {
  const gate = Promise.withResolvers<{ text: string, isError?: boolean }>()
  const started = startAsyncInvocation({ agentId: 'ag-1', tool: 'line_start' }, () => gate.promise)
  assert.ok(started.id.startsWith('inv-'))
  assert.equal(started.status, 'running')
  assert.equal(getAsyncInvocation(started.id)?.status, 'running')
  gate.resolve({ text: 'approval timed out', isError: false })
  await new Promise(resolve => setTimeout(resolve, 0))
  const done = getAsyncInvocation(started.id)
  assert.equal(done?.status, 'done')
  assert.equal(done?.result?.text, 'approval timed out')
  assert.ok(done?.finishedAt)
})

test('async tool invocation records background errors without crashing the caller', async () => {
  const started = startAsyncInvocation({ agentId: 'ag-2', tool: 'line_stop' }, async () => {
    throw new Error('boom')
  })
  await new Promise(resolve => setTimeout(resolve, 0))
  const failed = getAsyncInvocation(started.id)
  assert.equal(failed?.status, 'error')
  assert.match(String(failed?.error), /boom/)
  assert.equal(getAsyncInvocation('inv-missing'), undefined)
})
