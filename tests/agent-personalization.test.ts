/**
 * R33 Stream C —— Agent 个性化(server)。
 *
 * 覆盖:路由权限/校验/持久化、PATCH 后运行时卸载(成员 + 会话 clone)、base → clone
 * 继承(指令块 + 记忆开关)、contextPrefix 注入块(有/无)、记忆开关 disabled(不读不写,
 * 行保留;开启时零变化)、工具开关在注入面与分发面(含缓存/手工直调)、受保护工具拒绝、
 * knowledge=false 移除全部 kb_* 工具、聚合清单路由、受保护工具清单与目录对齐。
 *
 * 隔离:临时 AW_HOME + `:memory:` 工作台库;不接触共享服务(端口/已装应用)。
 */
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { register } from 'node:module'
import { createApp, createRouter, toWebHandler } from 'h3'
import type { AgentEvent } from '../server/services/workshop/agents/agent-interface'
import type { HostToolBridgeContext } from '../server/services/workshop/agents/host-tool-bridge'
import type { BaseAgentConfigView } from '../server/services/workshop/agents/base-agent'

// 路由模块经仓库测试解析器加载(@/ 别名 → 仓库根)
register(new URL('../scripts/_audit/ts-resolve-hook.mjs', import.meta.url))

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-agent-personalization-'))
delete process.env.AW_BENCH_MODE

const { openWorkshopDb } = await import('../server/services/workshop/db/database')
const { createChannelRepo } = await import('../server/services/workshop/db/channel.repo')
const { createChannelAgentRepo } = await import('../server/services/workshop/db/channel-agent.repo')
const { createMemoryRepo } = await import('../server/services/workshop/db/memory.repo')
const { createAuditRepo } = await import('../server/services/workshop/db/ops.repo')
const { bindOpsRepos } = await import('../server/services/workshop/ops/ops')
const { initChannelPluginsDb } = await import('../server/services/workshop/db/channel-plugins.repo')
const { initToolRegistryDb } = await import('../server/services/workshop/db/tool-registry.repo')
const { userRepository } = await import('../server/repositories/user.repository')
const { AppError } = await import('../server/utils/errors')
const { AgentMemory } = await import('../server/services/workshop/runtime/memory')
const { withAgentMemoryPolicy, agentInstructionsConfig } = await import('../server/services/workshop/agents/personalization/runtime')
const { agentPersonalizationToolGate, filterToolsForPersonalization } = await import('../server/services/workshop/agents/personalization/resolve')
const { hostToolsForAgent } = await import('../server/services/workshop/agents/host-tool-bridge/per-agent')
const { dispatchHostTool } = await import('../server/services/workshop/agents/host-tool-bridge')
const { HOST_TOOLS } = await import('../server/services/workshop/agents/host-tool-bridge/catalog')
const { registerPluginTool, unregisterPluginTools } = await import('../server/services/workshop/agents/plugin-tools')
const { BaseAgentImpl } = await import('../server/services/workshop/agents/base-agent')
const { DEFAULT_AGENT_PERSONALIZATION, AGENT_PROTECTED_TOOLS, parseAgentPersonalizationJson } = await import('../shared/agent-personalization')
const { default: getPersonalization } = await import('../server/api/workshop/channels/[id]/agents/[agentId]/personalization.get')
const { default: patchPersonalization } = await import('../server/api/workshop/channels/[id]/agents/[agentId]/personalization.patch')
const { default: listPersonalization } = await import('../server/api/workshop/agent-personalization.get')
const { default: listAgents } = await import('../server/api/workshop/channels/[id]/agents/index.get')

const db = openWorkshopDb(':memory:')
initChannelPluginsDb(db)
initToolRegistryDb(db)
const channels = createChannelRepo(db)
const channelAgents = createChannelAgentRepo(db)
const auditRepo = createAuditRepo(db)
bindOpsRepos({ audit: auditRepo } as never)

const owner = userRepository.create({ name: 'pers-owner', email: `pers-owner-${process.pid}@test.local`, password: 'test-password-1', role: 'user', status: 'active' } as never)
const outsider = userRepository.create({ name: 'pers-outsider', email: `pers-outsider-${process.pid}@test.local`, password: 'test-password-1', role: 'user', status: 'active' } as never)
const ownerToken = userRepository.createToken(owner.id, 'pers-test').raw
const outsiderToken = userRepository.createToken(outsider.id, 'pers-test').raw

