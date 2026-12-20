import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ExecutionTurnSettled, currentExecutionScope, runWithExecutionScope } from '../server/services/workshop/agents/execution-scope'
import { runWithDeferredIndustrialApproval, signalDeferredIndustrialApproval } from '../server/services/workshop/agents/industrial/deferred-approval'
import type { ToolApproval } from '../server/services/workshop/agents/tool-approvals'
import { setPlatformNoticeSink, type PlatformNotice } from '../server/services/workshop/runtime/platform-notice'

function approval(): ToolApproval {
  return {
    id: 'ap-test', agentId: 'clone-a', nodeId: 'recipe-propose:recipe-a', kind: 'dcw',
    detail: 'Change simulator setpoint', createdAt: '', expiresAt: '2099-01-01T00:00:00Z',
    status: 'pending', comment: '', choice: null, decidedAt: null, decidedBy: '', decidedName: '',
  }
}

for (const outcome of ['approved', 'denied', 'expired', 'interrupted', 'turn-failed', 'revoked'] as const) {
  test(`deferred approval returns before a human decision and delivers ${outcome} to its session`, async () => {
    const runtime = new AbortController()
    const turn = new AbortController()
    const item = approval()
    const notices: PlatformNotice[] = []
    const delivered = Promise.withResolvers<undefined>()
    const decided = Promise.withResolvers<undefined>()
    let writes = 0
    let stale = false
    setPlatformNoticeSink({
      claim: () => true,
      deliver: (notice) => {
        notices.push(notice)
        delivered.resolve(undefined)
        return true
      },
    })

    const result = await runWithExecutionScope({
      agentId: item.agentId, channelId: 'channel-a', taskId: 'task-a', runtimeSignal: runtime.signal,
      signal: AbortSignal.any([runtime.signal, turn.signal]), assertActive: () => turn.signal.throwIfAborted(),
    }, () => runWithDeferredIndustrialApproval({
      tool: 'recipe_propose', sessionId: 'session-a', sourceMessageId: 'message-a',
      assertActive: () => { if (stale) throw new Error('approval scope revoked') },
    }, async () => {
      assert.equal(signalDeferredIndustrialApproval(item), true)
      await decided.promise
      if (item.status === 'approved') {
        currentExecutionScope()?.assertActive()
        writes += 1
      }
      return { text: 'simulator receipt' }
    }))

    assert.deepEqual(JSON.parse(result.text).status, 'awaiting_approval')
    assert.equal(writes, 0)
    assert.equal(notices.length, 0)
    turn.abort(outcome === 'turn-failed' ? new Error('harness failed after requesting approval') : new ExecutionTurnSettled())
    runtime.abort(outcome === 'interrupted' ? new Error('operator interrupted') : new ExecutionTurnSettled())
    item.status = outcome === 'denied' || outcome === 'expired' ? outcome : 'approved'
    item.choice = item.status === 'approved' ? 0 : null
    item.comment = '人工反馈，保留原文'
    stale = outcome === 'revoked'
    decided.resolve(undefined)
    await delivered.promise

    assert.equal(notices.length, 1)
    const notice = notices[0]
    assert.equal(notice?.kind, 'tool-result')
    assert.equal(notice.sessionId, 'session-a')
    assert.equal(notice.sourceMessageId, 'message-a')
    assert.equal(notice.taskId, 'task-a')
    assert.equal(notice.jobId, item.id)
    assert.equal(JSON.parse(notice.summary).feedback, item.comment)
    assert.equal(notice.ok, outcome === 'approved')
    assert.equal(writes, outcome === 'approved' ? 1 : 0)
  })
}

test('deferred approval stays pending in background, auto-cancels on timeout, and delivers an expired receipt', async () => {
  const notices: PlatformNotice[] = []
  const delivered = Promise.withResolvers<undefined>()
  setPlatformNoticeSink({
    claim: () => true,
    deliver: (notice) => {
      notices.push(notice)
      if (notice.kind === 'tool-result') delivered.resolve(undefined)
      return true
    },
  })
  const runtime = new AbortController()
  let writes = 0
  const result = await runWithExecutionScope({
    agentId: 'clone-expiry', channelId: 'channel-exp', runtimeSignal: runtime.signal, signal: runtime.signal, assertActive: () => {},
  }, () => runWithDeferredIndustrialApproval({
    tool: 'recipe_trial', sessionId: 'session-expiry', assertActive: () => {},
  }, async () => {
    const { getToolApprovals } = await import('../server/services/workshop/agents/tool-approvals')
    const decision = await getToolApprovals().request('clone-expiry', 'recipe:rc-expiry', 'dcw', 'deferred expiry test', { timeoutMs: 60 })
    if (decision.approved) writes += 1
    return { text: `approved=${decision.approved};${decision.comment}`, isError: false }
  }))
  assert.equal(JSON.parse(result.text).status, 'awaiting_approval')
  assert.equal(writes, 0)
  assert.equal(notices.length, 0, 'no receipt until the human decision or timeout')
  await Promise.race([
    delivered.promise,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout receipt not delivered')), 2000)),
  ])
  assert.equal(writes, 0, 'expired approval must never execute')
  const toolResults = notices.filter(n => n.kind === 'tool-result')
  assert.equal(toolResults.length, 1)
  const notice = toolResults[0]
  assert.equal(notice?.ok, false)
  const summary = JSON.parse(String(notice?.summary ?? '{}'))
  assert.equal(summary.decision, 'expired')
  assert.match(String(summary.feedback), /超时未处理/)
  assert.match(String(summary.result), /approved=false/)
  assert.ok(notices.some(n => n.kind === 'hitl-note'), 'expiry also emits an operator/agent hitl note')
  runtime.abort(new ExecutionTurnSettled())
})

test('an invocation with no approval returns its original result without a callback', async () => {
  const runtime = new AbortController()
  const result = await runWithExecutionScope({
    agentId: 'clone-a', channelId: 'channel-a', signal: runtime.signal, runtimeSignal: runtime.signal,
    assertActive: () => {},
  }, () => runWithDeferredIndustrialApproval({
    tool: 'recipe_propose', sessionId: 'session-a', assertActive: () => {},
  }, async () => ({ text: 'preflight rejected', isError: true })))
  assert.deepEqual(result, { text: 'preflight rejected', isError: true })
})
