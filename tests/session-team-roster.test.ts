import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { AgentInfo, AgentWorkspace } from '../server/services/workshop/agents/agent-interface'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-session-team-'))

const { openWorkshopDb } = await import('../server/services/workshop/db/database/open')
const { createChannelRepo } = await import('../server/services/workshop/db/channel.repo')
const { createChannelAgentRepo } = await import('../server/services/workshop/db/channel-agent.repo')
const { createChannelSessionRepo } = await import('../server/services/workshop/db/channel-session.repo')
const { AgentChannelManager } = await import('../server/services/workshop/runtime/manager/facade')
const { handleListTeamAgents } = await import('../server/services/workshop/agents/host-tool-bridge/tools/team')

function fixture(t: TestContext) {
  const db = openWorkshopDb(':memory:')
  t.after(() => db.close())
  const channels = createChannelRepo(db)
  const channelAgents = createChannelAgentRepo(db)
  const sessions = createChannelSessionRepo(db)
  const channelId = channels.create({ name: 'Team', ownerUserId: 'owner' }).id
  const input = { channelId, templateId: null, role: 'worker' as const, harness: 'mock' }
  const base = channelAgents.create({ ...input, name: 'Lead', role: 'lead' }).id
  channels.update(channelId, { leadAgentId: base })
  const worker = channelAgents.create({ ...input, name: 'Dev', createdByKind: 'leader', createdById: base }).id
  const clone = (n: number) => {
    const id = sessions.create({ channelId, memberMap: {} }).id
    const lead = channelAgents.create({ ...input, name: 'Lead·session·' + n, sessionId: id, cloneOfAgentId: base, sessionRole: 'lead' }).id
    const dev = channelAgents.create({ ...input, name: 'Dev·session·' + n, sessionId: id, cloneOfAgentId: worker, sessionRole: 'worker' }).id
    const map = { [base]: lead, [worker]: dev }
    sessions.setMemberMap(id, map)
    return { id, lead, dev, map }
  }
  const first = clone(1)
  const other = clone(2)
  const manager = Object.assign(Object.create(AgentChannelManager.prototype) as InstanceType<typeof AgentChannelManager>, {
    deps: { db, repos: { channels, channelAgents } },
    activeInvocationScopes: new Map(),
  })
  const workspace = (id: string) => (manager as unknown as { buildWorkspace(a: AgentInfo, memory: unknown): AgentWorkspace })
    .buildWorkspace({ id, channelId, name: id, harness: 'mock', role: 'worker', config: {} }, {})
  const list = (id: string) => manager.listTeamMembers(channelId, id)
  return { base, worker, first, other, channels, channelId, channelAgents, sessions, workspace, list }
}

test('list_team_agents shows only this session, uses session roles, and grants no channel management rights', async (t) => {
  const f = fixture(t)
  const { lead, dev } = f.first
  for (const id of [lead, dev]) {
    const members = await f.list(id)
    assert.deepEqual(Object.fromEntries(members.map(m => [m.id, m.role])), { [lead]: 'lead', [dev]: 'worker' })
    assert.ok(members.every(m => m.protected && !m.manageable))
    const { text } = await handleListTeamAgents(f.workspace(id))
    assert.match(text, /团队成员\(2\)/)
    assert.ok(text.includes(lead + ' (Lead·session·1, role=lead'))
    for (const other of [f.base, f.worker, f.other.lead, f.other.dev]) assert.ok(!text.includes(other))
  }
  const channel = await f.list(f.base)
  assert.equal(channel.find(m => m.id === f.worker)?.manageable, true)
  assert.equal(channel.find(m => m.id === lead)?.manageable, false)
  assert.equal(channel.find(m => m.id === lead)?.role, 'worker')
})

test('disabled, archived, closing and closed clones cannot fall back to a channel-wide roster', async (t) => {
  const f = fixture(t)
  const { id, lead, dev } = f.first
  f.channelAgents.update(dev, { enabled: 0 })
  assert.deepEqual((await f.list(lead)).map(m => m.id), [lead])
  await assert.rejects(f.list(dev), { code: 'SESSION_MEMBER_SCOPE_MISMATCH' })
  f.sessions.setArchived(id, new Date().toISOString())
  await assert.rejects(f.list(lead), { code: 'SESSION_MEMBER_SCOPE_MISMATCH' })
  f.sessions.setArchived(id, null)
  f.sessions.beginClosing(id)
  await assert.rejects(f.list(lead), { code: 'SESSION_MEMBER_SCOPE_MISMATCH' })
  f.sessions.close(id)
  await assert.rejects(f.list(lead), { code: 'SESSION_MEMBER_SCOPE_MISMATCH' })
  f.channels.update(f.channelId, { enabled: 0 })
  await assert.rejects(f.list(f.other.dev), { code: 'SESSION_MEMBER_SCOPE_MISMATCH' })
})

test('stale or ambiguous member maps do not expose clones of another session', async (t) => {
  const f = fixture(t)
  const { id, lead, dev } = f.first
  f.sessions.setMemberMap(id, { [f.base]: lead, [f.worker]: f.other.dev })
  assert.deepEqual((await f.list(lead)).map(m => m.id), [lead])
  await assert.rejects(f.list(dev), { code: 'SESSION_MEMBER_SCOPE_MISMATCH' })
  await assert.rejects(f.list(f.other.dev), { code: 'SESSION_MEMBER_SCOPE_MISMATCH' })
  f.sessions.setMemberMap(f.other.id, { [f.base]: f.other.lead })
  assert.deepEqual((await f.list(lead)).map(m => m.id), [lead], 'cross-session clone is hidden even if only one map references it')
  f.sessions.setMemberMap(id, { [f.base]: dev, [f.worker]: lead })
  await assert.rejects(f.list(lead), { code: 'SESSION_MEMBER_SCOPE_MISMATCH' })
})
