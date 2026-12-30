import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AgentWorkspace } from '../server/services/workshop/agents/agent-interface'
import { runWithExecutionScope } from '../server/services/workshop/agents/execution-scope'
import { handleCompleteTask } from '../server/services/workshop/agents/host-tool-bridge/tools/progress'
import { runWithDeferredIndustrialApproval } from '../server/services/workshop/agents/industrial/deferred-approval'
import { getToolApprovals } from '../server/services/workshop/agents/tool-approvals'
import { setPlatformNoticeSink } from '../server/services/workshop/runtime/platform-notice'

test('complete_task waits for its DCW approval without closing the card or blocking other tasks or leases', async () => {
  const approvals = getToolApprovals()
  const agentId = 'p25-worker'
  const runtime = new AbortController()
  const scope = {
    agentId, channelId: 'p25', taskId: 'trial', assignmentGeneration: 2, executionLeaseId: 'current',
    signal: runtime.signal, runtimeSignal: runtime.signal, assertActive: () => {},
  }
  const state = { currentTaskId: 'trial', sessionId: 'session-p25', sourceChatMessageId: null, sourceChatDeliveryId: null, replyContext: null }
  const completed: string[] = []
  let lease = scope.executionLeaseId
  const ws = {
    getTask: async (id: string) => ({
      id, state: 'WORKING', assigneeId: agentId, assignmentGeneration: 2, executionLeaseId: lease,
    }),
    listTasks: async () => [],
    completeTask: async (id: string) => { completed.push(id) },
    myQueue: async () => ({ queued: [] }),
  } as unknown as AgentWorkspace
  const request = await runWithExecutionScope(scope, () => runWithDeferredIndustrialApproval({
    tool: 'recipe_trial', sessionId: 'session-p25', assertActive: () => {},
  }, async () => {
    const decision = await approvals.request(agentId, 'recipe:rc-p25', 'dcw', 'software test', { timeoutMs: 15000 })
    return { text: decision.comment, isError: !decision.approved }
  }))
  const card = JSON.parse(request.text)
  try {
    assert.equal(card.status, 'awaiting_approval')
    const denied = await handleCompleteTask({ summary: '已申请' }, state, ws)
    assert.equal(denied.isError, true)
    assert.match(denied.text, /审批.*回执/)
    assert.match(card.message, /complete_task/)
    assert.equal(state.currentTaskId, 'trial')
    assert.deepEqual(completed, [])
    assert.equal(approvals.findPending(card.approval_id)?.status, 'pending')
    await handleCompleteTask({ task_id: 'other' }, { ...state }, ws)
    lease = 'new'
    await handleCompleteTask({}, { ...state }, ws)
    assert.deepEqual(completed, ['other', 'trial'])
    lease = scope.executionLeaseId
    approvals.decide(card.approval_id, false, '已拒绝')
    assert.equal(approvals.findPending(card.approval_id), undefined)
    assert.equal((await handleCompleteTask({ summary: '操作被拒，未写入' }, state, ws)).isError, undefined)
    assert.deepEqual(completed, ['other', 'trial', 'trial'])
  }
  finally {
    approvals.cancelPendingForTask(scope.taskId, 'clean up')
    runtime.abort()
  }
})

for (const outcome of ['success', 'error', 'throw', 'cancel'] as const) {
  test(`task completion waits for an approved DCW operation to settle (${outcome})`, { timeout: 5000 }, async () => {
    const approvals = getToolApprovals()
    const runtime = new AbortController()
    const scope = {
      agentId: 'worker', channelId: 'line', taskId: 'task', assignmentGeneration: 3, executionLeaseId: 'lease',
      signal: runtime.signal, runtimeSignal: runtime.signal, assertActive: () => {},
    }
    const state = { currentTaskId: 'task', sessionId: 'p25', sourceChatMessageId: null, sourceChatDeliveryId: null, replyContext: null }
    const task = { id: 'task', state: 'WORKING', assigneeId: 'worker', assignmentGeneration: 3, executionLeaseId: 'lease' }
    let completed = 0
    const ws = {
      getTask: async () => task,
      listTasks: async () => [],
      completeTask: async () => { completed++ },
      myQueue: async () => ({ queued: [] }),
    } as unknown as AgentWorkspace
    const finish = Promise.withResolvers<undefined>()
    const receipt = Promise.withResolvers<boolean>()
    setPlatformNoticeSink({
      claim: () => true,
      deliver: (notice) => {
        if (notice.kind === 'tool-result') receipt.resolve(notice.ok)
        return true
      },
    })
    const request = await runWithExecutionScope(scope, () => runWithDeferredIndustrialApproval({
      tool: 'recipe_trial', sessionId: 'p25', assertActive: () => {},
    }, async () => {
      const decision = await approvals.request(scope.agentId, 'recipe:test', 'dcw', 'trial')
      if (!decision.approved) return { text: 'cancelled', isError: true }
      await finish.promise
      if (outcome === 'throw') throw new Error('readback failed')
      return { text: 'readback', isError: outcome === 'error' }
    }))
    const id = JSON.parse(request.text).approval_id
    try {
      if (outcome === 'cancel') {
        assert.equal(approvals.cancelPendingForTask(scope.taskId, 'cancelled', scope), 1)
      }
      else {
        approvals.decide(id, true, 'ok')
        assert.equal(approvals.findPending(id), undefined)
        assert.equal((await handleCompleteTask({}, state, ws)).isError, true)
        assert.equal(completed, 0)
        task.assignmentGeneration++
        assert.equal((await handleCompleteTask({}, { ...state }, ws)).isError, undefined)
        task.assignmentGeneration--
        assert.equal((await handleCompleteTask({}, state, ws)).isError, true)
        finish.resolve(undefined)
      }
      assert.equal(await receipt.promise, outcome === 'success')
      assert.equal((await handleCompleteTask({}, state, ws)).isError, undefined)
      assert.equal(completed, outcome === 'cancel' ? 1 : 2)
    }
    finally {
      finish.resolve(undefined)
      runtime.abort()
    }
  })
}
