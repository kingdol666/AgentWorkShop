import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { openWorkshopDb } from '../server/services/workshop/db/database'
import { createChannelRepo } from '../server/services/workshop/db/channel.repo'
import { createChannelAgentRepo } from '../server/services/workshop/db/channel-agent.repo'
import { createMessageRepo } from '../server/services/workshop/db/message.repo'
import { createMemoryRepo } from '../server/services/workshop/db/memory.repo'
import { createChannelSessionRepo } from '../server/services/workshop/db/channel-session.repo'
import { createSessionRuntimeOverrideRepo } from '../server/services/workshop/db/session-runtime.repo'
import { createAgentPrefabService } from '../server/services/workshop/agent-prefabs/service'
import { initToolRegistryDb } from '../server/services/workshop/db/tool-registry.repo'
import { ManagerRuntimeWiring } from '../server/services/workshop/runtime/manager/runtime-wiring'
import { ManagerAdminAgents } from '../server/services/workshop/runtime/manager/admin-agents'
import { createChannelMemberRepo } from '../server/services/workshop/db/channel-member.repo'
import { createSessionMemberRepo } from '../server/services/workshop/db/session-member.repo'
import { AgentRuntime } from '../server/services/workshop/runtime/agent-runtime/facade'
import type { AgentInfo, AgentInterface } from '../server/services/workshop/agents/agent-interface'
import { OmpRpcAgentImpl } from '../server/services/workshop/agents/omp-agent'
import type { OmpRpcClient } from '../server/services/workshop/agents/adapters/omp-rpc-client'
import { requireManagedSessionWorkDirectory, canonicalWorkProjectRoot, resolveSessionWorkDirectory } from '../server/services/workshop/sessions/work-directory'
import { createSessionWorkProjectRepo } from '../server/services/workshop/db/session-work-project.repo'

process.env.AGENTWORKSHOP_TEST = '1'

