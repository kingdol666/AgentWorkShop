import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { createInterface } from 'node:readline'
import { mkdtempSync, readFileSync } from 'node:fs'
import { register } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { createApp, createRouter, toNodeListener, toWebHandler } from 'h3'
import type { AgentRunContext, AgentRunRequest } from '../server/services/workshop/agents/agent-interface'
import type { ExecutionScope } from '../server/services/workshop/agents/execution-scope'

register(new URL('../scripts/_audit/ts-resolve-hook.mjs', import.meta.url))
process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-agent-tools-list-'))

const { userRepository } = await import('../server/repositories/user.repository')
const { ManagerHostTools } = await import('../server/services/workshop/runtime/manager/host-tools')
const { BaseAgentImpl } = await import('../server/services/workshop/agents/base-agent')
const { CodexAgentImpl } = await import('../server/services/workshop/agents/codex-agent')
const { createAgentImpl } = await import('../server/services/workshop/agents/factory')
const { resolveMcpDispatch } = await import('../server/services/workshop/agents/mcp-dispatch-turn')
const { generateMcpBridgeEnv } = await import('../server/services/workshop/agents/harness-env')
const { currentExecutionScope, runWithExecutionScope } = await import('../server/services/workshop/agents/execution-scope')
const { handleDispatchTask } = await import('../server/services/workshop/agents/host-tool-bridge/tools/tasks')
const { handleReportProgress, handleCompleteTask } = await import('../server/services/workshop/agents/host-tool-bridge/tools/progress')
const { HOST_TOOLS } = await import('../server/services/workshop/agents/host-tool-bridge')
const { OBSERVE_BLOCKED_TOOL_NAMES, allowedWithoutTurnProvenance } = await import('../server/services/workshop/agents/tool-classes')
const { registerPluginTool, unregisterPluginTools } = await import('../server/services/workshop/agents/plugin-tools')
const { default: listTools } = await import('../server/api/workshop/agent-tools/list.get')
const { default: invokeTool } = await import('../server/api/workshop/agent-tools/invoke.post')

const owner = userRepository.create({ name: 'list-owner', email: `list-owner-${process.pid}@test.local`, password: 'test-password-1', role: 'user', status: 'active' } as never)
const outsider = userRepository.create({ name: 'list-outsider', email: `list-outsider-${process.pid}@test.local`, password: 'test-password-1', role: 'user', status: 'active' } as never)
const ownerToken = userRepository.createToken(owner.id, 'list-test').raw
const outsiderToken = userRepository.createToken(outsider.id, 'list-test').raw
const row = { id: 'agent-1', enabled: 1, channelId: 'channel-1', role: 'lead', name: 'lead' }
const authorizationTools = ['team_grant_nodes', 'team_revoke_nodes', 'dispatch_task', 'create_team_agent', 'update_team_agent', 'remove_team_agent']
const pluginNames = ['listing_read', 'listing_write', 'listing_admin', 'listing_undeclared', 'listing_invalid']
const names = [...new Set([...OBSERVE_BLOCKED_TOOL_NAMES, ...authorizationTools, ...HOST_TOOLS.map(tool => tool.name), ...pluginNames])]
const definitions = names.map(name => ({ name, description: name, parameters: {} }))

for (const risk of ['read', 'write', 'admin', 'undeclared', 'invalid'] as const) {
  registerPluginTool('listing-test', {
    name: `listing_${risk}`,
    description: risk,
    parameters: {},
    ...(risk === 'undeclared' ? {} : { riskClass: risk as 'read' | 'write' | 'admin' }),
    handler: async () => ({ text: 'plugin-ok' }),
  })
}
// Built-in names win over plugins in both listing and execution.
registerPluginTool('listing-test', { name: 'search_memory', description: 'collision', parameters: {}, riskClass: 'write', handler: async () => ({ text: 'shadow' }) })

const manager = Object.create(ManagerHostTools.prototype) as Record<string, unknown>
manager.deps = { repos: {
  channelAgents: { findById: (id: string) => id === row.id ? row : null, isTokenValid: (_row: unknown, token: string) => token === 'agent-token' },
  channels: { findById: () => ({ ownerUserId: owner.id }) },
} }
manager.resolveAgentByToken = (token: string) => token === 'agent-token' ? { agentId: row.id, channelId: row.channelId } : null
manager.channelPermissionsOf = (_channelId: string, user: { id: string, role: string }) => ({ isAdmin: user.role === 'admin', isMember: user.id === owner.id })
let definitionsRequested = 0
manager.hostToolDefsFor = () => {
  definitionsRequested++
  return definitions
}
manager.activeScopeOf = () => null
manager.lastToolInvokeAt = new Map()
manager.ensureAgentRuntime = () => ({ workspace: {}, dispatchHostTool: async () => ({ text: 'native-ok' }) })
manager.channelSessionScopeOfAgent = () => null
manager.auditCollabInvocation = () => {}
const globals = globalThis as typeof globalThis & { __workshopManager?: unknown }
const oldManager = globals.__workshopManager
globals.__workshopManager = manager

