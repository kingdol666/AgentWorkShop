/**
 * Lead 监督历史专用面(2026-12-08 真实 LLM 多轮实验实测):
 *  lead 的 supervise 回合把工具事件落到频道当前开放根任务的历史上,此前走 reportTask ——
 *  根任务改派给 worker 后 lead 不再是 assignee,每个工具事件都被 403「仅 assignee 可上报任务」,
 *  一次工具调用刷两条 error,lead 的工具时序全部丢失。专用面只写历史、仅频道 lead 可用,
 *  reportTask 的权限面与 REST/MCP 开放面保持不变。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TaskState, WorkspaceTask } from '../server/services/workshop/types/task'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
// 隔离配置根:导入 manager 模块链会打开仓储,不设临时 AW_HOME 会碰到真实 ~/.AgentWorkShop 的库文件
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-lead-supervision-'))

const REPO = join(import.meta.dirname, '..')
const { ManagerTasks } = await import('../server/services/workshop/runtime/manager/tasks')

function rootTask(state: TaskState = 'WORKING'): WorkspaceTask {
  // 根任务已改派给 worker:assignee 不是 lead(实验夹具的「根任务改派 worker」形态)
  return { id: 'root-1', channelId: 'ch', parentId: undefined, assigneeId: 'worker-1', creatorId: 'lead-1', title: '寻优', state, progress: 40, retryCount: 0, artifacts: [], history: [], createdAt: '', updatedAt: '' } as WorkspaceTask
}

/** 最小 manager 替身:只提供 recordSupervisionHistory / reportTask 用到的协作方 */
function fakeManager(task: WorkspaceTask, callerRole: 'lead' | 'worker', blocked = false) {
  const updates: Array<{ taskId: string, patch: Record<string, unknown> }> = []
  let notified = 0
  const row = {
    id: task.id, channelId: 'ch', assigneeId: task.assigneeId, title: task.title, state: task.state, progress: task.progress,
    retryCount: 0, artifactsJson: '[]', historyJson: '[]', createdAt: '2026-12-08T00:00:00.000Z', updatedAt: '2026-12-08T00:00:00.000Z',
  }
  const manager = {
    requireTaskInScope: () => task,
    requireMember: () => ({ role: callerRole }),
    getTaskEngine: () => ({ isLegacyRecoveryBlocked: () => blocked }),
    deps: {
      repos: {
        tasks: {
          update: (taskId: string, patch: Record<string, unknown>) => {
            updates.push({ taskId, patch })
            return { ...row, historyJson: JSON.stringify(patch.history ?? []) }
          },
        },
      },
    },
    notifyTask: () => { notified++ },
  }
  return { manager, updates, notified: () => notified }
}

test('lead 不是 assignee 也能把监督工具事件落到根任务历史(只写 history)', async () => {
  const { manager, updates, notified } = fakeManager(rootTask(), 'lead')
  const next = await ManagerTasks.prototype.recordSupervisionHistory.call(manager as never, 'ch', 'lead-1', { taskId: 'root-1', message: '🔧 recipe_trial(recipe_id=rc-1)' })
  assert.equal(updates.length, 1)
  assert.equal(updates[0]!.taskId, 'root-1')
  assert.deepEqual(Object.keys(updates[0]!.patch), ['history'])
  const entry = (updates[0]!.patch.history as Array<{ role: string, contextId: string, parts: Array<{ text: string }> }>)[0]!
  assert.equal(entry.role, 'ROLE_AGENT')
  assert.equal(entry.contextId, 'ch')
  assert.equal(entry.parts[0]!.text, '🔧 recipe_trial(recipe_id=rc-1)')
  assert.equal(next.history.length, 1)
  assert.equal(next.progress, 40, '进度不被监督历史触碰')
  assert.equal(notified(), 0, '监督历史不是进度上报,不广播进度通知')
})

test('同一场景下 reportTask 仍拒绝非 assignee(进度上报面的权限不变)', async () => {
  const { manager } = fakeManager(rootTask(), 'lead')
  await assert.rejects(
    ManagerTasks.prototype.reportTask.call(manager as never, 'ch', 'lead-1', { taskId: 'root-1', message: 'lead 想写历史' }),
    (err: unknown) => (err as { status?: number }).status === 403 && /仅 assignee 可上报任务/.test(String((err as { message?: string }).message)),
  )
})

test('非 lead(即便是 assignee 本人)不能走监督历史面 —— 工作进程上报走 reportTask', async () => {
  const { manager, updates } = fakeManager(rootTask(), 'worker')
  await assert.rejects(
    ManagerTasks.prototype.recordSupervisionHistory.call(manager as never, 'ch', 'worker-1', { taskId: 'root-1', message: '🔧 x()' }),
    (err: unknown) => (err as { status?: number }).status === 403 && /仅频道 lead 可记录监督历史/.test(String((err as { message?: string }).message)),
  )
  assert.equal(updates.length, 0)
})

test('终态任务 / 空白消息 / 遗留恢复冻结:不写历史', async () => {
  for (const state of ['COMPLETED', 'FAILED', 'CANCELED'] as TaskState[]) {
    const { manager, updates } = fakeManager(rootTask(state), 'lead')
    const next = await ManagerTasks.prototype.recordSupervisionHistory.call(manager as never, 'ch', 'lead-1', { taskId: 'root-1', message: '🔧 late()' })
    assert.equal(updates.length, 0, `${state} 任务不得再长出历史`)
    assert.equal(next, manager.requireTaskInScope(), '原样返回')
  }
  const blank = fakeManager(rootTask(), 'lead')
  await ManagerTasks.prototype.recordSupervisionHistory.call(blank.manager as never, 'ch', 'lead-1', { taskId: 'root-1', message: '   ' })
  assert.equal(blank.updates.length, 0)
  const held = fakeManager(rootTask(), 'lead', true)
  await ManagerTasks.prototype.recordSupervisionHistory.call(held.manager as never, 'ch', 'lead-1', { taskId: 'root-1', message: '🔧 held()' })
  assert.equal(held.updates.length, 0)
})

test('监督历史面不对 REST / MCP 开放', () => {
  const walk = (rel: string): string[] => readdirSync(join(REPO, rel)).flatMap((name) => {
    const child = join(rel, name)
    return statSync(join(REPO, child)).isDirectory() ? walk(child) : [child]
  })
  const surfaces = [...walk('server/api'), ...walk('server/mcp')]
  assert.ok(surfaces.length > 100, '应扫描到 REST/MCP 面文件')
  for (const file of surfaces) {
    assert.ok(!readFileSync(join(REPO, file), 'utf8').includes('recordSupervisionHistory'), `${file} 不得暴露监督历史面`)
  }
})