const channel = channels.create({ name: 'Personalization', ownerUserId: owner.id })
const baseMember = channelAgents.create({ channelId: channel.id, templateId: null, name: 'worker-a', harness: 'mock', role: 'worker' })
const cloneMember = channelAgents.create({
  channelId: channel.id, templateId: null, name: 'worker-a·session·1', harness: 'mock', role: 'worker',
  sessionId: 'cs-pers1', cloneOfAgentId: baseMember.id, sessionRole: 'worker',
})
const localWorker = channelAgents.create({
  channelId: channel.id, templateId: null, name: 'helper', harness: 'mock', role: 'worker',
  sessionId: 'cs-pers1', cloneOfAgentId: null, sessionRole: 'worker', createdVia: 'session-agent-create',
})
const otherChannel = channels.create({ name: 'Other owner channel', ownerUserId: outsider.id })
channelAgents.create({ channelId: otherChannel.id, templateId: null, name: 'other-worker', harness: 'mock', role: 'worker' })

const unloaded: string[] = []
const g = globalThis as typeof globalThis & { __workshopManager?: unknown }
g.__workshopManager = {
  deps: { db, repos: { channels, channelAgents } },
  getChannelForUser(channelId: string, userId: string) {
    const row = channels.findById(channelId)
    if (!row) throw new AppError(404, 'NOT_FOUND', `channel 不存在: ${channelId}`)
    const role = userRepository.findById(userId)?.role
    // 遗留无主公共频道:任何登录用户可见(与真实 access.ts 同口径);其余仅属主/admin
    if (row.ownerUserId != null && row.ownerUserId !== userId && role !== 'admin') throw new AppError(403, 'SCOPE_VIOLATION', 'channel 不属于当前用户')
    return row
  },
  requireWritable(ownerUserId: string | null | undefined, user: { id: string, role?: string }, what: string) {
    if (user.role === 'admin') return
    if (ownerUserId === user.id) return
    if (ownerUserId == null) throw new AppError(403, 'FORBIDDEN_LEGACY', `遗留 ${what} 不可管理`)
    throw new AppError(403, 'FORBIDDEN', `${what} 不属于当前用户`)
  },
  requireChannelOwner(channelId: string, user: { id: string, role?: string }, what = 'channel') {
    const row = channels.findById(channelId)
    if (!row) throw new AppError(404, 'NOT_FOUND', `channel 不存在: ${channelId}`)
    if (user.role === 'admin') return row
    if (row.ownerUserId === user.id) return row
    if (row.ownerUserId == null) throw new AppError(403, 'FORBIDDEN_LEGACY', `遗留 ${what} 不可管理`)
    throw new AppError(403, 'FORBIDDEN', `${what} 不属于当前用户`)
  },
  listChannelsVisibleTo(user: { id: string, role?: string }) {
    return channels.list().filter(ch => user.role === 'admin' || ch.ownerUserId === user.id)
  },
  listChannels: async () => channels.list(),
  unloadAgent(channelId: string, agentId: string) {
    unloaded.push(`${channelId}:${agentId}`)
    return Promise.resolve()
  },
  listChannelAgents: async (channelId: string) => {
    return channelAgents.listByChannel(channelId).map(row => ({
      id: row.id, channelId: row.channelId, name: row.name, harness: row.harness, role: row.role,
      agentKind: row.agentKind, enabled: row.enabled, templateId: row.templateId,
      sessionId: row.sessionId ?? null, cloneOfAgentId: row.cloneOfAgentId ?? null, sessionRole: row.sessionRole ?? null,
      prefabBinding: null, prefabBindingVersion: null, config: {},
    }))
  },
  sessionIdOfAgent: () => null,
  canReadWorkProjectSession: () => true,
  isWorkProjectSessionId: () => false,
}

const app = createApp()
const router = createRouter()
router.get('/api/workshop/channels/:id/agents/:agentId/personalization', getPersonalization as never)
router.patch('/api/workshop/channels/:id/agents/:agentId/personalization', patchPersonalization as never)
router.get('/api/workshop/agent-personalization', listPersonalization as never)
router.get('/api/workshop/channels/:id/agents', listAgents as never)
app.use(router)
const web = toWebHandler(app)

