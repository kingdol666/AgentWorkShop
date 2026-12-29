/**
 * PR1: 根预算租约闸门 + 人类任务 budget_minutes 入口。
 *
 * 失败证据（2026-11-29 实机）：
 * - root deadline 15:58:02；child 15:58:54（+52s）；写 S1 16:02:07（+245s）。
 * - forge 传 budget_minutes，但 REST schema/manager 不接受 → zod strip。
 *
 * 本文件先在旧代码上红（无 root-budget 模块/无 budget_minutes），修复后绿。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import type { WorkspaceTask } from '../server/services/workshop/types/task'
import {
  assertRootBudgetActive,
  resolveRootTask,
  rootBudgetError,
  RootBudgetExhaustedError,
} from '../server/services/workshop/runtime/task-engine/root-budget'
import { submitTaskSchema } from '../server/utils/task-submit-schema'

function task(id: string, patch: Partial<WorkspaceTask> = {}): WorkspaceTask {
  return {
    id,
    channelId: 'ch-1',
    assigneeId: 'agent-1',
    creatorId: '',
    title: id,
    state: 'WORKING',
    progress: 0,
    retryCount: 0,
    artifacts: [],
    history: [],
    ...patch,
  } as WorkspaceTask
}

const past = new Date(Date.now() - 60_000).toISOString()
const future = new Date(Date.now() + 60 * 60_000).toISOString()

test('过期根：assertRootBudgetActive 抛 ROOT_BUDGET_EXHAUSTED', () => {
  const rows = new Map([['root', task('root', { deadlineAt: past })]])
  assert.throws(
    () => assertRootBudgetActive(id => rows.get(id), 'root'),
    (err: unknown) => err instanceof RootBudgetExhaustedError && err.code === 'ROOT_BUDGET_EXHAUSTED',
  )
})

test('子任务沿 parentId 上溯到根预算', () => {
  const rows = new Map([
    ['root', task('root', { deadlineAt: past })],
    ['child', task('child', { parentId: 'root' })],
    ['grandchild', task('grandchild', { parentId: 'child' })],
  ])
  assert.equal(resolveRootTask(id => rows.get(id), 'grandchild')?.id, 'root')
  assert.throws(() => assertRootBudgetActive(id => rows.get(id), 'grandchild'), RootBudgetExhaustedError)
})

test('未过期 / 无 deadline / 任务不存在：不拦截', () => {
  const rows = new Map([
    ['future', task('future', { deadlineAt: future })],
    ['no-deadline', task('no-deadline')],
  ])
  assert.doesNotThrow(() => assertRootBudgetActive(id => rows.get(id), 'future'))
  assert.doesNotThrow(() => assertRootBudgetActive(id => rows.get(id), 'no-deadline'))
  assert.doesNotThrow(() => assertRootBudgetActive(id => rows.get(id), 'missing'))
  assert.equal(rootBudgetError(undefined), null)
})

test('环状 parentId 不会死循环', () => {
  const rows = new Map([
    ['a', task('a', { parentId: 'b', deadlineAt: past })],
    ['b', task('b', { parentId: 'a' })],
  ])
  const root = resolveRootTask(id => rows.get(id), 'a')
  assert.ok(root)
  assert.equal(root?.id, 'a')
})

test('human task schema 保留 budget_minutes（不再被 zod strip）', () => {
  const parsed = submitTaskSchema.parse({ title: 't', budget_minutes: 90 })
  assert.equal(parsed.budget_minutes, 90)
})

test('budget_minutes 边界：1..360，非法值拒绝', () => {
  assert.equal(submitTaskSchema.parse({ title: 't', budget_minutes: 1 }).budget_minutes, 1)
  assert.equal(submitTaskSchema.parse({ title: 't', budget_minutes: 360 }).budget_minutes, 360)
  assert.throws(() => submitTaskSchema.parse({ title: 't', budget_minutes: 0 }))
  assert.throws(() => submitTaskSchema.parse({ title: 't', budget_minutes: 361 }))
  assert.throws(() => submitTaskSchema.parse({ title: 't', budget_minutes: '90' }))
})

test('loop 时限从 REST 进入运行时，不能静默剥离或放宽', () => {
  const request = { title: 'loop', mode: 'loop', modeConfig: { maxIterations: 5, maxDurationMs: 1_500 } }
  assert.deepEqual(submitTaskSchema.parse(request).modeConfig, request.modeConfig)
  for (const maxDurationMs of [0, 999, 86_400_001]) {
    assert.throws(() => submitTaskSchema.parse({ ...request, modeConfig: { maxDurationMs } }))
  }
})

test('运行时接线：message/supervise/execute/manager 都调用了预算闸门', () => {
  const files = [
    '../server/services/workshop/runtime/agent-runtime/message.ts',
    '../server/services/workshop/runtime/agent-runtime/supervise.ts',
    '../server/services/workshop/runtime/scheduler-loop/execute.ts',
    '../server/services/workshop/runtime/manager/tasks.ts',
  ]
  for (const f of files) {
    const src = readFileSync(new URL(f, import.meta.url), 'utf8')
    assert.match(src, /assertRootBudgetActive/, `${f} 未接预算闸门`)
  }
  const route = readFileSync(new URL('../server/api/workshop/channels/[id]/tasks/index.post.ts', import.meta.url), 'utf8')
  assert.match(route, /budgetMinutes: body\.budget_minutes/)
  const manager = readFileSync(new URL('../server/services/workshop/runtime/manager/tasks.ts', import.meta.url), 'utf8')
  assert.match(manager, /declaredRootBudgetMs/)
})