after(() => {
  unregisterPluginTools('listing-test')
  globals.__workshopManager = oldManager
})

const app = createApp()
const router = createRouter()
router.get('/api/workshop/agent-tools/list', listTools as never)
router.post('/api/workshop/agent-tools/invoke', invokeTool as never)
app.use(router)
const web = toWebHandler(app)
const listUrl = 'http://localhost/api/workshop/agent-tools/list?agentId=agent-1'

for (const harness of ['claude', 'codex', 'qwen', 'dsh', 'hermes', 'opencode']) {
  test(`${harness}: two leased lead turns retire external clients without losing identity or workspace`, async () => {
    const member = { ...row, role: 'worker', sessionId: 's1', sessionRole: 'lead', harness, config: {} }
    const impl = createAgentImpl(member as never)
    await impl.init?.({ agent: member as never, channelId: member.channelId })
    const workspace = {} as AgentRunContext['workspace']
    const keys = new Set<string>()
    const probe = impl as unknown as {
      workerTurn: () => AsyncGenerator<{ kind: 'done' }>
      workspace: unknown
      currentTurnScope: ExecutionScope
      identityRole: () => string
    }
    probe.workerTurn = async function* () {
      const key = generateMcpBridgeEnv({ agentId: member.id }).bridgeEnv.AW_MCP_DISPATCH_TURN
      assert.ok(key && resolveMcpDispatch(key, member))
      keys.add(key)
      assert.equal(probe.identityRole(), 'lead')
      assert.equal(probe.workspace, workspace)
      probe.currentTurnScope.assertActive()
      yield { kind: 'done' }
    }
    for (const kind of ['assign', 'child-completed']) {
      const signal = new AbortController().signal
      const identity = { agentId: member.id, channelId: member.channelId, signal }
      const ctx: AgentRunContext = {
        ...identity, role: 'worker', workspace, session: { id: 's1', block: '' },
        executionScope: { ...identity, taskId: 'root', assignmentGeneration: 1, executionLeaseId: 'lease', assertActive: () => {} },
      }
      const request: AgentRunRequest = {
        message: { messageId: kind, contextId: member.channelId, role: 'ROLE_USER', parts: [], metadata: { 'x-aw-task-kind': kind } },
        session: ctx.session, taskId: 'root', contextId: member.channelId, fromAgentId: null, toAgentId: member.id,
      }
      for await (const event of impl.run(request, ctx)) assert.equal(event.kind, 'done')
      for (const key of keys) assert.equal(resolveMcpDispatch(key, member), undefined)
      assert.equal(probe.currentTurnScope, undefined)
    }
    assert.equal(keys.size, 2)
  })
}

