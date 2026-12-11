/**
 * P0-1 剩余：根预算的审批宽限 / 按进度续期 / 独立收尸 / 孤儿写对账。
 *
 * 语义（2026-11-29 第二轮）：
 * - 待批/刚批准：给审批宽限窗，避免“刚批完就超时”；
 * - 树内近期有真实更新：自动续期一小段，健康长任务不被默认预算误杀；
 * - 续期有硬上限（createdAt + 6h），不会无限续命；
 * - 收尸定时器独立于 lead 监督回合，超时树的最近写锚发 orphan_write 审计。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import type { WorkspaceTask } from '../server/services/workshop/types/task'
import {
  rootBudgetRenewal,
  rootEntryBudgetMs,
  ROOT_APPROVAL_GRACE_MS,
  ROOT_PROGRESS_RENEW_MS,
  ROOT_PROGRESS_STALE_MS,
  ROOT_BUDGET_MAX_MS,
} from '../server/services/workshop/runtime/task-engine/root-budget'

const now = 1_800_000_000_000
const iso = (ms: number) => new Date(ms).toISOString()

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
    createdAt: iso(now - 30 * 60_000),
    updatedAt: iso(now - 30 * 60_000),
    ...patch,
  } as WorkspaceTask
}

test('树内近期有更新 → 按进度续期', () => {
  const root = task('root', { deadlineAt: iso(now - 1_000) })
  const child = task('child', { parentId: 'root', state: 'WORKING', updatedAt: iso(now - 60_000) })
  const renewal = rootBudgetRenewal({ root, tasks: [root, child], now })
  assert.equal(renewal?.reason, 'progress')
  assert.equal(renewal?.deadlineAt, iso(now + ROOT_PROGRESS_RENEW_MS))
})

test('树内过期无更新 → 不续期（照常收口）', () => {
  const root = task('root', { deadlineAt: iso(now - 1_000) })
  const child = task('child', { parentId: 'root', updatedAt: iso(now - ROOT_PROGRESS_STALE_MS - 1) })
  assert.equal(rootBudgetRenewal({ root, tasks: [root, child], now }), null)
})

test('直派 worker 根：自身 history/progress 算进度（无子任务也续期）', () => {
  const root = task('root', {
    deadlineAt: iso(now - 1_000),
    updatedAt: iso(now - 30_000),
    history: [{ messageId: 'm1', contextId: 'ch-1', role: 'ROLE_AGENT', parts: [{ text: 'working' }] }],
  })
  const renewal = rootBudgetRenewal({ root, tasks: [root], now })
  assert.equal(renewal?.reason, 'progress')
})

test('刚创建但完全没动过的根不算进度（避免空转续命）', () => {
  const created = iso(now - 60_000)
  const root = task('root', {
    createdAt: created,
    updatedAt: created,
    deadlineAt: iso(now),
  })
  assert.equal(rootBudgetRenewal({ root, tasks: [root], now }), null)
})

test('同频道其他根的更新不续命（只认同树进度）', () => {
  const root = task('root', { deadlineAt: iso(now - 1_000) })
  const otherRoot = task('other-root', { updatedAt: iso(now - 60_000) })
  const otherChild = task('other-child', { parentId: 'other-root', updatedAt: iso(now - 60_000) })
  assert.equal(rootBudgetRenewal({ root, tasks: [root, otherRoot, otherChild], now }), null)
})

test('入场刷新保留 per-task 预算（1min 不会被全局 60min 覆盖）', () => {
  const created = iso(now)
  const task = { createdAt: created, deadlineAt: iso(now + 60_000) }
  assert.equal(rootEntryBudgetMs(task, 3_600_000), 60_000)
  // 实测 1min 预算因两次 Date.now() 落成 59_999ms，仍须识别为 1min
  assert.equal(rootEntryBudgetMs({ createdAt: iso(now + 1), deadlineAt: iso(now + 60_000) }, 3_600_000), 60_000)
  assert.equal(rootEntryBudgetMs({ createdAt: created, deadlineAt: undefined }, 3_600_000), 3_600_000)
  assert.equal(rootEntryBudgetMs({ createdAt: created, deadlineAt: iso(now + 99 * 3_600_000) }, 3_600_000), ROOT_BUDGET_MAX_MS)
  // 无 deadline 的历史根回落默认；非法 deadline 同理
  assert.equal(rootEntryBudgetMs({ createdAt: created, deadlineAt: 'bad' }, 3_600_000), 3_600_000)
})

test('待批审批 → 审批宽限（即使没有进度）', () => {
  const root = task('root', { deadlineAt: iso(now - 1_000) })
  const renewal = rootBudgetRenewal({ root, tasks: [root], now, hasPendingApproval: true })
  assert.equal(renewal?.reason, 'approval')
  assert.equal(renewal?.deadlineAt, iso(now + ROOT_APPROVAL_GRACE_MS))
})

test('deadline 仍远于宽限窗 → 不重复续期', () => {
  const root = task('root', { deadlineAt: iso(now + 60 * 60_000) })
  const child = task('child', { parentId: 'root', updatedAt: iso(now - 60_000) })
  assert.equal(rootBudgetRenewal({ root, tasks: [root, child], now }), null)
})

test('无 deadline / 非有限时间 → 不续期', () => {
  assert.equal(rootBudgetRenewal({ root: task('root'), tasks: [task('root')], now }), null)
  assert.equal(rootBudgetRenewal({ root: task('root', { deadlineAt: 'not-a-date' }), tasks: [], now }), null)
})

test('硬上限 createdAt + 6h：到顶后不再续命', () => {
  const root = task('root', {
    createdAt: iso(now - ROOT_BUDGET_MAX_MS - 60_000),
    updatedAt: iso(now - ROOT_BUDGET_MAX_MS - 60_000),
    deadlineAt: iso(now - 1_000),
  })
  const child = task('child', { parentId: 'root', updatedAt: iso(now - 60_000) })
  assert.equal(rootBudgetRenewal({ root, tasks: [root, child], now }), null)
})

test('审批落定入口给根预算宽限；收尸定时器独立接线', () => {
  for (const file of [
    '../server/api/workshop/agent-tools/approvals/[id]/decide.post.ts',
    '../server/api/workshop/hitl/respond.post.ts',
  ]) {
    const endpoint = readFileSync(new URL(file, import.meta.url), 'utf8')
    assert.match(endpoint, /await decideHitlRequest\(/)
  }
  const dispatcher = readFileSync(new URL('../server/services/workshop/agents/hitl-decision/dispatcher.ts', import.meta.url), 'utf8')
  assert.match(dispatcher, /taskIdOf\(ctx\.id\)/)
  assert.match(dispatcher, /grantRootBudgetGrace\?\.\(approvalTaskId\)/)
  const manager = readFileSync(new URL('../server/services/workshop/runtime/manager/tasks.ts', import.meta.url), 'utf8')
  assert.match(manager, /grantRootBudgetGrace\(/)
  const wiring = readFileSync(new URL('../server/services/workshop/runtime/manager/runtime-wiring.ts', import.meta.url), 'utf8')
  assert.match(wiring, /reapExpiredRoots/)
  assert.match(wiring, /recordOrphanWriteAudit/)
  assert.match(wiring, /rootBudgetRenewal/)
  const orphan = readFileSync(new URL('../server/services/workshop/runtime/manager/orphan-write-audit.ts', import.meta.url), 'utf8')
  assert.match(orphan, /task\.orphan_write/)
  const tick = readFileSync(new URL('../server/services/workshop/runtime/scheduler-loop/tick.ts', import.meta.url), 'utf8')
  assert.match(tick, /rootBudgetRenewal/)
  // tick 的两处 timeoutTree 也要发孤儿写对账(2026-11-30 评审:此前只有 reaper 发)
  assert.match(tick, /recordOrphanWriteAudit/)
  // 入场刷新不得再用全局 root_timeout 覆盖 per-task budget_minutes
  for (const file of [
    '../server/services/workshop/runtime/agent-runtime/message.ts',
    '../server/services/workshop/runtime/scheduler-loop/execute.ts',
    '../server/services/workshop/runtime/manager/runtime-wiring.ts',
  ]) {
    const src = readFileSync(new URL(file, import.meta.url), 'utf8')
    assert.match(src, /rootEntryBudgetMs/, `${file} 未使用 per-task 入场预算`)
  }
})

test('孤儿写对账只读账本且按 task_id 查最近写尝试', () => {
  const src = readFileSync(new URL('../server/services/workshop/dcw/write-attempt-ledger.ts', import.meta.url), 'utf8')
  assert.match(src, /recentWriteAttemptsForTasks/)
  assert.match(src, /task_id IN/)
  assert.match(src, /ORDER BY created_at DESC/)
  assert.doesNotMatch(src, /UPDATE dcw_write_attempts[\s\S]{0,200}orphan/i)
})
