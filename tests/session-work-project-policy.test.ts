import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { peerCanReceiveSession, peerSessionScopes, type WsPeer } from '../server/api/workshop/ws/shared'
import { createChannelAgentRepo } from '../server/services/workshop/db/channel-agent.repo'
import { createChannelEventRepo } from '../server/services/workshop/db/channel-event.repo'
import { createChannelMemberRepo } from '../server/services/workshop/db/channel-member.repo'
import { createChannelRepo } from '../server/services/workshop/db/channel.repo'
import { createChannelSessionRepo } from '../server/services/workshop/db/channel-session.repo'
import { openWorkshopDb } from '../server/services/workshop/db/database'
import { createSessionMemberRepo } from '../server/services/workshop/db/session-member.repo'
import { createSessionWorkProjectRepo } from '../server/services/workshop/db/session-work-project.repo'
import { ManagerA2A } from '../server/services/workshop/runtime/manager/a2a'
import { requireAllowedStoredWorkProjectRoot, requireRegistrableWorkProjectRoot } from '../server/services/workshop/sessions/work-project-policy'

test('registration and stored roots require a local desktop or a canonical opt-in parent', (t) => {
  const tmp = realpathSync.native(mkdtempSync(join(tmpdir(), 'aw-project-policy-')))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))
  const parent = join(tmp, 'allowed')
  const project = join(parent, 'project')
  const outside = join(tmp, 'allowed-other')
  const protectedAncestor = join(parent, 'contains-data')
  const data = join(protectedAncestor, 'aw-data')
  const protectedChild = join(data, 'managed')
  for (const root of [project, outside, protectedChild]) mkdirSync(root, { recursive: true })
  const web = { AW_HOME: join(tmp, 'aw-home'), AW_MODE: 'home', NITRO_HOST: '127.0.0.1' }
  const optIn = { ...web, AW_WORK_PROJECT_ALLOWED_ROOTS: JSON.stringify([parent]) }
  const desktop = { ...web, AW_DESKTOP_INSTANCE: 'a'.repeat(64) }
  const forbidden = { code: 'WORK_PROJECT_PATH_FORBIDDEN' }
  assert.throws(() => requireRegistrableWorkProjectRoot(project, data, web), forbidden)
  assert.throws(() => requireRegistrableWorkProjectRoot(project, data, { ...web, AW_WORK_PROJECT_ALLOWED_ROOTS: 'not JSON' }), forbidden)
  assert.throws(() => requireRegistrableWorkProjectRoot(project, data, { ...desktop, NITRO_HOST: '0.0.0.0' }), forbidden)
  assert.throws(() => requireRegistrableWorkProjectRoot(project, data, { ...desktop, AW_MODE: 'project' }), forbidden)
  assert.equal(requireRegistrableWorkProjectRoot(project, data, optIn), project)
  assert.equal(requireRegistrableWorkProjectRoot(outside, data, desktop), outside)
  for (const root of [parent, outside, protectedAncestor, data, protectedChild]) {
    assert.throws(() => requireRegistrableWorkProjectRoot(root, data, optIn), forbidden)
  }
  for (const root of [protectedAncestor, data, protectedChild]) {
    assert.throws(() => requireRegistrableWorkProjectRoot(root, data, desktop), forbidden)
  }
  const escape = join(parent, 'link-outside')
  symlinkSync(outside, escape, process.platform === 'win32' ? 'junction' : 'dir')
  assert.throws(() => requireRegistrableWorkProjectRoot(escape, data, optIn), forbidden)
  assert.equal(requireAllowedStoredWorkProjectRoot(project, data, optIn), project)
  for (const [root, env] of [[project, web], [protectedChild, optIn], [escape, optIn]] as const) {
    assert.throws(() => requireAllowedStoredWorkProjectRoot(root, data, env), { code: 'SESSION_WORKSPACE_UNAVAILABLE' })
  }
})

