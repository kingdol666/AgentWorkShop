import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { register } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { H3 } from 'h3'

register(new URL('../scripts/_audit/ts-resolve-hook.mjs', import.meta.url))

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-workspace-settings-'))

const route = '/api/workshop/workspaces'
const defaultOrder = { overviewChannelOrder: 'mount' }
const nameOrder = { overviewChannelOrder: 'name' }

test('workspace display settings are owner-only, persisted and independent of mounted channels', async (t) => {
  const { default: getSettings } = await import('../server/api/workshop/workspaces/[id]/settings.get')
  const { default: patchSettings } = await import('../server/api/workshop/workspaces/[id]/settings.patch')
  const { default: listWorkspaces } = await import('../server/api/workshop/workspaces/index.get')
  const { default: deleteWorkspace } = await import('../server/api/workshop/workspaces/[id]/index.delete')
  const { openWorkshopDb } = await import('../server/services/workshop/db/database')
  const { createUserRepo } = await import('../server/services/workshop/db/user.repo')
  const { createChannelRepo } = await import('../server/services/workshop/db/channel.repo')
  const { createChannelMemberRepo } = await import('../server/services/workshop/db/channel-member.repo')
  const { ManagerAdminChannel } = await import('../server/services/workshop/runtime/manager/admin-channel')
  const { userRepository } = await import('../server/repositories/user.repository')
  const { issueBrowserSession, sessionCookieName } = await import('../server/services/auth/browser-session')

  const path = join(process.env.AW_HOME!, 'workspace-settings-test.sqlite')
  let db = openWorkshopDb(path)
  const users = createUserRepo(db)
  const channels = createChannelRepo(db)
  const channelMembers = createChannelMemberRepo(db)
  const deps = { db, repos: { users, channels, channelMembers } }
  const manager: InstanceType<typeof ManagerAdminChannel> = Object.assign(Object.create(ManagerAdminChannel.prototype), { deps })
  const previousManager = globalThis.__workshopManager
  globalThis.__workshopManager = manager as typeof previousManager
  t.after(() => {
    globalThis.__workshopManager = previousManager
    db.close()
  })

  function createUser(name: string, role: 'user' | 'admin' = 'user') {
    return userRepository.create({ name, email: `${name}@test.local`, password: 'test-password-1', role, status: 'active' })
  }
  const owner = createUser('workspace-owner')
  const outsider = createUser('other-user')
  const admin = createUser('workspace-admin', 'admin')
  const cookie = `${sessionCookieName()}=${issueBrowserSession(owner.id).credential}`
  const ownerHeader = { cookie }
  const ownerBearer = { authorization: `Bearer ${userRepository.createToken(owner.id, 'test').raw}` }
  const outsiderBearer = { authorization: `Bearer ${userRepository.createToken(outsider.id, 'test').raw}` }
  const adminBearer = { authorization: `Bearer ${userRepository.createToken(admin.id, 'test').raw}` }

  const workspace = users.createWorkspace(owner.id, 'Primary')
  const sibling = users.createWorkspace(owner.id, 'Secondary')
  const foreign = users.createWorkspace(outsider.id, 'Other owner')
  const zulu = channels.create({ name: 'Zulu', ownerUserId: owner.id })
  const alpha = channels.create({ name: 'Alpha', ownerUserId: owner.id })
  for (const channel of [zulu, alpha]) {
    channelMembers.upsert({ channelId: channel.id, userId: outsider.id, role: 'member', status: 'active' })
    for (const ws of [workspace, sibling, foreign]) manager.mountChannelToWorkspace(ws.ownerUserId, ws.id, channel.id)
  }
  // Millisecond timestamps can tie on fast machines; make fixture mount order explicit.
  db.prepare('UPDATE workspace_channels SET created_at = ? WHERE channel_id = ?').run('2026-01-01T00:00:00.000Z', zulu.id)
  db.prepare('UPDATE workspace_channels SET created_at = ? WHERE channel_id = ?').run('2026-01-01T00:00:01.000Z', alpha.id)

  const app = new H3()
  app.get(route, listWorkspaces)
  app.get(`${route}/:id/settings`, getSettings)
  app.patch(`${route}/:id/settings`, patchSettings)
  app.delete(`${route}/:id`, deleteWorkspace)

  async function request(path: string, method: string, auth: Record<string, string>, body?: unknown) {
    const response = await app.fetch(new Request(`http://workshop.test${path}`, {
      method,
      headers: { ...auth, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }))
    return { status: response.status, payload: await response.json(), cacheControl: response.headers.get('cache-control') }
  }
  const settings = (id: string, auth: Record<string, string> = ownerHeader, body?: unknown) =>
    request(`${route}/${id}/settings`, body === undefined ? 'GET' : 'PATCH', auth, body)

  const initial = await settings(workspace.id)
  assert.equal(initial.status, 200)
  assert.deepEqual(initial.payload, { code: 0, message: 'ok', data: defaultOrder })
  assert.match(initial.cacheControl ?? '', /\bno-store\b/)
  assert.deepEqual(db.prepare('SELECT count(*) AS n FROM workspace_display_settings').get()?.n, 0, 'default GET does not create a setting row')

  for (const body of [undefined, nameOrder]) {
    assert.equal((await settings(workspace.id, {}, body)).status, 401)
    assert.equal((await settings('unknown-workspace', {}, body)).status, 401)
    for (const auth of [outsiderBearer, adminBearer]) {
      const denied = await settings(workspace.id, auth, body)
      const missing = await settings('unknown-workspace', auth, body)
      assert.equal(denied.status, 404)
      assert.deepEqual(denied, missing, 'a foreign workspace must not be distinguishable from a missing one')
      assert.equal(denied.payload.data, null)
    }
  }

  const saved = await settings(workspace.id, ownerHeader, nameOrder)
  assert.equal(saved.status, 200)
  assert.deepEqual(saved.payload, { code: 0, message: 'ok', data: nameOrder })
  assert.equal((await settings(workspace.id, ownerBearer)).payload.data.overviewChannelOrder, 'name')
  for (const bad of [null, [], {}, { overviewChannelOrder: 'runtime' }, { ...defaultOrder, customInstructions: 'do not store' }, { ...defaultOrder, ownerUserId: outsider.id }]) {
    assert.equal((await settings(workspace.id, ownerHeader, bad)).status, 400)
  }
  assert.deepEqual((await settings(workspace.id)).payload.data, nameOrder)
  assert.deepEqual((await settings(sibling.id)).payload.data, defaultOrder)
  assert.deepEqual((await settings(foreign.id, outsiderBearer)).payload.data, defaultOrder)

  const listed = await request(route, 'GET', ownerHeader)
  assert.equal(listed.status, 200)
  assert.deepEqual(listed.payload.data, [workspace, sibling].map(ws => ({ ...ws, channelIds: [zulu.id, alpha.id] })))

  db.close()
  db = openWorkshopDb(path)
  deps.db = db
  deps.repos.users = createUserRepo(db)
  assert.deepEqual((await settings(workspace.id)).payload.data, nameOrder, 'preference survives database reopen')
  assert.deepEqual((await settings(workspace.id, ownerHeader, defaultOrder)).payload.data, defaultOrder)
  assert.deepEqual((await settings(workspace.id)).payload.data, defaultOrder, 'default can be restored')
  await settings(workspace.id, ownerHeader, nameOrder)

  const deleted = await request(`${route}/${workspace.id}`, 'DELETE', ownerHeader)
  assert.equal(deleted.status, 200)
  assert.equal((await settings(workspace.id)).status, 404)
  assert.equal(db.prepare('SELECT count(*) AS n FROM workspace_display_settings').get()?.n, 0)
  assert.deepEqual(deps.repos.users.listMountedChannels(sibling.id), [zulu.id, alpha.id])
  assert.deepEqual(deps.repos.users.listMountedChannels(foreign.id), [zulu.id, alpha.id])
})
