/**
 * Task 5：工具桥（作用域守卫、lead 限制、路径约束、原生工具白名单、插件热更）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { AwPiAgentImpl } from '../server/services/workshop/agents/aw-pi-agent'
import {
  NATIVE_READ_TOOLS,
  isPathInside,
  isWriteOrExecTool,
  resolveNativeToolNames,
} from '../server/services/workshop/agents/aw-pi-agent/tools'
import { notifyToolChange } from '../server/services/workshop/agents/plugin-tools'
import type { AgentEvent, AgentRunContext, AgentRunRequest } from '../server/services/workshop/agents/agent-interface'
import type { PiKernelFactory } from '../server/services/workshop/agents/aw-pi-agent/types'
import { createFakePiKernel, fakeKernelFactory } from './helpers/fake-pi-kernel'

const CH = 'ch-1'
const AGENT = 'a-1'

class TestAgent extends AwPiAgentImpl {
  defs = [{ name: 'list_agents', description: 'list', parameters: { type: 'object', properties: {} } }]

  protected override hostToolDefs() {
    return this.defs
  }
}

function ctxOf(signal = new AbortController().signal): AgentRunContext {
  return { agentId: AGENT, channelId: CH, role: 'worker', workspace: new Proxy({}, { get: () => async () => [] }) as never, signal }
}

function peerRequest(): AgentRunRequest {
  return {
    message: { messageId: 'm-1', contextId: CH, role: 'ROLE_USER', parts: [{ text: 'hi' }] },
    contextId: CH,
    fromAgentId: 'human-1',
    toAgentId: AGENT,
  }
}

async function collect(impl: AwPiAgentImpl, request: AgentRunRequest, ctx: AgentRunContext): Promise<AgentEvent[]> {
  const out: AgentEvent[] = []
  for await (const e of impl.run(request, ctx)) out.push(e)
  return out
}

test('原生工具白名单：缺省完整工具集，显式子集/空数组/未知名称按规则处理', () => {
  assert.deepEqual(
    resolveNativeToolNames({ cwd: 'x' }, 'win32'),
    ['read', 'grep', 'find', 'ls', 'bash', 'powershell', 'write', 'edit'],
  )
  assert.deepEqual(
    resolveNativeToolNames({ cwd: 'x' }, 'linux'),
    ['read', 'grep', 'find', 'ls', 'bash', 'write', 'edit'],
  )
  assert.deepEqual(
    resolveNativeToolNames({ cwd: 'x', nativeTools: ['read', 'bash', 'write', 'evil'] }, 'win32'),
    ['read', 'bash', 'write'],
  )
  assert.deepEqual(resolveNativeToolNames({ cwd: 'x', nativeTools: [] }, 'win32'), [])
  assert.deepEqual(resolveNativeToolNames({ cwd: 'x', nativeTools: 'read' }, 'win32'), [])
  assert.deepEqual(resolveNativeToolNames({ cwd: '' }), [])
  assert.equal(isWriteOrExecTool('bash'), true)
  assert.equal(isWriteOrExecTool('powershell'), true)
  assert.equal(isWriteOrExecTool('write'), true)
  assert.equal(isWriteOrExecTool('read'), false)
})

test('isPathInside：根内放行、越界与回溯拒绝', () => {
  const root = join(process.cwd(), 'workspace')
  assert.equal(isPathInside([root], join(root, 'a', 'b.txt')), true)
  assert.equal(isPathInside([root], root), true)
  assert.equal(isPathInside([root], join(root, '..', 'secret.txt')), false)
  assert.equal(isPathInside([root], process.cwd()), false)
  assert.equal(isPathInside([], root), false)
})

test('回合结束后调用 host 工具被拒绝', async () => {
  const kernel = createFakePiKernel()
  const impl = new TestAgent({ agentId: AGENT, name: 'aw', role: 'worker', channelId: CH, cwd: process.cwd() }, { kernelFactory: fakeKernelFactory(kernel) })
  const p = collect(impl, peerRequest(), ctxOf())
  await new Promise(r => setTimeout(r, 20))
  const host = kernel.submittedInputs!.host
  kernel.settle()
  await p
  const result = await host.callTool('list_agents', {})
  assert.equal(result.isError, true)
  assert.match(result.text, /拒绝迟到的工具调用/)
})

test('回合内：worker 调 dispatch_task 被拒；未知工具不抛出而是 isError', async () => {
  const kernel = createFakePiKernel()
  const impl = new TestAgent({ agentId: AGENT, name: 'aw', role: 'worker', channelId: CH, cwd: process.cwd() }, { kernelFactory: fakeKernelFactory(kernel) })
  const p = collect(impl, peerRequest(), ctxOf())
  await new Promise(r => setTimeout(r, 20))
  const host = kernel.submittedInputs!.host

  const denied = await host.callTool('dispatch_task', { assigneeId: 'x', title: 't' })
  assert.equal(denied.isError, true)
  assert.match(denied.text, /仅对 lead 开放/)

  const unknown = await host.callTool('no_such_tool_xyz', {})
  assert.equal(unknown.isError, true)

  kernel.settle()
  await p
})

test('lead 无活动根任务时 dispatch_task 被拒', async () => {
  const kernel = createFakePiKernel()
  const impl = new TestAgent({ agentId: AGENT, name: 'aw', role: 'lead', channelId: CH, cwd: process.cwd() }, { kernelFactory: fakeKernelFactory(kernel) })
  const p = collect(impl, peerRequest(), ctxOf())
  await new Promise(r => setTimeout(r, 20))
  const host = kernel.submittedInputs!.host
  const denied = await host.callTool('dispatch_task', { assigneeId: 'x', title: 't' })
  assert.equal(denied.isError, true)
  assert.match(denied.text, /活动根任务/)
  kernel.settle()
  await p
})

test('R67: lead 在任务回合持有 currentTaskId 时 dispatch_task 以该任务为根放行（与 omp 同口径）', async () => {
  class DispatchProbeAgent extends TestAgent {
    seenRoot: string | undefined
    setCurrentTask(id: string): void { this.toolState.currentTaskId = id }
    protected override async dispatchTurnHostTool(_toolName: string, _args: Record<string, unknown>, _scope: unknown, activeRootTaskId?: string): Promise<{ text: string, isError?: boolean }> {
      this.seenRoot = activeRootTaskId
      return { text: ' dispatched-probe' }
    }
  }
  const kernel = createFakePiKernel()
  const impl = new DispatchProbeAgent({ agentId: AGENT, name: 'aw', role: 'lead', channelId: CH, cwd: process.cwd() }, { kernelFactory: fakeKernelFactory(kernel) })
  const p = collect(impl, peerRequest(), ctxOf())
  await new Promise(r => setTimeout(r, 20))
  impl.setCurrentTask('task-root-r67')
  const host = kernel.submittedInputs!.host
  const res = await host.callTool('dispatch_task', { assigneeId: 'x', title: 't' })
  assert.equal(res.isError, undefined)
  assert.equal(res.text, ' dispatched-probe')
  assert.equal(impl.seenRoot, 'task-root-r67')
  kernel.settle()
  await p
})

test('回合开始装配工具面：host 工具 + 完整原生工具集（含写/执行）', async () => {
  const kernel = createFakePiKernel()
  const impl = new TestAgent({ agentId: AGENT, name: 'aw', role: 'worker', channelId: CH, cwd: process.cwd() }, { kernelFactory: fakeKernelFactory(kernel) })
  const p = collect(impl, peerRequest(), ctxOf())
  await new Promise(r => setTimeout(r, 20))
  const tools = kernel.getActiveToolNames()
  assert.ok(tools.includes('list_agents'))
  for (const t of NATIVE_READ_TOOLS) assert.ok(tools.includes(t), `missing ${t}`)
  for (const t of ['bash', 'write', 'edit']) assert.ok(tools.includes(t), `missing ${t}`)
  if (process.platform === 'win32') assert.ok(tools.includes('powershell'), 'missing powershell')
  kernel.settle()
  await p
})

test('工具面装配失败时回合降级而不是抛出', async () => {
  class BrokenAgent extends AwPiAgentImpl {
    protected override hostToolDefs(): never { throw new Error('AML_NOT_READY') }
  }
  const kernel = createFakePiKernel()
  const impl = new BrokenAgent({ agentId: AGENT, name: 'aw', role: 'worker', channelId: CH, cwd: process.cwd() }, { kernelFactory: fakeKernelFactory(kernel) })
  const p = collect(impl, peerRequest(), ctxOf())
  await new Promise(r => setTimeout(r, 20))
  assert.deepEqual(kernel.submittedInputs!.hostTools, [])
  kernel.setAssistant({ text: '降级可用', stopReason: 'stop' })
  kernel.settle()
  const events = await p
  assert.ok(events.some(e => e.kind === 'artifact'))
  assert.equal(events.at(-1)?.kind, 'done')
})

test('插件工具变更触发工具面重建', async () => {
  const kernel = createFakePiKernel()
  const impl = new TestAgent({ agentId: AGENT, name: 'aw', role: 'worker', channelId: CH, cwd: process.cwd() }, { kernelFactory: fakeKernelFactory(kernel) })
  let setCalls = 0
  const original = kernel.setActiveTools.bind(kernel)
  kernel.setActiveTools = (names: string[]) => {
    setCalls += 1
    original(names)
  }
  const p = collect(impl, peerRequest(), ctxOf())
  await new Promise(r => setTimeout(r, 20))
  const before = setCalls
  notifyToolChange()
  await new Promise(r => setTimeout(r, 10))
  assert.ok(setCalls > before, '插件变更后应重新 setActiveTools')
  kernel.settle()
  await p
})

test('插件工具晚于内核创建：下一回合重建内核并带上新 hostTools（不是只改 activeTools）', async () => {
  const kernel = createFakePiKernel()
  let factoryCalls = 0
  const factory: PiKernelFactory = async (input) => {
    factoryCalls += 1
    kernel.recordInput(input)
    return kernel
  }
  const impl = new TestAgent(
    { agentId: AGENT, name: 'aw', role: 'worker', channelId: CH, cwd: process.cwd() },
    { kernelFactory: factory },
  )
  impl.defs = [{ name: 'list_agents', description: 'list', parameters: { type: 'object', properties: {} } }]
  const p1 = collect(impl, peerRequest(), ctxOf())
  await new Promise(r => setTimeout(r, 20))
  kernel.settle()
  await p1

  impl.defs = [
    { name: 'list_agents', description: 'list', parameters: { type: 'object', properties: {} } },
    { name: 'kb_catalog', description: 'kb', parameters: { type: 'object', properties: {} } },
  ]
  const p2 = collect(impl, peerRequest(), ctxOf())
  await new Promise(r => setTimeout(r, 40))
  assert.equal(factoryCalls, 2, '工具面变化后应重建内核')
  assert.deepEqual(kernel.submittedInputs!.hostTools.map(def => def.name), ['list_agents', 'kb_catalog'])
  assert.ok(kernel.getActiveToolNames().includes('kb_catalog'))
  kernel.settle()
  await p2
})

class InterruptAgent extends TestAgent {
  cleared = 0
  protected override clearInterruptedSession(): void {
    this.cleared += 1
  }
}

test('工具调用执行中被强杀：清理断尾会话，避免下一回合伪造 No result provided', async () => {
  const kernel = createFakePiKernel()
  const impl = new InterruptAgent(
    { agentId: AGENT, name: 'aw', role: 'worker', channelId: CH, cwd: process.cwd() },
    { kernelFactory: fakeKernelFactory(kernel) },
  )
  const p = collect(impl, peerRequest(), ctxOf())
  await new Promise(r => setTimeout(r, 20))
  kernel.emit({ type: 'tool_execution_start', toolCallId: 't-1', toolName: 'kb_catalog', args: {} } as never)
  await new Promise(r => setTimeout(r, 10))
  impl.killProcess()
  assert.equal(impl.cleared, 1, '有在飞工具调用时必须清理会话指针')
  kernel.settle()
  await p
})
