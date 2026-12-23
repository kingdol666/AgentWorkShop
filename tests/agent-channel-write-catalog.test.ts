import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { HarnessCatalog } from '../server/services/workshop/agents/harness-models'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'

const { openWorkshopDb } = await import('../server/services/workshop/db/database/open')
const { createChannelRepo } = await import('../server/services/workshop/db/channel.repo')
const { createChannelAgentRepo } = await import('../server/services/workshop/db/channel-agent.repo')
const { initToolRegistryDb } = await import('../server/services/workshop/db/tool-registry.repo')
const { AgentChannelManager } = await import('../server/services/workshop/runtime/manager/facade')

// Hermetic 目录:local 仅登记 good-model;evil-model 不在目录内。
const catalog: HarnessCatalog = {
  providers: [
    { id: 'local', models: [{ id: 'good-model', efforts: ['low', 'high'] }] },
  ],
  effortMode: 'levels',
}

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'aw-catalog-write-'))
  const previousHome = process.env.AW_HOME
  process.env.AW_HOME = home
  const db = openWorkshopDb(':memory:')
  t.after(() => {
    db.close()
    if (previousHome === undefined) delete process.env.AW_HOME
    else process.env.AW_HOME = previousHome
    rmSync(home, { recursive: true, force: true })
  })
  initToolRegistryDb(db)
  const channels = createChannelRepo(db)
  const channelAgents = createChannelAgentRepo(db)
  const channel = channels.create({ name: 'Catalog', ownerUserId: 'channel-owner' })
  const lead = channelAgents.create({ channelId: channel.id, templateId: null, name: 'Lead', harness: 'omp', role: 'lead' })
  channels.update(channel.id, { leadAgentId: lead.id })
  const manager = Object.assign(Object.create(AgentChannelManager.prototype) as InstanceType<typeof AgentChannelManager>, {
    deps: {
      db,
      repos: { channels, channelAgents, messages: { hasUnconsumedByChannelAgent: () => false } },
      catalogOf: async () => catalog,
    },
    activeInvocationScopes: new Map(),
    runtimeOf: () => ({ getState: () => 'idle', hasActiveSupervisionAttempt: () => false }),
    getTaskEngine: () => ({ list: () => [] }),
    ensureAgentRuntime: () => undefined,
    unloadAgent: async () => undefined,
    stopAndDetach: async () => undefined,
    notifyMember: () => undefined,
  })
  return { db, channels, channel, channelAgents, lead, manager }
}

test('updateChannelAgent rejects a provider/model not in the harness catalog with 409', async (t) => {
  const f = fixture(t)
  await assert.rejects(
    f.manager.updateChannelAgent(
      f.lead.id,
      { config: { provider: 'local', model: 'evil-model' } },
      { channelId: f.channel.id, by: 'user' },
    ),
    (err: unknown) => err instanceof Error && 'code' in err && (err as { code: string }).code === 'RUNTIME_PROFILE_UNSUPPORTED',
  )
  // 未落库:目录外模型不能写进配置。
  const row = f.channelAgents.findById(f.lead.id)
  assert.ok(!(row?.configJson ?? '').includes('evil-model'))
})

test('updateChannelAgent rejects an empty/unavailable catalog with 503', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'aw-catalog-empty-'))
  const previousHome = process.env.AW_HOME
  process.env.AW_HOME = home
  const db = openWorkshopDb(':memory:')
  t.after(() => {
    db.close()
    if (previousHome === undefined) delete process.env.AW_HOME
    else process.env.AW_HOME = previousHome
    rmSync(home, { recursive: true, force: true })
  })
  initToolRegistryDb(db)
  const channels = createChannelRepo(db)
  const channelAgents = createChannelAgentRepo(db)
  const channel = channels.create({ name: 'Catalog', ownerUserId: 'channel-owner' })
  const lead = channelAgents.create({ channelId: channel.id, templateId: null, name: 'Lead', harness: 'omp', role: 'lead' })
  channels.update(channel.id, { leadAgentId: lead.id })
  const emptyCatalog: HarnessCatalog = { providers: [], effortMode: 'levels' }
  const manager = Object.assign(Object.create(AgentChannelManager.prototype) as InstanceType<typeof AgentChannelManager>, {
    deps: {
      db,
      repos: { channels, channelAgents, messages: { hasUnconsumedByChannelAgent: () => false } },
      catalogOf: async () => emptyCatalog,
    },
    activeInvocationScopes: new Map(),
    runtimeOf: () => ({ getState: () => 'idle', hasActiveSupervisionAttempt: () => false }),
    getTaskEngine: () => ({ list: () => [] }),
    ensureAgentRuntime: () => undefined,
    unloadAgent: async () => undefined,
    stopAndDetach: async () => undefined,
    notifyMember: () => undefined,
  })
  await assert.rejects(
    manager.updateChannelAgent(
      lead.id,
      { config: { provider: 'local', model: 'good-model' } },
      { channelId: channel.id, by: 'user' },
    ),
    (err: unknown) => err instanceof Error && 'code' in err && (err as { code: string }).code === 'HARNESS_CATALOG_UNAVAILABLE',
  )
})

test('updateChannelAgent accepts a provider/model listed in the catalog', async (t) => {
  const f = fixture(t)
  const agent = await f.manager.updateChannelAgent(
    f.lead.id,
    { config: { provider: 'local', model: 'good-model' } },
    { channelId: f.channel.id, by: 'user' },
  )
  assert.equal(agent.id, f.lead.id)
  const row = f.channelAgents.findById(f.lead.id)
  assert.match(row?.configJson ?? '', /good-model/)
})