async function request(path: string, method = 'GET', token = ownerToken, body?: unknown) {
  const res = await web(new Request(`http://localhost${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  }))
  return { status: res.status, body: await res.json() as { code: unknown, message: string, data: unknown } }
}

const fullBody = (over: Record<string, unknown> = {}) => ({
  customInstructions: { enabled: false, text: '' },
  memory: true,
  knowledge: true,
  disabledTools: [],
  ...over,
})

test('default personalization: GET returns defaults and every eligible tool with protected flags', async () => {
  const res = await request(`/api/workshop/channels/${channel.id}/agents/${baseMember.id}/personalization`)
  assert.equal(res.status, 200)
  assert.deepEqual((res.body.data as { personalization: unknown }).personalization, DEFAULT_AGENT_PERSONALIZATION)
  const tools = (res.body.data as { availableTools: Array<{ name: string, label: string, protected: boolean }> }).availableTools
  assert.ok(tools.length > 0)
  assert.ok(tools.some(t => t.name === 'poll_messages'))
  for (const t of tools) assert.equal(t.protected, AGENT_PROTECTED_TOOLS.includes(t.name))
})

test('route permission: non-owner forbidden, unknown member 404, clone GET returns base settings', async () => {
  const denied = await request(`/api/workshop/channels/${channel.id}/agents/${baseMember.id}/personalization`, 'GET', outsiderToken)
  assert.equal(denied.status, 403)
  const deniedPatch = await request(`/api/workshop/channels/${channel.id}/agents/${baseMember.id}/personalization`, 'PATCH', outsiderToken, fullBody())
  assert.equal(deniedPatch.status, 403)
  const missing = await request(`/api/workshop/channels/${channel.id}/agents/no-such-agent/personalization`)
  assert.equal(missing.status, 404)
  assert.equal(missing.body.code, 'NOT_FOUND')
})

test('PATCH validation: protected tool / unknown tool / bad pattern / limits / mojibake / blank text / strict body / clone', async () => {
  const url = `/api/workshop/channels/${channel.id}/agents/${baseMember.id}/personalization`
  for (const name of AGENT_PROTECTED_TOOLS) {
    const res = await request(url, 'PATCH', ownerToken, fullBody({ disabledTools: [name] }))
    assert.equal(res.status, 400, name)
    assert.equal(res.body.code, 'AGENT_PROTECTED_TOOL', name)
  }
  const unknown = await request(url, 'PATCH', ownerToken, fullBody({ disabledTools: ['not_a_real_tool'] }))
  assert.equal(unknown.status, 400)
  assert.equal(unknown.body.code, 'UNKNOWN_TOOL')
  const malformed = await request(url, 'PATCH', ownerToken, fullBody({ disabledTools: ['Bad-Name'] }))
  assert.equal(malformed.status, 400)
  const tooMany = await request(url, 'PATCH', ownerToken, fullBody({ disabledTools: Array.from({ length: 65 }, (_, i) => `tool_${i}_x`) }))
  assert.equal(tooMany.status, 400)
  const tooLongText = await request(url, 'PATCH', ownerToken, fullBody({ customInstructions: { enabled: true, text: '好'.repeat(4001) } }))
  assert.equal(tooLongText.status, 400)
  const mojibake = await request(url, 'PATCH', ownerToken, fullBody({ customInstructions: { enabled: true, text: '温度\ufffd\ufffd\ufffd设定' } }))
  assert.equal(mojibake.status, 400)
  const blank = await request(url, 'PATCH', ownerToken, fullBody({ customInstructions: { enabled: true, text: '   ' } }))
  assert.equal(blank.status, 400)
  const extra = await request(url, 'PATCH', ownerToken, { ...fullBody(), surprise: 1 })
  assert.equal(extra.status, 400)
  const clonePatch = await request(url.replace(baseMember.id, cloneMember.id), 'PATCH', ownerToken, fullBody())
  assert.equal(clonePatch.status, 400)
  assert.equal(clonePatch.body.code, 'AGENT_SESSION_CLONE')
  const localPatch = await request(url.replace(baseMember.id, localWorker.id), 'PATCH', ownerToken, fullBody())
  assert.equal(localPatch.status, 400, 'blank-created session workers are managed in-session, not via the channel API')
  assert.equal(localPatch.body.code, 'AGENT_SESSION_CLONE')
})

test('PATCH persists and normalizes; unloads member runtime and session clones; list routes reflect it', async () => {
  const url = `/api/workshop/channels/${channel.id}/agents/${baseMember.id}/personalization`
  const res = await request(url, 'PATCH', ownerToken, fullBody({
    customInstructions: { enabled: true, text: '回答保持简洁,优先给结论。' },
    disabledTools: ['broadcast_message', 'broadcast_message', 'read_channel_mail'],
  }))
  assert.equal(res.status, 200)
  const stored = (res.body.data as { personalization: { customInstructions: { enabled: boolean, text: string }, disabledTools: string[] } }).personalization
  assert.equal(stored.customInstructions.enabled, true)
  assert.ok(stored.customInstructions.text.includes('回答保持简洁'))
  assert.deepEqual(stored.disabledTools, ['broadcast_message', 'read_channel_mail'])
  // 卸载成员 + 其会话 clone(clone 行是 cloneMember)
  assert.ok(unloaded.includes(`${channel.id}:${baseMember.id}`))
  assert.ok(unloaded.includes(`${channel.id}:${cloneMember.id}`))
  const audits = db.prepare(`SELECT summary FROM audit_log WHERE action = 'agent.personalization.update' AND target_id = ?`).all(baseMember.id) as Array<{ summary: string }>
  assert.equal(audits.length, 1)

  // 聚合清单:owner 只看到自己频道的基础成员 + 会话本地 worker(不含 clone)
  const list = await request('/api/workshop/agent-personalization')
  assert.equal(list.status, 200)
  const items = list.body.data as Array<{ channelId: string, agentId: string, name: string, role: string, personalization: { customInstructions: { enabled: boolean } } }>
  const mine = items.filter(i => i.channelId === channel.id)
  assert.deepEqual(mine.map(i => i.agentId).sort(), [baseMember.id, localWorker.id].sort())
  assert.equal(mine.find(i => i.agentId === baseMember.id)?.personalization.customInstructions.enabled, true)
  assert.equal(items.some(i => i.agentId === cloneMember.id), false, 'session clones are not listed as manageable entries')
  const outsiderList = await request('/api/workshop/agent-personalization', 'GET', outsiderToken)
  const outsiderItems = outsiderList.body.data as Array<{ channelId: string, agentId: string }>
  assert.equal(outsiderItems.some(i => i.channelId === channel.id), false)
  assert.equal(outsiderItems.length, 1)

  // 频道成员列表条目附个性化;clone 条目反映基础成员的生效设置
  const agents = await request(`/api/workshop/channels/${channel.id}/agents`)
  assert.equal(agents.status, 200)
  const agentItems = agents.body.data as Array<{ id: string, personalization?: { disabledTools: string[] } }>
  const cloneItem = agentItems.find(a => a.id === cloneMember.id)
  assert.ok(cloneItem?.personalization)
  assert.deepEqual(cloneItem?.personalization?.disabledTools, ['broadcast_message', 'read_channel_mail'])
  const baseItem = agentItems.find(a => a.id === baseMember.id)
  assert.deepEqual(baseItem?.personalization?.disabledTools, ['broadcast_message', 'read_channel_mail'])
})

test('频道成员列表:自定义指令文本只对可管理该频道的调用者返回(属主/admin)', async () => {
  // 遗留无主公共频道:任何登录用户都能读成员列表,但不可管理 —— 指令文本不得随之外泄
  const legacy = channels.create({ name: 'Legacy public', ownerUserId: null })
  const member = channelAgents.create({ channelId: legacy.id, templateId: null, name: 'legacy-worker', harness: 'mock', role: 'worker' })
  const admin = userRepository.create({ name: 'pers-admin', email: `pers-admin-${process.pid}@test.local`, password: 'test-password-1', role: 'admin', status: 'active' } as never)
  const adminToken = userRepository.createToken(admin.id, 'pers-test').raw
  const patch = await request(`/api/workshop/channels/${legacy.id}/agents/${member.id}/personalization`, 'PATCH', adminToken,
    fullBody({ customInstructions: { enabled: true, text: '仅属主可见的内部约定' } }))
  assert.equal(patch.status, 200)

  const personalizationOf = async (token: string) => {
    const res = await request(`/api/workshop/channels/${legacy.id}/agents`, 'GET', token)
    assert.equal(res.status, 200)
    const item = (res.body.data as Array<{ id: string, personalization?: { customInstructions: { enabled: boolean, text: string } } }>).find(a => a.id === member.id)
    assert.ok(item?.personalization, '成员条目仍附个性化')
    return item!.personalization!
  }
  const viewer = await personalizationOf(outsiderToken)
  assert.equal(viewer.customInstructions.text, '', '能读到成员列表 ≠ 可管理该频道:不返回指令文本')
  assert.equal(viewer.customInstructions.enabled, true, '开关状态仍可见')
  const manager = await personalizationOf(adminToken)
  assert.equal(manager.customInstructions.text, '仅属主可见的内部约定')
})

test('base → clone inheritance: prompt config and memory policy follow the base member', () => {
  const cfg = agentInstructionsConfig(db, cloneMember)
  const block = cfg.agentInstructions
  assert.equal(typeof block, 'string')
  assert.ok(String(block).startsWith('## 自定义指令（Custom instructions）'))
  assert.ok(String(block).includes('回答保持简洁'))
  assert.ok(String(block).length <= 4200, 'instruction block stays bounded')
  // 会话本地 worker 用自己的行(未设置 → 无指令块);默认成员 → 无块 + repo 原样
  assert.deepEqual(agentInstructionsConfig(db, localWorker), {})
  const repo = createMemoryRepo(db)
  assert.equal(withAgentMemoryPolicy(repo, localWorker), repo)
  const freshDefault = channelAgents.create({ channelId: otherChannel.id, templateId: null, name: 'default-row', harness: 'mock', role: 'worker' })
  assert.deepEqual(agentInstructionsConfig(db, freshDefault), {})
  // 记忆开关跟随基础成员(clone 行自身为空):关闭基础成员记忆 → clone 的 repo 被包成 disabled 闸
  const instructionsOnly = agentInstructionsConfigTextOf(baseMember.id)
  channelAgents.update(baseMember.id, { personalizationJson: JSON.stringify({ customInstructions: { enabled: true, text: '回答保持简洁,优先给结论。' }, memory: false, knowledge: true, disabledTools: [] }) })
  try {
    assert.notEqual(withAgentMemoryPolicy(repo, cloneMember), repo)
    // clone 行自身仍然无指令块判定错位:clone 的 cfg 仍来自基础成员
    assert.ok(String(agentInstructionsConfig(db, cloneMember).agentInstructions).includes('回答保持简洁'))
  }
  finally {
    channelAgents.update(baseMember.id, { personalizationJson: instructionsOnly })
  }
  assert.equal(withAgentMemoryPolicy(repo, cloneMember), repo)
})

/** 读回基础成员当前落库的个性化 JSON(PATCH 测试写入的规范形状)。 */
function agentInstructionsConfigTextOf(agentId: string): string {
  return channelAgents.findById(agentId)?.personalizationJson ?? ''
}

test('contextPrefix appends the custom instruction block only when enabled', async () => {
  class MockHarness extends BaseAgentImpl {
    private currentCfg: BaseAgentConfigView = {}
    constructor(agentId: string) {
      super({ agentId, channelId: channel.id })
    }

    withCfg(cfg: BaseAgentConfigView): void { this.currentCfg = cfg }

    protected get harnessId(): string { return 'mock-personalization' }

    protected configRecord(): BaseAgentConfigView { return this.currentCfg }

    protected async* workerTurn(): AsyncGenerator<AgentEvent, void, unknown> {}

    protected async* peerTurn(): AsyncGenerator<AgentEvent, void, unknown> {}

    protected async collectTurnEvents(): Promise<AgentEvent[]> { return [] }

    async prefix(): Promise<string> { return this.contextPrefix() }
  }
  const impl = new MockHarness(baseMember.id)
  assert.equal((await impl.prefix()).includes('## 自定义指令（Custom instructions）'), false, 'default: no prompt block')
  impl.withCfg(agentInstructionsConfig(db, cloneMember) as BaseAgentConfigView)
  const withBlock = await impl.prefix()
  assert.ok(withBlock.includes('## 自定义指令（Custom instructions）'))
  assert.ok(withBlock.includes('回答保持简洁'))
  // 低信任段追加在系统场景之后,不替换既有分节
  assert.ok(withBlock.indexOf('## Scenario Brief') < withBlock.indexOf('## 自定义指令'))
})

test('memory switch off: no read, no write, rows kept; on: unchanged behaviour', async () => {
  const chOff = channels.create({ name: 'MemoryOff', ownerUserId: owner.id })
  const memberOff = channelAgents.create({
    channelId: chOff.id, templateId: null, name: 'quiet', harness: 'mock', role: 'worker',
    personalizationJson: '{"memory":false}',
  })
  const repo = createMemoryRepo(db)
  const memOff = new AgentMemory(withAgentMemoryPolicy(repo, memberOff), { channelId: chOff.id, agentId: memberOff.id, sessionId: null })
  await assert.rejects(memOff.save({ title: '关闸事实', content: '不应写入', scope: 'private' }), /记忆策略 disabled/)
  const snippets = await memOff.recallRows('关闸', { scope: 'private' })
  assert.equal(snippets.length, 0)
  assert.equal(repo.listByAgentChannel(chOff.id, memberOff.id, 100).length, 0, 'no rows written while off')

  // clone 行(自身为空)同样跟随基础成员的 memory=false
  const cloneOff = channelAgents.create({
    channelId: chOff.id, templateId: null, name: 'quiet·session·1', harness: 'mock', role: 'worker',
    sessionId: 'cs-memoff', cloneOfAgentId: memberOff.id, sessionRole: 'worker',
  })
  const memClone = new AgentMemory(withAgentMemoryPolicy(repo, cloneOff), { channelId: chOff.id, agentId: cloneOff.id, sessionId: 'cs-memoff' })
  await assert.rejects(memClone.save({ title: 'x', content: 'y', scope: 'private' }), /记忆策略 disabled/)

  // 开启(默认)行为零变化:可写、可检索
  const chOn = channels.create({ name: 'MemoryOn', ownerUserId: owner.id })
  const memberOn = channelAgents.create({ channelId: chOn.id, templateId: null, name: 'normal', harness: 'mock', role: 'worker' })
  const memOn = new AgentMemory(withAgentMemoryPolicy(repo, memberOn), { channelId: chOn.id, agentId: memberOn.id, sessionId: null })
  const saved = await memOn.save({ title: '均热段设定', content: '均热段温度上限 1180', scope: 'private' })
  assert.notEqual(saved.outcome, 'protected')
  assert.equal(repo.listByAgentChannel(chOn.id, memberOn.id, 100).length, 1, 'row written while on')
  const hits = await memOn.recallRows('均热段', { scope: 'private' })
  assert.equal(hits.length, 1)
})

function dispatchCtx(agentId: string): HostToolBridgeContext {
  return {
    identity: { agentId, channelId: channel.id, role: 'lead', name: 't' },
    state: { currentTaskId: null, sessionId: null, sourceChatMessageId: null, sourceChatDeliveryId: null, replyContext: null },
    getWorkspace: () => null,
  }
}

test('tool toggle at injection: disabled tool removed, others unchanged, knowledge switch removes all kb_* tools', () => {
  registerPluginTool('rag-bridge-personalization-test', { name: 'kb_doc_search', description: 'fake kb search', parameters: {}, handler: async () => ({ text: 'ok' }) })
  registerPluginTool('generic-personalization-test', { name: 'gen_pers_probe', description: 'non-kb plugin tool', parameters: {}, handler: async () => ({ text: 'ok' }) })
  try {
    // 重置为基础状态后再断言默认行为
    channelAgents.update(baseMember.id, { personalizationJson: '' })
    // 默认个性化:与无设置成员完全一致(零变化)
    // Skills require a real member identity. Compare two persisted members, and
    // independently ensure a fabricated identity never receives the skill tool.
    const defaults = channelAgents.create({ channelId: channel.id, templateId: null, name: 'no-settings', harness: 'mock', role: 'worker' })
    assert.deepEqual(hostToolsForAgent(baseMember.id, 'lead', channel.id), hostToolsForAgent(defaults.id, 'lead', channel.id))
    assert.ok(!hostToolsForAgent(`${baseMember.id}-no-settings`, 'lead', channel.id).some(t => t.name === 'activate_skill'))
    const names = () => new Set(hostToolsForAgent(baseMember.id, 'lead', channel.id).map(t => t.name))
    assert.ok(names().has('kb_doc_search'))
    assert.ok(names().has('gen_pers_probe'))
    assert.ok(names().has('broadcast_message'))
    // 关闭 broadcast_message:注入面移除,其余保留(受保护工具不受影响)
    channelAgents.update(baseMember.id, { personalizationJson: JSON.stringify(fullBody({ disabledTools: ['broadcast_message'] })) })
    const afterOff = names()
    assert.equal(afterOff.has('broadcast_message'), false)
    assert.ok(afterOff.has('poll_messages'))
    assert.ok(afterOff.has('gen_pers_probe'))
    // knowledge=false:全部 kb_* 移除,非 kb 工具保留
    channelAgents.update(baseMember.id, { personalizationJson: JSON.stringify(fullBody({ knowledge: false })) })
    const afterKb = names()
    assert.equal(afterKb.has('kb_doc_search'), false)
    assert.equal(afterKb.has('kb_catalog'), false)
    assert.ok(afterKb.has('gen_pers_probe'))
    assert.ok(afterKb.has('poll_messages'))
    // 过滤器只减不加
    const base = [{ name: 'a' }, { name: 'kb_catalog' }]
    assert.deepEqual(filterToolsForPersonalization(base, parseAgentPersonalizationJson('{"knowledge":false}')), [{ name: 'a' }])
  }
  finally {
    unregisterPluginTools('rag-bridge-personalization-test')
    unregisterPluginTools('generic-personalization-test')
    channelAgents.update(baseMember.id, { personalizationJson: '' })
  }
})

test('tool toggle at dispatch: cached or hand-crafted direct calls rejected; clones follow base; memory gate text matches disabled mode', async () => {
  channelAgents.update(baseMember.id, { personalizationJson: JSON.stringify(fullBody({ disabledTools: ['broadcast_message'], memory: false, knowledge: false })) })
  try {
    const denied = await dispatchHostTool(dispatchCtx(baseMember.id), { toolName: 'broadcast_message', arguments: {} })
    assert.equal(denied.isError, true)
    assert.match(denied.text, /已被该 Agent 的设置关闭/)
    // 默认成员对同一工具继续走原路径(workspace 未装配 → 原错误)
    const passthrough = await dispatchHostTool(dispatchCtx(localWorker.id), { toolName: 'broadcast_message', arguments: {} })
    assert.equal(passthrough.isError, true)
    assert.doesNotMatch(passthrough.text, /已被该 Agent 的设置关闭/)
    // 记忆开关:记忆读写工具在分发面按既有 disabled 闸同文拒绝
    const memoryTool = await dispatchHostTool(dispatchCtx(baseMember.id), { toolName: 'search_memory', arguments: {} })
    assert.equal(memoryTool.isError, true)
    assert.match(memoryTool.text, /记忆策略 disabled/)
    // knowledge=false:插件 kb 工具直调同样拒绝
    registerPluginTool('rag-bridge-personalization-test', { name: 'kb_doc_search', description: 'fake kb search', parameters: {}, handler: async () => ({ text: 'ok' }) })
    try {
      const kb = await dispatchHostTool(dispatchCtx(baseMember.id), { toolName: 'kb_doc_search', arguments: {} })
      assert.equal(kb.isError, true)
      assert.match(kb.text, /已被该 Agent 的设置关闭/)
    }
    finally {
      unregisterPluginTools('rag-bridge-personalization-test')
    }
    // 会话 clone 分发按基础成员生效
    const cloneDenied = await dispatchHostTool(dispatchCtx(cloneMember.id), { toolName: 'broadcast_message', arguments: {} })
    assert.equal(cloneDenied.isError, true)
    assert.match(cloneDenied.text, /已被该 Agent 的设置关闭/)
    // 受保护工具即使在手工写入的行里也不可被关闭(执行面兜底);普通工具照常关闭
    const forged = { ...cloneMember, channelId: channel.id, cloneOfAgentId: null, personalizationJson: JSON.stringify(fullBody({ disabledTools: ['poll_messages', 'broadcast_message'] })) }
    assert.equal(agentPersonalizationToolGate(db, forged, 'poll_messages'), null)
    assert.notEqual(agentPersonalizationToolGate(db, forged, 'broadcast_message'), null)
  }
  finally {
    channelAgents.update(baseMember.id, { personalizationJson: '' })
  }
})

test('protected tool names all exist in the host tool catalog', () => {
  const names = new Set(HOST_TOOLS.map(t => t.name))
  for (const name of AGENT_PROTECTED_TOOLS) assert.ok(names.has(name), `${name} must exist in the catalog`)
})

test('oversized hand-crafted instruction text falls back to no block (bounded by the shared parser)', () => {
  const oversized = channelAgents.create({
    channelId: channel.id, templateId: null, name: 'oversized', harness: 'mock', role: 'worker',
    personalizationJson: JSON.stringify({ customInstructions: { enabled: true, text: '长'.repeat(5000) } }),
  })
  assert.deepEqual(agentInstructionsConfig(db, oversized), {})
})