test('wireMember applies session runtime overrides after prefab profile and appends low-trust runtime prompt', (t) => {
  const db = openWorkshopDb(':memory:')
  t.after(() => db.close())
  initToolRegistryDb(db)
  const channels = createChannelRepo(db)
  const channel = channels.create({ name: 'runtime-wire', scenarioPrompt: 'channel scenario' })
  channels.update(channel.id, { llm: { provider: 'channel-provider', model: 'channel-model', effort: 'low' } })
  const agents = createChannelAgentRepo(db)
  const sessions = createChannelSessionRepo(db)
  const prefabs = createAgentPrefabService(db)
  const owner = { id: 'owner' }
  const prefab = prefabs.create(owner, {
    name: '会话 runtime Prefab', description: '', visibility: 'public',
    prompt: { role: 'prefab role', scenario: '', slots: [] },
    profile: { provider: 'prefab-provider', model: 'prefab-model', effort: 'high' },
    capabilities: [],
  })
  const rev = prefabs.publish(owner, prefab.id, 0)
  const binding = prefabs.buildBinding(owner, prefab.id, rev.revision, {})
  const base = agents.create({
    channelId: channel.id, templateId: null, name: 'lead', harness: 'omp', role: 'lead',
    config: { provider: 'member-provider', model: 'member-model', effort: 'minimal' },
  })
  const clone = agents.create({
    channelId: channel.id, templateId: null, name: 'lead·session·1', harness: 'omp', role: 'worker',
    config: { provider: 'member-provider', model: 'member-model', effort: 'minimal', systemPromptPrefix: 'member prompt' },
    prefabBindingJson: JSON.stringify(binding),
  })
  const session = sessions.create({ channelId: channel.id, title: 'A', memberMap: { [base.id]: clone.id } })
  const repo = createSessionRuntimeOverrideRepo(db)
  repo.save({
    sessionId: session.id, agentId: clone.id, expectedRevision: 0,
    overridesJson: JSON.stringify({
      provider: 'session-provider',
      model: 'session-model',
      effort: 'medium',
      runtimePrompt: '只读分析，不写设备',
    }),
    updatedBy: 'owner',
  })

  let wired: AgentInfo | undefined
  const manager = Object.assign(Object.create(ManagerRuntimeWiring.prototype), {
    deps: {
      db,
      repos: { channels, channelAgents: agents, messages: createMessageRepo(db), memories: createMemoryRepo(db) },
      implFactory: (agent: AgentInfo) => {
        wired = agent
        return {}
      },
    },
    buses: new Map([[channel.id, {}]]),
    agentIndex: new Map(),
    appliedRuntimeRevisions: new Map(),
    runtimeHotSwaps: new Map(),
    ensureChannelRuntime: () => ({ addAgent() {}, wakeScheduler() {} }),
    buildWorkspace: () => ({}),
    channelWorkspace: () => '/channel',
    getTaskEngine: () => ({}),
    reviveScheduler: () => {},
  }) as { wireMember: (row: unknown) => unknown }
  t.mock.method(AgentRuntime.prototype, 'start', () => {})

  manager.wireMember(agents.findById(clone.id))

  assert.equal(wired?.config.provider, 'session-provider')
  assert.equal(wired?.config.model, 'session-model')
  assert.equal(wired?.config.effort, 'medium')
  assert.equal(wired?.config.thinkingLevel, 'medium')
  assert.match(String(wired?.config.runtimePrompt), /^## 会话运行提示/)
  assert.match(String(wired?.config.runtimePrompt), /只读分析/)
  assert.match(String(wired?.config.prefabPrompt), /prefab role/)
  assert.equal(wired?.config.cwd, '/channel')
  assert.equal(wired?.config.scenarioPrompt, 'channel scenario')

  // 只改 session runtime 的覆盖表；clone 与 base 成员行字节不变
  assert.equal(JSON.parse(agents.findById(clone.id)!.configJson).provider, 'member-provider')
  assert.equal(JSON.parse(agents.findById(base.id)!.configJson).provider, 'member-provider')
})

test('eligible manual and automatic clones use persisted session directories while legacy and project members keep channel cwd', async (t) => {
  const db = openWorkshopDb(':memory:')
  const dataDir = realpathSync.native(mkdtempSync(join(tmpdir(), 'aw-runtime-workspace-')))
  t.after(() => {
    db.close()
    rmSync(dataDir, { recursive: true, force: true })
  })
  const channels = createChannelRepo(db)
  const agents = createChannelAgentRepo(db)
  const sessions = createChannelSessionRepo(db)
  const channel = channels.create({ name: 'Shared template' })
  const project = channels.create({ name: 'Project office' })
  const custom = channels.create({ name: 'Custom workspace' })
  const customWorkspace = join(dataDir, 'custom-workspace')
  channels.update(custom.id, { workspace: customWorkspace })
  const base = agents.create({ channelId: channel.id, templateId: null, name: 'worker', harness: 'mock', role: 'worker' })
  const office = agents.create({ channelId: project.id, templateId: null, name: 'office', harness: 'mock', role: 'lead', agentKind: 'project_leader' })
  agents.create({ channelId: project.id, templateId: null, name: 'office worker', harness: 'mock', role: 'worker' })
  agents.create({ channelId: custom.id, templateId: null, name: 'custom worker', harness: 'mock', role: 'worker' })
  sessions.create({ channelId: project.id, memberMap: { [office.id]: office.id }, instanceKind: 'project' })
  const legacy = agents.create({ channelId: channel.id, templateId: null, name: 'worker·session·1', harness: 'mock', role: 'worker' })
  sessions.create({ channelId: channel.id, memberMap: { [base.id]: legacy.id } })

  let wired: AgentInfo | undefined
  const manager = Object.assign(Object.create(ManagerAdminAgents.prototype), {
    deps: {
      db, dataDir,
      repos: { channels, channelAgents: agents, messages: createMessageRepo(db), memories: createMemoryRepo(db) },
      implFactory: (agent: AgentInfo) => {
        wired = agent
        return {}
      },
    },
    buses: new Map([[channel.id, {}], [project.id, {}]]),
    agentIndex: new Map(),
    ensureChannelRuntime: () => ({ addAgent() {}, wakeScheduler() {} }),
    buildWorkspace: () => ({}),
    channelWorkspace: (channelId: string) => channels.findById(channelId)?.workspace || '/channel',
    channelModeOf: () => 'generic',
    getTaskEngine: () => ({}),
    getSessionContextService: () => ({ refresh() {} }),
    notifyMember: () => {},
    reviveScheduler: () => {},
  }) as Pick<ManagerAdminAgents, 'createChannelSession'> & { wireMember: (row: unknown) => unknown }
  t.mock.method(AgentRuntime.prototype, 'start', () => {})
  const actor = { id: 'system', role: 'admin' }
  const manual = await manager.createChannelSession({ channelId: channel.id, actor })
  const auto = await manager.createChannelSession({ channelId: channel.id, actor, instanceKind: 'auto' })
  const manualDir = requireManagedSessionWorkDirectory(dataDir, sessions.findById(manual.sessionId)!)
  const autoDir = requireManagedSessionWorkDirectory(dataDir, sessions.findById(auto.sessionId)!)
  assert.notEqual(manualDir, autoDir)
  for (const [session, root] of [[manual, manualDir], [auto, autoDir]] as const) {
    manager.wireMember(agents.findById(session.members[0]!.cloneId))
    assert.equal(wired?.config.cwd, root)
    writeFileSync(join(root, 'notes.md'), session.sessionId)
  }
  manager.wireMember(agents.findById(manual.members[0]!.cloneId))
  assert.equal(readFileSync(join(String(wired?.config.cwd), 'notes.md'), 'utf8'), manual.sessionId)
  for (const member of [base, legacy, office]) {
    manager.wireMember(agents.findById(member.id))
    assert.equal(wired?.config.cwd, '/channel')
  }
  for (const row of [project, custom]) {
    const created = await manager.createChannelSession({ channelId: row.id, actor })
    assert.equal(sessions.findById(created.sessionId)?.workDirectoryMode, 'legacy')
  }
  rmSync(manualDir, { recursive: true })
  assert.throws(() => manager.wireMember(agents.findById(manual.members[0]!.cloneId)), { code: 'SESSION_WORKSPACE_UNAVAILABLE' })

  const blocked = dirname(resolveSessionWorkDirectory(dataDir, channel.id, manual.sessionId))
  rmSync(blocked, { recursive: true })
  writeFileSync(blocked, 'directory creation blocked')
  const before = agents.listByChannel(channel.id).length
  await assert.rejects(manager.createChannelSession({ channelId: channel.id, actor }), { code: 'SESSION_WORKSPACE_UNAVAILABLE' })
  assert.equal(agents.listByChannel(channel.id).length, before)
  assert.equal(sessions.listByChannel(channel.id).length, 3)

  // 用户选择的工作目录：同项目多个会话共享同一 cwd，且不派发受管目录。
  const sharedParent = realpathSync.native(mkdtempSync(join(tmpdir(), 'aw-runtime-project-')))
  t.after(() => rmSync(sharedParent, { recursive: true, force: true }))
  const previousAllowedRoots = process.env.AW_WORK_PROJECT_ALLOWED_ROOTS
  process.env.AW_WORK_PROJECT_ALLOWED_ROOTS = JSON.stringify([sharedParent])
  t.after(() => {
    if (previousAllowedRoots === undefined) delete process.env.AW_WORK_PROJECT_ALLOWED_ROOTS
    else process.env.AW_WORK_PROJECT_ALLOWED_ROOTS = previousAllowedRoots
  })
  const sharedRoot = join(sharedParent, 'shared-user-project')
  mkdirSync(sharedRoot)
  const workProject = createSessionWorkProjectRepo(db).create({ ownerId: actor.id, name: 'Shared project', rootPath: canonicalWorkProjectRoot(sharedRoot) })
  const boundA = await manager.createChannelSession({ channelId: channel.id, actor, workProjectId: workProject.id })
  const boundB = await manager.createChannelSession({ channelId: channel.id, actor, workProjectId: workProject.id })
  for (const bound of [boundA, boundB]) {
    const row = sessions.findById(bound.sessionId)!
    assert.equal(row.workProjectId, workProject.id)
    assert.equal(row.workDirectoryMode, 'legacy')
    manager.wireMember(agents.findById(bound.members[0]!.cloneId))
    assert.equal(wired?.config.cwd, workProject.rootPath)
    writeFileSync(join(String(wired?.config.cwd), `proof-${bound.sessionId}.txt`), bound.sessionId)
  }
  assert.equal(readFileSync(join(sharedRoot, `proof-${boundA.sessionId}.txt`), 'utf8'), boundA.sessionId)
})

test('wireMember rejects unsupported session runtime profile before implFactory', (t) => {
  const db = openWorkshopDb(':memory:')
  t.after(() => db.close())
  initToolRegistryDb(db)
  const channels = createChannelRepo(db)
  const channel = channels.create({ name: 'runtime-wire-bad', ownerUserId: 'owner' })
  const agents = createChannelAgentRepo(db)
  const sessions = createChannelSessionRepo(db)
  const base = agents.create({ channelId: channel.id, templateId: null, name: 'lead', harness: 'codex', role: 'lead', config: {} })
  const clone = agents.create({ channelId: channel.id, templateId: null, name: 'lead·session·1', harness: 'codex', role: 'worker', config: {} })
  const session = sessions.create({ channelId: channel.id, title: 'A', memberMap: { [base.id]: clone.id } })
  createSessionRuntimeOverrideRepo(db).save({
    sessionId: session.id, agentId: clone.id, expectedRevision: 0,
    overridesJson: JSON.stringify({ provider: 'unsupported-provider' }), updatedBy: 'owner',
  })
  let wired: AgentInfo | undefined
  const manager = Object.assign(Object.create(ManagerRuntimeWiring.prototype), {
    deps: {
      db,
      repos: { channels, channelAgents: agents, messages: createMessageRepo(db), memories: createMemoryRepo(db) },
      implFactory: (agent: AgentInfo) => {
        wired = agent
        return {}
      },
    },
    buses: new Map([[channel.id, {}]]),
    agentIndex: new Map(),
    appliedRuntimeRevisions: new Map(),
    runtimeHotSwaps: new Map(),
    ensureChannelRuntime: () => ({ addAgent() {}, wakeScheduler() {} }),
    buildWorkspace: () => ({}),
    channelWorkspace: () => '',
    getTaskEngine: () => ({}),
    reviveScheduler: () => {},
  }) as { wireMember: (row: unknown) => unknown }
  t.mock.method(AgentRuntime.prototype, 'start', () => {})
  assert.throws(() => manager.wireMember(agents.findById(clone.id)), { code: 'RUNTIME_PROFILE_UNSUPPORTED' })
  assert.equal(wired, undefined)
})

test('session context is clone-scoped and compaction requires active participation', async (t) => {
  const db = openWorkshopDb(':memory:')
  t.after(() => db.close())
  const channels = createChannelRepo(db)
  const channel = channels.create({ name: 'runtime-context', ownerUserId: 'owner' })
  const channelAgents = createChannelAgentRepo(db)
  const makeAgent = (name: string) => channelAgents.create({ channelId: channel.id, templateId: null, name, harness: 'aw-pi', role: 'worker' })
  const base = makeAgent('base')
  const clone = makeAgent('clone')
  const foreignClone = makeAgent('foreign clone')
  const sessions = createChannelSessionRepo(db)
  const session = sessions.create({ channelId: channel.id, title: 'Context', visibility: 'channel', memberMap: { [base.id]: clone.id } })
  const privateSession = sessions.create({ channelId: channel.id, title: 'Other', memberMap: { [base.id]: foreignClone.id } })
  // 回填 clone 会话归属:clone 属本会话,foreignClone 属另一会话(供 R34-06 预览守卫区分 base 成员与跨会话 clone)
  channelAgents.setSessionScope(channel.id, [{ cloneId: clone.id, baseAgentId: base.id, role: 'worker' }], session.id)
  channelAgents.setSessionScope(channel.id, [{ cloneId: foreignClone.id, baseAgentId: base.id, role: 'worker' }], privateSession.id)
  const channelMemberRepo = createChannelMemberRepo(db)
  const members = createSessionMemberRepo(db)
  for (const id of ['joined', 'reader']) channelMemberRepo.upsert({ channelId: channel.id, userId: id })
  members.upsertInvite(session.id, 'joined', 'owner')
  members.setStatus(session.id, 'joined', 'active')

  const active = { id: 'joined' }
  const reader = { id: 'reader' }
  const snapshot = { agentId: clone.id, harness: 'aw-pi', capabilities: { contextStats: true, compact: true }, context: null }
  const compact = t.mock.fn(async (sid: string) => {
    assert.equal(sid, session.id)
    return snapshot
  })
  let live = false
  const manager = Object.assign(Object.create(ManagerAdminAgents.prototype), {
    deps: { db, repos: { channels, channelAgents } },
    runtimeOf: (_channelId: string, agentId: string) => live && agentId === clone.id
      ? { getContextSnapshot: () => snapshot, compactSessionContext: compact }
      : undefined,
  }) as ManagerAdminAgents

  assert.deepEqual(manager.getSessionRuntimeContext(channel.id, session.id, clone.id, reader), {
    ...snapshot, capabilities: { contextStats: true, compact: false },
  })
  await assert.rejects(manager.compactSessionRuntimeContext(channel.id, session.id, clone.id, active), { code: 'CONTEXT_UNAVAILABLE' })
  live = true
  assert.deepEqual(manager.getSessionRuntimeContext(channel.id, session.id, clone.id, reader), snapshot)
  await assert.rejects(manager.compactSessionRuntimeContext(channel.id, session.id, clone.id, reader), { code: 'SESSION_JOIN_REQUIRED' })
  assert.equal(members.find(session.id, reader.id), undefined)
  assert.throws(() => manager.getSessionRuntimeContext(channel.id, session.id, clone.id, { id: 'outsider' }), { code: 'NOT_CHANNEL_MEMBER' })
  assert.throws(() => manager.getSessionRuntimeContext(channel.id, privateSession.id, foreignClone.id, reader), { code: 'SESSION_FORBIDDEN' })
  // 其他会话 clone:仍 404 NOT_FOUND
  assert.throws(() => manager.getSessionRuntimeContext(channel.id, session.id, foreignClone.id, active), { code: 'NOT_FOUND' })
  await assert.rejects(manager.compactSessionRuntimeContext(channel.id, session.id, foreignClone.id, active), { code: 'NOT_FOUND' })
  // R34-06:base 基础成员未物化 clone → 只读基线预览(pendingClone),无运行实例,compact 不可用
  const basePreview = manager.getSessionRuntime(channel.id, session.id, base.id, active)
  assert.equal(basePreview.pendingClone, true)
  assert.equal(basePreview.manageable, false)
  assert.deepEqual(basePreview.editableFields, [])
  const baseCtx = manager.getSessionRuntimeContext(channel.id, session.id, base.id, active)
  assert.equal(baseCtx.agentId, base.id)
  assert.equal(baseCtx.capabilities.compact, false)
  await assert.rejects(manager.compactSessionRuntimeContext(channel.id, session.id, base.id, active), { code: 'CONTEXT_UNAVAILABLE' })
  assert.equal(compact.mock.callCount(), 0)
  assert.deepEqual(await manager.compactSessionRuntimeContext(channel.id, session.id, clone.id, active), snapshot)
  assert.equal(compact.mock.callCount(), 1)
})

test('manual compaction shares the execution lock, reports failures, and releases the lock', async () => {
  const agent: AgentInfo = { id: 'clone', channelId: 'channel', harness: 'aw-pi', name: 'runtime', role: 'worker', config: {} }
  let compactContext: (() => Promise<void>) | undefined
  let usedTokens = 500
  const impl = {
    get compactContext() { return compactContext },
    getContextStats: () => ({ usedTokens, contextWindow: 1000, percent: usedTokens / 1000, compacting: false }),
  } as AgentInterface
  const rt = new AgentRuntime(agent, impl, { trustedSessionId: 'session' } as ConstructorParameters<typeof AgentRuntime>[2])
  assert.equal(rt.getContextSnapshot('foreign session'), null)
  assert.equal(rt.getContextSnapshot('session')?.capabilities.compact, false)
  await assert.rejects(rt.compactSessionContext('session'), { code: 'CONTEXT_COMPACT_UNSUPPORTED' })

  const turn = Promise.withResolvers<undefined>()
  const running = rt.withExecLock(() => turn.promise)
  await assert.rejects(rt.compactSessionContext('session'), { code: 'CONTEXT_BUSY' })
  turn.resolve(undefined)
  await running

  const runtimeBarrier = rt as unknown as { postSettlePromise: Promise<unknown> | null }
  const settle = Promise.withResolvers<undefined>()
  runtimeBarrier.postSettlePromise = settle.promise
  let compactStarted = false
  compactContext = async () => {
    compactStarted = true
    usedTokens = 75
  }
  const afterSettle = rt.compactSessionContext('session')
  await Promise.resolve()
  assert.equal(compactStarted, false)
  settle.resolve(undefined)
  assert.equal((await afterSettle).context?.usedTokens, 75)
  assert.equal(runtimeBarrier.postSettlePromise, null)
  usedTokens = 500

  compactContext = async () => {
    throw new Error('private engine details')
  }
  await assert.rejects(rt.compactSessionContext('session'), { code: 'CONTEXT_COMPACT_FAILED', status: 502, message: '引擎未能完成上下文压缩' })

  const engine = Promise.withResolvers<undefined>()
  compactContext = async () => {
    await engine.promise
    usedTokens = 50
  }
  const compaction = rt.compactSessionContext('session')
  let nextTurnStarted = false
  const nextTurn = rt.withExecLock(async () => {
    nextTurnStarted = true
  })
  await assert.rejects(rt.compactSessionContext('session'), { code: 'CONTEXT_BUSY' })
  assert.equal(nextTurnStarted, false)
  assert.equal(rt.getContextSnapshot('session')?.context.usedTokens, 500)
  engine.resolve(undefined)
  assert.equal((await compaction).context?.usedTokens, 50)
  await nextTurn
  assert.equal(nextTurnStarted, true)
})

test('OMP manual compaction waits for a result, times out an acknowledgement, and learns legacy support', async () => {
  class TestOmp extends OmpRpcAgentImpl {
    protected override compactEnabled() { return true }
    protected override compactWaitMs() { return 30 }
    setClient(client: OmpRpcClient) { this.client = client }
  }
  type End = { type: 'compaction_end', result: { summary: string } }
  let emit: ((event: End) => void) | undefined
  let supportsCompact = true
  let isCompacting = false
  const omp = new TestOmp({ agentId: 'omp-clone', name: 'OMP', channelId: 'channel', role: 'worker' })
  omp.setClient({
    alive: true,
    onEvent(fn: (event: End) => void) {
      emit = fn
      return () => {
        emit = undefined
      }
    },
    async send({ type }: { type: string }) {
      if (type === 'get_state') return { data: { isStreaming: false, isCompacting } }
      assert.equal(type, 'compact')
      if (!supportsCompact) throw new Error('Unknown command: compact')
      return { success: true }
    },
  } as unknown as OmpRpcClient)
  const confirmed = omp.compactContext()
  await Promise.resolve()
  assert.ok(emit, 'waiting for engine confirmation, despite the RPC acknowledgement')
  emit({ type: 'compaction_end', result: { summary: 'confirmed' } })
  await confirmed
  await assert.rejects(omp.compactContext(), { code: 'CONTEXT_COMPACT_TIMEOUT', status: 504 })
  assert.equal(emit, undefined)
  isCompacting = true
  await assert.rejects(omp.compactContext(), { code: 'CONTEXT_BUSY' })
  isCompacting = false
  supportsCompact = false
  await assert.rejects(omp.compactContext(), { code: 'CONTEXT_COMPACT_UNSUPPORTED' })
  assert.equal(omp.canCompactContext(), false)
})
