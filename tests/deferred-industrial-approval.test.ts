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
