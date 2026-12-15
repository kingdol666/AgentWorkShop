import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { H3 } from 'h3'
import { userRepository } from '../server/repositories/user.repository'
import { sessionCookieName } from '../server/services/auth/browser-session'
import { createAuditRepo } from '../server/services/workshop/db/ops.repo'
import { openWorkshopDb } from '../server/services/workshop/db/database'
import { createSessionWorkProjectRepo } from '../server/services/workshop/db/session-work-project.repo'
import { ManagerSessionSharing } from '../server/services/workshop/runtime/manager/session-sharing'
import { canonicalWorkProjectRoot } from '../server/services/workshop/sessions/work-directory'

function temporaryDirectory(t: TestContext, prefix: string): string {
  const path = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)))
  t.after(() => rmSync(path, { recursive: true, force: true }))
  return path
}

function allowProjectParent(t: TestContext, path: string): void {
  const previous = process.env.AW_WORK_PROJECT_ALLOWED_ROOTS
  process.env.AW_WORK_PROJECT_ALLOWED_ROOTS = JSON.stringify([path])
  t.after(() => {
    if (previous === undefined) delete process.env.AW_WORK_PROJECT_ALLOWED_ROOTS
    else process.env.AW_WORK_PROJECT_ALLOWED_ROOTS = previous
  })
}

