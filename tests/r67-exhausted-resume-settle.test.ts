/**
 * R67（2026-12-28 实机，桌面 0.38.0）：断线续跑重投一个预算早已到期的 WORKING 任务时，
 * 回合在启动前被 RootBudgetExhaustedError 拒绝；旧代码只 warn + return，任务永远停在
 * WORKING(0%)（恢复器重试到上限后既不转 FAILED 也不释放）。
 *
 * 日志证据：`回合启动前执行租约失效: RootBudgetExhaustedError: 根任务 ae88f20c… 执行预算已耗尽
 * （deadline 2026-12-27T21:51:59）` ×3，任务 attempts=2 仍 WORKING，最终由操作员人工 terminate。
 *
 * 修复：预算到期 = 永久性失败 → 走引擎 error 事件就地落 FAILED；租约类错误仍只跳过。
 * 本文件在旧代码上红（不产生 error 事件），修复后绿。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AgentRuntime } from '../server/services/workshop/runtime/agent-runtime/facade'
import type { AgentEvent, AgentInfo, AgentInterface } from '../server/services/workshop/agents/agent-interface'
import type { WorkspaceTask } from '../server/services/workshop/types/task'
import { RootBudgetExhaustedError } from '../server/services/workshop/runtime/task-engine/root-budget'
import type { ExecutionFence } from '../server/services/workshop/runtime/task-engine/lease'

function task(patch: Partial<WorkspaceTask> = {}): WorkspaceTask {
  return {
    id: 'task-1',
    channelId: 'ch-1',
    assigneeId: 'clone-1',
    creatorId: '',
    title: 'R67-7c 重启恢复',
    state: 'WORKING',
    progress: 0,
    retryCount: 0,
    artifacts: [],
    history: [],
    assignmentGeneration: 2,
    executionLeaseId: 'lease-2',
    executionLeaseAgentId: 'clone-1',
    ...patch,
  } as WorkspaceTask
}

function makeRuntime(current: WorkspaceTask | undefined) {
  const events: Array<{ taskId: string, event: AgentEvent, fence: ExecutionFence | undefined }> = []
  const taskEngine = {
    get: (id: string) => (id === current?.id ? current : undefined),
    applyEvent: (taskId: string, event: AgentEvent, fence?: ExecutionFence) => { events.push({ taskId, event, fence }) },
    isLegacyRecoveryBlocked: () => false,
  }
  const agent: AgentInfo = { id: 'clone-1', channelId: 'ch-1', harness: 'aw-pi', name: 'runtime', role: 'worker', config: {} }
  const deps = { taskEngine, trustedSessionId: 'session-1' } as unknown as ConstructorParameters<typeof AgentRuntime>[2]
  const rt = new AgentRuntime(agent, {} as AgentInterface, deps)
  const settle = (err: unknown, fence?: ExecutionFence) =>
    (rt as unknown as { settleExhaustedBeforeTurn: (taskId: string, err: unknown, fence?: ExecutionFence) => void }).settleExhaustedBeforeTurn('task-1', err, fence)
  return { events, settle }
}

const fence: ExecutionFence = { generation: 2, leaseId: 'lease-2', rootId: 'task-1' } as ExecutionFence
const exhausted = new RootBudgetExhaustedError('task-1', '2026-12-27T21:51:59.268+08:00', '根任务 task-1 执行预算已耗尽（deadline 2026-12-27T21:51:59.268+08:00）；已拒绝新的派发/写入。请延长预算后重试。')

test('预算到期的 WORKING 任务：回合启动门拒绝后走引擎 error 事件落 FAILED（原因含 deadline 与重派提示）', () => {
  const { events, settle } = makeRuntime(task())
  settle(exhausted, fence)
  assert.equal(events.length, 1)
  assert.equal(events[0]?.taskId, 'task-1')
  assert.equal(events[0]?.event.kind, 'error')
  assert.equal(events[0]?.fence, fence)
  if (events[0]?.event.kind !== 'error') return
  assert.equal(events[0].event.error.code, 'ROOT_BUDGET_EXHAUSTED')
  assert.match(events[0].event.error.message, /回合未能启动/)
  assert.match(events[0].event.error.message, /2026-12-27T21:51:59\.268\+08:00/)
  assert.match(events[0].event.error.message, /延长预算后重新派发/)
})

test('任务已终态（如被人工终止）→ 不再写事件（引擎终态封闭，避免重复收口）', () => {
  const { events, settle } = makeRuntime(task({ state: 'CANCELED' }))
  settle(exhausted, fence)
  assert.equal(events.length, 0)
})

test('任务处于暂停叠加层 → 不写事件（暂停期间不得迁移 FAILED）', () => {
  const { events, settle } = makeRuntime(task({ pausedAt: '2026-12-27T23:00:00.000Z' }))
  settle(exhausted, fence)
  assert.equal(events.length, 0)
})

test('任务已不存在 → 不写事件', () => {
  const { events, settle } = makeRuntime(undefined)
  settle(exhausted, fence)
  assert.equal(events.length, 0)
})

test('租约类错误（他人持有/代次过期/已中止）仍只跳过：不得把他人的任务落 FAILED', () => {
  const { events, settle } = makeRuntime(task())
  settle(new Error('stale task execution lease'), fence)
  settle(new Error('task execution aborted'), fence)
  assert.equal(events.length, 0)
})

test('预算到期但消息未带栅栏 → 仍然收口，fence 透传为 undefined', () => {
  const { events, settle } = makeRuntime(task())
  settle(exhausted, undefined)
  assert.equal(events.length, 1)
  assert.equal(events[0]?.event.kind, 'error')
  assert.equal(events[0]?.fence, undefined)
})
