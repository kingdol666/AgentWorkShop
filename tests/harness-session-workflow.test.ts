/** Exercise the real registry, turn routing, identity and prompts. No external CLI/model process. */
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { test } from 'node:test'
import type { AgentEvent, AgentInfo, AgentRunContext, AgentRunRequest } from '../server/services/workshop/agents/agent-interface'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_PROMPTS_DIR = join(import.meta.dirname, '../.AgentWorkShop/prompts')

const { knownHarnesses, createAgentImplByHarness } = await import('../server/services/workshop/agents/registry')
const { createRosterCache } = await import('../server/services/workshop/agents/prompt-builder')
const { piOneShotSpec } = await import('../server/services/workshop/agents/pi-agent')

const session = { id: 'current-session', block: 'SESSION-CONTEXT' }
const member = (id: string, role: 'lead' | 'worker', sessionId?: string): AgentInfo => ({
  channelId: 'channel', id, name: id, harness: 'aw-pi', config: {}, enabled: 1,
  role: sessionId ? 'worker' : role,
  sessionId, sessionRole: sessionId ? role : null,
})
const roster = [
  member('base-lead', 'lead'), member('base-dev', 'worker'),
  member('current-lead', 'lead', session.id), member('current-dev', 'worker', session.id),
  member('other-lead', 'lead', 'unrelated-session'),
  { ...member('disabled-dev', 'worker', session.id), enabled: 0 },
]

test('model roster names only reachable teammates, using the session role', async () => {
  const listAgents = async () => roster
  const lead = await createRosterCache({ selfAgentId: 'current-lead', listAgents }).roster()
  assert.match(lead, /current-lead ← 你 \| role=lead/)
  assert.match(lead, /current-dev \| role=worker/)
  assert.doesNotMatch(lead, /other-lead|base-lead|base-dev|disabled-dev/)
  const base = await createRosterCache({ selfAgentId: 'base-dev', listAgents }).roster()
  assert.match(base, /base-lead/)
  assert.doesNotMatch(base, /other-lead|current-lead|current-dev/)
})

test('Pi extension receives lead tools for a lead clone, and never for the worker clone', async () => {
  const previous = process.env.AW_PACKAGE_ROOT
  const root = mkdtempSync(join(tmpdir(), 'aw-role-pi-'))
  try {
    process.env.AW_PACKAGE_ROOT = root
    for (const sessionRole of ['lead', 'worker']) {
      const config = { agentId: `pi-${sessionRole}`, role: 'worker', sessionRole }
      await piOneShotSpec.prepare!(config)
      const path = piOneShotSpec.engineEnv!(config).AW_PI_TOOLS_FILE!
      const tools = JSON.parse(readFileSync(path, 'utf8')) as { name: string }[]
      assert.equal(tools.some(t => t.name === 'dispatch_task'), sessionRole === 'lead')
      assert.ok(tools.some(t => t.name === 'complete_task'))
    }
  }
  finally {
    if (previous === undefined) delete process.env.AW_PACKAGE_ROOT
    else process.env.AW_PACKAGE_ROOT = previous
    rmSync(root, { recursive: true, force: true })
  }
})

interface AdapterProbe {
  bridgeCtx: { identity: { role: string } }
  toolState: { currentTaskId: string | null }
  identityRole(): string
  client?: unknown
}

// Mock has its own task script rather than model-facing prompts.
for (const harness of knownHarnesses().filter(id => id !== 'mock')) {
  test(`${harness} preserves lead and worker roles from factory through assignment, handoff and mail`, async () => {
    const base = { ...member('base-lead', 'lead'), harness }
    const impl = createAgentImplByHarness(base)
    const adapter = impl as unknown as AdapterProbe
    const calls: string[] = []
    async function* transport(prompt: string): AsyncGenerator<AgentEvent> {
      calls.push(prompt)
      yield { kind: 'done' }
    }
    // Replace only the provider boundary; all adapters still construct their own turn.
    Object.assign(impl, {
      ensureSession: async () => {}, ensureClient: async () => {}, ensureServer: async () => {},
      streamTurn: transport, runTurn: transport, promptAndStream: transport,
    })
    if (harness === 'omp') adapter.client = { dispose: async () => {} }
    try {
      assert.equal(adapter.identityRole(), 'lead')
      for (const role of ['lead', 'worker'] as const) {
        const agent = { ...member(role === 'lead' ? 'current-lead' : 'current-dev', role, session.id), harness }
        await impl.init!({ agent, channelId: agent.channelId })
        assert.equal(adapter.identityRole(), role)
        assert.equal(adapter.bridgeCtx.identity.role, role)
        const { id: agentId, channelId } = agent
        const signal = new AbortController().signal
        for (const kind of role === 'lead' ? ['assign', 'child-completed', 'mail'] : ['assign', 'mail']) {
          const taskId = kind === 'mail' ? undefined : 'active-task'
          const request: AgentRunRequest = {
            message: {
              messageId: 'msg', contextId: channelId, role: 'ROLE_USER', parts: [{ text: 'REQUEST-TEXT' }],
              metadata: taskId ? { 'x-aw-task-kind': kind, 'x-aw-task-id': taskId } : { 'x-aw-require-reply': 'true' },
            },
            taskId, contextId: channelId, fromAgentId: 'peer', toAgentId: agentId, session,
          }
          const ctx: AgentRunContext = {
            role: 'worker', signal, session, channelId, agentId,
            workspace: { listAgents: async () => roster } as AgentRunContext['workspace'],
            executionScope: taskId
              ? {
                  channelId, agentId, signal, taskId, assignmentGeneration: 1, executionLeaseId: 'lease', assertActive: () => {},
                }
              : undefined,
          }
          const events: AgentEvent[] = []
          if (harness === 'omp' && role === 'lead' && kind === 'assign') {
            Object.assign(impl, { ensureClient: async () => Promise.reject(new Error('test spawn failure')) })
            for await (const event of impl.run(request, ctx)) events.push(event)
            assert.ok(events.some(event => event.kind === 'error' && event.error.code === 'OMP_SPAWN_FAILED'))
            assert.equal(adapter.toolState.currentTaskId, null)
            Object.assign(impl, { ensureClient: async () => {} })
            events.length = 0
          }
          for await (const event of impl.run(request, ctx)) events.push(event)
          assert.deepEqual(events, [{ kind: 'done' }])
          assert.equal(adapter.toolState.currentTaskId, null)
          assert.equal(calls.length, 1)
          const prompt = calls.pop()!
          assert.match(prompt, /REQUEST-TEXT/)
          assert.match(prompt, /SESSION-CONTEXT/)
          assert.match(prompt, role === 'lead' ? /the LEAD coordinator/ : /a worker agent/)
          if (taskId) assert.match(prompt, /Task ID: active-task/)
          if (taskId && role === 'lead') assert.match(prompt, /dispatch_task/)
          if (!taskId) assert.match(prompt, /send_message_to_agent/)
        }
      }
    }
    finally {
      await impl.dispose?.()
    }
  })
}
