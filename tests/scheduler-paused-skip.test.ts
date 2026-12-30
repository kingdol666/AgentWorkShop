/**
 * 调度规则不得触碰暂停任务（plan §7.2 门禁枚举）。
 *
 * 暂停是 paused_at 叠加层，TaskState 仍是 WORKING。停滞规则若只按 state 过滤，
 * 会在 stall 超时后对暂停任务发 notify，下一轮再发 complete/cancel —— 把
 * 人工暂停变成自动收口。这里直接驱动 ruleEngine 断言零决策。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SchedulerLoop } from '../server/services/workshop/runtime/scheduler-loop'
import { getToolApprovals } from '../server/services/workshop/agents/tool-approvals'

function makeLoop() {
  const lead = {
    agentId: 'lead-1',
    taskEngine: { isLegacyRecoveryBlocked: () => false },
  }
  const channelRuntime = {
    channelId: 'ch-pause',
    getAgents: () => [] as Array<{ agentId: string, getState: () => string }>,
  }
  return new SchedulerLoop(channelRuntime as never, lead as never, { tickMs: 1000, stallMs: 1000 })
}

function pausedTask() {
  const now = new Date().toISOString()
  return {
    id: 'task-paused',
    channelId: 'ch-pause',
    parentId: null,
    assigneeId: 'worker-1',
    creatorId: 'user-1',
    title: '已暂停任务',
    description: '',
    state: 'WORKING',
    progress: 0,
    retryCount: 0,
    artifacts: [],
    history: [],
    routeReason: '',
    createdAt: now,
    updatedAt: now,
    pausedAt: now,
    pauseReason: 'USER_PAUSE',
  }
}

test('G006-9 停滞规则跳过暂停的 WORKING 任务（不 notify、不 complete/cancel）', () => {
  const loop = makeLoop() as unknown as { ruleEngine: (s: unknown) => Array<{ kind: string }> }
  const task = pausedTask()
  const snapshot = (now: number) => ({
    tick: 1,
    now,
    tasks: [task],
    members: [{ agentId: 'worker-1', name: 'Worker', role: 'worker', state: 'idle' }],
    activeRootId: null,
  })
  const t0 = Date.now()
  assert.deepEqual(loop.ruleEngine(snapshot(t0)), [])
  assert.deepEqual(loop.ruleEngine(snapshot(t0 + 5000)), [])
  assert.deepEqual(loop.ruleEngine(snapshot(t0 + 10000)), [], '暂停任务不得被停滞规则自动收口')
})

test('等待数控审批的子任务不被停滞规则收回，拒绝后恢复正常计时', async () => {
  const loop = makeLoop() as unknown as { ruleEngine: (s: unknown) => Array<{ kind: string }> }
  const task = { ...pausedTask(), pausedAt: undefined, parentId: 'root', assignmentGeneration: 3, executionLeaseId: 'current' }
  const snapshot = (now: number) => ({ tick: 1, now, tasks: [task], members: [], activeRootId: null })
  const t0 = Date.now()
  const runtime = new AbortController()
  const pending = getToolApprovals().request(task.assigneeId, 'recipe:test', 'dcw', 'trial', {
    executionScope: {
      taskId: task.id, channelId: task.channelId, agentId: task.assigneeId,
      assignmentGeneration: task.assignmentGeneration, executionLeaseId: task.executionLeaseId,
      signal: runtime.signal, assertActive: () => {},
    },
  })
  try {
    for (const delta of [0, 5000, 10000]) assert.deepEqual(loop.ruleEngine(snapshot(t0 + delta)), [])
  }
  finally {
    runtime.abort()
    assert.equal((await pending).approved, false)
  }
  assert.equal(loop.ruleEngine(snapshot(t0 + 15000))[0]?.kind, 'notify')
  assert.equal(loop.ruleEngine(snapshot(t0 + 20000))[0]?.kind, 'cancel')
})