test('real stdio: scoped delegation, progress and completion resist stale and mismatched turns', { timeout: 20000 }, async (t) => {
  const server = createServer(toNodeListener(app))
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const baseUrl = `http://127.0.0.1:${address.port}`
  const member = { ...row, role: 'worker', sessionId: 's1' as string | null, sessionRole: 'lead' as string | null }
  const members = (manager.deps as { repos: { channelAgents: { findById: (id: string) => typeof row | null } } }).repos.channelAgents
  const original = members.findById
  members.findById = id => id === row.id ? member : null
  t.after(() => {
    members.findById = original
    server.closeAllConnections()
    server.close()
  })
  const auth = { 'x-aw-agent-token': 'agent-token' }
  const signal = new AbortController().signal
  const scope: ExecutionScope = {
    taskId: 'root', agentId: member.id, channelId: member.channelId,
    assignmentGeneration: 1, executionLeaseId: 'lease', signal, assertActive: () => {},
  }
  const delegated: string[] = []
  const progress: string[] = []
  const completed: string[] = []
  const ctx: AgentRunContext = {
    agentId: member.id, channelId: member.channelId, role: 'worker', signal,
    session: { id: 's1', block: '' }, executionScope: scope,
    workspace: {
      getTask: async (id: string) => ({ id, state: 'WORKING', assigneeId: member.id }),
      listTasks: async () => [],
      myQueue: async () => ({ queued: [] }),
      reportTask: async (input: { taskId: string }) => {
        currentExecutionScope()!.assertActive()
        progress.push(input.taskId)
      },
      completeTask: async (id: string) => {
        currentExecutionScope()!.assertActive()
        completed.push(id)
      },
      dispatchTask: async (input: { parentTaskId: string }) => {
        currentExecutionScope()!.assertActive()
        delegated.push(input.parentTaskId)
        return { id: 'child' }
      },
    } as never,
  }
  const request: AgentRunRequest = {
    message: {
      messageId: 'msg', contextId: member.channelId, role: 'ROLE_USER',
      parts: [{ text: 'test task' }], metadata: { 'x-aw-task-kind': 'assign' },
    },
    session: ctx.session, taskId: 'root', contextId: member.channelId, fromAgentId: null, toAgentId: member.id,
  }
  const keys: string[] = []
  const codexHome = mkdtempSync(join(tmpdir(), 'aw-test-codex-bridge-'))
  class CodexProbe extends CodexAgentImpl {
    configure() { this.writeCodexHomeConfig() }
  }
  const codex = new CodexProbe({ agentId: member.id, codexHome, baseUrl, token: 'agent-token' })
  class Probe extends BaseAgentImpl {
    constructor(sessionRole: 'lead' | 'worker' | null) { super({ agentId: member.id, channelId: member.channelId, role: 'worker', sessionRole }) }
    protected get harnessId() { return 'codex' }
    protected configRecord() { return {} }
    protected async collectTurnEvents() { return [] }
    protected async* peerTurn() { yield { kind: 'error' as const, error: { code: 'UNEXPECTED', message: 'wrong turn' } } }
    protected async* workerTurn() {
      const { bridgeEnv, bridgePath } = generateMcpBridgeEnv({ agentId: member.id, baseUrl, token: 'agent-token' })
      const key = bridgeEnv.AW_MCP_DISPATCH_TURN
      assert.ok(key)
      assert.equal(generateMcpBridgeEnv({ agentId: 'other' }).bridgeEnv.AW_MCP_DISPATCH_TURN, undefined)
      codex.configure()
      const config = readFileSync(join(codexHome, 'config.toml'), 'utf8')
      assert.equal(config.split('AW_MCP_DISPATCH_TURN').length, 2)
      assert.ok(!config.includes(key))
      for (const stale of keys) {
        const denied = await invoke('dispatch_task', { ...auth, 'x-aw-dispatch-turn': stale })
        assert.match(denied.body.data?.result?.text ?? '', /turn provenance/)
      }
      keys.push(key)
      const child = spawn(process.execPath, [bridgePath], { env: { ...process.env, ...bridgeEnv }, windowsHide: true })
      const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
      let id = 0
      async function rpc(method: string, params: Record<string, unknown>) {
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n')
        const data = JSON.parse((await lines.next()).value!)
        assert.equal(data.id, id)
        assert.equal(data.error, undefined)
        return data.result
      }
      try {
        await rpc('initialize', {})
        const tools = (await rpc('tools/list', {})).tools.map((x: { name: string }) => x.name)
        assert.equal(tools.includes('dispatch_task'), this.identityRole() === 'lead')
        assert.ok(tools.includes('report_progress') && tools.includes('complete_task'))
        assert.ok(!tools.includes('team_grant_nodes') && !tools.includes('dcw_control'))
        const call = (extra: Record<string, unknown>) => rpc('tools/call', { name: 'dispatch_task', arguments: { assignee_id: 'qa', title: 'audit', ...extra } })
        assert.equal((await call({ parent_task_id: 'unrelated' })).isError, true)
        assert.equal((await call({ grant_node_ids: ['x'] })).isError, true)
        const sessionId = member.sessionId
        member.sessionId = 's2'
        assert.equal((await call({})).isError, true)
        member.sessionId = sessionId
        if (this.identityRole() === 'lead') {
          member.sessionRole = 'worker'
          assert.equal((await call({})).isError, true)
          member.sessionRole = 'lead'
          assert.match((await call({})).content[0].text, /child/)
        }
        else assert.equal((await call({})).isError, true)
        for (const name of ['report_progress', 'complete_task']) {
          const args = name === 'report_progress' ? { progress: 60 } : { summary: 'verified' }
          const wrong = await rpc('tools/call', { name, arguments: { ...args, task_id: 'other' } })
          assert.equal(wrong.isError, true)
          const result = await rpc('tools/call', { name, arguments: args })
          assert.match(result.content[0].text, name === 'report_progress' ? /60%/ : /COMPLETED/)
        }
      }
      finally {
        child.stdin.end()
        child.kill()
      }
      yield { kind: 'done' as const }
    }

    protected override dispatchTurnHostTool(tool: string, args: Record<string, unknown>, turn: ExecutionScope, root?: string) {
      return runWithExecutionScope(turn, () => {
        if (tool === 'report_progress') return handleReportProgress(args, this.bridgeCtx.state, ctx.workspace, root)
        if (tool === 'complete_task') return handleCompleteTask(args, this.bridgeCtx.state, ctx.workspace, root, undefined, this.identityRole())
        assert.equal(tool, 'dispatch_task')
        return handleDispatchTask(args, ctx.workspace, this.bridgeCtx.identity, root)
      })
    }
  }
  const lead = new Probe('lead')
  for (let i = 1; i <= 2; i++) {
    for await (const event of lead.run(request, ctx)) assert.equal(event.kind, 'done')
    assert.equal(keys.length, i)
    const stale = { ...auth, 'x-aw-dispatch-turn': keys.at(-1)! }
    assert.equal((await list(stale)).status, 403)
    for (const name of ['dispatch_task', 'report_progress', 'complete_task', 'search_memory']) {
      assert.match((await invoke(name, stale)).body.data?.result?.text ?? '', /turn provenance/)
    }
  }
  for (const role of ['worker', null] as const) {
    member.sessionRole = role
    member.sessionId = role ? 's1' : null
    const taskId = role ? 'child' : 'standalone'
    const session = role ? ctx.session : undefined
    const worker = new Probe(role)
    for await (const event of worker.run({ ...request, session, taskId }, { ...ctx, session, executionScope: { ...scope, taskId } })) {
      assert.equal(event.kind, 'done')
    }
  }
  assert.deepEqual(delegated, ['root', 'root'])
  assert.deepEqual(progress, ['root', 'root', 'child', 'standalone'])
  assert.deepEqual(completed, progress)
})

