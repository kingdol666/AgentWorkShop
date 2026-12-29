import assert from 'node:assert/strict'
import { test } from 'node:test'
import { currentExecutionScope, runWithExecutionScope } from '../server/services/workshop/agents/execution-scope'
import { SessionLoops } from '../server/services/workshop/runtime/session-loop'
import type { SchedulerDecision } from '../server/services/workshop/runtime/scheduler-loop/types'
import type { WorkspaceTask } from '../server/services/workshop/types/task'

function root(id: string, sessionId = 's1'): WorkspaceTask {
  return {
    id, channelId: 'channel', sessionId, creatorId: '', assigneeId: `lead-${sessionId}`,
    title: '同一标题', state: 'SUBMITTED', progress: 0, retryCount: 0, artifacts: [], history: [],
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  }
}

test('会话 loop 首轮计次、重复终态幂等、逐轮成功后才重投且不带上轮执行权限', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  const loops = new SessionLoops()
  const submitted: string[] = []
  const initial = root('root')
  loops.register(initial, { maxIterations: 3, intervalMs: 100 }, async (agent, clientTaskId) => {
    assert.equal(agent, initial.assigneeId)
    assert.equal(currentExecutionScope(), undefined)
    submitted.push(clientTaskId)
    return { ...root(clientTaskId), clientTaskId }
  })
  runWithExecutionScope({
    channelId: initial.channelId, agentId: initial.assigneeId, taskId: initial.id,
    signal: new AbortController().signal, assertActive: () => {},
  }, () => loops.settle(initial.id, 'COMPLETED'))
  loops.settle(initial.id, 'COMPLETED')
  t.mock.timers.tick(99)
  assert.equal(submitted.length, 0)
  t.mock.timers.tick(1)
  await Promise.resolve()
  t.mock.timers.tick(500)
  assert.equal(submitted.length, 1)
  assert.match(submitted[0]!, /^loop:[0-9a-f-]{36}$/)
  loops.settle(submitted[0]!, 'COMPLETED')
  t.mock.timers.tick(100)
  await Promise.resolve()
  loops.settle(submitted[1]!, 'COMPLETED')
  t.mock.timers.tick(500)
  assert.equal(submitted.length, 2)
  assert.match(submitted[1]!, /^loop:[0-9a-f-]{36}$/)
  assert.notEqual(submitted[0], submitted[1])
})

test('会话 loop 只重放成功的人类根，按墙钟到期、取消、停用及关闭均停止', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  const loops = new SessionLoops()
  const submitted: string[] = []
  const submit = async (agentId: string) => {
    submitted.push(agentId)
    return root('unused')
  }
  const config = { maxIterations: 2, intervalMs: 100 }
  loops.register(root('expired', 's2'), { ...config, maxDurationMs: 1_000 }, submit)
  t.mock.timers.tick(950)
  for (const task of [
    root('cancel', 's2'), root('failure', 's2'), root('closing'), root('open', 's2'),
    { ...root('project', 's2'), source: 'project' },
    { ...root('agent', 's2'), creatorId: 'other' },
    { ...root('child', 's2'), parentId: 'parent' },
  ]) loops.register(task, config, submit)
  loops.settle('cancel', 'CANCELED')
  loops.settle('failure', 'FAILED')
  for (const id of ['cancel', 'failure', 'expired', 'closing', 'open', 'project', 'agent', 'child']) loops.settle(id, 'COMPLETED')
  loops.stop('channel', 's1')
  t.mock.timers.tick(200)
  assert.deepEqual(submitted, ['lead-s2'])
  loops.register(root('last'), config, submit)
  loops.settle('last', 'COMPLETED')
  loops.stop('channel')
  t.mock.timers.tick(200)
  assert.deepEqual(submitted, ['lead-s2'])
})

test('会话 loop 在提交回执前关停，晚到的回执不能恢复循环', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  const loops = new SessionLoops()
  let calls = 0
  loops.register(root('root'), { maxIterations: 3, intervalMs: 100 }, async (_, clientTaskId) => {
    calls++
    return { ...root('next'), clientTaskId }
  })
  loops.settle('root', 'COMPLETED')
  t.mock.timers.tick(100)
  loops.stop()
  await Promise.resolve()
  loops.settle('next', 'COMPLETED')
  t.mock.timers.tick(200)
  assert.equal(calls, 1)
})

test('会话 loop 暂停或迟迟无终态时也按总时限释放请求', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  const loops = new SessionLoops()
  loops.register(root('paused'), { maxDurationMs: 1_000, intervalMs: 100 }, async () => root('unused'))
  t.mock.timers.tick(1_000)
  assert.equal(loops.stopTask('paused'), false)
})

test('已排队的重派决策不能唤醒父任务已终止或暂停的会话子任务', async () => {
  const { SchedulerLoopExecute } = await import('../server/services/workshop/runtime/scheduler-loop/execute')
  const parent = root('parent')
  const child = { ...root('child'), parentId: parent.id, state: 'FAILED' }
  let retries = 0
  const scheduler = Object.assign(Object.create(SchedulerLoopExecute.prototype) as { execute: (decision: SchedulerDecision) => void }, {
    lead: { taskEngine: {
      get: (id: string) => id === child.id ? child : parent,
      reassign: () => {
        retries++
        return { assigneeId: 'worker' }
      },
    } },
    channelRuntime: { listChannelAgents: () => [{ agentId: 'worker' }], wakeAgent: () => {} },
  })
  const retry = () => scheduler.execute({ kind: 'reassign', taskId: child.id, toAgentId: 'worker' })
  for (const state of ['COMPLETED', 'FAILED', 'CANCELED'] as const) {
    parent.state = state
    retry()
  }
  parent.state = 'WAITING'
  parent.pausedAt = new Date().toISOString()
  retry()
  assert.equal(retries, 0)
  parent.pausedAt = undefined
  retry()
  assert.equal(retries, 1)
})
