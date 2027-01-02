/** Real member policy, adapters, HTTP routes and stdio bridge. No vendor models or installed skills. */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { register } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { after, test } from 'node:test'
import { createApp, createRouter } from 'h3'
import { toNodeHandler } from 'h3/node'
import type { AgentEvent, AgentInfo, AgentRunContext } from '../server/services/workshop/agents/agent-interface'
import type { OmpRpcClient, RpcHostToolDefinition } from '../server/services/workshop/agents/adapters/omp-rpc-client'
import type { PiKernelCreateInput } from '../server/services/workshop/agents/aw-pi-agent/types'
import { createFakePiKernel } from './helpers/fake-pi-kernel'

register(new URL('../scripts/_audit/ts-resolve-hook.mjs', import.meta.url))
const root = mkdtempSync(join(tmpdir(), 'aw-harness-skills-'))
const dir = join(root, '.agents', 'skills', 'interface-polish')
mkdirSync(dir, { recursive: true })
const file = join(dir, 'SKILL.md')
writeFileSync(file, '---\nname: interface-polish\ndescription: Layout review\n---\nUNIQUE-SKILL-BODY')
Object.assign(process.env, {
  AGENTWORKSHOP_TEST: '1', AW_MODE: 'home', AW_HOME: join(root, 'data'), AW_PACKAGE_ROOT: root, AW_AML_DIR: join(root, 'aml'),
  AW_ENABLE_GLOBAL_SKILLS: '1', HOME: root, USERPROFILE: root, XDG_CONFIG_HOME: join(root, '.config'),
  AW_PROMPTS_DIR: join(import.meta.dirname, '../.AgentWorkShop/prompts'),
})
delete process.env.DAQ_TSDB_URL
const { openWorkshopDb } = await import('../server/services/workshop/db/database/open')
const { createChannelAgentRepo } = await import('../server/services/workshop/db/channel-agent.repo')
const { createChannelRepo } = await import('../server/services/workshop/db/channel.repo')
const { initChannelPluginsDb } = await import('../server/services/workshop/db/channel-plugins.repo')
const { initToolRegistryDb } = await import('../server/services/workshop/db/tool-registry.repo')
const { ManagerHostTools } = await import('../server/services/workshop/runtime/manager/host-tools')
const { configureAmlRuntime } = await import('../server/services/workshop/aml/runtime')
const { getTsdb } = await import('../server/services/workshop/daq/storage')
const { knownHarnesses, createAgentImplByHarness } = await import('../server/services/workshop/agents/registry')
const { createAgentPrefabService } = await import('../server/services/workshop/agent-prefabs/service')
const { listNativeSkills } = await import('../server/services/workshop/skills/native')
const { OmpRpcAgentImpl } = await import('../server/services/workshop/agents/omp-agent')
const { ompToolArgs } = await import('../server/services/workshop/agents/omp-agent/client')
const { AwPiAgentImpl } = await import('../server/services/workshop/agents/aw-pi-agent')
const { resolveAwPiSkillsForAgent } = await import('../server/services/workshop/agents/aw-pi-agent/skills')
const { piOneShotSpec } = await import('../server/services/workshop/agents/pi-agent')
const { generateMcpBridgeEnv } = await import('../server/services/workshop/agents/harness-env')
const { default: listTools } = await import('../server/api/workshop/agent-tools/list.get')
const { default: invokeTool } = await import('../server/api/workshop/agent-tools/invoke.post')

const db = openWorkshopDb(':memory:')
configureAmlRuntime(db)
initChannelPluginsDb(db)
initToolRegistryDb(db)
const channels = createChannelRepo(db)
const channelAgents = createChannelAgentRepo(db)
const channelId = channels.create({ name: 'skill-fixture' }).id
const globals = globalThis as { __workshopManager?: unknown }
const previous = globals.__workshopManager
const manager = Object.create(ManagerHostTools.prototype)
Object.assign(manager, { deps: { db, repos: { channelAgents, channels } }, activeScopeOf: () => null, lastToolInvokeAt: new Map() })
globals.__workshopManager = manager
const owner = { id: 'test' }
const prefab = createAgentPrefabService(db)
const skill = listNativeSkills().find(entry => entry.name === 'interface-polish')!