async function list(headers: Record<string, string>, url = listUrl) {
  return web(new Request(url, { headers }))
}
async function invoke(tool: string, headers: Record<string, string>) {
  // save_memory 在 HTTP 边界有硬契约（title/content/scope），用合法夹具避免把参数校验 400 当成鉴权失败。
  const args = tool === 'save_memory'
    ? { title: 'provenance probe', content: 'provenance probe', scope: 'private' }
    : {}
  const response = await web(new Request('http://localhost/api/workshop/agent-tools/invoke', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ agentId: row.id, tool, args }),
  }))
  return { response, body: await response.json() as { data?: { result?: { text: string, isError?: boolean } } } }
}

test('pure provenance policy applies built-in precedence and fails closed on plugin risk', () => {
  for (const name of [...OBSERVE_BLOCKED_TOOL_NAMES, ...authorizationTools]) {
    assert.equal(allowedWithoutTurnProvenance(name, true), false, name)
    assert.equal(allowedWithoutTurnProvenance(name, false, { riskClass: 'read' }), false, name)
  }
  assert.equal(allowedWithoutTurnProvenance('search_memory', true, { riskClass: 'write' }), true)
  assert.equal(allowedWithoutTurnProvenance('unknown_tool', false), true)
  assert.equal(allowedWithoutTurnProvenance('listing_read', false, { riskClass: 'read' }), true)
  for (const riskClass of [undefined, 'write', 'admin', 'invalid', null]) {
    assert.equal(allowedWithoutTurnProvenance('plugin', false, { riskClass }), false, String(riskClass))
  }
})

