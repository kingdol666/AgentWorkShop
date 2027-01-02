import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { HostToolBridgeContext } from '../server/services/workshop/agents/host-tool-bridge/types'

const root = mkdtempSync(join(tmpdir(), 'aw-inherit-'))
Object.assign(process.env, {
  AGENTWORKSHOP_TEST: '1', AW_MODE: 'home', AW_HOME: root, HOME: root, USERPROFILE: root,
  AW_PACKAGE_ROOT: root, XDG_CONFIG_HOME: join(root, 'xdg'), AW_ENABLE_GLOBAL_SKILLS: '1',
  AW_PROMPTS_DIR: join(import.meta.dirname, '../.AgentWorkShop/prompts'),
})
const work = await import('../server/services/workshop/db/database/open')
const { createChannelRepo } = await import('../server/services/workshop/db/channel.repo')
const { createChannelAgentRepo } = await import('../server/services/workshop/db/channel-agent.repo')
const { initChannelPluginsDb } = await import('../server/services/workshop/db/channel-plugins.repo')
const { initToolRegistryDb, getToolRegistryRepo } = await import('../server/services/workshop/db/tool-registry.repo')
const { createAgentPrefabService, validatePrefabDraft } = await import('../server/services/workshop/agent-prefabs/service')
const { resolveRuntimeForAgent } = await import('../server/services/workshop/agent-prefabs/runtime')
const { prefabSnapshotHash } = await import('../server/services/workshop/db/agent-prefab.repo')
const { hostToolsForAgent } = await import('../server/services/workshop/agents/host-tool-bridge/per-agent')
const { dispatchHostTool } = await import('../server/services/workshop/agents/host-tool-bridge/dispatch')
const { listNativeSkills } = await import('../server/services/workshop/skills/native')
const { hashSchema, newManifest, writeManifest } = await import('../server/services/workshop/mcp-client/config')
const { sessionSkillResolver } = await import('../server/services/workshop/runtime/manager/session-skills')
const { buildChannelToolView } = await import('../server/services/workshop/tools/catalog-view')

const db = work.openWorkshopDb(':memory:')
initToolRegistryDb(db)
initChannelPluginsDb(db)
const channels = createChannelRepo(db)
const channelAgents = createChannelAgentRepo(db)
const globals = globalThis as unknown as { __workshopManager?: unknown }
const old = globals.__workshopManager
globals.__workshopManager = { deps: { db, repos: { channels, channelAgents } } }
const { getTsdb } = await import('../server/services/workshop/daq/storage')
after(async () => {
  globals.__workshopManager = old
  db.close()
  await getTsdb().close?.()
  rmSync(root, { recursive: true, force: true, maxRetries: 3 })
})
const owner = { id: 'test-user' }
const prefabs = createAgentPrefabService(db)
const policy = getToolRegistryRepo()

function setup(name: string, draft?: object) {
  const { id: channelId } = channels.create({ name, ownerUserId: owner.id })
  let prefabBindingJson = ''
  if (draft) {
    const prefab = prefabs.create(owner, { name, ...draft })
    prefabs.publish(owner, prefab.id, 0)
    prefabBindingJson = JSON.stringify(prefabs.buildBinding(owner, prefab.id, 1, {}))
  }
  const { id } = channelAgents.create({ channelId, templateId: null, role: 'worker', harness: 'omp', name, prefabBindingJson })
  const ctx: HostToolBridgeContext = {
    identity: { agentId: id, channelId, role: 'worker', name },
    state: { currentTaskId: null, sessionId: null, sourceChatMessageId: null, sourceChatDeliveryId: null, replyContext: null },
    getWorkspace: () => null,
  }
  return {
    id, channelId,
    current: () => resolveRuntimeForAgent(db, id)!.resolution,
    tools: () => hostToolsForAgent(id, 'worker', channelId).map(def => def.name),
    call: (args: Record<string, unknown>) => dispatchHostTool(ctx, { toolName: 'activate_skill', arguments: args }),
  }
}

function install(name: string, content: string, userOnly = false) {
  const dir = join(root, '.agents', 'skills', name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'SKILL.md'), [
    '---', 'name: ' + name, 'description: local checklist', 'disable-model-invocation: ' + userOnly,
    '---', content,
  ].join('\n'))
  return listNativeSkills({ refresh: true }).find(skill => skill.name === name)!
}
const guide = install('layout-guide', 'start' + 'a'.repeat(15_000) + 'end-proof')
const manual = install('manual-review', 'user-only', true)