function binding(enabled: boolean) {
  const draft = prefab.create(owner, {
    name: enabled ? 'design' : 'off', capabilityMode: 'selected',
    capabilities: enabled ? [{ kind: 'skill', id: skill.id, version: skill.contentHash }] : [],
  })
  const rev = prefab.publish(owner, draft.id, 0)
  return JSON.stringify(prefab.buildBinding(owner, draft.id, rev.revision, {}))
}

function member(harness: string): AgentInfo {
  const row = channelAgents.create({ channelId, templateId: null, role: 'worker', name: harness, harness })
  return { id: row.id, name: row.name, role: 'worker', channelId, harness, token: row.token, config: {} }
}

function context(agentId: string): AgentRunContext {
  return { agentId, channelId, role: 'worker', signal: new AbortController().signal,
    workspace: { listAgents: async () => [] } as unknown as AgentRunContext['workspace'] }
}

after(async () => {
  globals.__workshopManager = previous
  db.close()
  await getTsdb().close?.()
  rmSync(root, { recursive: true, force: true, maxRetries: 3 })
})

// The mock engine is a script with no model or prompt. Every real engine exercises
// its own turn builder; only the vendor transport is replaced.
for (const harness of knownHarnesses().filter(id => id !== 'mock')) {
  test(`${harness}: discover, activate and revoke with the same member identity`, async (t) => {
    const agent = member(harness)
    const impl = createAgentImplByHarness(agent)
    t.after(() => impl.dispose?.())
    let prompt = ''
    async function* transport(text: string): AsyncGenerator<AgentEvent> {
      prompt = text
      yield { kind: 'done' }
    }
    Object.assign(impl, {
      ensureSession: async () => {}, ensureClient: async () => {}, ensureServer: async () => {},
      streamTurn: transport, runTurn: transport, promptAndStream: transport,
    })
    if (harness === 'omp') Object.assign(impl, { client: { dispose: async () => {} } })
    const turn = async () => {
      prompt = ''
      for await (const event of impl.run({
        message: { messageId: 'msg', contextId: channelId, role: 'ROLE_USER', parts: [{ text: 'layout review' }] },
        contextId: channelId, fromAgentId: 'test', toAgentId: agent.id,
      }, context(agent.id))) assert.equal(event.kind, 'done')
      assert.match(prompt, /layout review/)
      assert.doesNotMatch(prompt, /UNIQUE-SKILL-BODY/)
      return prompt
    }
    const load = () => impl.dispatchHostTool!('activate_skill', { skillId: skill.id })
    assert.match(await turn(), /activate_skill.*query.*skillId/)
    const catalog = await impl.dispatchHostTool!('activate_skill', { query: 'layout' })
    assert.equal(JSON.parse(catalog.text).items[0].skillId, skill.id)
    assert.match((await load()).text, /UNIQUE-SKILL-BODY/)
    channelAgents.update(agent.id, { prefabBindingJson: binding(true) })
    assert.match(await turn(), /Selected skills: interface-polish/)
    channelAgents.update(agent.id, { prefabBindingJson: binding(false) })
    assert.equal((await load()).isError, true)
    assert.doesNotMatch(await turn(), /activate_skill/)
  })
}

test('aw-pi bounds native prompt XML without truncating the catalog, and hides host paths when not local', async () => {
  const { kernelSkillIndex } = await import('../server/services/workshop/agents/aw-pi-agent/kernel/session')
  const { loadPi } = await import('../server/services/workshop/agents/aw-pi-agent/kernel/load')
  const pi = await loadPi()
  const large = Array.from({ length: 512 }, (_, i) => ({
    name: `demo-${i}`, description: '<long&escaped>'.repeat(100), filePath: join(root, String(i), 'SKILL.md'), baseDir: join(root, String(i)),
  }))
  const index = kernelSkillIndex(pi, large, true)
  assert.equal(index.length, large.length)
  const xml = pi.formatSkillsForPrompt(index)
  assert.match(xml, /<name>demo-0<\/name>/)
  assert.ok(xml.length <= 8192)
  assert.equal(pi.formatSkillsForPrompt(kernelSkillIndex(pi, large, false)), '')
})

