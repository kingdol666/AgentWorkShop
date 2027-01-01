import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import type { AgentEvent, AgentInfo, AgentRunContext, AgentRunRequest } from '../server/services/workshop/agents/agent-interface'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_PROMPTS_DIR = join(import.meta.dirname, '../.AgentWorkShop/prompts')

const { acpBridgeServer } = await import('../server/services/workshop/agents/acp-session')
const { StdioJsonRpcClient } = await import('../server/services/workshop/agents/adapters/stdio-jsonrpc')
const { DshAgentImpl } = await import('../server/services/workshop/agents/dsh-agent')
const { HermesAgentImpl } = await import('../server/services/workshop/agents/hermes-agent')
const { resolveMcpDispatch } = await import('../server/services/workshop/agents/mcp-dispatch-turn')
const bridgePath = join(import.meta.dirname, '../server/harness/aw-mcp-bridge.mjs')

test('ACP requires an authenticated member and a local bridge before spawning', () => {
  assert.throws(() => acpBridgeServer({ agentId: 'a' }), /凭证/)
  assert.throws(() => acpBridgeServer({ agentId: 'a', token: 't', bridgePath: bridgePath + '.missing' }), /脚本不存在/)
  const spec = acpBridgeServer({ agentId: 'a', token: 't', bridgePath })
  assert.equal(spec.env.some(e => e.name === 'AW_MCP_DISPATCH_TURN'), false)
})

for (const [harness, Adapter] of [['dsh', DshAgentImpl], ['hermes', HermesAgentImpl]] as const) {
  test(`${harness} injects an isolated stdio server on each assignment and detects ignored or rejected MCP`, async (t) => {
    const member: AgentInfo = {
      id: 'a', token: 'agent-secret', channelId: 'c', name: 'Lead', harness, config: {},
      role: 'worker', sessionRole: 'lead', sessionId: 's',
    }
    const impl = new Adapter({
      ...member, agentId: member.id, command: 'fixture', baseUrl: 'http://127.0.0.1:4567/',
      mcpBridgePath: bridgePath, apiKey: 'provider-secret',
    })
    await impl.init({ agent: member, channelId: member.channelId })
    const keys = new Set<string>()
    let mode = 'lazy'
    let current = ''
    let calls = 0
    t.mock.method(StdioJsonRpcClient.prototype, 'start', async function (this: InstanceType<typeof StdioJsonRpcClient>) {
      const { options } = this as unknown as { options: { env: Record<string, string> } }
      assert.equal(options.env.AW_MCP_DISPATCH_TURN, undefined)
      assert.equal(options.env.AW_AGENT_TOKEN, undefined)
    })
    const dispose = t.mock.method(StdioJsonRpcClient.prototype, 'dispose')
    t.mock.method(StdioJsonRpcClient.prototype, 'request', async (method: string, params: unknown) => {
      if (method === 'initialize') return {}
      if (method === 'session/new') {
        const { mcpServers } = params as { mcpServers: ReturnType<typeof acpBridgeServer>[] }
        assert.equal(mcpServers.length, 1)
        const server = mcpServers[0]!
        assert.equal(server.command, process.execPath)
        assert.equal('type' in server, false)
        assert.deepEqual(server.args, [bridgePath])
        assert.equal(server.name, 'aw_session')
        const env = Object.fromEntries(server.env.map(e => [e.name, e.value]))
        assert.equal(env.AW_AGENT_ID, member.id)
        assert.equal(env.AW_BASE_URL, 'http://127.0.0.1:4567')
        assert.equal(env.AW_AGENT_TOKEN, member.token)
        assert.ok(!JSON.stringify(server).includes('provider-secret'))
        current = env.AW_MCP_DISPATCH_TURN!
        assert.ok(current && !keys.has(current))
        assert.ok(resolveMcpDispatch(current, member)?.allows('dispatch_task'))
        keys.add(current)
        if (mode === 'reject') throw new Error(JSON.stringify(params))
        return { sessionId: 'acp' }
      }
      assert.equal(method, 'session/prompt')
      calls++
      assert.ok(!JSON.stringify(params).includes(current))
      if (mode === 'lazy') resolveMcpDispatch(current, member)!.noteListed([{ name: 'complete_task' }])
      if (mode === 'denied') resolveMcpDispatch(current, member)!.noteListed([{ name: 'report_progress' }])
      return { stopReason: 'end_turn' }
    })
    async function run() {
      const identity = { agentId: member.id, channelId: member.channelId, signal: new AbortController().signal }
      const ctx: AgentRunContext = {
        ...identity, role: 'worker', session: { id: 's', block: '' },
        workspace: { listAgents: async () => [member] } as AgentRunContext['workspace'],
        executionScope: { ...identity, taskId: 'root', assignmentGeneration: 1, executionLeaseId: 'lease', assertActive: () => {} },
      }
      const request: AgentRunRequest = {
        message: { messageId: mode, contextId: 'c', role: 'ROLE_USER', parts: [{ text: 'task' }], metadata: { 'x-aw-task-kind': 'assign' } },
        session: ctx.session, taskId: 'root', contextId: 'c', fromAgentId: null, toAgentId: member.id,
      }
      const events: AgentEvent[] = []
      for await (const e of impl.run(request, ctx)) events.push(e)
      return events
    }
    assert.equal((await run()).at(-1)?.kind, 'done')
    for (mode of ['ignored', 'denied']) {
      const event = (await run()).at(-1)
      assert.ok(event?.kind === 'error')
      assert.equal(event.error.code, harness.toUpperCase() + '_MCP_UNAVAILABLE')
    }
    mode = 'reject'
    await assert.rejects(run(), (error: Error) => {
      assert.match(error.message, /session\/new.*mcpServers/)
      assert.doesNotMatch(error.message, /agent-secret/)
      assert.ok(!error.message.includes(current))
      return true
    })
    assert.equal(calls, 3)
    assert.equal(dispose.mock.callCount(), 4)
    assert.equal(keys.size, 4)
    for (const key of keys) assert.equal(resolveMcpDispatch(key, member), undefined)
  })
}
