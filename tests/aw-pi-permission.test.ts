/**
 * Task 6：原生工具权限门（只阻断、不放行写/执行；路径限定工作区）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { AwPiAgentImpl } from '../server/services/workshop/agents/aw-pi-agent'
import type { AgentEvent, AgentRunContext, AgentRunRequest } from '../server/services/workshop/agents/agent-interface'
import type { PiKernelToolCall } from '../server/services/workshop/agents/aw-pi-agent/types'
import { createFakePiKernel, fakeKernelFactory } from './helpers/fake-pi-kernel'

const CH = 'ch-1'
const AGENT = 'a-1'
const ROOT = join(process.cwd(), 'workspace')

class TestAgent extends AwPiAgentImpl {
  defs = [{ name: 'list_agents', description: 'list', parameters: { type: 'object', properties: {} } }]
  protected override hostToolDefs() { return this.defs }
  authorize(call: PiKernelToolCall) { return this.authorizeToolCall(call) }
}

function agent(cwd: string | undefined) {
  const kernel = createFakePiKernel()
  const impl = new TestAgent({ agentId: AGENT, name: 'aw', role: 'worker', channelId: CH, ...(cwd ? { cwd } : {}) }, { kernelFactory: fakeKernelFactory(kernel) })
  return { impl, kernel }
}

test('AW host tool 不在权限门重复判定', async () => {
  const { impl } = agent(ROOT)
  assert.equal(await impl.authorize({ toolName: 'list_agents', input: {} }), undefined)
})

test('写/执行类原生工具一律阻断', async () => {
  const { impl } = agent(ROOT)
  for (const name of ['bash', 'write', 'edit', 'powershell']) {
    const verdict = await impl.authorize({ toolName: name, input: { command: 'rm -rf /' } })
    assert.equal(verdict?.block, true, name)
    assert.match(String(verdict?.reason), /未开放原生写\/执行工具/)
  }
})

test('只读工具：工作区内放行，越界与回溯阻断', async () => {
  const { impl } = agent(ROOT)
  assert.equal(await impl.authorize({ toolName: 'read', input: { path: join(ROOT, 'a.txt') } }), undefined)
  const outside = await impl.authorize({ toolName: 'read', input: { path: join(ROOT, '..', 'secret.txt') } })
  assert.equal(outside?.block, true)
  assert.match(String(outside?.reason), /工作区之外/)
})

test('无工作区时拒绝任何带路径的访问', async () => {
  const { impl } = agent(undefined)
  const verdict = await impl.authorize({ toolName: 'read', input: { path: 'C:/anything' } })
  assert.equal(verdict?.block, true)
  assert.match(String(verdict?.reason), /未配置工作区/)
})

test('respondHitl 如实报“无原生审批通道”', async () => {
  const { impl } = agent(ROOT)
  await assert.rejects(impl.respondHitl('awpi-permission', 'x', {}), /无原生审批通道/)
})

test('权限门接入回合：内核工具面不含写/执行类', async () => {
  const { impl, kernel } = agent(ROOT)
  const ctrl = new AbortController()
  const ctx: AgentRunContext = {
    agentId: AGENT,
    channelId: CH,
    role: 'worker',
    workspace: new Proxy({}, { get: () => async () => [] }) as never,
    signal: ctrl.signal,
  }
  const request: AgentRunRequest = {
    message: { messageId: 'm', contextId: CH, role: 'ROLE_USER', parts: [{ text: 'hi' }] },
    contextId: CH,
    fromAgentId: 'human-1',
    toAgentId: AGENT,
  }
  const drain = async (): Promise<AgentEvent[]> => {
    const out: AgentEvent[] = []
    for await (const e of impl.run(request, ctx)) out.push(e)
    return out
  }
  const p = drain()
  await new Promise(r => setTimeout(r, 20))
  const tools = kernel.getActiveToolNames()
  assert.ok(!tools.includes('bash') && !tools.includes('write') && !tools.includes('edit'))
  ctrl.abort()
  kernel.settle()
  await p
})