test('agent-token listing agrees with the provenance call gate and preserves user listing', async () => {
  const tokenHeaders = { 'x-aw-agent-token': 'agent-token' }
  const userHeaders = { authorization: `Bearer ${ownerToken}` }
  const tokenResponse = await list(tokenHeaders)
  assert.equal(tokenResponse.status, 200)
  const tokenBody = await tokenResponse.json() as { data: { tools: Array<{ name: string }> } }
  const listed = new Set(tokenBody.data.tools.map(tool => tool.name))
  assert.equal(listed.has('search_memory'), true)
  assert.equal(listed.has('listing_read'), true)
  for (const name of [...OBSERVE_BLOCKED_TOOL_NAMES, ...authorizationTools, ...pluginNames.filter(name => name !== 'listing_read')]) {
    assert.equal(listed.has(name), false, name)
  }

  for (const name of names) {
    const { response, body } = await invoke(name, tokenHeaders)
    assert.equal(response.status, 200, name)
    const provenanceDenied = Boolean(body.data?.result?.isError && body.data.result.text.includes('turn provenance'))
    assert.equal(provenanceDenied, !listed.has(name), name)
  }
  const ownerResponse = await list(userHeaders)
  assert.equal(ownerResponse.status, 200)
  const ownerBody = await ownerResponse.json() as { data: { tools: Array<{ name: string }> } }
  assert.deepEqual(ownerBody.data.tools.map(tool => tool.name), names)
  const ownerCall = await invoke('line_start', userHeaders)
  assert.equal(ownerCall.body.data?.result?.text, 'native-ok')

  const tokenEtag = tokenResponse.headers.get('etag')!
  const ownerEtag = ownerResponse.headers.get('etag')!
  assert.notEqual(tokenEtag, ownerEtag)
  assert.equal((await list({ ...tokenHeaders, 'if-none-match': tokenEtag })).status, 304)
  assert.equal((await list({ ...tokenHeaders, 'if-none-match': ownerEtag })).status, 200)
  assert.equal((await list({ ...userHeaders, 'if-none-match': tokenEtag })).status, 200)
  assert.equal((await list({ 'x-aw-agent-token': 'invalid' })).status, 401)
  assert.equal((await list({ authorization: `Bearer ${outsiderToken}` })).status, 403)
})

test('listing authenticates before loading definitions or evaluating conditional requests', async () => {
  const good = await list({ 'x-aw-agent-token': 'agent-token' })
  const etag = good.headers.get('etag')!
  const before = definitionsRequested
  const unauthorized = [
    await list({ 'x-aw-agent-token': 'invalid', 'if-none-match': etag }),
    await list({ 'x-aw-agent-token': 'agent-token', 'if-none-match': etag }, 'http://localhost/api/workshop/agent-tools/list?agentId=other-agent'),
    await list({ 'x-aw-agent-token': 'invalid', 'authorization': `Bearer ${ownerToken}`, 'if-none-match': etag }),
    await list({ 'authorization': `Bearer ${outsiderToken}`, 'if-none-match': etag }),
    await list({ 'if-none-match': etag }),
  ]
  assert.deepEqual(unauthorized.map(response => response.status), [401, 401, 401, 403, 401])
  for (const response of unauthorized) {
    assert.equal(response.headers.get('etag'), null)
    const body = await response.json() as { data: unknown }
    assert.equal(body.data, null)
  }
  assert.equal(definitionsRequested, before)
})

test('unexpected internal failure returns generic 500 envelope without leaking message', async () => {
  const original = manager.hostToolDefsFor
  manager.hostToolDefsFor = () => {
    throw new Error('sqlite /secret/workshop.sqlite is locked')
  }
  try {
    const response = await list({ authorization: `Bearer ${ownerToken}` })
    assert.equal(response.status, 500)
    const body = await response.json() as { code: string, message: string, data: unknown }
    assert.equal(body.code, 'INTERNAL_ERROR')
    assert.equal(body.message, '服务器内部错误')
    assert.equal(body.data, null)
  }
  finally {
    manager.hostToolDefsFor = original
  }
})

test('agent-token list and ETag react to plugin risk changes', async () => {
  const headers = { 'x-aw-agent-token': 'agent-token' }
  const before = await list(headers)
  const beforeEtag = before.headers.get('etag')!
  const beforeBody = await before.json() as { data: { tools: Array<{ name: string }> } }
  registerPluginTool('listing-test', {
    name: 'listing_read', description: 'now write', parameters: {}, riskClass: 'write', handler: async () => ({ text: 'unexpected' }),
  })
  const afterResponse = await list({ ...headers, 'if-none-match': beforeEtag })
  assert.equal(afterResponse.status, 200)
  assert.notEqual(afterResponse.headers.get('etag'), beforeEtag)
  const body = await afterResponse.json() as { data: { tools: Array<{ name: string }> } }
  assert.deepEqual(body.data.tools.map(tool => tool.name), beforeBody.data.tools.map(tool => tool.name).filter(name => name !== 'listing_read'))
  const call = await invoke('listing_read', headers)
  assert.match(call.body.data?.result?.text ?? '', /turn provenance/)
})