test('unbound and new prefabs inherit paged text, preserve per-channel exclusions and respect user-only skills', async () => {
  for (const agent of [setup('unbound'), setup('new draft', {})]) {
    assert.deepEqual(agent.current().skillIds, [guide.id])
    assert.ok(agent.tools().includes('activate_skill'))
    const search = JSON.parse((await agent.call({ query: 'local checklist' })).text)
    assert.deepEqual(search.items.map((s: { skillId: string }) => s.skillId), [guide.id])
    assert.ok(!JSON.stringify(search).includes('end-proof'))
    const page = await agent.call({ skillId: guide.id })
    assert.match(page.text, /Continue with/)
    assert.ok(!page.text.includes(root))
    assert.match((await agent.call({ skillId: guide.id, offset: 12_000 })).text, /end-proof/)
    assert.ok((await agent.call({ skillId: manual.id })).isError)
    const resolver = sessionSkillResolver(db, agent.id)
    const ref = await resolver.resolve(manual.name)
    assert.equal((await resolver.load(ref))?.body, 'user-only')
    policy.savePolicy(agent.channelId, 'all', [], owner.id, [guide.id, manual.id])
    policy.savePolicy(agent.channelId, 'all', [], owner.id)
    assert.deepEqual(new Set(buildChannelToolView(agent.channelId).disabledSkillIds), new Set([manual.id, guide.id]))
    assert.equal(await sessionSkillResolver(db, agent.id).load(ref), undefined)
    assert.ok((await agent.call({ skillId: guide.id })).isError)
    assert.ok(!agent.tools().includes('activate_skill'))
    policy.savePolicy(agent.channelId, 'all', [], owner.id, [])
    assert.match((await agent.call({ skillId: guide.name })).text, /start/)
  }
})

test('a legacy hash stays unchanged, explicit exclusions override the baseline, a pin cannot fall back to inheritance', () => {
  const old = { name: 'legacy', description: '', visibility: 'private' as const, prompt: { role: '', scenario: '', slots: [] }, profile: {}, capabilities: [] }
  assert.equal(prefabSnapshotHash(old), prefabSnapshotHash(validatePrefabDraft(old)))
  assert.deepEqual(setup('legacy', old).current().skillIds, [])
  const ref = { kind: 'skill', id: guide.id }
  const all = setup('exclude', { capabilityMode: 'all', excludedCapabilities: [ref, { kind: 'tool', id: 'poll_messages' }] })
  assert.deepEqual(all.current().skillIds, [])
  assert.ok(!all.tools().includes('poll_messages'))
  const changed = setup('pin', { capabilityMode: 'all', capabilities: [{ ...ref, required: true, version: 'wrong' }] })
  assert.deepEqual(changed.current().requiredMissing, ['skill:' + guide.id])
  assert.ok(!changed.current().skillIds.includes(guide.id))
  assert.throws(() => validatePrefabDraft({ ...old, capabilities: [ref], excludedCapabilities: [ref] }))
  assert.throws(() => validatePrefabDraft({ ...old, capabilityMode: 'inherit-all' }))
})

test('only approved read MCP entries inherit, and channel and member policies can independently revoke them', () => {
  const manifest = newManifest({ id: 'report', label: 'Reports', endpoint: 'https://example.com/mcp', dataSharing: 'shared-safe' })
  manifest.enabled = true
  const inputSchema = { type: 'object' }
  const schemaHash = hashSchema(inputSchema)
  for (const name of ['read', 'pending', 'write']) {
    const id = 'mcp_report_' + name
    manifest.tools.push({ id, exposedName: id, serverId: manifest.id, upstreamName: name, description: '',
      inputSchema, schemaHash, reviewStatus: name === 'pending' ? 'pending' : 'approved', classification: name === 'write' ? 'write' : 'read' })
  }
  writeManifest(root, manifest)
  const broken = { ...manifest, id: 'bad', tools: [null] } as unknown as typeof manifest
  writeManifest(root, broken)
  const a = setup('inherit mcp')
  assert.deepEqual(a.tools().filter(t => t.startsWith('mcp_')), ['mcp_report_read'])
  assert.equal(buildChannelToolView(a.channelId).tools.find(t => t.name === 'mcp_report_read')?.available, true)
  policy.savePolicy(a.channelId, 'selected', [], owner.id)
  assert.ok(!a.tools().includes('mcp_report_read'))
  policy.savePolicy(a.channelId, 'selected', [{ name: 'mcp_report_read', enabled: true }], owner.id)
  assert.ok(a.tools().includes('mcp_report_read'))
  const b = setup('exclude mcp', { capabilityMode: 'all', excludedCapabilities: [{ kind: 'mcp-tool', id: 'mcp_report_read' }] })
  assert.ok(!b.tools().includes('mcp_report_read'))
  manifest.enabled = false
  writeManifest(root, manifest)
  assert.ok(!a.tools().includes('mcp_report_read'))
})

test('a broken optional skill directory cannot take the whole agent offline', async () => {
  const broken = join(root, 'skills')
  writeFileSync(broken, 'not a directory')
  try {
    const agent = setup('broken storage')
    assert.ok(agent.tools().includes('complete_task'))
    assert.match((await agent.call({ skillId: guide.id })).text, /start/)
    const pinned = setup('required', { capabilities: [{ kind: 'skill', id: 'gone@000000000000', required: true }] })
    assert.deepEqual(pinned.current().requiredMissing, ['skill:gone@000000000000'])
  }
  finally {
    rmSync(broken)
  }
})
