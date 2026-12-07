/**
 * Task 8：监督回合（JSON 决策、工具直执行、根任务历史、并发守卫）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AwPiAgentImpl } from '../server/services/workshop/agents/aw-pi-agent'
import type {
  AgentEvent,
  AgentRunContext,
  SupervisionSnapshot,
} from '../server/services/workshop/agents/agent-interface'
import type { WorkspaceTask } from '../server/services/workshop/types/task'
import { createFakePiKernel, fakeKernelFactory } from './helpers/fake-pi-kernel'

const AGENT = 'lead-1'
const CH = 'ch-1'

class TestAgent extends AwPiAgentImpl {
  reports: Array<{ taskId: string, message?: string }> = []
  protected override hostToolDefs() { return [] }
}

function make(config: Record<string, unknown> = {}) {
  const kernel = createFakePiKernel()
  const impl = new TestAgent({ agentId: AGENT, name: 'lead', role: 'lead', channelId: CH, ...config }, { kernelFactory: fakeKernelFactory(kernel) })
  impl.attachWorkspace({
    listAgents: async () => [],
    // 监督回合的工具事件走专用历史面(不走 reportTask 的「仅 assignee」进度上报面)
    recordSupervisionHistory: async (input: { taskId: string, message?: string }) => {
      impl.reports.push(input)
      return {} as never
    },
  } as never)
  return { impl, kernel }
}

function task(id: string, state: string): WorkspaceTask {
  return { id, state, title: id, assigneeId: AGENT, artifacts: [], progress: 0, parentId: null } as never
}

function snapshot(): SupervisionSnapshot {
  return {
    tick: 1,
    now: Date.now(),
    tasks: [task('T-root', 'WORKING')],
    activeRootId: 'T-root',
    members: [],
    pendingChildren: {},
  }
}

function ctx(): AgentRunContext {
  return {
    agentId: AGENT,
    channelId: CH,
    role: 'lead',
    workspace: new Proxy({}, { get: () => async () => [] }) as never,
    signal: new AbortController().signal,
  }
}

test('模型输出 JSON 数组 → 解析为监督决策', async () => {
  const { impl, kernel } = make()
  kernel.setAssistant({ text: '[{"kind":"wait","reason":"noop"}]', stopReason: 'stop' })
  const p = impl.supervise(snapshot(), ctx())
  await new Promise(r => setTimeout(r, 20))
  kernel.settle()
  const decisions = await p
  assert.equal(decisions.length, 1)
  assert.deepEqual(decisions[0], { kind: 'wait', reason: 'noop' })
})

test('无 JSON（工具已直接执行）→ 空决策', async () => {
  const { impl, kernel } = make()
  kernel.setAssistant({ text: '已派发任务。', stopReason: 'stop' })
  const p = impl.supervise(snapshot(), ctx())
  await new Promise(r => setTimeout(r, 20))
  kernel.settle()
  assert.deepEqual(await p, [])
})

test('监督回合的工具事件写入活动根任务历史', async () => {
  const { impl, kernel } = make()
  kernel.prompt = ((text: string) => {
    kernel.prompts.push(text)
    kernel.emit({ type: 'tool_execution_start', toolName: 'dispatch_task', args: { assigneeId: 'w', title: 't' }, toolCallId: 'c1' } as never)
    kernel.emit({ type: 'tool_execution_end', toolName: 'dispatch_task', result: 'ok', isError: false, toolCallId: 'c1' } as never)
    kernel.setAssistant({ text: '', stopReason: 'stop' })
    return Promise.resolve()
  }) as never
  await impl.supervise(snapshot(), ctx())
  assert.equal(impl.reports.length >= 1, true)
  assert.equal(impl.reports[0]!.taskId, 'T-root')
  assert.match(String(impl.reports[0]!.message), /^🔧 dispatch_task/)
})

test('并发 supervise：第二次立即返回空数组', async () => {
  const { impl, kernel } = make()
  const first = impl.supervise(snapshot(), ctx())
  await new Promise(r => setTimeout(r, 10))
  assert.deepEqual(await impl.supervise(snapshot(), ctx()), [])
  kernel.settle()
  await first
})

test('根任务已终态时 dispatch_task 被拒（无活动根）', async () => {
  const { impl, kernel } = make()
  const snap = snapshot()
  snap.tasks = [task('T-root', 'COMPLETED')]
  kernel.prompt = ((text: string) => {
    kernel.prompts.push(text)
    return (async () => {
      const host = kernel.submittedInputs!.host
      const denied = await host.callTool('dispatch_task', { assigneeId: 'w', title: 't' })
      assert.equal(denied.isError, true)
      assert.match(denied.text, /活动根任务/)
      kernel.setAssistant({ text: '', stopReason: 'stop' })
    })()
  }) as never
  await impl.supervise(snap, ctx())
})

test('外部取消 → 空决策', async () => {
  const { impl } = make()
  const ctrl = new AbortController()
  const c: AgentRunContext = { ...ctx(), signal: ctrl.signal }
  const p = impl.supervise(snapshot(), c, { signal: ctrl.signal })
  ctrl.abort()
  assert.deepEqual(await p, [])
})

test('内核事件类型导出完整（AgentEvent 形状不变）', () => {
  const e: AgentEvent = { kind: 'done' }
  assert.equal(e.kind, 'done')
})
