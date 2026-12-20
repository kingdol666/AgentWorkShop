/**
 * R70：aw-pi 的 MCP 与受管技能接线（经平台治理的 AgentPrefab 工具面/技能面）。
 * 证明 aw-pi 不是孤立的“自带工具”内核：平台已审 MCP 工具与受管 Skill 能进入它的内核输入。
 */
import { test } from 'node:test'
import assert from 'node:assert'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AwPiAgentImpl } from '../server/services/workshop/agents/aw-pi-agent'
import { buildHostToolDefs } from '../server/services/workshop/agents/aw-pi-agent/tools'
import { resolveAwPiSkillsForAgent } from '../server/services/workshop/agents/aw-pi-agent/skills'
import { hashSchema, newManifest, writeManifest } from '../server/services/workshop/mcp-client/config'
import { openWorkshopDb } from '../server/services/workshop/db/database/open'
import { createChannelRepo } from '../server/services/workshop/db/channel.repo'
import { createChannelAgentRepo } from '../server/services/workshop/db/channel-agent.repo'
import { initToolRegistryDb } from '../server/services/workshop/db/tool-registry.repo'
import { createAgentPrefabService } from '../server/services/workshop/agent-prefabs/service'
import type { AgentRunContext, AgentRunRequest } from '../server/services/workshop/agents/agent-interface'
import { createFakePiKernel, fakeKernelFactory } from './helpers/fake-pi-kernel'

test('aw-pi：AgentPrefab 已审 MCP 工具进入 host 工具面，受管 Skill 进入技能面', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'aw-pi-mcp-'))
  const db = openWorkshopDb(':memory:')
  const globals = globalThis as { __workshopManager?: unknown }
  const previousManager = globals.__workshopManager
  const { AW_MODE, AW_HOME } = process.env
  t.after(() => {
    if (AW_MODE === undefined) delete process.env.AW_MODE
    else process.env.AW_MODE = AW_MODE
    if (AW_HOME === undefined) delete process.env.AW_HOME
    else process.env.AW_HOME = AW_HOME
    globals.__workshopManager = previousManager
    db.close()
    rmSync(root, { recursive: true, force: true })
  })
  process.env.AW_MODE = 'home'
  process.env.AW_HOME = root
  globals.__workshopManager = { deps: { db } }
  initToolRegistryDb(db)

  const owner = { id: 'u1', role: 'user' as const }
  const channel = createChannelRepo(db).create({ name: 'aw-pi mcp', ownerUserId: owner.id })

  // 已审 shared-safe 只读 MCP 工具
  const manifest = newManifest({ id: 'demo', label: 'Demo MCP', endpoint: 'https://example.com/mcp', dataSharing: 'shared-safe' })
  manifest.enabled = true
  const inputSchema = { type: 'object', properties: { q: { type: 'string' } } }
  manifest.tools.push({
    id: 'mcp_demo_read',
    exposedName: 'mcp_demo_read',
    serverId: 'demo',
    upstreamName: 'read',
    description: 'Read demo data',
    inputSchema,
    schemaHash: hashSchema(inputSchema),
    reviewStatus: 'approved',
    classification: 'read',
    reviewedAt: '2026-12-20T00:00:00.000Z',
    reviewedBy: 'admin',
  })
  writeManifest(root, manifest)

  // 受管 skill revision（启用）
  const skillName = 'aw-pi-managed-demo'
  const skillContent = '---\nname: aw-pi-managed-demo\ndescription: Managed demo skill for aw-pi\n---\nUse this skill for MCP verification.\n'
  const contentHash = createHash('sha256').update(skillContent, 'utf8').digest('hex')
  const skillDir = join(root, 'skills', skillName, contentHash)
  mkdirSync(skillDir, { recursive: true })
  writeFileSync(join(skillDir, 'SKILL.md'), skillContent)
  writeFileSync(join(skillDir, 'manifest.json'), JSON.stringify({
    name: skillName,
    contentHash,
    source: 'global',
    sourcePath: join(root, 'src-skill', 'SKILL.md'),
    importedAt: '2026-12-20T00:00:00.000Z',
    importedBy: 'test',
    fileCount: 1,
    totalBytes: Buffer.byteLength(skillContent),
    diagnostics: [],
  }))
  const skillId = `${skillName}@${contentHash.slice(0, 12)}`
  writeFileSync(join(root, 'skills', 'skills-state.json'), JSON.stringify({
    [skillId]: { enabled: true, updatedAt: '2026-12-20T00:00:00.000Z', updatedBy: 'test' },
  }))

  const prefabs = createAgentPrefabService(db)
  const prefab = prefabs.create(owner as never, {
    name: 'AwPi MCP + Skill Expert',
    description: '',
    visibility: 'private',
    prompt: { role: 'role', scenario: 'scenario', slots: [] },
    profile: {},
    capabilities: [
      { kind: 'mcp-tool', id: 'mcp_demo_read', required: true },
      { kind: 'skill', id: skillName, version: contentHash, required: true },
    ],
  } as never)
  const revision = prefabs.publish(owner as never, prefab.id, 0)
  const binding = prefabs.buildBinding(owner as never, prefab.id, revision.revision, {})
  const member = createChannelAgentRepo(db).create({
    channelId: channel.id,
    templateId: null,
    name: 'aw-mcp-worker',
    harness: 'aw-pi',
    role: 'worker',
    config: { cwd: root },
    prefabBindingJson: JSON.stringify(binding),
  })

  assert.ok(buildHostToolDefs(member.id, 'worker', channel.id).some(def => def.name === 'mcp_demo_read'), 'host 工具面应包含已审 MCP 工具')
  const skills = await resolveAwPiSkillsForAgent(member.id)
  assert.ok(skills.skills.some(s => s.name === skillName && s.source === 'managed'), JSON.stringify(skills.skills))
  assert.ok(skills.roots.includes(skillDir))

  // 经 aw-pi 适配器实际装配到内核输入
  const kernel = createFakePiKernel()
  const impl = new AwPiAgentImpl(
    { agentId: member.id, name: member.name, role: 'worker', channelId: channel.id, cwd: root },
    { kernelFactory: fakeKernelFactory(kernel), skillResolver: async () => skills },
  )
  const ctrl = new AbortController()
  const ctx: AgentRunContext = {
    agentId: member.id,
    channelId: channel.id,
    role: 'worker',
    workspace: new Proxy({}, { get: () => async () => [] }) as never,
    signal: ctrl.signal,
  }
  const request: AgentRunRequest = {
    message: { messageId: 'm-mcp', contextId: channel.id, role: 'ROLE_USER', parts: [{ text: 'use mcp' }] },
    contextId: channel.id,
    fromAgentId: 'human-1',
    toAgentId: member.id,
  }
  const drain = (async () => {
    for await (const _e of impl.run(request, ctx)) { /* drain */ }
  })()
  await new Promise(r => setTimeout(r, 20))
  assert.ok(kernel.submittedInputs?.hostTools.some(def => def.name === 'mcp_demo_read'), '内核 hostTools 应包含 MCP 工具')
  assert.ok(kernel.submittedInputs?.skills.some(s => s.name === skillName), '内核 skills 应包含受管技能')
  ctrl.abort()
  kernel.settle()
  await drain
})