test('legacy public/member state cannot grant project access or dispatch, and managed sharing is unchanged', async (t) => {
  const db = openWorkshopDb(':memory:')
  t.after(() => db.close())
  const channels = createChannelRepo(db)
  const channelMembers = createChannelMemberRepo(db)
  const sessions = createChannelSessionRepo(db)
  const members = createSessionMemberRepo(db)
  const owner = { id: randomUUID(), role: 'user' }
  const channelOwner = { id: randomUUID(), role: 'user' }
  const member = { id: randomUUID(), role: 'user' }
  const invited = { id: randomUUID(), role: 'user' }
  const admin = { id: randomUUID(), role: 'admin' }
  const channel = channels.create({ name: 'Project session privacy', ownerUserId: channelOwner.id })
  for (const actor of [owner, member, invited]) {
    channelMembers.upsert({ channelId: channel.id, userId: actor.id, role: 'member', status: 'active' })
  }
  const project = createSessionWorkProjectRepo(db).create({ ownerId: owner.id, name: 'Project', rootPath: '/unused-fixture' })
  const bound = sessions.create({ channelId: channel.id, memberMap: { base: 'private-clone' }, createdBy: owner.id, workProjectId: project.id, visibility: 'channel' })
  assert.equal(bound.visibility, 'private')
  assert.equal(sessions.setVisibility(bound.id, 'channel'), false)
  // Model persisted state from before owner-only access was enforced.
  db.prepare('UPDATE channel_sessions SET visibility = ? WHERE id = ?').run('channel', bound.id)
  members.ensureOwner(bound.id, member.id)
  members.upsertInvite(bound.id, invited.id, owner.id)
  const mismatch = sessions.create({ channelId: channel.id, memberMap: {}, createdBy: admin.id, workProjectId: project.id })
  const missing = sessions.create({ channelId: channel.id, memberMap: {}, createdBy: owner.id, workProjectId: 'missing' })
  const managed = sessions.create({ channelId: channel.id, memberMap: {}, createdBy: owner.id, workDirectoryMode: 'managed', visibility: 'channel' })
  const manager = Object.assign(Object.create(ManagerA2A.prototype) as ManagerA2A, {
    deps: { db, repos: { channels, channelMembers, channelAgents: createChannelAgentRepo(db) } },
    sessionMemberRepo: () => members,
    sessionRepo: () => sessions,
  })
  const ownerAccess = manager.requireSessionRead(channel.id, bound.id, owner)
  assert.equal(ownerAccess.role, 'owner')
  assert.equal(ownerAccess.session.visibility, 'private')
  assert.equal(ownerAccess.canPost, true)
  assert.equal(ownerAccess.canManage, true)
  assert.throws(() => manager.requireSessionPost(channel.id, bound.id, owner), { code: 'SESSION_WORKSPACE_UNAVAILABLE' })
  assert.throws(() => manager.setSessionVisibility(channel.id, bound.id, owner, 'channel'), { code: 'WORK_PROJECT_PRIVATE' })
  assert.throws(() => manager.inviteSessionMembers({ channelId: channel.id, sessionId: bound.id, actor: owner, userIds: [member.id] }), { code: 'WORK_PROJECT_PRIVATE' })
  assert.throws(() => manager.acceptSessionInvite(bound.id, invited), { code: 'INVITE_NOT_FOUND' })
  assert.deepEqual(manager.listSessionInvites(invited.id), [])
  const privateSessionTask = { sessionId: bound.id, assigneeId: 'ordinary-agent' }
  const privateAgentTask = { assigneeId: 'private-clone' }
  assert.equal(manager.canReadWorkProjectTask(channel.id, privateSessionTask, owner), true)
  assert.equal(manager.canReadWorkProjectTask(channel.id, privateAgentTask, owner), true)
  for (const actor of [channelOwner, member, invited, admin]) {
    assert.equal(manager.canReadWorkProjectTask(channel.id, privateSessionTask, actor), false)
    assert.equal(manager.canReadWorkProjectTask(channel.id, privateAgentTask, actor), false)
    assert.equal(manager.canReadWorkProjectTask(channel.id, { sessionId: managed.id, assigneeId: 'ordinary-agent' }, actor), true)
    const access = manager.sessionAccessOf(channel.id, bound.id, actor)
    assert.deepEqual([access.canRead, access.canPost, access.canManage, access.canJoin], [false, false, false, false])
    assert.throws(() => manager.sessionWorkspaceAccess(channel.id, bound.id, actor), { code: 'SESSION_WORKSPACE_FORBIDDEN' })
    assert.throws(() => manager.listSessionRuntime(channel.id, bound.id, actor), { code: 'SESSION_FORBIDDEN' })
    await assert.rejects(manager.sendSessionMessage({ channelId: channel.id, sessionId: bound.id, actor: { ...actor, name: 'Fixture' }, text: 'fixture' }), { code: 'SESSION_FORBIDDEN' })
    assert.deepEqual(manager.listVisibleChannelSessionsPaged(channel.id, actor).items.map(row => row.session.id), [managed.id])
    assert.equal(manager.channelSessionCounts(channel.id, actor)?.total, 1)
    assert.deepEqual(manager.readableSessionIdsOf(channel.id, actor), new Set([managed.id]))
  }
  assert.equal(manager.sessionAccessOf(channel.id, managed.id, member).canJoin, true)
  assert.equal(manager.sessionAccessOf(channel.id, managed.id, admin).canPost, true)
  assert.equal(manager.sessionAccessOf(channel.id, mismatch.id, admin).canRead, false)
  assert.equal(manager.sessionAccessOf(channel.id, mismatch.id, owner).canRead, false)
  assert.equal(manager.sessionAccessOf(channel.id, missing.id, owner).canRead, false)
  const eventRepo = createChannelEventRepo(db)
  for (const [index, session] of [managed, bound, mismatch, missing].entries()) {
    eventRepo.insert(channel.id, { seq: index + 1, type: 'agent.message', at: new Date().toISOString(), agentId: null, taskId: null, sessionId: session.id, payload: {} })
  }
  assert.deepEqual(eventRepo.listRecent(channel.id, 10, { workProjectViewerId: admin.id }).map(row => row.sessionId), [managed.id])
  assert.equal(eventRepo.count(channel.id, { workProjectViewerId: admin.id }), 1)
  assert.equal(eventRepo.count(channel.id, { workProjectViewerId: owner.id }), 2)
  const peer = {} as WsPeer
  peerSessionScopes.set(peer, {
    channelId: channel.id, all: true, sessions: new Set(),
    allowProject: id => manager.canReadWorkProjectSession(channel.id, id, admin),
  })
  assert.equal(peerCanReceiveSession(peer, channel.id, managed.id), true)
  assert.equal(peerCanReceiveSession(peer, channel.id, bound.id), false)
})