test('aw-pi never lets Pi re-expand raw skill commands outside the member checks', async (t) => {
  const { createPiKernel } = await import('../server/services/workshop/agents/aw-pi-agent/kernel/session')
  const { loadPi } = await import('../server/services/workshop/agents/aw-pi-agent/kernel/load')
  const pi = await loadPi()
  const kernel = await createPiKernel({
    agentDir: root, cwd: root, systemPrompt: '', model: null, thinkingLevel: null,
    persist: false, hostTools: [], nativeToolNames: [],
    skills: [{ name: skill.name, description: 'layout', filePath: file, baseDir: dir }],
    host: { callTool: async () => ({ text: '' }), workspaceRoots: () => [root], authorizeToolCall: async () => undefined },
  })
  t.after(() => kernel.dispose())
  const prompt = t.mock.method(pi.AgentSession.prototype, 'prompt', async () => {})
  const steer = t.mock.method(pi.AgentSession.prototype, 'steer', async () => 'queued' as const)
  const raw = '/skill:interface-polish'
  await kernel.prompt(raw)
  await kernel.prompt(raw, new AbortController().signal)
  for (const call of prompt.mock.calls) assert.equal(call.arguments[1]?.expandPromptTemplates, false)
  assert.equal(prompt.mock.callCount(), 2)
  await kernel.steer(raw)
  await kernel.steer('more')
  assert.equal(steer.mock.calls[0]!.arguments[0], 'User message:\n' + raw)
  assert.equal(steer.mock.calls[1]!.arguments[0], 'more')
})

test('aw-pi refreshes native skill mounts between turns and blocks revoked reads during a turn', async (t) => {
  const agent = member('aw-pi')
  const seen: PiKernelCreateInput[] = []
  class Probe extends AwPiAgentImpl {
    mount() { return this.ensureSession(context(agent.id)) }
    read() { return this.authorizeToolCall({ toolName: 'read', input: { path: file } }) }
  }
  const impl = new Probe({ ...agent, agentId: agent.id, cwd: join(root, 'workspace') }, {
    kernelFactory: async (input) => {
      seen.push(input)
      return createFakePiKernel()
    },
    skillResolver: () => resolveAwPiSkillsForAgent(agent.id),
  })
  t.after(() => impl.dispose())
  await impl.mount()
  await impl.mount()
  assert.equal(seen.length, 1)
  assert.equal(seen[0]!.skills[0]?.name, skill.name)
  assert.equal(await impl.read(), undefined)
  channelAgents.update(agent.id, { prefabBindingJson: binding(false) })
  assert.equal((await impl.read())?.block, true)
  await impl.mount()
  assert.deepEqual(seen[1]!.skills, [])
  assert.equal(seen[1]!.hostTools.some(def => def.name === 'activate_skill'), false)
})

test('OMP keeps native tools and host schemas together only on a supporting CLI and respects explicit CLI settings', async () => {
  const signal = new AbortController().signal
  const args = ['--model', 'local/test']
  let probes = 0
  const probe = async () => {
    probes++
    return true
  }
  const overlay = join('server', 'harness', 'omp-direct-tools.yml')
  assert.deepEqual(await ompToolArgs('omp', args, signal, probe), ['--config', join(root, overlay), ...args])
  assert.match(readFileSync(join(import.meta.dirname, '..', overlay), 'utf8'), /tools:\s+commands: false/)
  for (const custom of [['--no-tools'], ['--config', 'custom.yml'], ['--config=other.yml']]) {
    assert.deepEqual(await ompToolArgs('omp', custom, signal, probe), custom)
  }
  assert.equal(probes, 1)
  assert.deepEqual(await ompToolArgs('omp', args, signal, async () => false), args)
  assert.deepEqual(await ompToolArgs('omp', args, signal, async () => Promise.reject(new Error('legacy CLI'))), args)
})