test('work-project workspace routes are owner scoped, revision checked and audited', async (t) => {
  const dataDir = temporaryDirectory(t, 'aw-project-files-data-')
  const parent = temporaryDirectory(t, 'aw-project-files-parent-')
  allowProjectParent(t, parent)
  const projectRoot = join(parent, 'project')
  mkdirSync(join(projectRoot, 'notes'), { recursive: true })
  writeFileSync(join(projectRoot, 'README.md'), '# Project\n')
  writeFileSync(join(projectRoot, 'notes', 'today.md'), 'today\n')
  writeFileSync(join(projectRoot, '.env'), 'SECRET=1\n')
  writeFileSync(join(projectRoot, 'image.png'), Buffer.from([0x89, 0x50]))

  const db = openWorkshopDb(':memory:')
  t.after(() => db.close())
  const ownerId = randomUUID()
  const users = {
    owner: { id: ownerId, name: 'Owner', email: 'owner@example.test', role: 'user' as const, status: 'active' as const, createdAt: '', mustChangePassword: false, sessionId: 'owner' },
    other: { id: randomUUID(), name: 'Other', email: 'other@example.test', role: 'admin' as const, status: 'active' as const, createdAt: '', mustChangePassword: false, sessionId: 'other' },
  }
  const project = createSessionWorkProjectRepo(db).create({
    ownerId,
    name: 'Project folder',
    rootPath: canonicalWorkProjectRoot(projectRoot),
  })
  const manager = Object.assign(Object.create(ManagerSessionSharing.prototype) as ManagerSessionSharing, {
    deps: { db, dataDir },
  })
  const globals = globalThis as typeof globalThis & { __workshopManager?: unknown, __opsRepos?: unknown }
  const previousManager = globals.__workshopManager
  const previousOps = globals.__opsRepos
  globals.__workshopManager = manager
  globals.__opsRepos = { audit: createAuditRepo(db) }
  t.after(() => {
    globals.__workshopManager = previousManager
    globals.__opsRepos = previousOps
  })
  t.mock.method(userRepository, 'findByBrowserSession', (credential: string) => users[credential as keyof typeof users] ?? null)

  const hook = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === '#imports') {
        return { url: 'data:text/javascript,export const useRuntimeConfig = () => ({ public: {} })', shortCircuit: true }
      }
      return nextResolve(specifier, context)
    },
  })
  t.after(() => hook.deregister())
  const [entries, readFile, saveFile, createEntry] = await Promise.all([
    import('../server/api/workshop/work-projects/[id]/workspace/entries.get'),
    import('../server/api/workshop/work-projects/[id]/workspace/file.get'),
    import('../server/api/workshop/work-projects/[id]/workspace/file.put'),
    import('../server/api/workshop/work-projects/[id]/workspace/entries.post'),
  ])
  const route = '/api/workshop/work-projects/:id/workspace'
  const app = new H3()
  app.get(`${route}/entries`, entries.default)
  app.get(`${route}/file`, readFile.default)
  app.put(`${route}/file`, saveFile.default)
  app.post(`${route}/entries`, createEntry.default)

  async function request(endpoint: string, user?: string, body?: unknown, id = project.id, method = body === undefined ? 'GET' : 'PUT') {
    const headers = new Headers()
    if (user) headers.set('cookie', `${sessionCookieName()}=${user}`)
    if (body !== undefined) headers.set('content-type', 'application/json')
    const response = await app.fetch(new Request(`http://workbench.test/api/workshop/work-projects/${id}/workspace/${endpoint}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }))
    return { status: response.status, payload: await response.json() }
  }

  assert.equal((await request('entries')).status, 401)
  assert.equal((await request('entries', 'other')).status, 403)
  assert.equal((await request('entries', 'owner', undefined, 'wp-missing')).status, 404)
  const listed = await request('entries', 'owner')
  assert.equal(listed.status, 200)
  assert.deepEqual(listed.payload.data, {
    path: '',
    truncated: false,
    canEdit: true,
    entries: [
      { name: 'notes', path: 'notes', kind: 'directory' },
      { name: 'README.md', path: 'README.md', kind: 'file' },
      { name: 'image.png', path: 'image.png', kind: 'file' },
    ],
  })

  const read = await request('file?path=README.md', 'owner')
  assert.equal(read.status, 200)
  assert.equal(read.payload.data.content, '# Project\n')
  assert.equal(read.payload.data.canEdit, true)
  assert.equal((await request('file?path=.env', 'owner')).status, 415)
  const image = await request('file?path=image.png', 'owner')
  assert.equal(image.status, 200)
  assert.equal(image.payload.data.kind, 'image')
  assert.equal(image.payload.data.encoding, 'base64')
  assert.equal(image.payload.data.canEdit, false)
  assert.equal(Buffer.from(image.payload.data.content, 'base64')[0], 0x89)
  assert.equal((await request('file?path=../outside.md', 'owner')).status, 400)

  const saved = await request('file', 'owner', {
    path: 'README.md', content: '# Project\nUpdated\n', expectedRevision: read.payload.data.revision,
  })
  assert.equal(saved.status, 200)
  assert.equal(saved.payload.data.content, '# Project\nUpdated\n')
  assert.equal((await request('file', 'owner', {
    path: 'README.md', content: 'stale', expectedRevision: read.payload.data.revision,
  })).status, 409)

  const folder = await request('entries', 'owner', { kind: 'directory', path: 'drafts' }, project.id, 'POST')
  assert.equal(folder.status, 201)
  const file = await request('entries', 'owner', { kind: 'file', path: 'drafts/plan.md' }, project.id, 'POST')
  assert.equal(file.status, 201)
  assert.equal((await request('file?path=drafts/plan.md', 'owner')).status, 200)

  const audit = db.prepare('SELECT actor, target_kind, target_id, detail_json FROM audit_log WHERE action = ?').all('workproject.workspace.save')
  assert.equal(audit.length, 1)
  assert.equal(audit[0]!.actor, ownerId)
  assert.equal(audit[0]!.target_kind, 'workProject')
  assert.equal(audit[0]!.target_id, project.id)
  assert.deepEqual(JSON.parse(String(audit[0]!.detail_json)), {
    workProjectId: project.id, path: 'README.md', revision: saved.payload.data.revision,
  })

  const removedRoot = join(parent, 'removed')
  mkdirSync(removedRoot)
  writeFileSync(join(removedRoot, 'a.md'), 'a')
  const removedProject = createSessionWorkProjectRepo(db).create({
    ownerId,
    name: 'Removed later',
    rootPath: canonicalWorkProjectRoot(removedRoot),
  })
  rmSync(removedRoot, { recursive: true, force: true })
  const unavailable = await request('entries', 'owner', undefined, removedProject.id)
  assert.equal(unavailable.status, 503)
  assert.equal(unavailable.payload.code, 'SESSION_WORKSPACE_UNAVAILABLE')
})