test('OMP maps the turn-local alias to activate_skill', async (t) => {
  const agent = member('omp')
  class Probe extends OmpRpcAgentImpl {
    async activate() {
      const scope = this.beginTurnScope(context(agent.id))
      let alias = ''
      const client = {
        send: async ({ tools }: { tools: RpcHostToolDefinition[] }) => {
          alias = tools.find(tool => tool.description.startsWith('Canonical tool: activate_skill.'))!.name
        },
      } as unknown as OmpRpcClient
      this.client = client
      this.turnActive = true
      try {
        await this.prepareTurnTools(client, scope)
        assert.ok(this.promptWithToolAliases('', scope).includes(`activate_skill -> ${alias}`))
        return await this.handleHostTool({ id: 'r', toolCallId: 't', toolName: alias, arguments: { skillId: skill.id } }, client)
      }
      finally {
        this.turnActive = false
        this.client = null
        this.endTurnScope(scope)
      }
    }
  }
  const impl = new Probe({ ...agent, agentId: agent.id })
  t.after(() => impl.dispose())
  assert.match((await impl.activate()).text, /UNIQUE-SKILL-BODY/)
})

test('stdio MCP and Pi extension adapters discover, load and reject stale grants through real HTTP routes', { timeout: 20_000 }, async (t) => {
  const app = createApp()
  const router = createRouter()
  router.get('/api/workshop/agent-tools/list', listTools as never)
  router.post('/api/workshop/agent-tools/invoke', invokeTool as never)
  app.use(router)
  const server = createServer(toNodeHandler(app))
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const baseUrl = `http://127.0.0.1:${address.port}`
  for (const harness of ['codex', 'pi']) {
    const agent = member(harness)
    const impl = createAgentImplByHarness(agent)
    t.after(() => impl.dispose?.())
    manager.resolveAgentByToken = (token: string) => token === agent.token ? { agentId: agent.id, channelId } : null
    manager.ensureAgentRuntime = () => impl
    const { bridgeEnv } = generateMcpBridgeEnv({ agentId: agent.id, token: agent.token, baseUrl })
    const revoke = () => channelAgents.update(agent.id, { prefabBindingJson: binding(false) })
    if (harness === 'pi') {
      const config = { ...agent, agentId: agent.id }
      await piOneShotSpec.prepare!(config)
      Object.assign(process.env, bridgeEnv, piOneShotSpec.engineEnv!(config))
      const { default: registerTools } = await import('../server/harness/pi-aw-tools.mjs')
      type Tool = { name: string, execute: (id: string, params: object) => Promise<{ content: { text: string }[] }> }
      const tools: Tool[] = []
      registerTools({ registerTool: (tool: Tool) => tools.push(tool) })
      const activate = tools.find(tool => tool.name === 'activate_skill')!
      const load = () => activate.execute('call', { skillId: skill.id })
      assert.match((await load()).content[0]!.text, /UNIQUE-SKILL-BODY/)
      revoke()
      await assert.rejects(load, /FORBIDDEN/)
      continue
    }
    const bridge = join(import.meta.dirname, '../server/harness/aw-mcp-bridge.mjs')
    const child = spawn(process.execPath, [bridge], { env: { ...process.env, ...bridgeEnv }, windowsHide: true })
    t.after(() => {
      child.stdin.end()
      child.kill()
    })
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
    let id = 0
    async function rpc(method: string, params: object) {
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n')
      const reply = JSON.parse((await lines.next()).value)
      assert.equal(reply.error, undefined)
      return reply.result
    }
    await rpc('initialize', {})
    const { tools } = await rpc('tools/list', {})
    assert.ok(tools.some((tool: { name: string }) => tool.name === 'activate_skill'))
    const load = () => rpc('tools/call', { name: 'activate_skill', arguments: { skillId: skill.id } })
    assert.match((await load()).content[0].text, /UNIQUE-SKILL-BODY/)
    revoke()
    assert.equal((await load()).isError, true)
  }
})
